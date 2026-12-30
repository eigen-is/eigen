// A query client for the tests of the settings hooks: it fails a change at once and holds `settings` as the ones already
// read of this person, or none yet.
import { QueryClient } from '@tanstack/react-query';
import { spaceKeys } from '../core/space/hooks/keys';
import type { UserSettings } from '../types/settings';

export function settingsClient(ownerId: string, settings?: UserSettings): QueryClient {
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    if (settings) queryClient.setQueryData(spaceKeys.settings(ownerId), settings);
    return queryClient;
}
