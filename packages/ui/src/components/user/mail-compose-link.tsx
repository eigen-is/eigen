// An address that, in `mailLink` mode, links to the mail composer, as a person's row shows it. It is internal to the
// person components and not a public primitive, so it stays out of the barrel.

import { getMailComposeUrl } from '@workspace/lib/api';
import { useMailAccount } from '@workspace/lib/mail';
import { useHasMailbox } from '@workspace/lib/public';

export function MailComposeLink({ email, mailLink }: { email: string; mailLink: boolean }) {
    const hasMailbox = useHasMailbox();
    const { ownerId } = useMailAccount();
    if (!mailLink || !hasMailbox) return <>{email}</>;
    return (
        <a className="hover:underline" href={getMailComposeUrl(ownerId, email)}>
            {email}
        </a>
    );
}
