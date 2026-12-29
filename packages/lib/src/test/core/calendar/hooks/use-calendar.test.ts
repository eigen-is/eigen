// The range read hooks: which ranges they ask the server for, and the occurrence date they hand out from a real
// response through the real reviving treaty.
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import type { CalendarEventOccurrence, SharedCalendar } from '@workspace/lib/types/calendar';
import { installHappyDom } from '../../../happy-dom';
import { renderHook } from '../../../render-hook';
import { waitUntil } from '../../../wait-until';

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
const { calendarKeys, invalidateEventList } = await import('../../../../core/calendar/hooks/keys');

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
            Response.json([
                {
                    id: 's1',
                    etag: 'v1',
                    startTime: '2026-10-09T14:00:00.000Z',
                    endTime: '2026-10-09T15:00:00.000Z',
                    dates: [{ startTime: '2026-10-09T14:00:00.000Z', occurrenceDate: day }],
                },
            ]),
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

// A mailed event may hold thousands of guests and repeat every day, so a copy of the list per date fills the tab.
describe('the guests of a repeating event', () => {
    afterEach(() => {
        mock.restore();
    });

    const reads: [string, () => { data?: readonly CalendarEventOccurrence[] }][] = [
        ["the owner's own range", () => useEvents(OWNER, 1, 2)],
        ["a shared calendar's range", () => useAllSharedCalendarEvents([shared], 1, 2)],
    ];

    test.each(reads)('are one list for all its dates in %s, also after one of them answered', async (_name, use) => {
        const answer = (status: string) =>
            Response.json([
                {
                    id: 's1',
                    etag: status,
                    startTime: '2026-10-09T14:00:00.000Z',
                    endTime: '2026-10-09T15:00:00.000Z',
                    data: {
                        attendees: [
                            { email: 'a@x.example', status },
                            { email: 'b@x.example', status: 'pending' },
                        ],
                    },
                    dates: ['2026-10-09', '2026-10-10', '2026-10-11'].map((day) => ({
                        startTime: `${day}T14:00:00.000Z`,
                        occurrenceDate: day,
                    })),
                },
            ]);
        const fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(answer('pending'));
        const queryClient = new QueryClient();
        let shown: readonly CalendarEventOccurrence[] = [];
        const { unmount } = await renderHook(() => {
            shown = use().data ?? [];
        }, queryClient);
        const showsStatus = (status: string) =>
            waitUntil(() => shown[0]?.data?.attendees?.[0].status === status, `the ${status} guest`);
        await showsStatus('pending');
        fetchSpy.mockResolvedValue(answer('accepted'));
        await act(async () => invalidateEventList(queryClient, OWNER));
        await showsStatus('accepted');
        await unmount();

        expect(shown.map((o) => o.data?.attendees?.[0].status)).toEqual(['accepted', 'accepted', 'accepted']);
        expect(new Set(shown.map((o) => o.data?.attendees)).size).toBe(1);
    });
});

// A reader's range holds a public event whole, and a private one as its block of time alone.
describe('a shared range with a whole event and a block', () => {
    afterEach(() => {
        mock.restore();
    });

    test('shows the event as it is, and the block as a busy event nobody can open', async () => {
        const times = { startTime: '2026-10-09T14:00:00.000Z', endTime: '2026-10-09T15:00:00.000Z', allDay: true };
        const dates = [{ startTime: times.startTime, occurrenceDate: '2026-10-09' }];
        spyOn(globalThis, 'fetch').mockResolvedValue(
            Response.json([
                { ...times, id: 's1', etag: 'v1', title: 'Open', dates },
                { ...times, status: 'confirmed' },
            ]),
        );
        let shown: readonly CalendarEventOccurrence[] = [];
        const { unmount } = await renderHook(() => {
            shown = useAllSharedCalendarEvents([shared], 1, 2).data ?? [];
        }, new QueryClient());
        await waitUntil(() => shown.length > 0, 'the events of the range');
        await unmount();

        expect(shown.map(({ id, title }) => ({ id, title })).toSorted((a, b) => a.id.localeCompare(b.id))).toEqual([
            { id: '', title: 'Busy' },
            { id: 's1', title: 'Open' },
        ]);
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

describe('shared calendars of which one fails to load', () => {
    afterEach(() => {
        mock.restore();
    });

    test('the one that failed is named and the other keeps its events', async () => {
        spyOn(globalThis, 'fetch').mockImplementation(
            Object.assign(
                async (input: URL | RequestInfo) =>
                    String(input instanceof Request ? input.url : input).includes('/broken/')
                        ? Response.json({ message: 'Server busy' }, { status: 500 })
                        : Response.json([
                              {
                                  id: 's1',
                                  etag: 'v1',
                                  startTime: '2026-10-09T14:00:00.000Z',
                                  endTime: '2026-10-09T15:00:00.000Z',
                                  dates: [{ startTime: '2026-10-09T14:00:00.000Z', occurrenceDate: '2026-10-09' }],
                              },
                          ]),
                { preconnect: fetch.preconnect },
            ),
        );
        const broken = { ...shared, id: 'share2', calendarId: 'broken' };
        const seen: { events?: ReturnType<typeof useAllSharedCalendarEvents> } = {};
        const { unmount } = await renderHook(
            () => {
                seen.events = useAllSharedCalendarEvents([shared, broken], 1, 2);
            },
            new QueryClient({ defaultOptions: { queries: { retry: false } } }),
        );
        await waitUntil(() => seen.events?.isLoading === false, 'both calendars to settle');
        await unmount();
        expect(seen.events?.failed).toEqual([broken]);
        expect(seen.events?.data.map((event) => event.id)).toEqual(['s1']);
    });

    test('one the server refuses to show, such as a share that was taken back, is no failed load', async () => {
        const answer = (message: string, status: number) => Response.json({ message }, { status });
        spyOn(globalThis, 'fetch').mockImplementation(
            Object.assign(
                async (input: URL | RequestInfo) =>
                    String(input instanceof Request ? input.url : input).includes('/broken/')
                        ? answer('Server busy', 500)
                        : answer('No access to this calendar', 403),
                { preconnect: fetch.preconnect },
            ),
        );
        const broken = { ...shared, id: 'share2', calendarId: 'broken' };
        const seen: { events?: ReturnType<typeof useAllSharedCalendarEvents> } = {};
        const { unmount } = await renderHook(
            () => {
                seen.events = useAllSharedCalendarEvents([shared, broken], 1, 2);
            },
            new QueryClient({ defaultOptions: { queries: { retry: false } } }),
        );
        await waitUntil(() => seen.events?.isLoading === false, 'both calendars to settle');
        await unmount();
        expect(seen.events?.failed).toEqual([broken]);
    });

    test('one whose later fetch failed keeps its events and is not named', async () => {
        spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ message: 'Server busy' }, { status: 500 }));
        const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        const key = calendarKeys.calendarEvents(OWNER, shared.calendarId, 1, 2);
        const loaded: CalendarEventOccurrence[] = [];
        queryClient.setQueryData(key, loaded);
        const seen: { failed?: SharedCalendar[]; renders: number } = { renders: 0 };
        const { unmount } = await renderHook(() => {
            seen.failed = useAllSharedCalendarEvents([shared], 1, 2).failed;
            seen.renders += 1;
        }, queryClient);
        const before = seen.renders;
        await queryClient.refetchQueries({ queryKey: key });
        expect(queryClient.getQueryState(key)?.status).toBe('error');
        await waitUntil(() => seen.renders > before, 'the hook to hear of it');
        expect(seen.failed).toEqual([]);
        await unmount();
    });
});
