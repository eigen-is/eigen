// An address that, in `mailLink` mode, links to the mail composer, as a person's row shows it. It is internal to the
// person components and not a public primitive, so it stays out of the barrel.

import { getMailComposeUrl } from '@workspace/lib/api';
import { useMailEnabled } from '@workspace/lib/public';

export function MailComposeLink({ email, mailLink }: { email: string; mailLink: boolean }) {
    const mailEnabled = useMailEnabled();
    if (!mailLink || !mailEnabled) return <>{email}</>;
    return (
        <a className="hover:underline" href={getMailComposeUrl(email)}>
            {email}
        </a>
    );
}
