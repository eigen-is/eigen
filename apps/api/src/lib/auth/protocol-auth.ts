// Sign-in for the protocols that cannot use a browser session. authenticateBasic reads HTTP Basic auth for the DAV
// servers, such as CalDAV and WebDAV, and the mail server's login check reaches verifyProtocolAuth through an
// internal route. The password is an app password or, for an account without 2FA, the account password. A
// guest's address is refused like an unknown one, and failed attempts are rate limited per email and per IP. A
// client signs in on every request or login, so a credential that passed is remembered, and a repeat only re-reads
// the row that proves it still holds.

import { createHmac, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { apikey } from '../../../auth-schema';
import { ApiError } from '../core/errors';
import type { User } from '../user';
import { getUserByEmail, isGuest } from '../user';
import { clientIpKey } from './access';
import { APP_PASSWORD_LENGTH, auth, getAuthDrizzleDb } from './auth';
import { checkProtocolAuthLimit, clearProtocolAuthFailures, recordProtocolAuthFailure } from './protocol-rate-limit';

// Better Auth logs every missed key lookup at ERROR, so only a value shaped like an app password is looked up.
const APP_PASSWORD_SHAPE = new RegExp(`^[A-Za-z]{${APP_PASSWORD_LENGTH}}$`);

// A few clients for each member of a large server; past it the least recently used credential is forgotten.
const REMEMBERED_LIMIT = 10_000;
// Space shows Last used as a day, so a remembered app password writes its row at most this often.
const LAST_USED_STEP_MS = 60 * 60 * 1000;
// Accepted: a memory dump of the API holds a fast hash of every remembered password, under this key.
const REMEMBER_KEY = randomBytes(32);

// What a full check proved, by user and password: the app password's id, or the account's password hash.
const appPasswords = new Map<string, Promise<string | null>>();
const accountPasswords = new Map<string, Promise<string | null>>();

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
    return verifyProtocolAuth(email, password, clientIpKey(request, null));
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

// `ip` is the client's address, not the caller's, such as the one Dovecot forwards for a mail login. Dovecot's own
// sessions have none, and then only the email's failure count fills.
export async function verifyProtocolAuth(email: string, password: string, ip?: string): Promise<User> {
    const found = await getUserByEmail(email);
    // A guest signs in only with an emailed code, so here a guest's address is refused like an unknown one.
    const user = isGuest(found) ? null : found;

    // An app password goes before the failure limit: it is the only one a 2FA account has, so a stale client or a
    // flood must not lock it out, and its check is a cheap lookup.
    if (user && APP_PASSWORD_SHAPE.test(password) && (await checkAppPassword(user, password))) {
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
    throw new ApiError(401, 'Unauthorized');
}

// better-auth writes the key's row twice on every check, so it checks a new credential only. A remembered one reads
// the row, and Last used is stamped here.
async function checkAppPassword(user: User, password: string): Promise<boolean> {
    const keyId = await remembered(
        appPasswords,
        user,
        password,
        async () => {
            const { valid, key } = await auth.api.verifyApiKey({ body: { key: password } });
            return valid && key?.referenceId === user.id ? key.id : null;
        },
        (id) => {
            const db = getAuthDrizzleDb();
            const key = db.select().from(apikey).where(eq(apikey.id, id)).get();
            const now = new Date();
            if (!key || key.enabled === false || key.referenceId !== user.id) return false;
            // A match for verifyApiKey only while the plugin's rate limit is off; a key with a quota takes the full check.
            if (key.remaining !== null) return false;
            if (key.expiresAt && now > key.expiresAt) return false;
            if (!key.lastRequest || now.getTime() - key.lastRequest.getTime() >= LAST_USED_STEP_MS) {
                db.update(apikey).set({ lastRequest: now }).where(eq(apikey.id, id)).run();
            }
            return true;
        },
    );
    return keyId !== null;
}

// A protocol client signs in on every poll, so no session is made. Every refusal spends one hash, so the time to
// answer does not tell an unknown address or a 2FA account, which the protocols can't sign in, from a wrong password.
async function checkAccountPassword(user: User | null, password: string): Promise<User | null> {
    const context = await auth.$context;
    if (!user || user.twoFactorEnabled) {
        await context.password.hash(password);
        return null;
    }
    const credential = () => context.internalAdapter.findCredentialAccount(user.id);
    const hash = await remembered(
        accountPasswords,
        user,
        password,
        async () => {
            const account = await credential();
            if (!account?.password) {
                await context.password.hash(password);
                return null;
            }
            return (await context.password.verify({ hash: account.password, password })) ? account.password : null;
        },
        async (stored) => (await credential())?.password === stored,
    );
    return hash === null ? null : user;
}

// The proof `check` gives for this user and password, or null when it refuses. Requests that bring one credential at
// once share one check. A remembered proof counts only while `holds` finds it still true; else the check runs again.
async function remembered(
    memo: Map<string, Promise<string | null>>,
    user: User,
    password: string,
    check: () => Promise<string | null>,
    holds: (proof: string) => boolean | Promise<boolean>,
): Promise<string | null> {
    const key = createHmac('sha256', REMEMBER_KEY).update(`${user.id}\0${password}`).digest('base64');
    const held = memo.get(key);
    if (held) {
        const proof = await held;
        if (proof === null) return null;
        if (await holds(proof)) {
            memo.delete(key);
            memo.set(key, held);
            return proof;
        }
        if (memo.get(key) === held) memo.delete(key);
    }
    const checking = check();
    memo.set(key, checking);
    const oldest = memo.keys().next();
    if (memo.size > REMEMBERED_LIMIT && !oldest.done) memo.delete(oldest.value);
    const forget = () => {
        if (memo.get(key) === checking) memo.delete(key);
    };
    checking.then((proof) => {
        if (proof === null) forget();
    }, forget);
    return checking;
}
