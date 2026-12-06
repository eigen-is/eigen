// The admin app's signed-in area. The shared guard sends a signed-out visitor to /login and hands the user
// to every child route's context. The page then makes the instance's organization active and shows the admin
// pages only to its admins and owners, read from the user's own org role, hiding the sidebar from anyone else. A role
// read that failed, such as on a lost connection, offers to try again.

import { createFileRoute, Outlet } from '@tanstack/react-router';
import { useOrgRole } from '@workspace/lib/admin';
import { isRefusal } from '@workspace/lib/api-error';
import { authClient } from '@workspace/lib/auth';
import { usePublicConfig } from '@workspace/lib/public';
import { isAdminRole } from '@workspace/lib/types/admin';
import { Button } from '@workspace/ui/components/button';
import { EmptyState, ErrorState, LoadingState, useLayout } from '@workspace/ui/components/layout/app';
import { createAuthRouteOptions } from '@workspace/ui/components/layout/pages';
import { useEffect, useRef } from 'react';

export const Route = createFileRoute('/_auth')({
    ...createAuthRouteOptions(),
    component: AuthGuard,
});

function AuthGuard() {
    const { data: config, isLoading: configLoading } = usePublicConfig();
    const { data: role, isLoading: roleLoading, error: roleError, refetch: refetchRole } = useOrgRole();
    const { setSidebarHidden } = useLayout();
    const activatedRef = useRef(false);

    useEffect(() => {
        if (config?.orgId && !activatedRef.current) {
            activatedRef.current = true;
            authClient.organization
                .setActive({ organizationId: config.orgId })
                .catch((error: unknown) => console.error('Failed to make the organization active', error));
        }
    }, [config]);

    const isLoading = configLoading || roleLoading;
    const isAdmin = isAdminRole(role);

    useEffect(() => {
        if (!isLoading) setSidebarHidden(!isAdmin);
        return () => setSidebarHidden(false);
    }, [isLoading, isAdmin, setSidebarHidden]);

    if (isLoading) {
        return <LoadingState />;
    }

    if (!config?.orgId) {
        return <EmptyState message="No organization found." />;
    }

    // A refusal is the server's no, such as for an account outside the organization. A failed refetch keeps the role
    // already known.
    if (roleError && role === undefined && !isRefusal(roleError)) {
        return (
            <ErrorState
                message="Couldn't check your role."
                detail={roleError.message}
                action={<Button onClick={() => refetchRole()}>Try again</Button>}
            />
        );
    }

    if (!isAdmin) {
        return <EmptyState message="You need admin access to view this page." />;
    }

    return <Outlet />;
}
