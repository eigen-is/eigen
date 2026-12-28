// Sign-in for guests, people without an account who were given access to something by email. A guest asks for a
// one-time code, gets it by mail and sends it back. A right code finds or creates the guest account, reconciles its
// shares and signs it in. Requesting and guessing codes are rate limited, and every checked code goes into the
// security log.

import { randomInt } from 'node:crypto';
import { generateId } from '@better-auth/core/utils/id';
import { GUEST_CODE_LENGTH } from '@workspace/lib/constants/auth';
import type { SecurityLogClient } from '@workspace/lib/types/security-log';
import { addressLocalPart } from '@workspace/lib/validation';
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
import { checkOtpRateLimit, countOtpGuess, refundOtpRequests, resetOtpGuesses } from './otp-rate-limit';

const CODE_LIFETIME_MS = 60 * 60 * 1000;
// No vowels or Y, so no code reads as a word, and no L, which looks like I.
const CODE_LETTERS = 'BCDFGHJKMNPQRSTVWXZ';

// A member may have no password, such as one who signs in by SSO, so the guest form names the tab, not the way in.
const MEMBER_ADDRESS = 'This address signs in on the Sign in tab.';
const CODE_GONE = 'This code no longer works. Ask for a new one.';

export async function requestOtp(email: string, ip: string): Promise<void> {
    checkOtpRateLimit(email, ip);

    // Every member's address is on a member domain, so this refuses them all.
    if (isMemberDomainAddress(email)) throw new ApiError(400, MEMBER_ADDRESS);
    if (!getServerSettings().guests.openSignup && !(await getUserByEmail(email))) {
        const entries = await getEntriesForTarget(email);
        if (entries.length === 0) throw new ApiError(400, 'No shared resources found for this email');
    }

    const now = new Date();
    const identifier = `guest-code:${email}`;
    const code = getAuthDrizzleDb().transaction((tx) => {
        // Expired codes of every guest go first.
        tx.delete(verification)
            .where(and(like(verification.identifier, 'guest-code:%'), lt(verification.expiresAt, now)))
            .run();
        const [live] = tx.delete(verification).where(eq(verification.identifier, identifier)).returning().all();
        const value = live?.value ?? generateCode();
        tx.insert(verification)
            .values({
                id: crypto.randomUUID(),
                identifier,
                value,
                expiresAt: new Date(now.getTime() + CODE_LIFETIME_MS),
                createdAt: now,
                updatedAt: now,
            })
            .run();
        return value;
    });

    resetOtpGuesses(email);

    const ok = await sendMail(composeOtpEmail(email, code, getOrgName(), getDomain()));
    if (!ok) throw new ApiError(500, 'Failed to send verification code');
}

export async function verifyOtpAndSignIn(email: string, otp: string, client: SecurityLogClient): Promise<Response> {
    const db = getAuthDrizzleDb();
    const identifier = `guest-code:${email}`;
    const line = { kind: 'sign-in', via: 'web', method: 'guest-code', ...client } as const;
    // Most guests have no account before their first code, so a refusal names nobody.
    const refuse = (reason: string, message: string) => {
        writeSecurityLog({ ...line, outcome: 'failed', reason });
        return new ApiError(400, message);
    };

    // No code on file, so nothing was checked.
    const record = db.select().from(verification).where(eq(verification.identifier, identifier)).get();
    if (!record) throw new ApiError(400, CODE_GONE);

    if (record.expiresAt < new Date()) {
        db.delete(verification).where(eq(verification.id, record.id)).run();
        throw refuse('expired', CODE_GONE);
    }

    if (!countOtpGuess(email)) throw new ApiError(429, 'Too many wrong codes. Ask for a code again to go on.');
    if (otp !== record.value) throw refuse('invalid-code', "That code isn't right. Check the letters and try again.");

    // Nothing is awaited since the read, so two requests with the right code can't both get past it.
    db.delete(verification).where(eq(verification.id, record.id)).run();
    refundOtpRequests(email, client.ip);

    const existingUser = await getUserByEmail(email);
    if (existingUser && !isGuest(existingUser)) throw refuse('member-address', MEMBER_ADDRESS);
    const guestUser = existingUser ?? (await createGuestUser(email));

    // Every sign-in reconciles, not only the first, so a first reconcile that failed heals at the next sign-in.
    await reconcileShares(guestUser);

    const response = await auth.api.signInWithoutPassword({ body: { userId: guestUser.id }, asResponse: true });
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
            name: addressLocalPart(email),
            emailVerified: true,
            role: GUEST_ROLE,
            createdAt: now,
            updatedAt: now,
        })
        .returning()
        .get();
}

function generateCode(): string {
    return Array.from({ length: GUEST_CODE_LENGTH }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('');
}
