// What /mail shows a user without a mailbox here: on a server without hosted mail, or to a member whose address is on
// another domain, such as an SSO member's. Every Mail entry point is hidden then; this catches a bookmark.

import { useMailEnabled } from '@workspace/lib/public';
import { MailX } from 'lucide-react';
import { EmptyState } from '../layout/app/empty-state';

export function MailOffState() {
    const mailEnabled = useMailEnabled();
    return mailEnabled ? (
        <EmptyState
            icon={<MailX className="h-8 w-8" />}
            message="This server keeps no mailbox for your address"
            hint="Your mail lives with your organization's own mail provider. Use its mail app instead."
        />
    ) : (
        <EmptyState
            icon={<MailX className="h-8 w-8" />}
            message="Mail is turned off on this server"
            hint="Your administrator runs Eigen without hosted mailboxes. Use your own mail app instead."
        />
    );
}
