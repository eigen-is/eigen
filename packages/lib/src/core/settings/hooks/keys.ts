// The query keys of the server-wide settings the owner edits in the Admin app, such as the server settings, the
// default S3 storage and the sign-in providers, with the invalidations their hooks share. Server-wide data has no
// ownerId in its key.

import type { QueryClient } from '@tanstack/react-query';

export const settingsKeys = {
    all: ['settings'] as const,
    server: () => [...settingsKeys.all, 'server'] as const,
    status: () => [...settingsKeys.all, 'status'] as const,
};

export const s3ConfigKeys = {
    all: [...settingsKeys.all, 's3config'] as const,
};

// A check or a remove changes a provider and its DNS step together, so one key holds both.
export const ssoKeys = {
    all: [...settingsKeys.all, 'sso'] as const,
    providers: () => [...ssoKeys.all, 'providers'] as const,
    dnsStep: (providerId: string) => [...ssoKeys.all, 'dns-step', providerId] as const,
};

export function invalidateServerSettings(queryClient: QueryClient): void {
    queryClient.invalidateQueries({ queryKey: settingsKeys.server() });
}

export function invalidateServerS3Config(queryClient: QueryClient): void {
    queryClient.invalidateQueries({ queryKey: s3ConfigKeys.all });
}

export function invalidateSsoProviders(queryClient: QueryClient): void {
    queryClient.invalidateQueries({ queryKey: ssoKeys.all });
}
