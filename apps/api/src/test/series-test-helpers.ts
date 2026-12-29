// The event of a series, for the calendar tests that call the pure functions with no calendar behind them. It stands apart
// from calendar-test-helpers.ts, whose imports bring in the server.

import type { CalendarEvent } from '@workspace/lib/types/calendar';

export const seriesMaster = (
    schedule: Pick<CalendarEvent, 'startTime' | 'endTime' | 'allDay' | 'rrule' | 'timezone'>,
): CalendarEvent => ({
    id: 'series',
    calendarId: 'calendar',
    uid: 'series@eigen',
    etag: '',
    uri: 'series.ics',
    title: 'Series',
    description: null,
    location: null,
    ...schedule,
    status: 'confirmed',
    visibility: 'public',
    availability: 'busy',
    sequence: 0,
    invitation: false,
    parentEventId: null,
    recurrenceDate: null,
    data: null,
    createByUserId: null,
    createdAt: schedule.startTime,
    updatedAt: schedule.startTime,
});
