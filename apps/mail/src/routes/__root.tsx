// Mail's root route: the app shell around every Mail page. For a user without a mailbox here, such as on a server
// with mail off, it shows only the mail-off notice, without a sidebar. Otherwise anyone signed in gets the mail
// sidebar with their mailboxes, where a message dropped on a mailbox moves into it, and a signed-out visitor only the
// shell.

import { createRootRouteWithContext, Outlet } from '@tanstack/react-router';
import { useAuth } from '@workspace/lib/auth';
import { useMailboxes, useMoveEmails } from '@workspace/lib/mail';
import { useHasMailbox } from '@workspace/lib/public';
import type { RouterAppContext } from '@workspace/lib/types/auth';
import { AppShell } from '@workspace/ui/components/layout/app';
import { MailOffState } from '@workspace/ui/components/mail';
import { EmailSidebar } from '../components/mail/email-sidebar';

function MailRoot() {
    const { user } = useAuth();
    const hasMailbox = useHasMailbox();
    const { data: mailboxes, isLoading } = useMailboxes();
    const moveMails = useMoveEmails();

    if (!hasMailbox) {
        return (
            <AppShell appName="mail" rootRoute={Route} sidebarMode="none">
                <MailOffState />
            </AppShell>
        );
    }

    return (
        <AppShell
            appName="mail"
            rootRoute={Route}
            sidebar={
                user
                    ? ({ condensed }) => (
                          <EmailSidebar
                              condensed={condensed}
                              mailboxes={mailboxes}
                              isLoading={isLoading}
                              onMoveToFolder={(ids, mailbox) => moveMails.mutate({ ids, mailbox })}
                          />
                      )
                    : undefined
            }
        >
            <Outlet />
        </AppShell>
    );
}

export const Route = createRootRouteWithContext<RouterAppContext>()({
    component: MailRoot,
});
