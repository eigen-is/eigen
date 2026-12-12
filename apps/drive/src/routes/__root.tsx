// Drive's root route: the app shell around every Drive page. A signed-in user gets the sidebar with the New
// menu, which off a folder page creates in their personal root folder. A guest gets the sidebar without the
// New menu, and a signed-out visitor only the shell.

import { createRootRouteWithContext, Outlet } from '@tanstack/react-router';
import { useAuth, useIsGuest } from '@workspace/lib/auth';
import { useRootFolder } from '@workspace/lib/drive';
import type { AuthUser, RouterAppContext } from '@workspace/lib/types/auth';
import { DEFAULT_MOUNT_ID } from '@workspace/lib/types/mount';
import { AppShell } from '@workspace/ui/components/layout/app';
import { AppSidebar } from '@workspace/ui/components/layout/sidebar';
import { DriveNewMenu } from '../components/drive/drive-new-menu';

export const Route = createRootRouteWithContext<RouterAppContext>()({
    component: DriveRoot,
});

function DriveRoot() {
    const { user } = useAuth();
    const isGuest = useIsGuest();

    if (user && !isGuest) return <AuthenticatedDriveRoot user={user} />;

    return (
        <AppShell
            appName="drive"
            rootRoute={Route}
            sidebar={user ? ({ condensed }) => <AppSidebar condensed={condensed} /> : undefined}
        >
            <Outlet />
        </AppShell>
    );
}

// The page renders while the root loads, so a folder page's own reads start at once.
function AuthenticatedDriveRoot({ user }: { user: AuthUser }) {
    const { data: root } = useRootFolder(user.id, DEFAULT_MOUNT_ID);

    return (
        <AppShell
            appName="drive"
            rootRoute={Route}
            sidebar={({ condensed }) => (
                <AppSidebar
                    condensed={condensed}
                    newButton={<DriveNewMenu rootPath={root ?? null} condensed={condensed} />}
                />
            )}
        >
            <Outlet />
        </AppShell>
    );
}
