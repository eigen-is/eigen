// The query keys of who people are and what the server is: its public config, a user's public profile by address or
// id, and who a reference is. publicKeys stays out of the domain barrel, since only lib's own hooks read the config.

import type { QueryClient } from '@tanstack/react-query';

export const publicKeys = {
    config: ['publicConfig'] as const,
};

// Every app reads the config, so a save that changes it, such as the organization's name, waits for the refetch.
export function invalidatePublicConfig(queryClient: QueryClient): Promise<void> {
    return queryClient.invalidateQueries({ queryKey: publicKeys.config });
}

export const publicUserKeys = {
    all: ['publicUser'] as const,
    details: () => [...publicUserKeys.all, 'detail'] as const,
    detail: (id: string) => [...publicUserKeys.details(), id] as const,
    // Beside detail, not in it: the same id holds a public profile there and the lookup's answer here.
    person: (ref: string) => [...publicUserKeys.all, 'person', ref] as const,
};
