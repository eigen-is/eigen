// The query keys of calls: the ones going on that a user may see, and an owner's Meetings.

import type { QueryClient } from '@tanstack/react-query';

export const callKeys = {
    all: ['calls'] as const,
    liveAll: ['calls', 'live'] as const,
    live: (ownerId: string) => [...callKeys.liveAll, ownerId] as const,
    meetings: (ownerId: string) => [...callKeys.all, 'meetings', ownerId] as const,
};

export function invalidateLiveCalls(queryClient: QueryClient): void {
    queryClient.invalidateQueries({ queryKey: callKeys.liveAll });
}

export function invalidateMeetings(queryClient: QueryClient, ownerId: string): void {
    queryClient.invalidateQueries({ queryKey: callKeys.meetings(ownerId) });
}
