import { expect, jest, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import { BURST_MAX_WAIT_MS } from '../../../../core/debounce-per-owner';
import { homeKeys, invalidateHomeSize } from '../../../../core/home/hooks/keys';

const OWNER = 'owner-1';

// A long upload never pauses five seconds, and the quota must still fill as it goes rather than at the end.
test('a steady trickle of writes refreshes the home size once per max wait', () => {
    const queryClient = new QueryClient();
    const size = JSON.stringify(homeKeys.size(OWNER));
    let refreshes = 0;
    const invalidate = queryClient.invalidateQueries.bind(queryClient);
    queryClient.invalidateQueries = (filters) => {
        if (JSON.stringify(filters?.queryKey) === size) refreshes++;
        return invalidate(filters);
    };
    jest.useFakeTimers();
    try {
        for (let at = 0; at < 2 * BURST_MAX_WAIT_MS; at += 100) {
            invalidateHomeSize(queryClient, OWNER);
            jest.advanceTimersByTime(100);
        }
    } finally {
        jest.useRealTimers();
    }
    expect(refreshes).toBe(2);
});
