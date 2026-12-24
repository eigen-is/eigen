// What of a calendar's events someone sees, by the permission they hold on it. Who may write sees everything. Who may
// read sees a private event as a block of time, and a Free/busy share sees every event so. An event marked free takes
// up no time, so it is no block. The calendar routes answer a range and a single event through here, and an export
// leaves out the files the caller may not see whole.

import { occurrencesOf } from '@workspace/lib/calendar/calendar-utils';
import type { CalendarEvent, CalendarShare, EventInRange, FreeBusyBlock } from '@workspace/lib/types/calendar';

type Permission = CalendarShare['permission'];

export function seesWhole(permission: Permission, event: Pick<CalendarEvent, 'visibility'>): boolean {
    return permission === 'write' || (permission === 'read' && event.visibility === 'public');
}

export function visibleEvents(
    permission: Permission,
    events: readonly EventInRange[],
): (EventInRange | FreeBusyBlock)[] {
    const whole = events.filter((event) => seesWhole(permission, event));
    const busy = events.filter((event) => !seesWhole(permission, event) && event.availability === 'busy');
    const blocks = occurrencesOf(busy).flatMap(({ startTime, endTime, allDay, status }): FreeBusyBlock[] =>
        // A cancelled event's existence must not leak into a block.
        status === 'cancelled' ? [] : [{ startTime, endTime, allDay, status }],
    );
    return [...whole, ...blocks];
}
