// The Edit event dialog: every field of an existing event and its guests. Its save asks what a save of an event asks,
// such as which dates of a repeating event it changes, and sends what the user changed; a move to another calendar is
// one call for the whole series, and says first what that means when it reaches past the series' own guests. An
// invitation from someone else only lets you pick its calendar. The event's detail column mounts it anew for each
// opening. A field shows what the user changed, else the event as it is now, so a refetch moves only what nobody touched.

import { useAuth } from '@workspace/lib/auth';
import {
    isAttendee,
    isSeriesOccurrence,
    toLocalDateString,
    useCalendarOptions,
    useCalendars,
    useSharedCalendars,
    viewerTimeZone,
} from '@workspace/lib/calendar';
import type { Attendee, CalendarEventOccurrence, EventChanges } from '@workspace/lib/types/calendar';
import { useHeldEtag } from '@workspace/lib/use-held-etag';
import { AttendeeList } from '@workspace/ui/components/calendar';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';
import { FormDialog, FormDialogForm } from '@workspace/ui/components/form-dialog';
import { useState } from 'react';
import { AttendeeEditor, useGuestInput } from './attendee-editor';
import { calendarKey } from './calendar-utils';
import type { EventFieldDetails, EventFieldTimes } from './event-form-fields';
import { buildEventTimes, EventFormFields, timesDiffer } from './event-form-fields';
import type { EventSave } from './hooks/use-event-detail-state';
import { useEventSaveSteps } from './hooks/use-event-save-steps';
import { toTimeString } from './time-select';

type EditEventDialogProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    event: CalendarEventOccurrence;
    // The Home the event is saved in: the viewer's, or the owner's of the calendar shared with them.
    ownerId: string;
    onSaved: (save: EventSave) => void;
};

// What the user changed, and nothing else.
type TypedFields = Partial<EventFieldDetails> & { times?: EventFieldTimes; attendees?: Attendee[] };

export function EditEventDialog({ open, onOpenChange, event, ownerId, onSaved }: EditEventDialogProps) {
    const { user } = useAuth();
    const viewerId = user?.id ?? '';

    const { data: calendars = [] } = useCalendars(viewerId);
    const { data: sharedCalendars = [] } = useSharedCalendars(viewerId);

    const calendarOptions = useCalendarOptions(viewerId, calendars, sharedCalendars);

    // The fields live here, not in a child that mounts with the dialog as New event's do. Edit event hides behind the
    // save's questions or the move warning, and a cancel there brings it back with the edits still in it.
    const [typed, setTyped] = useState<TypedFields>({});
    const [showMoveConfirm, setShowMoveConfirm] = useState(false);

    // A refused save goes back to the form the toast says to check.
    const held = useHeldEtag(event.etag, Object.keys(typed).length > 0, () => {
        setShowMoveConfirm(false);
        saveSteps.cancel();
    });
    const saveSteps = useEventSaveSteps(event, ownerId, held);

    const times = typed.times ?? fieldTimes(event);
    const edit = (change: TypedFields) => setTyped((current) => ({ ...current, ...change }));

    const currentCal =
        calendarOptions.find((c) => c.id === event.calendarId && c.ownerId === ownerId) ?? calendarOptions[0];
    const currentCalKey = currentCal ? calendarKey(currentCal) : '';
    const selectedCalKey = typed.calendarKey ?? currentCalKey;
    const selectedCal = calendarOptions.find((c) => calendarKey(c) === selectedCalKey);
    const calendarChanged = selectedCal?.id !== event.calendarId || selectedCal?.ownerId !== ownerId;

    const title = typed.title ?? event.title;
    const description = typed.description ?? event.description ?? '';
    const location = typed.location ?? event.location ?? '';
    const { allDay, rrule } = times;
    // Each guest goes out as the server's stored line for them, with its reply and stamp: a pick found by its stamp, a
    // typed address by the address.
    const serverAttendees = event.data?.attendees ?? [];
    const withReplies = (typedGuests: readonly Attendee[]) =>
        typedGuests.map((guest) => serverAttendees.find((line) => isAttendee(guest, line)) ?? guest);
    const attendees = typed.attendees ? withReplies(typed.attendees) : serverAttendees;
    const guestInput = useGuestInput({ attendees, onChange: (value) => edit({ attendees: value }) });
    const isPartOfSeries = isSeriesOccurrence(event);
    // An invitation from someone else is read-only except for which calendar holds the copy.
    const canSave = !event.invitation || calendarChanged;

    const changed =
        title !== event.title ||
        description !== (event.description ?? '') ||
        location !== (event.location ?? '') ||
        timesDiffer(times, fieldTimes(event)) ||
        attendees.length !== serverAttendees.length ||
        attendees.some((guest, index) => guest !== serverAttendees[index]) ||
        selectedCalKey !== currentCalKey ||
        guestInput.hasText;

    // Where the save puts the event, and what of it the user changed, which is all an update sends. A guest the Save
    // just added is in `typedGuests` before a render puts them in `typed`.
    const saving = (typedGuests: readonly Attendee[] | undefined) => {
        const { start, end } = buildEventTimes(times);
        const guests = typedGuests && withReplies(typedGuests);
        const opened = fieldTimes(event);
        const fields = {
            title: title.trim(),
            description: description.trim() || null,
            location: location.trim() || null,
        };
        const when = {
            allDay,
            startTime: start,
            endTime: end,
            // An edited date is read with no rule, so only a rule the user picked is one.
            ...(rrule !== opened.rrule && { rrule }),
            timezone: allDay ? null : (event.timezone ?? viewerTimeZone()),
        };
        const changes: EventChanges = {
            ...(fields.title !== event.title && { title: fields.title }),
            ...(fields.description !== event.description && { description: fields.description }),
            ...(fields.location !== event.location && { location: fields.location }),
            ...(timesDiffer(times, opened) && when),
            ...(guests && { data: { attendees: guests } }),
        };
        return { startTime: start, changes };
    };

    // A move takes the whole series, and to another owner it is a new event there, so the user hears first what that
    // does beyond the move itself.
    const crossHomeMove = calendarChanged && !!selectedCal && selectedCal.ownerId !== ownerId;
    const moveNotes = (typedGuests: readonly Attendee[] | undefined) => [
        ...(crossHomeMove && event.invitation
            ? ['It becomes your own event there: the invitation loses its link, and the organizer sees a decline.']
            : []),
        ...(crossHomeMove && !event.invitation && attendees.length
            ? ['It becomes a new event there: its guests are told it was cancelled and get a new invitation.']
            : []),
        ...(isPartOfSeries && Object.keys(saving(typedGuests).changes).length > 0
            ? ['Your changes apply to every date of the series.']
            : []),
    ];

    const submit = async (typedGuests: readonly Attendee[] | undefined): Promise<false | undefined> => {
        const { startTime, changes } = saving(typedGuests);
        if (!calendarChanged && Object.keys(changes).length === 0) return;
        const saved = await saveSteps.save(changes, calendarChanged ? selectedCal : undefined);
        if (saved === false) return false;
        onSaved({ occurrence: event, saved, startTime });
    };

    return (
        <>
            <FormDialog
                open={open && !saveSteps.asking && !showMoveConfirm}
                onOpenChange={onOpenChange}
                title="Edit event"
            >
                <FormDialogForm
                    changed={changed}
                    submitLabel="Save"
                    readOnly={!canSave}
                    onSubmit={async () => {
                        const guests = guestInput.commitGuests() ?? typed.attendees;
                        // An invitation's title is the organizer's, so its copy moves whatever the title holds.
                        if ((!event.invitation && !title.trim()) || guests === false) return false;
                        if (calendarChanged && moveNotes(guests).length > 0) {
                            setShowMoveConfirm(true);
                            return false;
                        }
                        return submit(guests);
                    }}
                >
                    {event.invitation && (
                        <p className="text-xs text-muted-foreground">
                            You were invited to this event. Only the organizer can change its details.
                        </p>
                    )}

                    <EventFormFields
                        details={{ title, description, location, calendarKey: selectedCalKey }}
                        onDetailsChange={edit}
                        times={times}
                        onTimesChange={(change) => edit({ times: { ...times, ...change } })}
                        calendarOptions={calendarOptions}
                        timezone={event.timezone || viewerTimeZone()}
                        detailsDisabled={event.invitation}
                        guests={
                            event.invitation ? (
                                attendees.length > 0 && (
                                    <AttendeeList attendees={attendees} organizer={event.data?.organizer} />
                                )
                            ) : (
                                <AttendeeEditor
                                    attendees={attendees}
                                    onChange={(value) => edit({ attendees: value })}
                                    input={guestInput}
                                />
                            )
                        }
                    />
                </FormDialogForm>
            </FormDialog>

            {saveSteps.dialogs}

            <ConfirmDialog
                open={showMoveConfirm && !saveSteps.asking}
                onOpenChange={setShowMoveConfirm}
                title={crossHomeMove ? 'Move to another calendar owner?' : 'Move to another calendar?'}
                description={moveNotes(typed.attendees).join(' ')}
                confirmText="Move"
                onConfirm={async () => {
                    // Edit event is hidden behind the warning, so the move's save closes it too.
                    if ((await submit(typed.attendees)) !== false) onOpenChange(false);
                }}
            />
        </>
    );
}

// An all-day event runs from UTC midnight to the UTC midnight after its last day.
function fieldTimes(event: CalendarEventOccurrence): EventFieldTimes {
    const { allDay, rrule } = event;
    if (!allDay) {
        return {
            allDay,
            rrule,
            startDate: toLocalDateString(event.startTime),
            startTime: toTimeString(event.startTime),
            endDate: toLocalDateString(event.endTime),
            endTime: toTimeString(event.endTime),
        };
    }
    const utcDay = (date: Date) =>
        toLocalDateString(new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
    return {
        allDay,
        rrule,
        startDate: utcDay(event.startTime),
        startTime: '00:00',
        endDate: utcDay(new Date(event.endTime.getTime() - 86400_000)),
        endTime: '00:00',
    };
}
