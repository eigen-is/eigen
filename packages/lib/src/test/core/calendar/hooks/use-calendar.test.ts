// The range read hooks: which ranges they ask the server for, and the occurrence date they hand out from a real
// response through the real reviving treaty.
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import type { CalendarEventOccurrence, SharedCalendar } from '@workspace/lib/types/calendar';
import { installHappyDom } from '../../../happy-dom';
import { renderHook } from '../../../render-hook';

// react-dom needs a DOM to render the hook into.
installHappyDom();

const OWNER = '0wner00000000000000000000000000b';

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

describe('a range before 1970', () => {
    afterEach(() => {
        mock.restore();
    });

    // A week in March 1965, in Unix seconds: both ends are negative.
    const from = Date.UTC(1965, 2, 1) / 1000;
    const to = Date.UTC(1965, 2, 8) / 1000 - 1;

    async function fetchedUrls(use: () => unknown): Promise<string[]> {
        const fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(Response.json([]));
        const { unmount } = await renderHook(use, new QueryClient());
        await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
        await unmount();
        return fetchSpy.mock.calls.map(([input]) => String(input instanceof Request ? input.url : input));
    }

    test("asks the server for the owner's own events", async () => {
        const urls = await fetchedUrls(() => useEvents(OWNER, from, to));
        expect(urls.some((url) => url.includes(`event-range/${from}/${to}`))).toBe(true);
    });

    test("asks the server for a shared calendar's events", async () => {
        const urls = await fetchedUrls(() => useAllSharedCalendarEvents([shared], from, to));
        expect(urls.some((url) => url.includes(`event-range/${from}/${to}`))).toBe(true);
    });
});
