// An address that links to the mail composer, such as in a person's row or a message's header. It writes from the
// viewer's own mailbox, or from the account its caller names, and is plain text to a viewer with neither. It is
// internal to this package and not a public primitive, so it stays out of the barrel.

import { getMailComposeUrl } from '@workspace/lib/api';
import { useMailAccount } from '@workspace/lib/mail';
import { useHasMailbox } from '@workspace/lib/public';
import { cn } from '@workspace/ui/lib/utils';

type MailComposeLinkProps = {
    email: string;
    label?: string;
    // An account the viewer reads mail in, such as a team's.
    ownerId?: string;
    className?: string;
};

export function MailComposeLink({ email, label = email, ownerId, className }: MailComposeLinkProps) {
    const hasMailbox = useHasMailbox();
    const own = useMailAccount();
    const from = ownerId ?? (hasMailbox ? own.ownerId : '');
    if (!from) return <>{label}</>;
    return (
        <a className={cn('hover:underline', className)} href={getMailComposeUrl(from, email)}>
            {label}
        </a>
    );
}
