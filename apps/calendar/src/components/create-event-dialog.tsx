// The New event dialog, opened from the toolbar, a click on a day or a slot, or a drag over a range of the time grid.
// It starts at the times the view gives, or else at the next quarter hour, on the clicked day when there is one, for
// a new event's length, in the default calendar, with a call when the caller asks for one, and saves through
// useCreateEvent. It shows no form until the calendars have loaded, so the event always has a calendar to go to.

import { useAuth } from '@workspace/lib/auth';
import {
    defaultCalendar,
    toLocalDateString,
    useCalendarOptions,
    useCalendars,
    useCreateEvent,
    useSharedCalendars,
    viewerTimeZone,
} from '@workspace/lib/calendar';
import { NEW_EVENT_MINUTES } from '@workspace/lib/constants/calendar';
import type { Attendee, EventCallInput } from '@workspace/lib/types/calendar';
import { DEFAULT_MEETING_ACCESS } from '@workspace/lib/types/call';
import { FormDialog, FormDialogForm } from '@workspace/ui/components/form-dialog';
import { LoadingState } from '@workspace/ui/components/layout/app';
import { useState } from 'react';
import { AttendeeEditor, useGuestInput } from './attendee-editor';
import { calendarKey } from './calendar-utils';
import { CallField } from './call-field';
import type { EventFieldDetails, EventFieldTimes } from './event-form-fields';
import { buildEventTimes, EventFormFields, timesDiffer } from './event-form-fields';
import { roundToNext15Minutes, toTimeString } from './time-select';

// The form's start and end fields: an all-day event's end is its last day, as the end date field shows it.
export type NewEventTimes = { start: Date; end: Date; allDay: boolean };

type CreateEventDialogProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    defaultDate?: Date;
    initial?: NewEventTimes;
    // Starts with a call added.
    call?: boolean;
};

export function CreateEventDialog({ open, onOpenChange, defaultDate, initial, call }: CreateEventDialogProps) {
    return (
        <FormDialog open={open} onOpenChange={onOpenChange} title="New event">
            <CreateEventForm defaultDate={defaultDate} initial={initial} call={call} />
        </FormDialog>
    );
}

function CreateEventForm({
    defaultDate,
    initial,
    call: startsWithCall = false,
}: Omit<CreateEventDialogProps, 'open' | 'onOpenChange'>) {
    const { user } = useAuth();
    const ownerId = user?.id ?? '';
    const { data: calendars } = useCalendars(ownerId);
    const { data: sharedCalendars = [] } = useSharedCalendars(ownerId);
    const calendarOptions = useCalendarOptions(ownerId, calendars ?? [], sharedCalendars);

    const [seed] = useState((): EventFieldTimes => {
        const rounded = roundToNext15Minutes(new Date());
        const slotStart = defaultDate ? new Date(defaultDate) : rounded;
        slotStart.setHours(rounded.getHours(), rounded.getMinutes(), 0, 0);
        const { start, end, allDay } = initial ?? {
            start: slotStart,
            end: new Date(slotStart.getTime() + NEW_EVENT_MINUTES * 60_000),
            allDay: false,
        };
        return {
            allDay,
            rrule: null,
            startDate: toLocalDateString(start),
            startTime: toTimeString(start),
            endDate: toLocalDateString(end),
            endTime: toTimeString(end),
        };
    });
    const [details, setDetails] = useState<EventFieldDetails>({
        title: '',
        description: '',
        location: '',
        calendarKey: '',
    });
    const [times, setTimes] = useState(seed);
    const [attendees, setAttendees] = useState<Attendee[]>([]);
    const guestInput = useGuestInput({ attendees, onChange: setAttendees });
    const [seedCall] = useState((): EventCallInput => (startsWithCall ? { access: DEFAULT_MEETING_ACCESS } : null));
    const [call, setCall] = useState(seedCall);

    // Until the user picks one, the default calendar follows the list.
    const defaultCal = calendarOptions.find((c) => c.id === defaultCalendar(calendars ?? [])?.id);
    const defaultCalKey = defaultCal ? calendarKey(defaultCal) : '';
    const selectedCalKey = details.calendarKey || defaultCalKey;
    const selectedCal = calendarOptions.find((c) => calendarKey(c) === selectedCalKey);
    const createEvent = useCreateEvent(selectedCal?.ownerId ?? ownerId);

    if (!calendars) return <LoadingState />;

    const changed =
        [details.title, details.description, details.location].some((text) => text !== '') ||
        selectedCalKey !== defaultCalKey ||
        timesDiffer(times, seed) ||
        attendees.length > 0 ||
        call?.access !== seedCall?.access ||
        guestInput.hasText;

    return (
        <FormDialogForm
            changed={changed}
            submitLabel="Create"
            onSubmit={async () => {
                const guests = guestInput.commitGuests() ?? attendees;
                // A calendar picked here that a refetch dropped shows the picker's placeholder.
                if (!details.title.trim() || guests === false || !selectedCal) return false;
                const { start, end } = buildEventTimes(times);
                await createEvent.mutateAsync({
                    calendarId: selectedCal.id,
                    title: details.title.trim(),
                    startTime: start,
                    endTime: end,
                    allDay: times.allDay,
                    description: details.description.trim() || null,
                    location: details.location.trim() || null,
                    rrule: times.rrule,
                    timezone: times.allDay ? null : viewerTimeZone(),
                    data: guests.length > 0 ? { attendees: guests } : undefined,
                    call: call ?? undefined,
                });
            }}
        >
            <EventFormFields
                details={{ ...details, calendarKey: selectedCalKey }}
                onDetailsChange={(change) => setDetails({ ...details, ...change })}
                times={times}
                onTimesChange={(change) => setTimes({ ...times, ...change })}
                calendarOptions={calendarOptions}
                timezone={viewerTimeZone()}
                guests={<AttendeeEditor attendees={attendees} onChange={setAttendees} input={guestInput} />}
                call={<CallField call={call} onChange={setCall} />}
            />
        </FormDialogForm>
    );
}
