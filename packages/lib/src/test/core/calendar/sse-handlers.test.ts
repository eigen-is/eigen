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
    // The events of an unshared calendar leave with its row in the shared list, and a refetch of them would be refused.
    for (const [type, refetchesEvents] of [
        [SSEventType.CALENDAR_SHARED, true],
        [SSEventType.CALENDAR_UNSHARED, false],
    ] as const) {
        test(`${type} refreshes the reader's shared list and the owner's access list, and the owner's events: ${refetchesEvents}`, () => {
            const keys = invalidatedBy((queryClient) => {
                handleCalendarSSEvent({ type, ownerId: OWNER }, queryClient, RECIPIENT);
            });

            expect(keys).toContainEqual([...calendarKeys.sharedCalendars(RECIPIENT)]);
            expect(keys).toContainEqual([...calendarKeys.accessAll(OWNER)]);
            const events = keys.filter((key) => key.includes('events'));
            expect(events).toEqual(refetchesEvents ? [[...calendarKeys.events(OWNER)]] : []);
        });
    }
});

// A member lists a team's calendars under their own shared list, and reading that list asks every team they are in, so
// a change to their own calendars leaves it alone.
describe('a change to the list of calendars', () => {
    for (const type of [
        SSEventType.CALENDAR_CREATED,
        SSEventType.CALENDAR_UPDATED,
        SSEventType.CALENDAR_DELETED,
    ] as const) {
        test(`${type} refreshes the reader's shared list for another owner's calendars only`, () => {
            const sharedList = [...calendarKeys.sharedCalendars(RECIPIENT)];
            const keysFor = (ownerId: string) =>
                invalidatedBy((queryClient) => handleCalendarSSEvent({ type, ownerId }, queryClient, RECIPIENT));

            expect(keysFor(OWNER)).toContainEqual(sharedList);
            expect(keysFor(RECIPIENT)).not.toContainEqual(sharedList);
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
