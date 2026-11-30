// The query keys of who people are and what the server is: its public config and who a reference is. publicKeys
// stays out of the domain barrel, since only lib's own hooks read the config.

import type { QueryClient } from '@tanstack/react-query';
import type { Reference } from '@workspace/lib/types/owner';

export const publicKeys = {
    config: ['publicConfig'] as const,
};

// Every app reads the config, so a save that changes it, such as the organization's name, waits for the refetch.
export function invalidatePublicConfig(queryClient: QueryClient): Promise<void> {
    return queryClient.invalidateQueries({ queryKey: publicKeys.config });
}

export const publicUserKeys = {
    all: ['publicUser'] as const,
    // A login keeps the cache, and a visitor's answer knows less, such as nothing of a former member.
    person: (ref: Reference | undefined, signedIn: boolean) =>
        [...publicUserKeys.all, 'person', ref, signedIn] as const,
};
