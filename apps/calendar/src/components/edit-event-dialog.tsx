// The Edit event dialog: every field of an existing event and its guests. Its save asks what a save of an event asks,
// such as which dates of a repeating event it changes, and sends what the user changed; a move to another owner's
// calendar that loses something warns first, and an invitation from someone else only lets you pick its calendar. The
// event's detail column mounts it anew for each opening and hands it the event a save stored. A field shows what the
// user changed, else the event as it is now, so a refetch or a refused Save moves only what nobody touched.

import { useAuth } from '@workspace/lib/auth';
import {
    isAttendee,
    isSeriesOccurrence,
    toLocalDateString,
    useCalendarOptions,
    useCalendars,
    useCreateEvent,
    useDeleteEvent,
    useMoveEvent,
    useRefuseStaleEvent,
    useSharedCalendars,
    viewerTimeZone,
} from '@workspace/lib/calendar';
import type {
    Attendee,
    CalendarEvent,
    CalendarEventOccurrence,
    CalendarOption,
    EventChanges,
} from '@workspace/lib/types/calendar';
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
    const { heldEtag, holdEtag, refuse, saveHeld } = held;
    const saveSteps = useEventSaveSteps(event, ownerId, held);

    const times = typed.times ?? fieldTimes(event);
    const edit = (change: TypedFields) => setTyped((current) => ({ ...current, ...change }));

    const currentCal =
        calendarOptions.find((c) => c.id === event.calendarId && c.ownerId === ownerId) ?? calendarOptions[0];
    const currentCalKey = currentCal ? calendarKey(currentCal) : '';
    const selectedCalKey = typed.calendarKey ?? currentCalKey;
    const selectedCal = calendarOptions.find((c) => calendarKey(c) === selectedCalKey);
    const calendarChanged = selectedCal?.id !== event.calendarId || selectedCal?.ownerId !== ownerId;

    const createEvent = useCreateEvent(selectedCal?.ownerId || ownerId);
    const deleteEventOnSource = useDeleteEvent(ownerId);
    const moveEvent = useMoveEvent(ownerId);
    const refuseStaleEvent = useRefuseStaleEvent(ownerId);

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
    const isRecurring = !!event.rrule;
    const isPartOfSeries = isSeriesOccurrence(event);
    // An invitation from someone else is read-only except for which calendar holds the copy.
    const canSave = !event.invitation || calendarChanged;

    // A cross-Home move fires deleteEvent's iMIP side effects and leaves the exception children behind, so warn first.
    const crossHomeMove = calendarChanged && !!selectedCal && selectedCal.ownerId !== ownerId;
    const moveLossReasons: string[] = [];
    if (event.invitation)
        moveLossReasons.push('the invitation link will be removed (the organizer will see a decline)');
    else if (attendees.length) moveLossReasons.push('guests will be notified it was canceled and re-invited');
    if (isRecurring) moveLossReasons.push("modified occurrences of the series won't move");

    const changed =
        title !== event.title ||
        description !== (event.description ?? '') ||
        location !== (event.location ?? '') ||
        timesDiffer(times, fieldTimes(event)) ||
        attendees.length !== serverAttendees.length ||
        attendees.some((guest, index) => guest !== serverAttendees[index]) ||
        selectedCalKey !== currentCalKey ||
        guestInput.hasText;

    // The event as the save leaves it, and what of it the user changed, which is all an update sends. A guest the Save
    // just added is in `typedGuests` before a render puts them in `typed`.
    const saving = (typedGuests: readonly Attendee[] | undefined) => {
        const { start, end } = buildEventTimes(times);
        const guests = typedGuests && withReplies(typedGuests);
        const fields = {
            title: title.trim(),
            description: description.trim() || null,
            location: location.trim() || null,
        };
        const when = {
            allDay,
            startTime: start,
            endTime: end,
            rrule,
            timezone: allDay ? null : (event.timezone ?? viewerTimeZone()),
        };
        const changes: EventChanges = {
            ...(fields.title !== event.title && { title: fields.title }),
            ...(fields.description !== event.description && { description: fields.description }),
            ...(fields.location !== event.location && { location: fields.location }),
            ...(timesDiffer(times, fieldTimes(event)) && when),
            ...(guests && { data: { attendees: guests } }),
        };
        const edited = { ...fields, ...when, data: { ...event.data, attendees: guests ?? serverAttendees } };
        return { edited, changes };
    };

    // A move to another calendar saves the edits on the whole series, then moves it. A cross-home copy made by a form
    // already behind the event would only stand beside the original.
    const move = async (
        target: CalendarOption,
        typedGuests: readonly Attendee[] | undefined,
    ): Promise<false | undefined> => {
        if (target.ownerId !== ownerId && heldEtag !== event.etag) {
            refuseStaleEvent();
            refuse();
            return false;
        }
        const { edited, changes } = saving(typedGuests);
        const targetId = event.parentEventId || event.id;
        await saveHeld(async () => {
            let saved: CalendarEvent;
            if (target.ownerId === ownerId) {
                // The server-owned move carries the exception children and the organizer link, and fires no decline.
                const updated = await saveSteps.write(changes, isPartOfSeries ? 'all' : null);
                holdEtag(updated.etag);
                saved = await moveEvent.mutateAsync({
                    calendarId: event.calendarId,
                    id: targetId,
                    targetCalendarId: target.id,
                    etag: updated.etag,
                });
            } else {
                // Two Homes have no atomic move. The event is recreated, then deleted, and the organizer link and the
                // overrides stay behind. An override is copied as one event, without a rule.
                saved = await createEvent.mutateAsync({
                    calendarId: target.id,
                    ...edited,
                    rrule: event.parentEventId ? undefined : rrule,
                });
                await deleteEventOnSource.mutateAsync({ id: targetId, calendarId: event.calendarId, etag: heldEtag });
            }
            onSaved({ occurrence: event, saved, startTime: edited.startTime });
        });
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
                        if (crossHomeMove && moveLossReasons.length > 0) {
                            setShowMoveConfirm(true);
                            return false;
                        }
                        if (calendarChanged && selectedCal) return move(selectedCal, guests);
                        const { edited, changes } = saving(guests);
                        const saved = await saveSteps.save(changes);
                        if (saved === false) return false;
                        onSaved({ occurrence: event, saved, startTime: edited.startTime });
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
                open={showMoveConfirm}
                onOpenChange={setShowMoveConfirm}
                title="Move to another calendar owner?"
                description={`Moving this event to a calendar owned by someone else recreates it there, so ${moveLossReasons.join(', and ')}.`}
                confirmText="Move"
                onConfirm={async () => {
                    // Edit event is hidden behind the warning, so the move's save closes it too.
                    if (selectedCal && (await move(selectedCal, typed.attendees)) !== false) onOpenChange(false);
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
