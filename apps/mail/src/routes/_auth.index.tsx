// Mail's start page: it opens the inbox of the first account, the user's own when they have a mailbox here, and keeps
// the search of the link that led here. It stands under the sign-in guard, where the account is known.

import { createFileRoute, Navigate } from '@tanstack/react-router';
import { MAILBOX_INBOX, mailboxRouteSegment } from '@workspace/lib/constants/mailboxes';
import { useMailAccount } from '@workspace/lib/mail';

function MailIndex() {
    const { ownerId } = useMailAccount();
    return (
        <Navigate
            to="/$ownerId/$mailbox"
            params={{ ownerId, mailbox: mailboxRouteSegment(MAILBOX_INBOX) }}
            search={true}
            replace
        />
    );
}

export const Route = createFileRoute('/_auth/')({ component: MailIndex });
