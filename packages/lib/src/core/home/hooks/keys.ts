// The Home query keys, such as an owner's storage size and the user's teams, and their invalidations. A write or a
// stream event that changes stored bytes, such as an upload or a mail sync, calls invalidateHomeSize, which reads the
// size once its burst settles.

import type { QueryClient } from '@tanstack/react-query';
import { BURST_MAX_WAIT_MS, debouncePerOwner } from '../../debounce-per-owner';

export const homeKeys = {
    all: ['home'] as const,
    owner: (ownerId: string) => [...homeKeys.all, ownerId] as const,
    size: (ownerId: string) => [...homeKeys.owner(ownerId), 'size'] as const,
    myTeams: (ownerId: string) => [...homeKeys.owner(ownerId), 'my-teams'] as const,
};

// A write settles asynchronously (an S3 sync, a maildir move), so the size is read well after it lands, and during a
// long upload every BURST_MAX_WAIT_MS.
export const invalidateHomeSize = debouncePerOwner(
    (queryClient, ownerId) => {
        queryClient.invalidateQueries({ queryKey: homeKeys.size(ownerId) });
    },
    5000,
    { maxWaitMs: BURST_MAX_WAIT_MS },
);

export function invalidateMyTeams(queryClient: QueryClient): void {
    queryClient.invalidateQueries({
        queryKey: homeKeys.all,
        predicate: (query) => query.queryKey.includes('my-teams'),
    });
}
