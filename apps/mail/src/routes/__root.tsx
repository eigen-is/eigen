// Mail's root route: the app shell around every Mail page. It waits for the server's config, and for a user without
// a mailbox here, such as on a server with mail off, it shows only the mail-off notice, without a sidebar. So no Mail
// page or its sidebar asks a server that keeps no mailbox for them. Otherwise anyone signed in gets the mail sidebar,
// where a message dropped on a mailbox moves into it, and a signed-out visitor only the shell.

import { createRootRouteWithContext, Outlet } from '@tanstack/react-router';
import { useAuth } from '@workspace/lib/auth';
import { useHasMailbox, usePublicConfig } from '@workspace/lib/public';
import type { RouterAppContext } from '@workspace/lib/types/auth';
import { AppShell, LoadingState } from '@workspace/ui/components/layout/app';
import { MailOffState } from '@workspace/ui/components/mail';
import { EmailSidebar } from '../components/mail/email-sidebar';

function MailRoot() {
    const { user } = useAuth();
    const { isPending } = usePublicConfig();
    const hasMailbox = useHasMailbox();

    if (isPending || !hasMailbox) {
        return (
            <AppShell appName="mail" rootRoute={Route} sidebarMode="none">
                {isPending ? <LoadingState /> : <MailOffState />}
            </AppShell>
        );
    }

    return (
        <AppShell
            appName="mail"
            rootRoute={Route}
            sidebar={user ? ({ condensed }) => <EmailSidebar condensed={condensed} /> : undefined}
        >
            <Outlet />
        </AppShell>
    );
}

export const Route = createRootRouteWithContext<RouterAppContext>()({
    component: MailRoot,
});
