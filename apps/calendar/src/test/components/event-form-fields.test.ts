// An all-day event is stored as midnight UTC with an exclusive end, and a timed one as the viewer picked it.
import { describe, expect, test } from 'bun:test';
import { buildEventTimes } from '../../components/event-form-fields';

describe('buildEventTimes', () => {
    const allDay = { allDay: true, rrule: null, startTime: '09:00', endTime: '09:30' };

    test('a one-day all-day event runs from its midnight UTC to the next', () => {
        const { start, end } = buildEventTimes({ ...allDay, startDate: '2026-10-27', endDate: '2026-10-27' });
        expect(start.toISOString()).toBe('2026-10-27T00:00:00.000Z');
        expect(end.toISOString()).toBe('2026-10-28T00:00:00.000Z');
    });

    test('a multi-day all-day event ends the midnight after its last day, across a month end', () => {
        const { start, end } = buildEventTimes({ ...allDay, startDate: '2026-10-30', endDate: '2026-10-31' });
        expect(start.toISOString()).toBe('2026-10-30T00:00:00.000Z');
        expect(end.toISOString()).toBe('2026-11-01T00:00:00.000Z');
    });

    test('a timed event keeps its dates and times as the viewer picked them', () => {
        const { start, end } = buildEventTimes({
            allDay: false,
            rrule: null,
            startDate: '2026-10-27',
            startTime: '23:30',
            endDate: '2026-10-28',
            endTime: '00:15',
        });
        expect(start).toEqual(new Date(2026, 9, 27, 23, 30));
        expect(end).toEqual(new Date(2026, 9, 28, 0, 15));
    });
});
