// With "Require two-factor authentication" on, a session whose account has a password and no 2FA opens nothing but the
// 2FA setup, on Eigen's routes and better-auth's own, over HTTP as a browser asks.
import { afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { base32 } from '@better-auth/utils/base32';
import { createOTP } from '@better-auth/utils/otp';
import type { ServerSettingsView } from '@workspace/lib/types/settings';
import { eq } from 'drizzle-orm';
import { account, session, twoFactor } from '../../../auth-schema';
import { app } from '../../app';
import { auth, getAuthDrizzleDb } from '../../lib/auth/auth';
import { ensureAuthSchemaColumns } from '../../lib/auth/auth-schema-columns';
import { verifyProtocolAuth } from '../../lib/auth/protocol-auth';
import { getServerSettings, updateServerSettings } from '../../lib/config/server-settings';
import { getSessionUser } from '../../lib/user';
import { securityLogLines, securityLogLinesSince } from '../security-log-test-helpers';
import type { TestContext, TestUser } from '../setup';
import {
    assertJson,
    authedRequest,
    createTestGuest,
    createTestUser,
    extractSessionToken,
    freshAddress,
    getTestContext,
    hasSession,
    sendJson,
    sessionIdOf,
} from '../setup';
import { LOGIN_PAGE } from '../sso-test-helpers';
import { PASSWORD, turnOffTwoFactor, turnOnTwoFactor, twoFactorState } from '../two-factor-test-helpers';

const REFUSAL = 'Set up two-factor authentication first';

type SessionAnswer = { user: { id: string; mustSetUpTwoFactor?: boolean } };

const requireTwoFactor = (on: boolean) => updateServerSettings({ security: { requireTwoFactor: on } });
const spaceSettings = ({ id }: TestUser, token: string) => authedRequest(token, `/space/${id}/settings`);
const member = (name: string) => createTestUser(freshAddress(name.toLowerCase()), PASSWORD, name);

async function signIn(email: string, token?: string): Promise<string> {
    const res = await app.handle(
        new Request('http://localhost/auth/sign-in/email', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(token && { cookie: `better-auth.session_token=${token}` }),
            },
            body: JSON.stringify({ email, password: PASSWORD }),
        }),
    );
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

async function mustSetUp(token: string): Promise<boolean | undefined> {
    const answer = await assertJson<SessionAnswer>(await authedRequest(token, '/auth/get-session'));
    return answer.user.mustSetUpTwoFactor;
}

describe('a server that requires 2FA', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    afterEach(() => requireTwoFactor(false));

    test('shuts a session signed in before, and turning it off opens it again', async () => {
        const ada = await member('Ada');
        expect((await spaceSettings(ada, ada.sessionToken)).status).toBe(200);
        expect(await mustSetUp(ada.sessionToken)).toBeUndefined();

        await requireTwoFactor(true);
        const refused = await spaceSettings(ada, ada.sessionToken);
        expect(refused.status).toBe(403);
        expect(await refused.text()).toBe(REFUSAL);
        expect(await mustSetUp(ada.sessionToken)).toBe(true);

        await requireTwoFactor(false);
        expect((await spaceSettings(ada, ada.sessionToken)).status).toBe(200);
        expect(await mustSetUp(ada.sessionToken)).toBeUndefined();
    });

    test("refuses better-auth's own routes, but for the setup and signing in or out", async () => {
        const ben = await member('Ben');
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
        ];
        for (const [method, path, body] of refused) {
            const res = body
                ? await sendJson(ben.sessionToken, method, path, body)
                : await authedRequest(ben.sessionToken, path);
            expect([path, res.status, (await res.json()).message]).toEqual([path, 403, REFUSAL]);
        }

        // Another account signs in over the waiting one.
        const cat = await member('Cat');
        expect(await hasSession(await signIn(cat.email, ben.sessionToken))).toBe(true);
        expect((await sendJson(ben.sessionToken, 'POST', '/auth/sign-out', {})).status).toBe(200);
        expect(await hasSession(ben.sessionToken)).toBe(false);
    });

    test('the setup opens the account in this browser, and ends its other sessions', async () => {
        const dan = await member('Dan');
        const elsewhere = await signIn(dan.email);
        const other = await member('Eve');
        await requireTwoFactor(true);

        const token = await setUpOverHttp(dan.sessionToken);
        expect((await spaceSettings(dan, token)).status).toBe(200);
        expect(await mustSetUp(token)).toBeUndefined();
        expect(await hasSession(elsewhere)).toBe(false);
        expect(await hasSession(other.sessionToken)).toBe(true);
    });

    test('2FA turned on while nobody requires it ends the other sessions too', async () => {
        const fay = await member('Fay');
        const elsewhere = await signIn(fay.email);
        const token = await setUpOverHttp(fay.sessionToken);
        expect(await hasSession(token)).toBe(true);
        expect(await hasSession(elsewhere)).toBe(false);
    });

    test('a password sign-in that runs while 2FA turns on asks for the code too', async () => {
        const ned = await member('Ned');
        const sessionsOf = () =>
            getAuthDrizzleDb().select({ id: session.id }).from(session).where(eq(session.userId, ned.id)).all();
        const before = sessionsOf();
        const { password } = await auth.$context;
        const verify = spyOn(password, 'verify').mockImplementation(async () => {
            turnOnTwoFactor(ned.id);
            return true;
        });
        const res = await sendJson('', 'POST', '/auth/sign-in/email', { email: ned.email, password: PASSWORD });
        verify.mockRestore();
        expect(await res.json()).toMatchObject({ twoFactorRedirect: true });
        expect(sessionsOf()).toEqual(before);
    });

    // An older better-auth kept the secret of a setup nobody finished, in a row without "verified".
    test('a setup left unfinished before an update does not block the required one', async () => {
        const oda = await member('Oda');
        const pim = await member('Pim');
        const db = getAuthDrizzleDb();
        turnOnTwoFactor(pim.id);
        db.insert(twoFactor)
            .values({ id: crypto.randomUUID(), secret: 'old', backupCodes: 'old', userId: oda.id })
            .run();
        db.update(twoFactor).set({ verified: null }).where(eq(twoFactor.userId, pim.id)).run();
        ensureAuthSchemaColumns(db.$client);
        expect(twoFactorState(pim.id)).toEqual({ enabled: true, secrets: 1 });
        await requireTwoFactor(true);
        expect((await spaceSettings(oda, await setUpOverHttp(oda.sessionToken))).status).toBe(200);
    });

    test('a waiting session may start an SSO sign-in and come back from one', async () => {
        const pia = await member('Pia');
        await requireTwoFactor(true);
        const start = { domain: 'nowhere.example', callbackURL: LOGIN_PAGE, errorCallbackURL: LOGIN_PAGE };
        expect((await sendJson(pia.sessionToken, 'POST', '/auth/sign-in/sso', start)).status).toBe(404);
        const back = await authedRequest(pia.sessionToken, '/auth/sso/callback/nobody?code=x&state=y');
        expect(back.status).toBe(302);
    });

    test('a wrong code keeps the other sessions and the account shut', async () => {
        const gus = await member('Gus');
        const elsewhere = await signIn(gus.email);
        await requireTwoFactor(true);
        const body = { password: PASSWORD, method: 'totp' };
        expect((await sendJson(gus.sessionToken, 'POST', '/auth/two-factor/enable', body)).status).toBe(200);
        const wrong = await sendJson(gus.sessionToken, 'POST', '/auth/two-factor/verify-totp', { code: 'abcdef' });
        expect(wrong.status).toBe(401);
        expect(await hasSession(elsewhere)).toBe(true);
        expect((await spaceSettings(gus, gus.sessionToken)).status).toBe(403);
    });

    test('leaves alone who has 2FA, a guest and a member without a password', async () => {
        const hal = await member('Hal');
        turnOnTwoFactor(hal.id);
        const ivy = await member('Ivy');
        getAuthDrizzleDb().delete(account).where(eq(account.userId, ivy.id)).run();
        const guest = await createTestGuest('Gil');
        await requireTwoFactor(true);
        for (const person of [hal, ivy, guest]) {
            expect(await mustSetUp(person.sessionToken)).toBeUndefined();
            expect((await getSessionUser(await sessionIdOf(person.sessionToken)))?.id).toBe(person.id);
        }
        expect((await spaceSettings(hal, hal.sessionToken)).status).toBe(200);
        expect((await spaceSettings(ivy, ivy.sessionToken)).status).toBe(200);
    });

    // An open document and an event stream read their session's user every 15 s, and close without one.
    test('gives an open document and an event stream no user', async () => {
        const jan = await member('Jan');
        const id = await sessionIdOf(jan.sessionToken);
        expect((await getSessionUser(id))?.id).toBe(jan.id);
        await requireTwoFactor(true);
        expect(await getSessionUser(id)).toBeNull();
    });

    test('a waiting session opens a link as a visitor does, so not its own closed file', async () => {
        const kim = await member('Kim');
        const root = await assertJson<{ id: string }>(
            await authedRequest(kim.sessionToken, `/drive/${kim.id}/default/root`),
        );
        const folder = `/drive/${kim.id}/default/folder/${root.id}`;
        expect((await authedRequest(kim.sessionToken, folder)).status).toBe(200);
        const asVisitor = await app.handle(new Request(`http://localhost${folder}`));
        await requireTwoFactor(true);
        const waiting = await authedRequest(kim.sessionToken, folder);
        expect([waiting.status, await waiting.text()]).toEqual([asVisitor.status, await asVisitor.text()]);
    });

    test('a mail app keeps its app password', async () => {
        const liv = await member('Liv');
        const { key } = await auth.api.createApiKey({
            body: { name: 'phone' },
            headers: { cookie: `better-auth.session_token=${liv.sessionToken}` },
        });
        await requireTwoFactor(true);
        expect((await verifyProtocolAuth(liv.email, key, 'mail')).id).toBe(liv.id);
    });

    test('turning 2FA off again shuts the session until a new setup', async () => {
        const mia = await member('Mia');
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
