// Sign-in for the protocols that cannot use a browser session. authenticateBasic reads HTTP Basic auth for the DAV
// servers, such as CalDAV and WebDAV, and the mail server's login check reaches verifyMailLogin through an internal
// route. The password is an app password or, for an account without 2FA, the account password; a team mailbox takes only
// a member's app password. Failed attempts are rate limited and written to the security log. A client signs in on every
// request or login, so an account password that passed is remembered.

import { createHmac, randomBytes } from 'node:crypto';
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

// A few clients for each member of a large server; past it the least recently used password is forgotten.
const REMEMBERED_LIMIT = 10_000;
const REMEMBER_KEY = randomBytes(32);

// Account passwords a full check accepted, keyed with the stored hash so a changed password misses.
const accountPasswords = new Map<string, Promise<boolean>>();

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
    const who = teamOwnerId(teamId);
    const makerId = await appPasswordMaker(password);
    const isMember = makerId !== null && (await getTeamMemberIds([teamId], [makerId])).length > 0;
    const maker = isMember ? await getUserById(makerId) : null;
    // Before the limit, as for a person, so nobody locks the team out by guessing. The count stays as it is: emptied, it
    // would let one member's stale app fill the count of the IP that the whole office shares.
    if (maker && !isGuest(maker) && !maker.deactivatedAt) return { ownerId: who, email };

    checkProtocolAuthLimit(who, ip);
    // No account to try, so it only spends the hash every refusal costs.
    await checkAccountPassword(null, password);
    recordProtocolAuthFailure(who, ip);
    const reason = APP_PASSWORD_SHAPE.test(password) ? 'wrong-app-password' : 'wrong-password';
    writeSecurityLog({ kind: 'sign-in', via: 'mail', outcome: 'failed', reason, who, ip: ip ?? null });
    throw new ApiError(401, 'Unauthorized');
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

    // An app password goes before the failure limit: it is the only one a 2FA account has, so a stale client or a
    // flood must not lock it out, and its check is a cheap lookup.
    if (user && (await appPasswordMaker(password)) === user.id) {
        clearProtocolAuthFailures(email);
        return user;
    }

    // Past here every attempt is a guess at the account password, so the limit applies.
    checkProtocolAuthLimit(email, ip);

    const signedIn = await checkAccountPassword(user, password);
    if (signedIn) {
        clearProtocolAuthFailures(email);
        return signedIn;
    }
    recordProtocolAuthFailure(email, ip);
    writeSecurityLog({ kind: 'sign-in', via, outcome: 'failed', ...refusalOf(found, password), ip: ip ?? null });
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
    if (APP_PASSWORD_SHAPE.test(password)) return { reason: 'wrong-app-password', who };
    return { reason: found.twoFactorEnabled ? 'app-password-needed' : 'wrong-password', who };
}

// A protocol client signs in on every poll, so no session is made. Every refusal spends one hash, so the time to
// answer does not tell an unknown address or a 2FA account, which the protocols can't sign in, from a wrong password.
async function checkAccountPassword(user: User | null, password: string): Promise<User | null> {
    const context = await auth.$context;
    const signsIn = user && !user.twoFactorEnabled;
    const account = signsIn ? await context.internalAdapter.findCredentialAccount(user.id) : null;
    const hash = account?.password;
    if (!signsIn || !hash) {
        await context.password.hash(password);
        return null;
    }
    const valid = await remembered(`${user.id}\0${hash}\0${password}`, () =>
        context.password.verify({ hash, password }),
    );
    return valid ? user : null;
}

// Requests that bring one password at once share one check, and a refusal is never kept.
function remembered(credential: string, check: () => Promise<boolean>): Promise<boolean> {
    const key = createHmac('sha256', REMEMBER_KEY).update(credential).digest('base64');
    const held = accountPasswords.get(key);
    if (held) {
        accountPasswords.delete(key);
        accountPasswords.set(key, held);
        return held;
    }
    const checking = check();
    accountPasswords.set(key, checking);
    if (accountPasswords.size > REMEMBERED_LIMIT) {
        const [oldest] = accountPasswords.keys();
        accountPasswords.delete(oldest);
    }
    const forget = () => {
        if (accountPasswords.get(key) === checking) accountPasswords.delete(key);
    };
    checking.then((valid) => {
        if (!valid) forget();
    }, forget);
    return checking;
}
