// The Admin app's root route. It runs the setup wizard until the server is configured, then draws the
// app shell with the admin sidebar around the page the URL names.

import { createRootRouteWithContext, Outlet } from '@tanstack/react-router';
import { useIsOrgOwner, useSetupStatus } from '@workspace/lib/admin';
import { useAuth } from '@workspace/lib/auth';
import { SETUP_LINK_PARAM } from '@workspace/lib/constants/setup';
import { usePublicConfig } from '@workspace/lib/public';
import type { RouterAppContext } from '@workspace/lib/types/auth';
import { AppShell, LoadStatus } from '@workspace/ui/components/layout/app';
import { AdminSidebar } from '../components/admin/admin-sidebar';
import { SetupWizard } from '../components/admin/setup-wizard';

// The token of the link ./eigen setup printed, in the fragment so it never reaches a server or proxy log. It is read
// before the router starts, whose redirects would drop it, and taken off the URL to stay out of the history.
const setupToken = new URLSearchParams(window.location.hash.slice(1)).get(SETUP_LINK_PARAM) ?? undefined;
if (setupToken) {
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
}

function AdminRoot() {
    const { data: setupStatus, error, refetch } = useSetupStatus();

    // Missing data never means the server is configured, so only a resolved status decides.
    if (!setupStatus) return <LoadStatus what="the setup status" error={error} onRetry={refetch} />;
    if (setupStatus.setupRequired) return <SetupWizard status={setupStatus} setupToken={setupToken} />;

    return <AdminApp />;
}

function AdminApp() {
    const { user } = useAuth();

    if (!user) {
        return (
            <AppShell appName="admin" rootRoute={Route}>
                <Outlet />
            </AppShell>
        );
    }

    return <AuthenticatedAdmin />;
}

function AuthenticatedAdmin() {
    const { data: config } = usePublicConfig();
    const isOwner = useIsOrgOwner();

    return (
        <AppShell
            appName="admin"
            rootRoute={Route}
            sidebarMode="collapsible"
            sidebar={({ condensed }) => (
                <AdminSidebar condensed={condensed} isOwner={isOwner} waitlistEnabled={config?.waitlistEnabled} />
            )}
        >
            <Outlet />
        </AppShell>
    );
}

export const Route = createRootRouteWithContext<RouterAppContext>()({
    component: AdminRoot,
});
