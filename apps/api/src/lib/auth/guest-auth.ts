// Sign-in for guests, people without an account who were given access to something by email. A guest asks for a
// one-time code, gets it by mail and sends it back. A right code finds or creates the guest account, reconciles its
// shares and signs it in. Requesting and guessing codes are rate limited, and every checked code goes into the
// security log. The account comes from createGuestUser and the session from signInWithScopedPassword, which the demo
// seeder and the demo entry share.

import { generateId } from '@better-auth/core/utils/id';
import type { SecurityLogClient } from '@workspace/lib/types/security-log';
import { addressLocalPart, fitMemberName, validateEmailAddress } from '@workspace/lib/validation';
import { and, eq, like, lt } from 'drizzle-orm';
import { user as userTable, verification } from '../../../auth-schema';
import { getDomain, getOrgName, isMemberDomainAddress } from '../config/server-config';
import { getServerSettings } from '../config/server-settings';
import { ApiError } from '../core/errors';
import { composeOtpEmail } from '../mailer/mail-composers';
import { sendMail } from '../mailer/mailer';
import { writeSecurityLog } from '../security-log/security-log';
import { getEntriesForTarget, reconcileShares } from '../share';
import { GUEST_ROLE, isGuest } from '../user/guest';
import { referenceOfUser } from '../user/references';
import type { User } from '../user/user';
import { getUserByEmail } from '../user/user';
import { auth, getAuthDrizzleDb } from './auth';
import { setCredentialPassword } from './credential-password';
import { checkOtpRateLimit, countOtpGuess, refundOtpRequests, resetOtpGuesses } from './otp-rate-limit';

const OTP_EXPIRY_MS = 15 * 60 * 1000;

// A member may have no password, such as one who signs in by SSO, so the guest form names the tab, not the way in.
const MEMBER_ADDRESS = 'This address signs in on the Sign in tab.';

export async function requestOtp(email: string, ip: string): Promise<void> {
    if (!validateEmailAddress(email)) throw new ApiError(400, 'Not a valid email address');
    checkOtpRateLimit(email, ip);

    const existingUser = await getUserByEmail(email);
    if (existingUser) {
        if (!isGuest(existingUser)) throw new ApiError(400, MEMBER_ADDRESS);
    } else {
        // A guest is made by a direct insert, past the auth hook that keeps member domains for members.
        if (isMemberDomainAddress(email)) throw new ApiError(400, MEMBER_ADDRESS);
        if (!getServerSettings().guests.openSignup) {
            const entries = await getEntriesForTarget(email);
            if (entries.length === 0) throw new ApiError(400, 'No shared resources found for this email');
        }
    }

    const db = getAuthDrizzleDb();
    const now = new Date();
    const otp = generateOtp();
    const identifier = `guest-otp:${email}`;
    // Hash before the transaction. Bun.password.hash yields the event loop, so hashing between the delete and the
    // insert would let two requests for one email both insert, leaving two live codes.
    const hashedOtp = await Bun.password.hash(otp);

    db.transaction((tx) => {
        // Expired codes of every guest go too.
        tx.delete(verification)
            .where(and(like(verification.identifier, 'guest-otp:%'), lt(verification.expiresAt, now)))
            .run();
        tx.delete(verification).where(eq(verification.identifier, identifier)).run();
        tx.insert(verification)
            .values({
                id: crypto.randomUUID(),
                identifier,
                value: hashedOtp,
                expiresAt: new Date(now.getTime() + OTP_EXPIRY_MS),
                createdAt: now,
                updatedAt: now,
            })
            .run();
    });

    resetOtpGuesses(email);

    const ok = await sendMail(composeOtpEmail(email, otp, getOrgName(), getDomain()));
    if (!ok) throw new ApiError(500, 'Failed to send verification code');
}

export async function verifyOtpAndSignIn(email: string, otp: string, client: SecurityLogClient): Promise<Response> {
    const db = getAuthDrizzleDb();
    const identifier = `guest-otp:${email}`;
    const line = { kind: 'sign-in', via: 'web', method: 'guest-code', ...client } as const;
    // Most guests have no account before their first code, so a refusal names nobody.
    const refuse = (reason: string, status: number, message: string) => {
        writeSecurityLog({ ...line, outcome: 'failed', reason });
        return new ApiError(status, message);
    };

    // No code on file, so nothing was checked.
    const record = db.select().from(verification).where(eq(verification.identifier, identifier)).get();
    if (!record) throw new ApiError(400, 'Invalid code');

    if (record.expiresAt < new Date()) {
        db.delete(verification).where(eq(verification.id, record.id)).run();
        throw refuse('expired', 400, 'Code expired');
    }

    // Counted before the async verify, so a burst of parallel guesses can't outrun the cap.
    if (!countOtpGuess(email)) {
        db.delete(verification).where(eq(verification.id, record.id)).run();
        throw refuse('too-many-guesses', 429, 'Too many wrong attempts — request a new code');
    }

    const valid = await Bun.password.verify(otp, record.value);
    if (!valid) throw refuse('invalid-code', 400, 'Invalid code');

    // bun:sqlite is synchronous, so of two requests with the right code only one deletes the row, and one code
    // cannot mint two sessions.
    const consumed = db
        .delete(verification)
        .where(eq(verification.id, record.id))
        .returning({ id: verification.id })
        .all();
    if (consumed.length === 0) throw refuse('invalid-code', 400, 'Invalid code');
    refundOtpRequests(email, client.ip);

    const existingUser = await getUserByEmail(email);
    if (existingUser && !isGuest(existingUser)) throw refuse('member-address', 400, MEMBER_ADDRESS);
    const guestUser = existingUser ?? (await createGuestUser(email));

    // Every sign-in reconciles, not only the first, so a first reconcile that failed heals at the next sign-in.
    await reconcileShares(guestUser);

    const response = await signInWithScopedPassword('guest', guestUser.id, email);
    if (response.ok) writeSecurityLog({ ...line, outcome: 'ok', who: referenceOfUser(guestUser) });
    return response;
}

// A direct insert skips better-auth's user hooks, so a guest joins no org. generateId gives only letters and digits,
// which parseOwnerId requires.
export async function createGuestUser(email: string): Promise<User> {
    if (isMemberDomainAddress(email)) throw new ApiError(400, MEMBER_ADDRESS);
    const now = new Date();
    return getAuthDrizzleDb()
        .insert(userTable)
        .values({
            id: generateId(),
            email,
            name: fitMemberName(addressLocalPart(email)),
            emailVerified: true,
            role: GUEST_ROLE,
            createdAt: now,
            updatedAt: now,
        })
        .returning()
        .get();
}

// The password is written on every call, so one that was changed heals and one visitor cannot lock out the next.
export async function signInWithScopedPassword(
    scope: 'guest' | 'demo',
    userId: string,
    email: string,
): Promise<Response> {
    // Nobody sees it: it only lets auth.api.signInEmail sign the cookie. Scoped so the two flows never collide.
    const password = new Bun.CryptoHasher('sha256', auth.options.secret).update(`${scope}:${email}`).digest('hex');
    await setCredentialPassword(userId, password);
    return auth.api.signInEmail({ body: { email, password }, asResponse: true });
}

// Six digits, from 32 random bits.
function generateOtp(): string {
    const num = new DataView(crypto.getRandomValues(new Uint8Array(4)).buffer).getUint32(0);
    return String(num % 1_000_000).padStart(6, '0');
}
