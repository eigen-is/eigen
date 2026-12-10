// Collapses a burst of stream events into one refetch per owner, such as a sync that sends one event per item. The
// refetch runs delayMs after the burst's last event, and with a maxWaitMs also that long after the burst began, so an
// open view keeps up with a trickle that never pauses. A caller may pass what each event names, such as its folder,
// and the refetch gets all of them, so it can refresh just those. The latest QueryClient is used, rather than one
// kept in a closure for the owner's lifetime.

import type { QueryClient } from '@tanstack/react-query';

// Every member's open tab refetches at once when it runs, and the tabs of one office share the per-IP rate limit, so a
// long burst refetches no more often than this.
export const BURST_MAX_WAIT_MS = 5000;

export function debouncePerOwner<T = never>(
    invalidate: (queryClient: QueryClient, ownerId: string, named: readonly T[]) => void,
    delayMs: number,
    maxWaitMs?: number,
): (queryClient: QueryClient, ownerId: string, named?: T) => void {
    type Burst = {
        queryClient: QueryClient;
        named: T[];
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
        invalidate(burst.queryClient, ownerId, burst.named);
    };
    return (queryClient, ownerId, named) => {
        const burst = pending.get(ownerId) ?? { queryClient, named: [] };
        clearTimeout(burst.quiet);
        burst.queryClient = queryClient;
        if (named !== undefined) burst.named.push(named);
        if (!pending.has(ownerId)) {
            pending.set(ownerId, burst);
            if (maxWaitMs !== undefined) burst.deadline = setTimeout(() => run(ownerId), maxWaitMs);
        }
        burst.quiet = setTimeout(() => run(ownerId), delayMs);
    };
}

// The rule for a stream that sends one event per item: refetch 250 ms after the burst, and every BURST_MAX_WAIT_MS
// while it lasts.
export function oncePerBurst<T = never>(
    invalidate: (queryClient: QueryClient, ownerId: string, named: readonly T[]) => void,
): (queryClient: QueryClient, ownerId: string, named?: T) => void {
    return debouncePerOwner(invalidate, 250, BURST_MAX_WAIT_MS);
}
