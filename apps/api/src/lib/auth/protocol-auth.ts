// Sign-in for the protocols that cannot use a browser session. authenticateBasic reads HTTP Basic auth for the DAV
// servers, such as CalDAV and WebDAV, and the mail server's login check reaches verifyMailLogin through an internal
// route. Only an app password signs in, never the account password, and one also opens the mailbox of a team its maker
// is in. Failed attempts are rate limited and written to the security log.

import type { Reference } from '@workspace/lib/types/owner';
import { teamOwnerId } from '@workspace/lib/types/owner';
import type { ProtocolRefusal } from '@workspace/lib/types/security-log';
import { ApiError } from '../core/errors';
import { writeSecurityLog } from '../security-log/security-log';
import { getTeamMemberIds } from '../team';
import { teamMailboxAddress } from '../team/team-address';
import type { User } from '../user';
import { getUserByEmail, getUserById, isGuest } from '../user';
import { addressOwner } from '../user/address-owner';
import { referenceOfUser } from '../user/references';
import { clientIpKey, requireMailbox } from './access';
import { APP_PASSWORD_LENGTH, auth } from './auth';
import { checkProtocolAuthLimit, clearProtocolAuthFailures, recordProtocolAuthFailure } from './protocol-rate-limit';

// Better Auth logs every missed key lookup at ERROR, so only a value shaped like an app password is looked up.
const APP_PASSWORD_SHAPE = new RegExp(`^[A-Za-z]{${APP_PASSWORD_LENGTH}}$`);

export async function authenticateBasic(request: Request): Promise<User> {
    const authHeader = request.headers.get('Authorization');
    if (!authHeader?.startsWith('Basic ')) {
        throw new ApiError(401, 'Unauthorized');
    }

    const decoded = decodeCredentials(authHeader.slice(6));
    const colonIndex = decoded.indexOf(':');
    if (colonIndex === -1) {
        throw new ApiError(401, 'Unauthorized');
    }

    const email = decoded.slice(0, colonIndex);
    const password = decoded.slice(colonIndex + 1);

    // Caddy sets X-Real-IP on the /dav and /webdav routes, so a client cannot fake it.
    return verifyProtocolAuth(email, password, 'dav', clientIpKey(request, null));
}

// RFC 7617 leaves the charset open: most clients send UTF-8, but some, such as OkHttp, send ISO-8859-1, which is
// rarely valid UTF-8. So UTF-8 first, Latin-1 as the fallback.
function decodeCredentials(base64: string): string {
    const bytes = Buffer.from(base64, 'base64');
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        return bytes.toString('latin1');
    }
}

// IMAP and SMTP: the login names the mailbox, and the password proves that this person may open it. The answer is whose
// mailbox it is and its stored address. A team mailbox opens only with its main address, which its sessions go by.
export async function verifyMailLogin(
    login: string,
    password: string,
    ip?: string,
): Promise<{ ownerId: string; email: string }> {
    const owner = await addressOwner(login);
    const email = owner.kind === 'team' && !owner.alias ? teamMailboxAddress(owner.teamId) : null;
    if (owner.kind !== 'team' || !email) {
        const user = await verifyProtocolAuth(login, password, 'mail', ip);
        requireMailbox(user);
        return { ownerId: user.id, email: user.email };
    }

    const { teamId } = owner;
    const makerId = await appPasswordMaker(password);
    const isMember = makerId !== null && (await getTeamMemberIds([teamId], [makerId])).length > 0;
    const maker = isMember ? await getUserById(makerId) : null;
    const who = teamOwnerId(teamId);
    // The count stays as it is: emptied, it would let one member's phone clear what a guesser runs up.
    if (maker && !isGuest(maker) && !maker.deactivatedAt) return { ownerId: who, email };
    return refuse(who, 'mail', ip, { reason: passwordRefusal(password), who });
}

// `ip` is the client's address, not the caller's, such as the one Dovecot forwards for a mail login. Dovecot's own
// sessions have none, and then only the email's failure count fills.
export async function verifyProtocolAuth(
    email: string,
    password: string,
    via: 'mail' | 'dav',
    ip?: string,
): Promise<User> {
    const found = await getUserByEmail(email);
    // A guest signs in only with an emailed code, and a deactivated account nowhere, so here either is refused like an
    // unknown address.
    const user = isGuest(found) || found?.deactivatedAt ? null : found;
    // Looked up for an unknown address too, so the time to answer does not tell which addresses have an account.
    const makerId = await appPasswordMaker(password);
    // Before the failure limit, so a stale client or a flood of guesses never locks out an app that has a good one.
    if (user && makerId === user.id) {
        clearProtocolAuthFailures(email);
        return user;
    }
    return refuse(email, via, ip, refusalOf(found, password));
}

function refuse(
    account: string,
    via: 'mail' | 'dav',
    ip: string | undefined,
    why: { reason: ProtocolRefusal; who?: Reference },
): never {
    checkProtocolAuthLimit(account, ip);
    recordProtocolAuthFailure(account, ip);
    writeSecurityLog({ kind: 'sign-in', via, outcome: 'failed', ...why, ip: ip ?? null });
    throw new ApiError(401, 'Unauthorized');
}

// The id of the user who made this app password, or null when it is none or no longer works.
async function appPasswordMaker(password: string): Promise<string | null> {
    if (!APP_PASSWORD_SHAPE.test(password)) return null;
    const { valid, key } = await auth.api.verifyApiKey({ body: { key: password } });
    return valid && key ? key.referenceId : null;
}

// What the address typed is never stored, so an address no account has, or a guest's, reads only as no-account.
function refusalOf(found: User | null, password: string): { reason: ProtocolRefusal; who?: Reference } {
    if (!found || isGuest(found)) return { reason: 'no-account' };
    const who = referenceOfUser(found);
    if (found.deactivatedAt) return { reason: 'deactivated', who };
    return { reason: passwordRefusal(password), who };
}

function passwordRefusal(password: string): ProtocolRefusal {
    return APP_PASSWORD_SHAPE.test(password) ? 'wrong-app-password' : 'app-password-needed';
}
