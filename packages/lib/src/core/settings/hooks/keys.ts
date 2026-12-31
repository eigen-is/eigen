// The query keys of the server-wide settings the owner edits in the Admin app, such as the server settings and the
// sign-in providers, and of a day of the security log, with the invalidations their hooks share. Server-wide data has
// no ownerId in its key.

import type { QueryClient } from '@tanstack/react-query';
import type { SecurityLogKind } from '@workspace/lib/types/security-log';
import { invalidateAdminUsersUsage } from '../../admin/hooks/keys';
import { invalidatePublicConfig } from '../../public/hooks/keys';

export const settingsKeys = {
    all: ['settings'] as const,
    server: () => [...settingsKeys.all, 'server'] as const,
    status: () => [...settingsKeys.all, 'status'] as const,
    securityLog: (day: string, kind: SecurityLogKind | undefined) =>
        [...settingsKeys.all, 'security-log', day, kind ?? 'all'] as const,
};

// A provider and its DNS step change together, so one prefix holds both.
export const ssoKeys = {
    all: [...settingsKeys.all, 'sso'] as const,
    providers: () => [...ssoKeys.all, 'providers'] as const,
    dnsStep: (providerId: string) => [...ssoKeys.all, 'dns-step', providerId] as const,
};

// The public config carries some of the settings, such as whether the waitlist is on. The promise settles once both
// have been read again, but never waits for the users page, whose limits follow the quotas: that sizes every home.
export async function invalidateServerSettings(queryClient: QueryClient): Promise<void> {
    invalidateAdminUsersUsage(queryClient);
    await Promise.all([
        queryClient.invalidateQueries({ queryKey: settingsKeys.server() }),
        invalidatePublicConfig(queryClient),
    ]);
}

// The promise settles once the shown list has been read again.
export function invalidateSsoProviders(queryClient: QueryClient): Promise<void> {
    return queryClient.invalidateQueries({ queryKey: ssoKeys.all });
}

// Only the list: a provider that is gone has no step to ask for, though its detail is still on screen.
export function invalidateSsoProviderList(queryClient: QueryClient): void {
    queryClient.invalidateQueries({ queryKey: ssoKeys.providers() });
}
