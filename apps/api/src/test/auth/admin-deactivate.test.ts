import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { session } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import { requestOtp, verifyOtpAndSignIn } from '../../lib/auth/guest-auth';
import * as mailer from '../../lib/mailer/mailer';
import { app, createTestGuest, createTestUser, getTestContext } from '../setup';
import { setDeactivatedAt } from '../sso-test-helpers';
import { PASSWORD, turnOnTwoFactor } from '../two-factor-test-helpers';

const DEACTIVATED = 'This account is deactivated. Ask your administrator.';

function address(local: string): string {
    return `${local}-${crypto.randomUUID().slice(0, 8)}@test.eigen.is`;
}

function sessionsOf(userId: string): number {
    return getAuthDrizzleDb().select().from(session).where(eq(session.userId, userId)).all().length;
}

// A password sign-in over HTTP, as the login page sends it.
function signInByPassword(email: string): Promise<Response> {
    return app.handle(
        new Request('http://localhost/auth/sign-in/email', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password: PASSWORD }),
        }),
    );
}

// The code the guest's mail would carry, from a request as the guest page sends it.
async function guestCode(email: string, ip: string): Promise<string> {
    const send = spyOn(mailer, 'sendMail').mockResolvedValue(true);
    try {
        await requestOtp(email, ip);
        const text = send.mock.calls.at(-1)?.[0].text ?? '';
        return /\b(\d{6})\b/.exec(text)?.[1] ?? '';
    } finally {
        send.mockRestore();
    }
}

describe('a deactivated account', () => {
    beforeAll(async () => {
        await getTestContext();
    });

    test('a password sign-in answers 403 in words and makes no session', async () => {
        const dana = await createTestUser(address('dana'), PASSWORD, 'Dana');
        setDeactivatedAt(dana.id, new Date());
        const before = sessionsOf(dana.id);
        const res = await signInByPassword(dana.email);
        expect(res.status).toBe(403);
        expect((await res.json()).message).toBe(DEACTIVATED);
        expect(res.headers.getSetCookie()).toEqual([]);
        expect(sessionsOf(dana.id)).toBe(before);

        setDeactivatedAt(dana.id, null);
        expect((await signInByPassword(dana.email)).status).toBe(200);
    });

    test('a 2FA member is refused at the password step, with no cookie for the code step', async () => {
        const erin = await createTestUser(address('erin'), PASSWORD, 'Erin');
        turnOnTwoFactor(erin.id);
        setDeactivatedAt(erin.id, new Date());
        const res = await signInByPassword(erin.email);
        expect(res.status).toBe(403);
        expect((await res.json()).message).toBe(DEACTIVATED);
        expect(res.headers.getSetCookie()).toEqual([]);
    });

    test("a guest's right code answers 403 in words and makes no session", async () => {
        const gil = await createTestGuest('Gil');
        setDeactivatedAt(gil.id, new Date());
        const before = sessionsOf(gil.id);
        const ip = `198.51.100.${Math.floor(Math.random() * 250)}`;
        const res = await verifyOtpAndSignIn(gil.email, await guestCode(gil.email, ip), ip);
        expect(res.status).toBe(403);
        expect((await res.json()).message).toBe(DEACTIVATED);
        expect(sessionsOf(gil.id)).toBe(before);

        setDeactivatedAt(gil.id, null);
        expect((await verifyOtpAndSignIn(gil.email, await guestCode(gil.email, ip), ip)).status).toBe(200);
    });
});
