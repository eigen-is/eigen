// Sign-in for the protocols that cannot use a browser session. authenticateBasic reads HTTP Basic auth for the DAV
// servers, such as CalDAV and WebDAV, and the mail server's login check reaches verifyProtocolAuth through an
// internal route. The password is an app password or, for an account without 2FA, the account password. A
// guest's address is refused like an unknown one, and failed attempts are rate limited per email and per IP.

import { ApiError } from '../core/errors';
import type { User } from '../user';
import { getUserByEmail, isGuest } from '../user';
import { clientIpKey } from './access';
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
    if (user && APP_PASSWORD_SHAPE.test(password)) {
        const keyResult = await auth.api.verifyApiKey({ body: { key: password } });
        if (keyResult.valid && keyResult.key?.referenceId === user.id) {
            clearProtocolAuthFailures(email);
            return user;
        }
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

// A protocol client signs in on every poll, so no session is made. Every refusal spends one hash, so the time to
// answer does not tell an unknown address or a 2FA account, which the protocols can't sign in, from a wrong password.
async function checkAccountPassword(user: User | null, password: string): Promise<User | null> {
    const context = await auth.$context;
    const usable = user && !user.twoFactorEnabled;
    const account = usable ? await context.internalAdapter.findCredentialAccount(user.id) : null;
    if (!user || !account?.password) {
        await context.password.hash(password);
        return null;
    }
    return (await context.password.verify({ hash: account.password, password })) ? user : null;
}
