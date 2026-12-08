import { describe, expect, jest, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import { SSEventType } from '@workspace/lib/types/sse';
import { calendarKeys } from '../../../core/calendar/hooks/keys';
import { handleCalendarSSEvent } from '../../../core/calendar/sse-handlers';
import { BURST_MAX_WAIT_MS } from '../../../core/debounce-per-owner';
import { invalidatedBy } from '../../invalidation';

const OWNER = 'owner-1';
const RECIPIENT = 'recipient-1';

describe('calendar:shared and calendar:unshared', () => {
    for (const type of [SSEventType.CALENDAR_SHARED, SSEventType.CALENDAR_UNSHARED]) {
        test(`${type} refreshes the shared list, the events and the access list of the owner the event names`, () => {
            const keys = invalidatedBy((queryClient) => {
                handleCalendarSSEvent({ type, ownerId: OWNER }, queryClient, RECIPIENT);
            });

            expect(keys).toContainEqual([...calendarKeys.sharedCalendars(RECIPIENT)]);
            expect(keys).toContainEqual([...calendarKeys.events(RECIPIENT)]);
            expect(keys).toContainEqual([...calendarKeys.accessAll(OWNER)]);
        });
    }
});

// A long import or a calendar client syncing never pauses, and each refetch reloads every shown range.
test('a steady stream of event changes refetches the events once per max wait', () => {
    const queryClient = new QueryClient();
    const wanted = JSON.stringify(calendarKeys.events(OWNER));
    let refetches = 0;
    const invalidate = queryClient.invalidateQueries.bind(queryClient);
    queryClient.invalidateQueries = (filters?: { queryKey?: readonly unknown[] }) => {
        if (JSON.stringify(filters?.queryKey) === wanted) refetches++;
        return invalidate(filters as never);
    };
    jest.useFakeTimers();
    try {
        for (let at = 0; at < 2 * BURST_MAX_WAIT_MS; at += 100) {
            handleCalendarSSEvent({ type: SSEventType.CALENDAR_EVENTS_CHANGED, ownerId: OWNER }, queryClient, OWNER);
            jest.advanceTimersByTime(100);
        }
    } finally {
        jest.useRealTimers();
    }

    expect(refetches).toBe(2);
});
