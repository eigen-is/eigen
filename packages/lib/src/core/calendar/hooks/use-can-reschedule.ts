// Whether a drag may move an event in the calendar views: only where its save goes through as the organizer's. A
// calendar the viewer sees as free/busy or can only read, and somebody else's invitation, stay put and only open on a
// click. Whether an event is an invitation is the server's answer on the event, judged for its own calendar's owner.

import type { CalendarEventOccurrence, CalendarItem, SharedCalendar } from '@workspace/lib/types/calendar';
import { useCallback, useMemo } from 'react';
import { writableShares } from '../calendar-utils';

export function useCanReschedule(
    calendars: readonly CalendarItem[],
    sharedCalendars: readonly SharedCalendar[],
): (event: CalendarEventOccurrence) => boolean {
    const writable = useMemo(() => writableShares(sharedCalendars), [sharedCalendars]);

    return useCallback(
        (event: CalendarEventOccurrence) =>
            !event.invitation &&
            (calendars.some((c) => c.id === event.calendarId) ||
                writable.some((sc) => sc.calendarId === event.calendarId)),
        [calendars, writable],
    );
}
