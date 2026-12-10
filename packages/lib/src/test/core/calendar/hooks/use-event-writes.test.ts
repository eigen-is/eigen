// The event writes send the etag their dialog loaded, in the place the route reads it. One that meets a 412 says the
// event changed elsewhere and reloads the events, instead of the generic error toast. That toast counts as shown, so a
// dialog that awaits the write drops the rejection instead of logging it. Any other failure keeps the generic toast.
// A write to an event that is no series shows in the cached ranges before it is answered, writes the answer's etag
// back for the next write, and refetches once with its own echo; a series write still refetches before it settles.
import { afterAll, afterEach, beforeEach, describe, expect, jest, mock, test } from 'bun:test';
import type { QueryClient } from '@tanstack/react-query';
import { QueryObserver } from '@tanstack/react-query';
import type { CalendarEventOccurrence } from '@workspace/lib/types/calendar';
import { SSEventType } from '@workspace/lib/types/sse';
import { renderHook } from '../../../render-hook';
import { hasKey, installTransferHarness, OWNER, toasts, trackingClient } from '../../../transfer-harness';

installTransferHarness();

let answer: { data: unknown; error: unknown; status: number };
// A write waits for this before it answers, so a test can look at the cache while the write is on its way.
let held: Promise<void> = Promise.resolve();
const sent: { write: string; args: unknown[] }[] = [];
const write =
    (name: string) =>
    async (...args: unknown[]) => {
        sent.push({ write: name, args });
        await held;
        return answer;
    };

const realApiModule = await import('../../../../core/api');
mock.module('../../../../core/api', () => ({
    ...realApiModule,
    calendarApi: () => ({
        calendars: () => ({
            events: Object.assign(
                () => ({
                    put: write('put'),
                    delete: write('delete'),
                    move: { put: write('move') },
                    rsvp: { put: write('rsvp') },
                }),
                {
                    post: write('post'),
                },
            ),
        }),
    }),
}));

afterAll(() => {
    mock.module('../../../../core/api', () => realApiModule);
});

const { act } = await import('react');
const { wasToasted } = await import('../../../../core/api-error');
const { useCreateEvent, useDeleteEvent, useMoveEvent, useRsvp, useUpdateEvent } = await import(
    '../../../../core/calendar/hooks/use-calendar'
);
const { calendarKeys } = await import('../../../../core/calendar/hooks/keys');
const { handleCalendarSSEvent } = await import('../../../../core/calendar/sse-handlers');

const stale = { data: null, error: { status: 412, value: 'Event was changed elsewhere' }, status: 412 };
const STALE_TOAST = 'error: This event changed elsewhere. Check it and try again.';
const event = { calendarId: 'work', id: 'e1', etag: 'v1' };
const override = {
    calendarId: 'work',
    title: 'One occurrence',
    startTime: new Date(0),
    endTime: new Date(0),
    allDay: false,
    parentEventId: 's1',
    recurrenceDate: '2026-10-09',
    etag: 'v1',
};

const move = { ...event, targetCalendarId: 'personal' };

async function run<Input>(useWrite: () => { mutateAsync: (input: Input) => Promise<unknown> }, input: Input) {
    const { queryClient, invalidated } = trackingClient();
    const { latest, unmount } = await renderHook(useWrite, queryClient);
    let failure: unknown = null;
    await act(async () => {
        await latest.mutateAsync(input).catch((error: unknown) => (failure = error));
    });
    await unmount();
    return { failure, invalidated };
}
const runUpdate = () => run(() => useUpdateEvent(OWNER), event);
const runDelete = () => run(() => useDeleteEvent(OWNER), event);
const runMove = () => run(() => useMoveEvent(OWNER), move);
const runOverride = () => run(() => useCreateEvent(OWNER), override);

beforeEach(() => {
    jest.useFakeTimers();
    toasts.length = 0;
    sent.length = 0;
    held = Promise.resolve();
    answer = { data: { etag: 'v2' }, error: null, status: 200 };
});

afterEach(() => {
    jest.useRealTimers();
});

// Runs the timers due within `ms` and lets the fetches they start answer.
async function advance(ms: number): Promise<void> {
    await act(async () => {
        jest.advanceTimersByTime(ms);
        for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
    });
}

describe('what an event write sends', () => {
    test('an update carries the etag in its body', async () => {
        await runUpdate();
        expect(sent).toEqual([{ write: 'put', args: [{ etag: 'v1' }] }]);
    });

    test('a delete carries the etag as a query parameter', async () => {
        await runDelete();
        expect(sent).toEqual([{ write: 'delete', args: [{}, { query: { etag: 'v1' } }] }]);
    });

    test('a move carries the etag in its body', async () => {
        await runMove();
        expect(sent).toEqual([{ write: 'move', args: [{ targetCalendarId: 'personal', etag: 'v1' }] }]);
    });

    test("an override's creation carries the etag in its body", async () => {
        await runOverride();
        expect(sent).toMatchObject([{ write: 'post', args: [{ parentEventId: 's1', etag: 'v1' }] }]);
    });
});

describe('an event write that meets a 412', () => {
    const staleWrites = { update: runUpdate, delete: runDelete, move: runMove, 'override create': runOverride };
    for (const [name, runWrite] of Object.entries(staleWrites)) {
        test(`a stale ${name} says the event changed elsewhere, reloads the events, and counts as toasted`, async () => {
            answer = stale;
            const { failure, invalidated } = await runWrite();
            expect(toasts).toEqual([STALE_TOAST]);
            expect(hasKey(invalidated, calendarKeys.events(OWNER))).toBe(true);
            expect(wasToasted(failure)).toBe(true);
        });
    }

    test('any other failure keeps the generic toast', async () => {
        answer = {
            data: null,
            error: { status: 409, value: 'The target calendar already holds this event' },
            status: 409,
        };
        await runMove();
        expect(toasts).toEqual(['error: The target calendar already holds this event']);
    });
});

// Past the 250 ms burst, so a debounced refetch has run.
const afterTheBurst = () => advance(300);

const MONDAY = new Date('2026-12-07T09:00:00Z');
const TUESDAY = new Date('2026-12-08T09:00:00Z');
const HOUR = 60 * 60 * 1000;
const RANGE = { from: new Date('2026-12-01').getTime(), to: new Date('2027-01-01').getTime() };

function occurrence(change: Partial<CalendarEventOccurrence> = {}): CalendarEventOccurrence {
    const startTime = change.startTime ?? MONDAY;
    return {
        id: 'e1',
        calendarId: 'work',
        uid: 'u1',
        uri: 'u1.ics',
        title: 'Standup',
        description: null,
        location: null,
        startTime,
        endTime: new Date(startTime.getTime() + HOUR),
        allDay: false,
        rrule: null,
        timezone: null,
        parentEventId: null,
        recurrenceDate: null,
        status: 'confirmed',
        sequence: 0,
        etag: 'v1',
        data: null,
        createByUserId: null,
        invitation: false,
        createdAt: new Date(0),
        updatedAt: new Date(0),
        occurrenceDate: startTime.toISOString().slice(0, 10),
        ...change,
    };
}

// A month on screen whose every fetch answers what the server holds now, counting the fetches after the first.
async function monthOnScreen(queryClient: QueryClient, server: { events: CalendarEventOccurrence[] }) {
    let fetches = 0;
    const observer = new QueryObserver(queryClient, {
        queryKey: calendarKeys.eventRange(OWNER, RANGE.from, RANGE.to),
        queryFn: async () => {
            fetches++;
            return server.events;
        },
        staleTime: Number.POSITIVE_INFINITY,
        retry: false,
    });
    const unsubscribe = observer.subscribe(() => {});
    await advance(0);
    return {
        refetches: () => fetches - 1,
        shown: () =>
            queryClient.getQueryData<CalendarEventOccurrence[]>(calendarKeys.eventRange(OWNER, RANGE.from, RANGE.to)) ??
            [],
        unsubscribe,
    };
}

async function writeHooks(queryClient: QueryClient) {
    return renderHook(
        () => ({
            update: useUpdateEvent(OWNER),
            move: useMoveEvent(OWNER),
            remove: useDeleteEvent(OWNER),
            rsvp: useRsvp(OWNER),
        }),
        queryClient,
    );
}

const tuesday = {
    calendarId: 'work',
    id: 'e1',
    etag: 'v1',
    startTime: TUESDAY,
    endTime: new Date(TUESDAY.getTime() + HOUR),
};

describe('a write to an event that is no series', () => {
    test('a drag to another day shows in the cached range before the write is answered', async () => {
        const { queryClient } = trackingClient();
        const server = { events: [occurrence()] };
        const month = await monthOnScreen(queryClient, server);
        const { latest, unmount } = await writeHooks(queryClient);
        let answerNow = () => {};
        held = new Promise((resolve) => (answerNow = resolve));
        answer = { data: occurrence({ startTime: TUESDAY, etag: 'v2' }), error: null, status: 200 };

        let saved: Promise<unknown> = Promise.resolve();
        await act(async () => {
            saved = latest.update.mutateAsync(tuesday);
        });
        await advance(0);
        expect(month.shown()[0]?.startTime).toEqual(TUESDAY);
        expect(month.shown()[0]?.etag).toBe('v1');

        answerNow();
        await act(async () => {
            await saved;
        });
        await afterTheBurst();
        month.unsubscribe();
        await unmount();
    });

    test("the answer's etag is cached once the write settles, before any refetch, and the next write sends it", async () => {
        const { queryClient } = trackingClient();
        const server = { events: [occurrence()] };
        const month = await monthOnScreen(queryClient, server);
        const { latest, unmount } = await writeHooks(queryClient);
        answer = { data: occurrence({ startTime: TUESDAY, etag: 'v2' }), error: null, status: 200 };

        await act(async () => {
            await latest.update.mutateAsync(tuesday);
        });
        expect(month.refetches()).toBe(0);
        expect(month.shown()).toMatchObject([{ startTime: TUESDAY, etag: 'v2', occurrenceDate: '2026-12-08' }]);
        const etag = month.shown()[0]?.etag ?? '';
        await act(async () => {
            await latest.update.mutateAsync({ ...tuesday, etag, title: 'Retro' });
        });
        expect(sent[1]).toMatchObject({ write: 'put', args: [{ etag: 'v2', title: 'Retro' }] });

        await afterTheBurst();
        month.unsubscribe();
        await unmount();
    });

    test('a move to another calendar writes the answer back the same way', async () => {
        const { queryClient } = trackingClient();
        const month = await monthOnScreen(queryClient, { events: [occurrence()] });
        const { latest, unmount } = await writeHooks(queryClient);
        answer = { data: occurrence({ calendarId: 'personal', etag: 'v2' }), error: null, status: 200 };

        await act(async () => {
            await latest.move.mutateAsync(move);
        });
        expect(month.refetches()).toBe(0);
        expect(month.shown()).toMatchObject([{ calendarId: 'personal', etag: 'v2' }]);

        await afterTheBurst();
        month.unsubscribe();
        await unmount();
    });

    test('a write and the echo the stream sends for it refetch the range once', async () => {
        const { queryClient } = trackingClient();
        const server = { events: [occurrence()] };
        const month = await monthOnScreen(queryClient, server);
        const { latest, unmount } = await writeHooks(queryClient);
        answer = { data: occurrence({ startTime: TUESDAY, etag: 'v2' }), error: null, status: 200 };
        server.events = [occurrence({ startTime: TUESDAY, etag: 'v2' })];

        await act(async () => {
            await latest.update.mutateAsync(tuesday);
        });
        handleCalendarSSEvent({ type: SSEventType.CALENDAR_EVENT_UPDATED, ownerId: OWNER }, queryClient, OWNER);
        await afterTheBurst();
        expect(month.refetches()).toBe(1);

        month.unsubscribe();
        await unmount();
    });

    test('a stream event during the write waits for it, and the range then refetches once', async () => {
        const { queryClient } = trackingClient();
        const month = await monthOnScreen(queryClient, { events: [occurrence({ startTime: TUESDAY, etag: 'v2' })] });
        const { latest, unmount } = await writeHooks(queryClient);
        let answerNow = () => {};
        held = new Promise((resolve) => (answerNow = resolve));
        answer = { data: occurrence({ startTime: TUESDAY, etag: 'v2' }), error: null, status: 200 };

        let saved: Promise<unknown> = Promise.resolve();
        await act(async () => {
            saved = latest.update.mutateAsync(tuesday);
        });
        handleCalendarSSEvent({ type: SSEventType.CALENDAR_EVENTS_CHANGED, ownerId: OWNER }, queryClient, OWNER);
        await afterTheBurst();
        expect(month.refetches()).toBe(0);

        answerNow();
        await act(async () => {
            await saved;
        });
        await afterTheBurst();
        expect(month.refetches()).toBe(1);

        month.unsubscribe();
        await unmount();
    });

    test("a failed write toasts and refetches, and the event goes back to the server's place", async () => {
        const { queryClient } = trackingClient();
        const month = await monthOnScreen(queryClient, { events: [occurrence()] });
        const { latest, unmount } = await writeHooks(queryClient);
        answer = { data: null, error: { status: 500, value: 'Disk full' }, status: 500 };

        await act(async () => {
            await latest.update.mutateAsync(tuesday).catch(() => undefined);
        });
        expect(toasts).toEqual(['error: Disk full']);
        await afterTheBurst();
        expect(month.refetches()).toBe(1);
        expect(month.shown()).toMatchObject([{ startTime: MONDAY, etag: 'v1' }]);

        month.unsubscribe();
        await unmount();
    });

    test('a delete takes the event out of the cached range before it is answered', async () => {
        const { queryClient } = trackingClient();
        const month = await monthOnScreen(queryClient, { events: [occurrence(), occurrence({ id: 'e2' })] });
        const { latest, unmount } = await writeHooks(queryClient);
        let answerNow = () => {};
        held = new Promise((resolve) => (answerNow = resolve));
        answer = { data: undefined, error: null, status: 200 };

        let deleted: Promise<unknown> = Promise.resolve();
        await act(async () => {
            deleted = latest.remove.mutateAsync(event);
        });
        await advance(0);
        expect(month.shown()[0]?.id).toBe('e2');

        answerNow();
        await act(async () => {
            await deleted;
        });
        await afterTheBurst();
        month.unsubscribe();
        await unmount();
    });
});

describe('a write to a series and an answer to an invitation', () => {
    test('an update of a series refetches the range before it settles', async () => {
        const { queryClient } = trackingClient();
        const series = occurrence({ rrule: 'FREQ=WEEKLY' });
        const month = await monthOnScreen(queryClient, { events: [series] });
        const { latest, unmount } = await writeHooks(queryClient);
        answer = { data: { ...series, etag: 'v2' }, error: null, status: 200 };

        await act(async () => {
            await latest.update.mutateAsync({ ...tuesday, rrule: 'FREQ=WEEKLY' });
        });
        expect(month.refetches()).toBe(1);

        await afterTheBurst();
        month.unsubscribe();
        await unmount();
    });

    test('an RSVP refetches the range before it settles', async () => {
        const { queryClient } = trackingClient();
        const month = await monthOnScreen(queryClient, { events: [occurrence()] });
        const { latest, unmount } = await writeHooks(queryClient);
        answer = { data: { success: true }, error: null, status: 200 };

        await act(async () => {
            await latest.rsvp.mutateAsync({ calendarId: 'work', eventId: 'e1', status: 'accepted' });
        });
        expect(month.refetches()).toBe(1);

        month.unsubscribe();
        await unmount();
    });
});
