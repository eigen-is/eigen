import type { Mock } from 'bun:test';
import { afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { cpSync, existsSync } from 'node:fs';
import { basename } from 'node:path';
import { createOTP } from '@better-auth/utils/otp';
import { teamOwnerId } from '@workspace/lib/types/owner';
import type { TeamAddress } from '@workspace/lib/types/settings';
import { PRE_RESTORE_SUFFIX } from '@workspace/lib/validation';
import { eq } from 'drizzle-orm';
import { account, user as userSchema } from '../../../auth-schema';
import { auth, getAuthDrizzleDb } from '../../lib/auth/auth';
import { verifyProtocolAuth } from '../../lib/auth/protocol-auth';
import { restoreSafetyCopy } from '../../lib/backup/restore';
import { getTeamHomePath, getUserHomePath } from '../../lib/config/paths';
import { getPublicConfig, updateServerConfig } from '../../lib/config/server-config';
import { evictHome, getHome } from '../../lib/home';
import { kickImap, kickTeam } from '../../lib/mail/dovecot';
import { getUserById } from '../../lib/user';
import { deleteUserCompletely } from '../../lib/user/delete-user';
import { getLogins, isSsoLogin } from '../../lib/user/member';
import { restoreEnvAfterEach } from '../env-test-helpers';
import type { TestContext, TestUser } from '../setup';
import {
    addMember,
    app,
    assertJson,
    authedRequest,
    call,
    createTeam,
    createTestGuest,
    createTestUser,
    getTestContext,
    hasSession,
    newDomain,
    present,
    signsIn,
} from '../setup';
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

// Every member signs in to a team mailbox as its address, so ending one's sessions there disconnects them all, and the
// others' apps sign in again.
describe('ending access to a team mailbox kicks its address', () => {
    let teamId: string;
    let mailbox: string;
    let mia: TestUser;
    let phone: { id: string; key: string };

    beforeEach(async () => {
        const { orgId } = getPublicConfig();
        await call(ctx.alice.user, 'POST', '/auth/organization/set-active', { organizationId: orgId });
        teamId = await createTeam(ctx, orgId, 'Kicked Team');
        mailbox = address('kick-team');
        await setAddress({ address: mailbox, mailbox: true, internalOnly: false });
        mia = await member('kick-mia');
        await addMember(ctx, teamId, mia.id);
        phone = await appPasswordOf(mia);
        kicks = [];
        atKick = opensTeam;
    });

    async function setAddress(wanted: TeamAddress): Promise<void> {
        await assertJson(await call(ctx.alice.user, 'PUT', `/team/${teamOwnerId(teamId)}/address`, wanted));
    }

    // Whether Dovecot would let mia's phone back in to the team mailbox at that moment.
    async function opensTeam(): Promise<boolean> {
        const res = await app.handle(
            new Request('http://localhost/internal/auth/verify', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email: mailbox, password: phone.key }),
            }),
        );
        return res.status === 200;
    }

    const masks = () => kicks.map((kick) => JSON.parse(JSON.stringify(kick.body))[0][1].mask);

    test("kickImap kicks the person's own address and each team mailbox they are in, a team on copies not", async () => {
        const { orgId } = getPublicConfig();
        const copies = await createTeam(ctx, orgId, 'Copies Team');
        await addMember(ctx, copies, mia.id);
        const wanted = { address: address('kick-copies'), mailbox: false, internalOnly: false };
        await assertJson(await call(ctx.alice.user, 'PUT', `/team/${teamOwnerId(copies)}/address`, wanted));
        await kickImap(present(await getUserById(mia.id), 'the member'));
        expect(masks().toSorted()).toEqual([mia.email, mailbox].toSorted());
    });

    test('a member without a mailbox of their own here loses only the team sessions', async () => {
        const domain = newDomain();
        await updateServerConfig({ memberDomains: { [domain]: true } });
        const jan = await createTestUser(`jan@${domain}`, PASSWORD, 'Jan Elsewhere');
        await addMember(ctx, teamId, jan.id);
        await kickImap(present(await getUserById(jan.id), 'the member'));
        expect(masks()).toEqual([mailbox]);
    });

    test('a kick that fails logs the team and not its address', async () => {
        doveadm = async () => new Response('oops', { status: 500 });
        await kickTeam(teamId);
        const logged = errors.mock.calls.map((args) => args.map(String).join(' ')).join('\n');
        expect(logged).toContain(teamOwnerId(teamId));
        expect(logged).not.toContain(mailbox);
    });

    test('deleting an app password, once it stops working', async () => {
        await assertJson(await call(mia, 'POST', '/auth/api-key/delete', { keyId: phone.id }));
        expect(masks().toSorted()).toEqual([mia.email, mailbox].toSorted());
        expect(kicks.map((kick) => kick.seen)).toEqual([false, false]);
    });

    test('Deactivate, once the column changed', async () => {
        await assertJson(await call(ctx.alice.user, 'PUT', `/settings/user/${mia.id}/active`, { active: false }));
        expect(masks().toSorted()).toEqual([mia.email, mailbox].toSorted());
        expect(kicks.map((kick) => kick.seen)).toEqual([false, false]);
    });

    test('removing a member, once the row is gone, and adding one kicks nothing', async () => {
        const body = { teamId, userId: mia.id };
        await assertJson(await call(ctx.alice.user, 'POST', '/auth/organization/remove-team-member', body));
        expect(masks()).toEqual([mailbox]);
        expect(kicks[0]?.seen).toBe(false);
        kicks = [];
        await addMember(ctx, teamId, mia.id);
        expect(kicks).toEqual([]);
    });

    test('removing a member of a team on copies kicks nothing', async () => {
        await setAddress({ address: mailbox, mailbox: false, internalOnly: false });
        kicks = [];
        const body = { teamId, userId: mia.id };
        await assertJson(await call(ctx.alice.user, 'POST', '/auth/organization/remove-team-member', body));
        expect(kicks).toEqual([]);
    });

    const endings: [string, (current: string) => TeamAddress][] = [
        ['turning the mailbox off', (current) => ({ address: current, mailbox: false, internalOnly: false })],
        ['clearing the address', () => ({ address: null, mailbox: false, internalOnly: false })],
        ['a new address', () => ({ address: address('kick-new'), mailbox: true, internalOnly: false })],
        ['a new address on copies', () => ({ address: address('kick-new'), mailbox: false, internalOnly: false })],
    ];
    for (const [name, wanted] of endings) {
        test(`${name} kicks the old address, once the row is written`, async () => {
            await setAddress(wanted(mailbox));
            expect(masks()).toEqual([mailbox]);
            expect(kicks[0]?.seen).toBe(false);
        });
    }

    test('saving the same mailbox again, and turning one on, kicks nothing', async () => {
        await setAddress({ address: mailbox, mailbox: true, internalOnly: false });
        expect(kicks).toEqual([]);
        await setAddress({ address: mailbox, mailbox: false, internalOnly: false });
        kicks = [];
        await setAddress({ address: mailbox, mailbox: true, internalOnly: false });
        expect(kicks).toEqual([]);
    });

    test('deleting the team, before its home goes, and a login after it fails', async () => {
        await getHome(teamOwnerId(teamId));
        const homePath = getTeamHomePath(teamId);
        atKick = async () => existsSync(homePath);
        const body = { teamId, organizationId: getPublicConfig().orgId };
        await assertJson(await call(ctx.alice.user, 'POST', '/auth/organization/remove-team', body));
        expect(masks()).toEqual([mailbox]);
        expect(kicks[0]?.seen).toBe(true);
        expect(existsSync(homePath)).toBe(false);
        expect(await opensTeam()).toBe(false);
    });

    test('deleting a member kicks their own address before the home goes, and the team once their app password is gone', async () => {
        await getHome(mia.id);
        const homePath = getUserHomePath(mia.id);
        atKick = async () => ({ home: existsSync(homePath), team: await opensTeam() });
        await assertJson(await call(ctx.alice.user, 'DELETE', `/settings/user/${mia.id}`));
        expect(masks()).toEqual([mia.email, mailbox]);
        expect(kicks.map((kick) => kick.seen)).toEqual([
            { home: true, team: true },
            { home: false, team: false },
        ]);
    });

    test("restoring a member's home kicks their own address and no team's", async () => {
        await getHome(mia.id);
        await evictHome(mia.id);
        const copy = `${getUserHomePath(mia.id)}${PRE_RESTORE_SUFFIX}20200101-000000`;
        cpSync(getUserHomePath(mia.id), copy, { recursive: true });
        await restoreSafetyCopy(mia.id, basename(copy), `kick-member-${crypto.randomUUID()}`);
        expect(masks()).toEqual([mia.email]);
    });

    test("restoring the team's home, once it refuses new logins", async () => {
        const ownerId = teamOwnerId(teamId);
        await getHome(ownerId);
        await evictHome(ownerId);
        const copy = `${getTeamHomePath(teamId)}${PRE_RESTORE_SUFFIX}20200101-000000`;
        cpSync(getTeamHomePath(teamId), copy, { recursive: true });
        await restoreSafetyCopy(ownerId, basename(copy), `kick-team-${crypto.randomUUID()}`);
        expect(masks()).toEqual([mailbox]);
        expect(kicks[0]?.seen).toBe(false);
        expect(await opensTeam()).toBe(true);
    });
});
