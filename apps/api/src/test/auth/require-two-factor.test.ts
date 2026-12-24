// With "Require two-factor authentication" on, a session whose account has a password and no 2FA opens nothing but the
// 2FA setup and signing in or out, on Eigen's routes and better-auth's own, over HTTP as a browser asks.
import { afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { base32 } from '@better-auth/utils/base32';
import { createOTP } from '@better-auth/utils/otp';
import { TWO_FACTOR_SETUP_REQUIRED } from '@workspace/lib/constants/auth';
import type { ServerSettingsView } from '@workspace/lib/types/settings';
import { eq } from 'drizzle-orm';
import { account, session } from '../../../auth-schema';
import { auth, getAuthDrizzleDb } from '../../lib/auth/auth';
import { verifyProtocolAuth } from '../../lib/auth/protocol-auth';
import { getServerSettings, updateServerSettings } from '../../lib/config/server-settings';
import { getSessionUser } from '../../lib/user';
import { securityLogLines, securityLogLinesSince } from '../security-log-test-helpers';
import type { TestContext, TestUser } from '../setup';
import {
    assertJson,
    authedRequest,
    createTestGuest,
    extractSessionToken,
    freshUser,
    getTestContext,
    hasSession,
    sendJson,
    sessionIdOf,
} from '../setup';
import { LOGIN_PAGE } from '../sso-test-helpers';
import { PASSWORD, turnOffTwoFactor, turnOnTwoFactor, twoFactorState } from '../two-factor-test-helpers';

const REFUSAL = 'Set up two-factor authentication first';

const requireTwoFactor = (on: boolean) => updateServerSettings({ security: { requireTwoFactor: on } });
const spaceSettings = ({ id }: TestUser, token: string) => authedRequest(token, `/space/${id}/settings`);

async function signIn(email: string): Promise<string> {
    const res = await sendJson('', 'POST', '/auth/sign-in/email', { email, password: PASSWORD });
    expect(res.status).toBe(200);
    return extractSessionToken(res.headers);
}

// The setup as Space sends it, and the session it leaves the browser with.
async function setUpOverHttp(token: string): Promise<string> {
    const enabled = await sendJson(token, 'POST', '/auth/two-factor/enable', { password: PASSWORD, method: 'totp' });
    const { totpURI } = await assertJson<{ totpURI: string }>(enabled);
    const secret = base32.decode(new URL(totpURI).searchParams.get('secret') ?? '');
    const code = await createOTP(secret).totp();
    const verified = await sendJson(token, 'POST', '/auth/two-factor/verify-totp', { code });
    expect(verified.status).toBe(200);
    return extractSessionToken(verified.headers);
}

// What an app reads to know that it must load the setup.
async function mustSetUp(token: string): Promise<boolean> {
    const res = await authedRequest(token, '/auth/get-session');
    if (res.status === 200) return false;
    expect([res.status, (await res.json()).code]).toEqual([403, TWO_FACTOR_SETUP_REQUIRED]);
    return true;
}

describe('a server that requires 2FA', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    afterEach(() => requireTwoFactor(false));

    test('shuts a session signed in before, and turning it off opens it again', async () => {
        const ada = await freshUser('Ada');
        expect((await spaceSettings(ada, ada.sessionToken)).status).toBe(200);
        expect(await mustSetUp(ada.sessionToken)).toBe(false);

        await requireTwoFactor(true);
        const refused = await spaceSettings(ada, ada.sessionToken);
        expect(refused.status).toBe(403);
        expect(await refused.text()).toContain(REFUSAL);
        expect(await mustSetUp(ada.sessionToken)).toBe(true);

        await requireTwoFactor(false);
        expect((await spaceSettings(ada, ada.sessionToken)).status).toBe(200);
        expect(await mustSetUp(ada.sessionToken)).toBe(false);
    });

    test("refuses better-auth's own routes, but for the setup and signing in or out", async () => {
        const ben = await freshUser('Ben');
        await requireTwoFactor(true);
        const refused: [string, string, object?][] = [
            ['GET', '/auth/list-sessions'],
            ['GET', '/auth/list-accounts'],
            ['GET', '/auth/api-key/list'],
            ['GET', '/auth/organization/list-teams'],
            ['POST', '/auth/revoke-other-sessions', {}],
            ['POST', '/auth/api-key/create', { name: 'phone' }],
            ['POST', '/auth/change-password', { currentPassword: PASSWORD, newPassword: 'another-password-1' }],
            ['POST', '/auth/two-factor/disable', { password: PASSWORD }],
            ['POST', '/auth/two-factor/verify-backup-code', { code: 'aaaaa-bbbbb' }],
        ];
        for (const [method, path, body] of refused) {
            const res = body
                ? await sendJson(ben.sessionToken, method, path, body)
                : await authedRequest(ben.sessionToken, path);
            expect([path, res.status, (await res.json()).message]).toEqual([path, 403, REFUSAL]);
        }

        expect((await sendJson(ben.sessionToken, 'POST', '/auth/sign-out', {})).status).toBe(200);
        expect(await hasSession(ben.sessionToken)).toBe(false);
    });

    test('the setup opens the account in this browser, and ends its other sessions', async () => {
        const dan = await freshUser('Dan');
        const elsewhere = await signIn(dan.email);
        const other = await freshUser('Eve');
        await requireTwoFactor(true);

        const token = await setUpOverHttp(dan.sessionToken);
        expect((await spaceSettings(dan, token)).status).toBe(200);
        expect(await mustSetUp(token)).toBe(false);
        await requireTwoFactor(false);
        expect(await hasSession(elsewhere)).toBe(false);
        expect(await hasSession(other.sessionToken)).toBe(true);
    });

    test('2FA turned on while nobody requires it ends the other sessions too', async () => {
        const fay = await freshUser('Fay');
        const elsewhere = await signIn(fay.email);
        const token = await setUpOverHttp(fay.sessionToken);
        expect(await hasSession(token)).toBe(true);
        expect(await hasSession(elsewhere)).toBe(false);
    });

    test('a password sign-in that runs while 2FA turns on asks for the code too', async () => {
        const ned = await freshUser('Ned');
        const sessionsOf = () =>
            getAuthDrizzleDb().select({ id: session.id }).from(session).where(eq(session.userId, ned.id)).all();
        const before = sessionsOf();
        const { password } = await auth.$context;
        const verify = spyOn(password, 'verify').mockImplementation(async () => {
            turnOnTwoFactor(ned.id);
            return true;
        });
        try {
            const res = await sendJson('', 'POST', '/auth/sign-in/email', { email: ned.email, password: PASSWORD });
            expect(await res.json()).toMatchObject({ twoFactorRedirect: true });
            expect(sessionsOf()).toEqual(before);
        } finally {
            verify.mockRestore();
        }
    });

    // Such as a sign-in page or an invite that was open when another tab's session began to wait.
    test('another sign-in may replace a waiting session, by password or SSO', async () => {
        const cat = await freshUser('Cat');
        const pia = await freshUser('Pia');
        turnOnTwoFactor(cat.id);
        await requireTwoFactor(true);
        const start = { domain: 'nowhere.example', callbackURL: LOGIN_PAGE, errorCallbackURL: LOGIN_PAGE };
        expect((await sendJson(pia.sessionToken, 'POST', '/auth/sign-in/sso', start)).status).toBe(404);
        const back = await authedRequest(pia.sessionToken, '/auth/sso/callback/nobody?code=x&state=y');
        expect(back.status).toBe(302);

        const res = await sendJson(pia.sessionToken, 'POST', '/auth/sign-in/email', {
            email: cat.email,
            password: PASSWORD,
        });
        expect(await res.json()).toMatchObject({ twoFactorRedirect: true });
    });

    test('a wrong code keeps the other sessions and the account shut', async () => {
        const gus = await freshUser('Gus');
        const elsewhere = await signIn(gus.email);
        await requireTwoFactor(true);
        const body = { password: PASSWORD, method: 'totp' };
        expect((await sendJson(gus.sessionToken, 'POST', '/auth/two-factor/enable', body)).status).toBe(200);
        const wrong = await sendJson(gus.sessionToken, 'POST', '/auth/two-factor/verify-totp', { code: 'abcdef' });
        expect(wrong.status).toBe(401);
        expect((await spaceSettings(gus, gus.sessionToken)).status).toBe(403);
        await requireTwoFactor(false);
        expect(await hasSession(elsewhere)).toBe(true);
    });

    test('leaves alone who has 2FA, a guest and a member without a password', async () => {
        const hal = await freshUser('Hal');
        turnOnTwoFactor(hal.id);
        const ivy = await freshUser('Ivy');
        getAuthDrizzleDb().delete(account).where(eq(account.userId, ivy.id)).run();
        const guest = await createTestGuest('Gil');
        await requireTwoFactor(true);
        for (const person of [hal, ivy, guest]) {
            expect(await mustSetUp(person.sessionToken)).toBe(false);
            expect((await getSessionUser(await sessionIdOf(person.sessionToken)))?.id).toBe(person.id);
        }
        expect((await spaceSettings(hal, hal.sessionToken)).status).toBe(200);
        expect((await spaceSettings(ivy, ivy.sessionToken)).status).toBe(200);
    });

    // An open document and an event stream read their session's user every 15 s, and close without one.
    test('gives an open document and an event stream no user', async () => {
        const jan = await freshUser('Jan');
        const id = await sessionIdOf(jan.sessionToken);
        expect((await getSessionUser(id))?.id).toBe(jan.id);
        await requireTwoFactor(true);
        expect(await getSessionUser(id)).toBeNull();
    });

    // A link opens for a visitor, but the browser's session is read first, so it leads to the setup too.
    test('refuses a waiting session where a link would let a visitor in', async () => {
        const kim = await freshUser('Kim');
        const root = await assertJson<{ id: string }>(
            await authedRequest(kim.sessionToken, `/drive/${kim.id}/default/root`),
        );
        const folder = `/drive/${kim.id}/default/folder/${root.id}`;
        expect((await authedRequest(kim.sessionToken, folder)).status).toBe(200);
        await requireTwoFactor(true);
        const waiting = await authedRequest(kim.sessionToken, folder);
        expect([waiting.status, waiting.headers.get('cache-control')]).toEqual([403, null]);
        expect(await waiting.text()).toContain(REFUSAL);
    });

    test('a mail app keeps its app password', async () => {
        const liv = await freshUser('Liv');
        const { key } = await auth.api.createApiKey({
            body: { name: 'phone' },
            headers: { cookie: `better-auth.session_token=${liv.sessionToken}` },
        });
        await requireTwoFactor(true);
        expect((await verifyProtocolAuth(liv.email, key, 'mail')).id).toBe(liv.id);
    });

    test('turning 2FA off again shuts the session until a new setup', async () => {
        const mia = await freshUser('Mia');
        await requireTwoFactor(true);
        const token = await setUpOverHttp(mia.sessionToken);
        const disabled = await sendJson(token, 'POST', '/auth/two-factor/disable', { password: PASSWORD });
        expect(disabled.status).toBe(200);
        const after = extractSessionToken(disabled.headers);
        expect((await spaceSettings(mia, after)).status).toBe(403);
        expect((await spaceSettings(mia, await setUpOverHttp(after))).status).toBe(200);
    });

    describe('the setting', () => {
        const put = (token: string, on: boolean) =>
            sendJson(token, 'PUT', '/settings/server', { security: { requireTwoFactor: on } });

        test('is off by default, and the owner turns it on only with 2FA of their own', async () => {
            const { id, sessionToken } = ctx.alice.user;
            const settings = await assertJson<ServerSettingsView>(
                await authedRequest(sessionToken, '/settings/server'),
            );
            expect(settings.security.requireTwoFactor).toBe(false);

            const refused = await put(sessionToken, true);
            expect(refused.status).toBe(400);
            expect(await refused.text()).toBe('Turn on two-factor authentication for your own account first');
            expect(getServerSettings().security.requireTwoFactor).toBe(false);

            turnOnTwoFactor(id);
            try {
                const before = securityLogLines().length;
                expect((await put(sessionToken, true)).status).toBe(200);
                expect(getServerSettings().security.requireTwoFactor).toBe(true);
                const [line] = securityLogLinesSince(before, { kind: 'admin', action: 'settings.changed' });
                expect(line?.['changed']).toEqual({ 'security.requireTwoFactor': true });
                expect((await put(sessionToken, false)).status).toBe(200);
            } finally {
                turnOffTwoFactor(id);
            }
            expect(twoFactorState(id)).toEqual({ enabled: false, secrets: 0 });
        });

        test("is the owner's alone", async () => {
            expect((await put(ctx.bob.user.sessionToken, true)).status).toBe(403);
            expect(getServerSettings().security.requireTwoFactor).toBe(false);
        });
    });
});
