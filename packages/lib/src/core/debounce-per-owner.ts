// Collapses a burst of stream events into one refetch per owner, such as a sync that sends one event per item. The
// refetch runs delayMs after the burst's last event, and with a maxWaitMs also that long after the burst began, so an
// open view keeps up with a trickle that never pauses. The QueryClient travels as the argument, and the latest one is
// used, rather than one kept in a closure for the owner's lifetime.

import type { QueryClient } from '@tanstack/react-query';

// Every member's open tab refetches at once when it runs, and the tabs of one office share the per-IP rate limit, so a
// long burst refetches no more often than this.
export const BURST_MAX_WAIT_MS = 5000;

export function debouncePerOwner(
    invalidate: (queryClient: QueryClient, ownerId: string) => void,
    delayMs: number,
    maxWaitMs?: number,
): (queryClient: QueryClient, ownerId: string) => void {
    type Burst = {
        queryClient: QueryClient;
        quiet?: ReturnType<typeof setTimeout>;
        deadline?: ReturnType<typeof setTimeout>;
    };
    const pending = new Map<string, Burst>();
    const run = (ownerId: string) => {
        const burst = pending.get(ownerId);
        if (!burst) return;
        pending.delete(ownerId);
        clearTimeout(burst.quiet);
        clearTimeout(burst.deadline);
        invalidate(burst.queryClient, ownerId);
    };
    return (queryClient, ownerId) => {
        let burst = pending.get(ownerId);
        if (burst) {
            clearTimeout(burst.quiet);
            burst.queryClient = queryClient;
        } else {
            burst = { queryClient };
            pending.set(ownerId, burst);
            if (maxWaitMs !== undefined) burst.deadline = setTimeout(() => run(ownerId), maxWaitMs);
        }
        burst.quiet = setTimeout(() => run(ownerId), delayMs);
    };
}

// The rule for a stream that sends one event per item: refetch 250 ms after the burst, and every BURST_MAX_WAIT_MS
// while it lasts.
export function oncePerBurst(
    invalidate: (queryClient: QueryClient, ownerId: string) => void,
): (queryClient: QueryClient, ownerId: string) => void {
    return debouncePerOwner(invalidate, 250, BURST_MAX_WAIT_MS);
}
