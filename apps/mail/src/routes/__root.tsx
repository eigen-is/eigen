// Mail's root route: the app shell around every Mail page, and the account they show, which the URL names or else is
// the user's first. The account's sidebar and page mount once the server's config and the user's teams say it is
// theirs, so no Mail page asks for mail they can't read. Until then the sidebar's column stands empty, so nothing moves
// aside for it. A user with no account at all, such as on a server with mail off, gets the mail-off notice, one whose
// teams failed to load can try again, and a signed-out visitor gets only the shell.

import { createRootRouteWithContext, Outlet, useParams } from '@tanstack/react-router';
import { useAuth } from '@workspace/lib/auth';
import { MailAccountProvider, useMailAccounts } from '@workspace/lib/mail';
import { useMailEnabled } from '@workspace/lib/public';
import type { RouterAppContext } from '@workspace/lib/types/auth';
import { Button } from '@workspace/ui/components/button';
import { AppShell, EmptyState, ErrorState, LoadingState } from '@workspace/ui/components/layout/app';
import { MailOffState } from '@workspace/ui/components/mail';
import { EmailSidebar } from '../components/mail/email-sidebar';

function MailRoot() {
    const { ownerId } = useParams({ strict: false });
    const { user } = useAuth();
    const { accounts, isPending } = useMailAccounts();
    const account = ownerId ? accounts.find((a) => a.ownerId === ownerId) : accounts[0];

    if (!account) {
        return (
            <AppShell appName="mail" rootRoute={Route} sidebar={user && isPending ? () => null : undefined}>
                <NoAccount />
            </AppShell>
        );
    }

    // The palette and the top bar stay outside the account, so a switch keeps them. The palette still takes its mail.
    return (
        <AppShell
            appName="mail"
            rootRoute={Route}
            mailOwnerId={account.ownerId}
            sidebar={({ condensed }) => (
                <MailAccountProvider account={account}>
                    <EmailSidebar condensed={condensed} />
                </MailAccountProvider>
            )}
        >
            <MailAccountProvider account={account}>
                <Outlet />
            </MailAccountProvider>
        </AppShell>
    );
}

function NoAccount() {
    const { user } = useAuth();
    const mailEnabled = useMailEnabled();
    const { accounts, isPending, error, refetch } = useMailAccounts();

    if (isPending) return <LoadingState />;
    if (!user && mailEnabled) return <Outlet />;
    if (error) {
        return (
            <ErrorState
                message="Couldn't load your mailboxes."
                detail={error.message}
                action={<Button onClick={() => refetch()}>Try again</Button>}
            />
        );
    }
    if (accounts.length === 0) return <MailOffState />;
    return <EmptyState message="This page could not be found." />;
}

export const Route = createRootRouteWithContext<RouterAppContext>()({
    component: MailRoot,
});
