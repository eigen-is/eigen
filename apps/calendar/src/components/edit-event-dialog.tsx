// The Edit event dialog: every field of an existing event and its guests. Its save sends only what the user changed,
// after what a save of an event asks, such as which dates of a repeating event it changes or what a move to another
// calendar does, and a Save with nothing changed just closes. An invitation from someone else only lets you pick its
// calendar. The event's detail column mounts it anew for each opening. A field shows what the user changed, else the
// event as it is now, so a refetch moves only what nobody touched.

import { useAuth } from '@workspace/lib/auth';
import {
    addDays,
    isAttendee,
    toLocalDateString,
    useCalendarOptions,
    useCalendars,
    useSharedCalendars,
    viewerTimeZone,
} from '@workspace/lib/calendar';
import type { Attendee, CalendarEventOccurrence, EventChanges } from '@workspace/lib/types/calendar';
import { useHeldEtag } from '@workspace/lib/use-held-etag';
import { AttendeeList } from '@workspace/ui/components/calendar';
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
    // save's questions, and a cancel there brings it back with the edits still in it.
    const [typed, setTyped] = useState<TypedFields>({});

    // A refused save goes back to the form the toast says to check.
    const held = useHeldEtag(event.etag, Object.keys(typed).length > 0, () => saveSteps.cancel());
    const saveSteps = useEventSaveSteps(event, ownerId, held);

    const opened = fieldTimes(event);
    const times = typed.times ?? opened;
    const edit = (change: TypedFields) => setTyped((current) => ({ ...current, ...change }));

    const currentCal = calendarOptions.find((c) => c.id === event.calendarId && c.ownerId === ownerId);
    const currentCalKey = currentCal ? calendarKey(currentCal) : '';
    const selectedCalKey = typed.calendarKey ?? currentCalKey;
    const selectedCal = calendarOptions.find((c) => calendarKey(c) === selectedCalKey);
    const calendarChanged = selectedCalKey !== currentCalKey;

    // A save trims its text, so spaces another client stored around it would count as an edit.
    const stored = {
        title: event.title.trim(),
        description: event.description?.trim() ?? '',
        location: event.location?.trim() ?? '',
    };
    const { title, description, location } = { ...stored, ...typed };
    const { allDay, rrule } = times;
    // Each guest goes out as the server's stored line for them, with its reply and stamp: a pick found by its stamp, a
    // typed address by the address.
    const serverAttendees = event.data?.attendees ?? [];
    const withReplies = (typedGuests: readonly Attendee[]) =>
        typedGuests.map((guest) => serverAttendees.find((line) => isAttendee(guest, line)) ?? guest);
    const attendees = typed.attendees ? withReplies(typed.attendees) : serverAttendees;
    const guestsDiffer = (guests: readonly Attendee[]) =>
        guests.length !== serverAttendees.length || guests.some((guest, index) => guest !== serverAttendees[index]);
    const guestInput = useGuestInput({ attendees, onChange: (value) => edit({ attendees: value }) });
    // An invitation from someone else is read-only except for which calendar holds the copy.
    const canSave = !event.invitation || calendarChanged;

    const changed =
        title !== stored.title ||
        description !== stored.description ||
        location !== stored.location ||
        timesDiffer(times, opened) ||
        guestsDiffer(attendees) ||
        calendarChanged ||
        guestInput.hasText;

    // Sends only what the user changed. A guest the Save just added is in `typedGuests` before a render puts them in
    // `typed`, and nothing changed writes nothing.
    const save = async () => {
        const typedGuests = guestInput.commitGuests() ?? typed.attendees;
        // An invitation's title is the organizer's, so its copy moves whatever the title holds.
        if ((!event.invitation && !title.trim()) || typedGuests === false) return false;
        const savedGuests = typedGuests ? withReplies(typedGuests) : serverAttendees;
        const { start, end } = buildEventTimes(times);
        const fields = { title: title.trim(), description: description.trim(), location: location.trim() };
        const when = {
            allDay,
            startTime: start,
            endTime: end,
            // Only a rule that differs: the scope question leaves out "This event" for one, and the server moves a kept
            // rule along with the start.
            ...(rrule !== opened.rrule && { rrule }),
            timezone: allDay ? null : (event.timezone ?? viewerTimeZone()),
        };
        const changes: EventChanges = {
            ...(fields.title !== stored.title && { title: fields.title }),
            ...(fields.description !== stored.description && { description: fields.description || null }),
            ...(fields.location !== stored.location && { location: fields.location || null }),
            ...(timesDiffer(times, opened) && when),
            ...(guestsDiffer(savedGuests) && { data: { attendees: savedGuests } }),
        };
        if (!calendarChanged && Object.keys(changes).length === 0) return;
        const saved = await saveSteps.save(changes, calendarChanged ? selectedCal : undefined);
        if (saved === false) return false;
        onSaved({ occurrence: event, saved, startTime: start });
    };

    return (
        <>
            <FormDialog open={open && !saveSteps.asking} onOpenChange={onOpenChange} title="Edit event">
                <FormDialogForm changed={changed} submitLabel="Save" readOnly={!canSave} onSubmit={save}>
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
    const utcDay = (date: Date) => new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
    return {
        allDay,
        rrule,
        startDate: toLocalDateString(utcDay(event.startTime)),
        startTime: '00:00',
        endDate: toLocalDateString(addDays(utcDay(event.endTime), -1)),
        endTime: '00:00',
    };
}
