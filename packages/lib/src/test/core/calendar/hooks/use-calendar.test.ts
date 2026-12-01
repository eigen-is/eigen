// The occurrence date the read hooks hand out, from a real response through the real reviving treaty.
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import type { CalendarEventOccurrence, SharedCalendar } from '@workspace/lib/types/calendar';
import { installHappyDom } from '../../../happy-dom';
import { renderHook } from '../../../render-hook';

// react-dom needs a DOM to render the hook into.
installHappyDom();

const OWNER = '0wner00000000000000000000000000b';

const { act } = await import('react');
const { useAllSharedCalendarEvents, useEvents } = await import('../../../../core/calendar/hooks/use-calendar');

// A zone behind UTC, where a day made into a Date and read with local getters would come out one early.
describe('the occurrence date a read hook hands out', () => {
    const originalTz = process.env.TZ;
    beforeEach(() => {
        process.env.TZ = 'America/Los_Angeles';
    });
    afterEach(() => {
        process.env.TZ = originalTz ?? 'UTC';
        mock.restore();
    });

    const shared: SharedCalendar = {
        id: 'share1',
        ownerUserId: OWNER,
        calendarId: 'team',
        calendarName: 'Team',
        calendarColor: '#000000',
        permission: 'read',
        color: null,
        visible: true,
        createdAt: new Date(0),
        updatedAt: new Date(0),
    };

    async function firstOccurrence(
        day: string,
        use: () => { data?: readonly CalendarEventOccurrence[] },
    ): Promise<CalendarEventOccurrence | undefined> {
        spyOn(globalThis, 'fetch').mockResolvedValue(
            Response.json([{ id: 's1', etag: 'v1', startTime: '2026-10-09T14:00:00.000Z', occurrenceDate: day }]),
        );
        let first: CalendarEventOccurrence | undefined;
        const { unmount } = await renderHook(() => {
            first = use().data?.[0];
        }, new QueryClient());
        await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
        await unmount();
        return first;
    }

    for (const day of ['2026-10-09', '2100-01-01', '0500-03-07']) {
        test(`the owner's own range keeps ${day} as written`, async () => {
            const event = await firstOccurrence(day, () => useEvents(OWNER, 1, 2));
            expect(event?.occurrenceDate).toBe(day);
        });

        test(`a shared calendar's range keeps ${day} as written`, async () => {
            const event = await firstOccurrence(day, () => useAllSharedCalendarEvents([shared], 1, 2));
            expect(event?.occurrenceDate).toBe(day);
        });
    }

    test('the rest of the occurrence stays revived', async () => {
        const event = await firstOccurrence('2026-10-09', () => useEvents(OWNER, 1, 2));
        expect(event?.startTime).toEqual(new Date('2026-10-09T14:00:00.000Z'));
    });
});
