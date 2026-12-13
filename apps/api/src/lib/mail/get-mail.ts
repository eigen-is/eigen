// The way a mail route gets at a Mail. resolveMail gives the caller their own mailbox or that of a team they are in,
// and refuses everyone else before anything in it is read. Every mail route calls it once per request, as does a
// search of a team's mail.

import { requireMailbox, requireSelfOrMember } from '../auth/access';
import { ApiError } from '../core/errors';
import { getHome } from '../home';
import type { User } from '../user';
import type { Mail } from './mail-domain';

export async function resolveMail(user: User, ownerId: string): Promise<Mail> {
    await requireSelfOrMember(ownerId, user.id);
    // Before the Home opens, since a guest's has no mail part at all.
    if (ownerId === user.id) requireMailbox(user);
    const { mail } = await getHome(ownerId);
    if (!mail.hasMailbox) throw new ApiError(403, 'This account has no mailbox here');
    return mail;
}
