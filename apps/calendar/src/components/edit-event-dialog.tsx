// The Edit event dialog: every field of an existing event, its guests and its call. Its save sends only what the user
// changed, after what a save of an event asks, such as which dates of a repeating event it changes or what a move to
// another calendar does, and a Save with nothing changed just closes. An invitation from someone else only lets you
// pick its calendar. The event's detail column mounts it anew for each opening. A field shows what the user changed,
// else the event as it is now, so a refetch moves only what nobody touched.

import { useAuth } from '@workspace/lib/auth';
import {
    addDays,
    isAttendee,
    toLocalDateString,
    useCalendarOptions,
    useCalendars,
    useEvent,
    useSharedCalendars,
    viewerTimeZone,
} from '@workspace/lib/calendar';
import { callUrl, withoutLinkLine } from '@workspace/lib/call';
import type { Attendee, CalendarEventOccurrence, EventCallInput, EventChanges } from '@workspace/lib/types/calendar';
import { useHeldEtag } from '@workspace/lib/use-held-etag';
import { AttendeeList } from '@workspace/ui/components/calendar';
import { FormDialog, FormDialogForm } from '@workspace/ui/components/form-dialog';
import { useState } from 'react';
import { AttendeeEditor, useGuestInput } from './attendee-editor';
import { calendarKey } from './calendar-utils';
import { CallField } from './call-field';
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
type TypedFields = Partial<EventFieldDetails> & {
    times?: EventFieldTimes;
    attendees?: Attendee[];
    call?: EventCallInput;
};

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

    // Undefined until the event's own row says who can join, and null once its Meeting is gone.
    const { data: row } = useEvent(ownerId, event.calendarId, event.callId && (event.parentEventId || event.id));
    const access = event.callId ? row?.callAccess : null;
    const storedCall = access === undefined ? undefined : access && { access };
    const changesOwner = !!selectedCal && selectedCal.ownerId !== ownerId;
    const call = typed.call === undefined || changesOwner ? storedCall : typed.call;
    // The server puts the call's link back into the text a save sends, so the fields don't show it.
    const callLink = event.callId && access !== null && callUrl({ ownerId, meetingId: event.callId });
    const withoutCall = (text: string | null) => (callLink ? withoutLinkLine(text, callLink) : (text ?? ''));

    // A save trims its text, so spaces another client stored around it would count as an edit.
    const stored = {
        title: event.title.trim(),
        description: withoutCall(event.description).trim(),
        location: withoutCall(event.location).trim(),
    };
    const { title, description, location } = { ...stored, ...typed };
    // Each guest goes out as the server's stored line for them, with its reply and stamp.
    const serverAttendees = event.data?.attendees ?? [];
    const withReplies = (guests: readonly Attendee[] | undefined) =>
        guests?.map((guest) => serverAttendees.find((line) => isAttendee(guest, line)) ?? guest) ?? serverAttendees;
    const attendees = withReplies(typed.attendees);
    const guestInput = useGuestInput({ attendees, onChange: (value) => edit({ attendees: value }) });
    // An invitation from someone else is read-only except for which calendar holds the copy.
    const canSave = !event.invitation || calendarChanged;

    // What a save with these guests would send: the fields that differ from the event, and nothing else.
    const changesWith = (guests: Attendee[]): EventChanges => {
        const { allDay, rrule } = times;
        const { start, end } = buildEventTimes(times);
        const guestsDiffer =
            guests.length !== serverAttendees.length || guests.some((guest, index) => guest !== serverAttendees[index]);
        return {
            ...(title.trim() !== stored.title && { title: title.trim() }),
            ...(description.trim() !== stored.description && { description: description.trim() || null }),
            ...(location.trim() !== stored.location && { location: location.trim() || null }),
            ...(timesDiffer(times, opened) && {
                allDay,
                startTime: start,
                endTime: end,
                // Only a rule that differs: the scope question leaves out "This event" for one, and the server moves a
                // kept rule along with the start.
                ...(rrule !== opened.rrule && { rrule }),
                timezone: allDay ? null : (event.timezone ?? viewerTimeZone()),
            }),
            ...(guestsDiffer && { data: { attendees: guests } }),
            ...(call !== undefined && call?.access !== storedCall?.access && { call }),
        };
    };
    const changed = calendarChanged || guestInput.hasText || Object.keys(changesWith(attendees)).length > 0;

    const save = async () => {
        // A guest the Save just added is in `guests` before a render puts them in `typed`.
        const guests = guestInput.commitGuests() ?? typed.attendees;
        // An invitation's title is the organizer's, so its copy moves whatever the title holds.
        if ((!event.invitation && !title.trim()) || guests === false) return false;
        const changes = changesWith(withReplies(guests));
        if (!calendarChanged && Object.keys(changes).length === 0) return;
        const saved = await saveSteps.save(changes, calendarChanged ? selectedCal : undefined);
        if (saved === false) return false;
        onSaved({ occurrence: event, saved, startTime: changes.startTime ?? event.startTime });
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
                        call={
                            !event.invitation && (
                                <CallField
                                    call={call}
                                    onChange={(value) => edit({ call: value })}
                                    changesOwner={changesOwner}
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
