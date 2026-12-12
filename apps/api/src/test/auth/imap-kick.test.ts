import type { Mock } from 'bun:test';
import { afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { createOTP } from '@better-auth/utils/otp';
import { eq } from 'drizzle-orm';
import { account, user as userSchema } from '../../../auth-schema';
import { auth, getAuthDrizzleDb } from '../../lib/auth/auth';
import { verifyProtocolAuth } from '../../lib/auth/protocol-auth';
import { getUserHomePath } from '../../lib/config/paths';
import { getHome } from '../../lib/home';
import { kickImap } from '../../lib/mail/dovecot';
import { getUserById } from '../../lib/user';
import { deleteUserCompletely } from '../../lib/user/delete-user';
import { getLogins, isSsoLogin } from '../../lib/user/member';
import { restoreEnvAfterEach } from '../env-test-helpers';
import type { TestContext, TestUser } from '../setup';
import { authedRequest, createTestGuest, createTestUser, getTestContext, hasSession, present, signsIn } from '../setup';
import {
    cookiesOf,
    PASSWORD,
    setUpTotp,
    signedInBrowser,
    signInTrusted,
    trustDevice,
    trustedDevices,
} from '../two-factor-test-helpers';

const DOVECOT = 'http://dovecot:8080';
const KEY = 'test-doveadm-key';
const NO_SESSION = '[["error",{"type":"exitCode","exitCode":68},"kick"]]';

type Kick = { url: string; authorization: string | null; body: unknown; signal: boolean; seen: unknown };

let ctx: TestContext;
let kicks: Kick[];
let fetchSpy: Mock<typeof fetch>;
let errors: Mock<typeof console.error>;
// What the fake doveadm answers; a test swaps it for a refusal, an error reply or a throw.
let doveadm: () => Promise<Response>;
// What a test reads at the moment of the kick, to prove the change was already made.
let atKick: () => Promise<unknown>;

restoreEnvAfterEach(['MAIL_ENABLED', 'DOVEADM_API_KEY']);

beforeAll(async () => {
    ctx = await getTestContext();
});

beforeEach(() => {
    process.env['DOVEADM_API_KEY'] = KEY;
    delete process.env['MAIL_ENABLED'];
    kicks = [];
    doveadm = async () => new Response('[["doveadmResponse",[],"kick"]]', { status: 200 });
    atKick = async () => undefined;
    const realFetch = globalThis.fetch;
    const fake = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const url = input instanceof Request ? input.url : String(input);
        if (!url.startsWith(DOVECOT)) return realFetch(input, init);
        kicks.push({
            url,
            authorization: new Headers(init?.headers).get('Authorization'),
            body: JSON.parse(String(init?.body)),
            signal: init?.signal instanceof AbortSignal,
            seen: await atKick(),
        });
        return doveadm();
    };
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(Object.assign(fake, { preconnect: realFetch.preconnect }));
    errors = spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
    fetchSpy.mockRestore();
    errors.mockRestore();
});

function address(local: string): string {
    return `${local}-${crypto.randomUUID().slice(0, 8)}@test.eigen.is`;
}

async function member(local: string): Promise<TestUser> {
    return createTestUser(address(local), PASSWORD, local);
}

async function appPasswordOf(person: TestUser): Promise<{ id: string; key: string }> {
    return auth.api.createApiKey({
        body: { name: 'phone' },
        headers: { cookie: `better-auth.session_token=${person.sessionToken}` },
    });
}

function post(person: TestUser, path: string, body: object): Promise<Response> {
    return authedRequest(person.sessionToken, path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
}

async function opensImap(email: string, password: string): Promise<boolean> {
    return verifyProtocolAuth(email, password, 'mail').then(
        () => true,
        () => false,
    );
}

describe('kickImap', () => {
    test('posts one kick for the stored address as stored, with the key', async () => {
        const id = (await member('kick-one')).id;
        const stored = `Kick-One-${id}@Test.Eigen.is`;
        getAuthDrizzleDb().update(userSchema).set({ email: stored }).where(eq(userSchema.id, id)).run();
        const person = present(await getUserById(id), 'the member');
        await kickImap(person);
        expect(kicks).toEqual([
            {
                url: `${DOVECOT}/doveadm/v1`,
                authorization: `X-Dovecot-API ${Buffer.from(KEY).toString('base64')}`,
                body: [['kick', { mask: stored }, 'kick']],
                signal: true,
                seen: undefined,
            },
        ]);
        expect(errors).not.toHaveBeenCalled();
    });

    test('sends nothing when mail is off', async () => {
        process.env['MAIL_ENABLED'] = '0';
        const person = present(await getUserById((await member('kick-off')).id), 'the member');
        await kickImap(person);
        expect(kicks).toEqual([]);
    });

    test('sends nothing without a key', async () => {
        delete process.env['DOVEADM_API_KEY'];
        const person = present(await getUserById((await member('kick-nokey')).id), 'the member');
        await kickImap(person);
        expect(kicks).toEqual([]);
        expect(errors).not.toHaveBeenCalled();
    });

    test('a refusal, an error reply or a throw costs one log line, never the caller', async () => {
        const person = present(await getUserById((await member('kick-fails')).id), 'the member');
        const failures: (() => Promise<Response>)[] = [
            async () => new Response('oops', { status: 500 }),
            async () => new Response('[["error",{"type":"exitCode","exitCode":75},"kick"]]', { status: 200 }),
            async () => {
                throw new Error('connect ECONNREFUSED');
            },
        ];
        for (const failure of failures) {
            errors.mockClear();
            doveadm = failure;
            await kickImap(person);
            expect(errors).toHaveBeenCalledTimes(1);
            const logged = errors.mock.calls[0]?.map(String).join(' ') ?? '';
            expect(logged).toContain(person.id);
            expect(logged).not.toContain(person.email);
        }
    });

    test('a kick that finds no session is not an error', async () => {
        doveadm = async () => new Response(NO_SESSION, { status: 200 });
        const person = present(await getUserById((await member('kick-none')).id), 'the member');
        await kickImap(person);
        expect(kicks.length).toBe(1);
        expect(errors).not.toHaveBeenCalled();
    });
});

describe('ending access kicks IMAP after the change', () => {
    test('Reset password, once the app password, the trusted browser, the SSO login and the old password are gone', async () => {
        const dana = await member('kick-reset');
        const appPassword = await appPasswordOf(dana);
        trustDevice(dana.id);
        const now = new Date();
        getAuthDrizzleDb()
            .insert(account)
            .values({
                id: crypto.randomUUID(),
                accountId: crypto.randomUUID(),
                providerId: `stub-${crypto.randomUUID()}`,
                userId: dana.id,
                createdAt: now,
                updatedAt: now,
            })
            .run();
        atKick = async () => ({
            appPassword: await opensImap(dana.email, appPassword.key),
            trusted: trustedDevices(dana.id),
            ssoLogins: getLogins(dana.id).filter(isSsoLogin),
            oldPassword: await signsIn(dana.email, PASSWORD),
        });

        const res = await authedRequest(ctx.alice.user.sessionToken, `/settings/user/${dana.id}/password`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ password: 'new-password-1' }),
        });
        expect(res.status).toBe(200);
        expect(kicks.map((kick) => kick.seen)).toEqual([
            { appPassword: false, trusted: [], ssoLogins: [], oldPassword: false },
        ]);
        expect(kicks[0]?.body).toEqual([['kick', { mask: dana.email }, 'kick']]);
    });

    test('Sign out everywhere, once the sessions, app passwords and trusted browsers are gone', async () => {
        const lea = await member('kick-everywhere');
        const appPassword = await appPasswordOf(lea);
        trustDevice(lea.id);
        atKick = async () => ({
            session: await hasSession(lea.sessionToken),
            appPassword: await opensImap(lea.email, appPassword.key),
            trusted: trustedDevices(lea.id),
        });

        const res = await authedRequest(ctx.alice.user.sessionToken, `/settings/user/${lea.id}/sign-ins`, {
            method: 'DELETE',
        });
        expect(res.status).toBe(200);
        expect(kicks.map((kick) => kick.seen)).toEqual([{ session: false, appPassword: false, trusted: [] }]);
        expect(kicks[0]?.body).toEqual([['kick', { mask: lea.email }, 'kick']]);
    });

    test('Deactivate, once the column and the sessions changed, and Reactivate kicks nothing', async () => {
        const mo = await member('kick-deactivate');
        const appPassword = await appPasswordOf(mo);
        atKick = async () => ({
            session: await hasSession(mo.sessionToken),
            password: await opensImap(mo.email, PASSWORD),
            appPassword: await opensImap(mo.email, appPassword.key),
        });
        const setActive = (active: boolean) =>
            authedRequest(ctx.alice.user.sessionToken, `/settings/user/${mo.id}/active`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ active }),
            });

        expect((await setActive(false)).status).toBe(200);
        expect(kicks.map((kick) => kick.seen)).toEqual([{ session: false, password: false, appPassword: false }]);
        expect(kicks[0]?.body).toEqual([['kick', { mask: mo.email }, 'kick']]);
        kicks = [];
        expect((await setActive(true)).status).toBe(200);
        expect(kicks).toEqual([]);
    });

    test('deleting an app password, once it stops working', async () => {
        const erin = await member('kick-key');
        const appPassword = await appPasswordOf(erin);
        atKick = () => opensImap(erin.email, appPassword.key);

        const res = await post(erin, '/auth/api-key/delete', { keyId: appPassword.id });
        expect(res.status).toBe(200);
        expect(kicks.map((kick) => kick.seen)).toEqual([false]);
    });

    test('turning an app password off, once it stops working, and renaming one kicks nothing', async () => {
        const kim = await member('kick-disable');
        const appPassword = await appPasswordOf(kim);
        atKick = () => opensImap(kim.email, appPassword.key);

        const renamed = await post(kim, '/auth/api-key/update', { keyId: appPassword.id, name: 'tablet' });
        expect(renamed.status).toBe(200);
        expect(kicks).toEqual([]);
        const disabled = await post(kim, '/auth/api-key/update', { keyId: appPassword.id, enabled: false });
        expect(disabled.status).toBe(200);
        expect(kicks.map((kick) => kick.seen)).toEqual([false]);
    });

    test('changing the password, once the old one stops working', async () => {
        const finn = await member('kick-change');
        atKick = () => opensImap(finn.email, PASSWORD);

        const res = await post(finn, '/auth/change-password', {
            currentPassword: PASSWORD,
            newPassword: 'a-new-password-1',
        });
        expect(res.status).toBe(200);
        expect(kicks.map((kick) => kick.seen)).toEqual([false]);
    });

    test('turning 2FA on, once the account password no longer opens IMAP', async () => {
        const gina = await member('kick-2fa');
        atKick = () => opensImap(gina.email, PASSWORD);

        await setUpTotp(signedInBrowser(gina));
        expect(kicks.map((kick) => kick.seen)).toEqual([false]);
    });

    // better-auth runs the delete hook before it drops the password, so a mail app that reconnects is refused only once
    // the home's deletion mark is set, just after the kick. The moment between is accepted.
    test('deleting a user, before the home goes', async () => {
        const jo = await member('kick-delete');
        await getHome(jo.id);
        const homePath = getUserHomePath(jo.id);
        atKick = async () => existsSync(homePath);

        const res = await authedRequest(ctx.alice.user.sessionToken, `/settings/user/${jo.id}`, { method: 'DELETE' });
        expect(res.status).toBe(200);
        expect(kicks.map((kick) => kick.seen)).toEqual([true]);
        expect(kicks[0]?.body).toEqual([['kick', { mask: jo.email }, 'kick']]);
        expect(existsSync(homePath)).toBe(false);
    });

    test('deleting a guest kicks nothing, since a guest has no mailbox here', async () => {
        const guest = await createTestGuest('kick-guest');
        await deleteUserCompletely(guest.id);
        expect(await getUserById(guest.id)).toBeNull();
        expect(kicks).toEqual([]);
    });

    test('what leaves IMAP as it was kicks nothing', async () => {
        const hugo = await member('kick-nothing');
        const browser = signedInBrowser(hugo);
        const secret = await setUpTotp(browser);
        const ivy = await member('kick-nothing-ivy');
        kicks = [];

        // better-auth takes a signed-in code check with 2FA already on.
        await auth.api.verifyTOTP({ body: { code: await createOTP(secret).totp() }, headers: cookiesOf(browser) });
        await signInTrusted(new Map(), hugo.email, secret);
        const removed = await authedRequest(ctx.alice.user.sessionToken, `/settings/user/${hugo.id}/two-factor`, {
            method: 'DELETE',
        });
        expect(removed.status).toBe(200);
        const wrongCurrent = await post(ivy, '/auth/change-password', {
            currentPassword: 'not-the-password',
            newPassword: 'a-new-password-1',
        });
        expect(wrongCurrent.status).toBe(400);
        const unknownKey = await post(ivy, '/auth/api-key/delete', { keyId: crypto.randomUUID() });
        expect(unknownKey.status).toBe(404);
        const unknownDisable = await post(ivy, '/auth/api-key/update', { keyId: crypto.randomUUID(), enabled: false });
        expect(unknownDisable.status).toBe(404);
        await appPasswordOf(ivy);

        expect(kicks).toEqual([]);
    });
});
