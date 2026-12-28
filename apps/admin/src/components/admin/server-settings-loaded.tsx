// What every settings page of the Admin app shows until the server settings have loaded, such as Onboarding and Guest
// access: a loader, or an error when the load failed. The page's form mounts with the settings, so its draft starts from
// them.

import { useServerSettings } from '@workspace/lib/settings';
import type { ServerSettingsView } from '@workspace/lib/types/settings';
import { LoadErrorState, LoadingState } from '@workspace/ui/components/layout/app';
import type { ReactNode } from 'react';

type ServerSettingsLoadedProps = {
    children: (settings: ServerSettingsView) => ReactNode;
};

export function ServerSettingsLoaded({ children }: ServerSettingsLoadedProps) {
    const { data, error } = useServerSettings();
    if (data) return children(data);
    return error ? <LoadErrorState what="the server settings" error={error} /> : <LoadingState />;
}
