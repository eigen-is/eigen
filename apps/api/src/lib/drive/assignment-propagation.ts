// Tells the person a comment or card was just assigned to. If the server settings allow it for their kind, guest or
// user, they get an email, at most one an hour per document, and with an account a notification in their Home. The
// stored reference decides who that is: a member at today's address, an outside address as it is, with or without an
// account, and nobody for a former member or an address on our own domain.

import { commentAssignedTag } from '@workspace/lib/notification/tags';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { Reference } from '@workspace/lib/types/owner';
import { parseReference } from '@workspace/lib/types/owner';
import { isMemberDomainAddress } from '../config/server-config';
import { getServerSettings } from '../config/server-settings';
import { WindowLimiter } from '../core/window-limiter';
import { pushToHomes } from '../home/home-relay';
import { assignedTitle, composeAssignedEmail } from '../mailer/mail-composers';
import { sendMail } from '../mailer/mailer';
import type { User } from '../user';
import { referenceOfUser, resolveReference } from '../user/references';

// One mail per person and document an hour: a notification folds a repeat on its tag, a mail cannot.
const assignMailWindow = new WindowLimiter(60 * 60 * 1000, 1);

export async function propagateAssignment(
    path: DrivePath,
    chatName: string,
    assignee: Reference,
    actor: User,
    card: string | undefined,
): Promise<void> {
    // An own-domain address left in old data has no account, and its mailbox may be someone else's now.
    const toGuest = parseReference(assignee)?.kind === 'email';
    if (toGuest && isMemberDomainAddress(assignee)) return;
    const [account] = await resolveReference(assignee);
    const address = toGuest ? assignee : account?.email;
    if (!address) return;

    const { guestOnAssign, userOnAssign } = getServerSettings().notifications.email;
    const key = `${assignee}:${path.ownerId}:${path.mountId}:${path.id}`;
    // Not awaited, so a slow mail relay can't hold the route.
    if ((toGuest ? guestOnAssign : userOnAssign) && assignMailWindow.take(key)) {
        sendMail(composeAssignedEmail(path, address, actor, chatName, card))
            .then((sent) => {
                if (!sent) assignMailWindow.release(key);
            })
            .catch((err) => console.error('Failed to send assignment email:', err));
    }

    if (!account) return;
    await pushToHomes([account.id], {
        type: 'notification',
        notification: {
            type: 'assigned',
            actor: referenceOfUser(actor),
            title: assignedTitle(path, actor),
            tag: commentAssignedTag({ ownerId: path.ownerId, mountId: path.mountId, pathId: path.id, chatName }),
            details: { pathType: path.type },
        },
    });
}
