// Meet's root route. It draws no frame of its own: the start page has a sidebar and a call page has none, so each brings
// its own app shell. On a server without calls every page of Meet says so instead.

import { createRootRouteWithContext, Outlet } from '@tanstack/react-router';
import { usePublicConfig } from '@workspace/lib/public';
import type { RouterAppContext } from '@workspace/lib/types/auth';
import { AppShell, EmptyState } from '@workspace/ui/components/layout/app';
import { VideoOff } from 'lucide-react';

function MeetRoot() {
    const { data: publicConfig } = usePublicConfig();
    if (publicConfig?.callsEnabled !== false) return <Outlet />;
    return (
        <AppShell appName="meet" rootRoute={Route} sidebarMode="none">
            <EmptyState
                icon={<VideoOff className="h-8 w-8" />}
                message="Calls are turned off on this server"
                hint="Your administrator runs Eigen without video calls."
            />
        </AppShell>
    );
}

export const Route = createRootRouteWithContext<RouterAppContext>()({
    component: MeetRoot,
});
