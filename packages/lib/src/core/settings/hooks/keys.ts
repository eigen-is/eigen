// The query keys of the server-wide settings the owner edits in the Admin app, such as the server settings, the
// default S3 storage and the sign-in providers, with the invalidations their hooks share. Server-wide data has no
// ownerId in its key.

import type { QueryClient } from '@tanstack/react-query';
import { invalidatePublicConfig } from '../../public/hooks/keys';

export const settingsKeys = {
    all: ['settings'] as const,
    server: () => [...settingsKeys.all, 'server'] as const,
    status: () => [...settingsKeys.all, 'status'] as const,
};

export const s3ConfigKeys = {
    all: [...settingsKeys.all, 's3config'] as const,
};

// A provider and its DNS step change together, so one prefix holds both.
export const ssoKeys = {
    all: [...settingsKeys.all, 'sso'] as const,
    providers: () => [...ssoKeys.all, 'providers'] as const,
    dnsStep: (providerId: string) => [...ssoKeys.all, 'dns-step', providerId] as const,
};

// The public config carries some of the settings, such as whether the waitlist is on.
export function invalidateServerSettings(queryClient: QueryClient): void {
    queryClient.invalidateQueries({ queryKey: settingsKeys.server() });
    invalidatePublicConfig(queryClient);
}

export function invalidateServerS3Config(queryClient: QueryClient): void {
    queryClient.invalidateQueries({ queryKey: s3ConfigKeys.all });
}

// The promise settles once the shown list has been read again.
export function invalidateSsoProviders(queryClient: QueryClient): Promise<void> {
    return queryClient.invalidateQueries({ queryKey: ssoKeys.all });
}

// Only the list: a provider that is gone has no step to ask for, though its detail is still on screen.
export function invalidateSsoProviderList(queryClient: QueryClient): void {
    queryClient.invalidateQueries({ queryKey: ssoKeys.providers() });
}
