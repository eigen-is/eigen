import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import * as dns from 'node:dns/promises';
import { and, eq } from 'drizzle-orm';
import { account, member as memberSchema, teamMember, user as userSchema } from '../../../auth-schema';
import { auth, getAuthDrizzleDb } from '../../lib/auth/auth';
import { verifyProtocolAuth } from '../../lib/auth/protocol-auth';
import { getServerConfig, updateServerConfig } from '../../lib/config/server-config';
import { getUserByEmail } from '../../lib/user';
import type { TestContext } from '../setup';
import {
    authedRequest,
    createTestUser,
    extractSessionToken,
    firstMountId,
    getTestContext,
    hasSession,
    rejectionOf,
    signsIn,
} from '../setup';
import {
    loginsOf,
    mark,
    refusal,
    registerProvider,
    setOrgRole,
    signInAs,
    startLoginSystem,
    startSignIn,
} from '../sso-test-helpers';
import { SSO_STUB_ORIGIN } from '../test-env';

function post(sessionToken: string, path: string, body: object): Promise<Response> {
    return authedRequest(sessionToken, `/auth${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
}

describe('signing in through a login system', () => {
    let ctx: TestContext;
    let stub: ReturnType<typeof Bun.serve>;
    let domain: string;
    let providerId: string;

    const ownerHeaders = () => new Headers({ cookie: `better-auth.session_token=${ctx.alice.user.sessionToken}` });

    function register(id: string, onDomain: string, issuer = SSO_STUB_ORIGIN) {
        return registerProvider(ctx.alice.user.sessionToken, id, onDomain, issuer);
    }

    // The DNS step of the owner routes: the plugin proves the domain, then the domain becomes a member domain.
    async function prove(id: string, onDomain: string): Promise<void> {
        const { domainVerificationToken } = await auth.api.requestDomainVerification({
            body: { providerId: id },
            headers: ownerHeaders(),
        });
        const lookup = spyOn(dns, 'resolveTxt').mockResolvedValue([[domainVerificationToken]]);
        try {
            await auth.api.verifyDomain({ body: { providerId: id }, headers: ownerHeaders() });
        } finally {
            lookup.mockRestore();
        }
        await updateServerConfig({ memberDomains: { [onDomain]: true } });
    }

    beforeAll(async () => {
        stub = startLoginSystem();
        ctx = await getTestContext();
        domain = `stub-${crypto.randomUUID()}.com`;
        providerId = crypto.randomUUID();
        await register(providerId, domain);
        await prove(providerId, domain);
    });

    function promote(userId: string, how: string, role: 'admin' | 'member' = 'admin'): Promise<Response> {
        if (how === 'user.role') {
            return post(ctx.alice.user.sessionToken, '/admin/set-role', {
                userId,
                role: role === 'admin' ? 'admin' : 'user',
            });
        }
        const row = getAuthDrizzleDb().select().from(memberSchema).where(eq(memberSchema.userId, userId)).get();
        return post(ctx.alice.user.sessionToken, '/organization/update-member-role', {
            memberId: row?.id,
            role,
            organizationId: getServerConfig()?.orgId,
        });
    }

    afterAll(() => stub.stop(true));

    test('a first sign-in makes a member of the default team, whose first request works', async () => {
        const email = `jan-${crypto.randomUUID()}@${domain}`;
        const res = await signInAs(providerId, { sub: crypto.randomUUID(), email, name: 'Jan Stub' });
        expect(res.status).toBe(302);
        expect(res.headers.get('location')).toBe('http://localhost/');
        const created = await getUserByEmail(email);
        expect(created?.name).toBe('Jan Stub');
        // An account SSO made signs in by its login, so it needs no mark and gets none.
        expect(created?.emailVerified).toBe(false);
        const defaultTeamId = getServerConfig()?.defaultTeamId ?? '';
        const joined = getAuthDrizzleDb()
            .select()
            .from(teamMember)
            .where(and(eq(teamMember.userId, created?.id ?? ''), eq(teamMember.teamId, defaultTeamId)))
            .all();
        expect(joined).toHaveLength(1);
        expect(await firstMountId(extractSessionToken(res.headers), created?.id ?? '')).toBeString();
    });

    test('a second sign-in as the same person reuses the account', async () => {
        const profile = { sub: crypto.randomUUID(), email: `eva-${crypto.randomUUID()}@${domain}`, name: 'Eva Stub' };
        await signInAs(providerId, profile);
        const res = await signInAs(providerId, profile);
        expect(res.headers.get('location')).toBe('http://localhost/');
        const users = getAuthDrizzleDb().select().from(userSchema).where(eq(userSchema.email, profile.email)).all();
        expect(users).toHaveLength(1);
        expect(loginsOf(users[0].id)).toHaveLength(1);
        const memberships = getAuthDrizzleDb()
            .select()
            .from(memberSchema)
            .where(eq(memberSchema.userId, users[0].id))
            .all();
        expect(memberships).toHaveLength(1);
        const teams = getAuthDrizzleDb().select().from(teamMember).where(eq(teamMember.userId, users[0].id)).all();
        expect(teams).toHaveLength(1);
    });

    test("a login keeps none of the provider's tokens, after a first sign-in, a link and a second sign-in", async () => {
        const tokensOf = (email: string) =>
            getAuthDrizzleDb()
                .select({ access: account.accessToken, refresh: account.refreshToken, id: account.idToken })
                .from(account)
                .innerJoin(userSchema, eq(userSchema.id, account.userId))
                .where(and(eq(userSchema.email, email), eq(account.providerId, providerId)))
                .all();
        const none = [{ access: null, refresh: null, id: null }];
        const ute = { sub: crypto.randomUUID(), email: `ute-${crypto.randomUUID()}@${domain}`, name: 'Ute Stub' };
        await signInAs(providerId, ute);
        expect(tokensOf(ute.email)).toEqual(none);
        const max = { sub: crypto.randomUUID(), email: `max-${crypto.randomUUID()}@${domain}`, name: 'Max' };
        mark((await createTestUser(max.email, 'testpassword123', 'Max')).id);
        expect((await signInAs(providerId, max)).headers.get('location')).toBe('http://localhost/');
        expect(tokensOf(max.email)).toEqual(none);
        await signInAs(providerId, ute);
        expect(tokensOf(ute.email)).toEqual(none);
    });

    test('an existing account is linked only once marked', async () => {
        const email = `ida-${crypto.randomUUID()}@${domain}`;
        const ida = await createTestUser(email, 'testpassword123', 'Ida');
        const profile = { sub: crypto.randomUUID(), email, name: 'Ida' };
        expect(refusal(await signInAs(providerId, profile))).not.toBeNull();
        expect(loginsOf(ida.id).filter((login) => login.providerId === providerId)).toHaveLength(0);
        mark(ida.id);
        expect((await signInAs(providerId, profile)).headers.get('location')).toBe('http://localhost/');
        expect(loginsOf(ida.id).filter((login) => login.providerId === providerId)).toHaveLength(1);
    });

    test('an address off the domain, a second sub and an admin are refused at the callback', async () => {
        const outside = `max-${crypto.randomUUID()}@other.org`;
        const off = await signInAs(providerId, { sub: crypto.randomUUID(), email: outside, name: 'Max' });
        expect(refusal(off)).toBe('address_not_allowed');
        expect(await getUserByEmail(outside)).toBeNull();

        const email = `ole-${crypto.randomUUID()}@${domain}`;
        await signInAs(providerId, { sub: crypto.randomUUID(), email, name: 'Ole' });
        const ole = await getUserByEmail(email);
        mark(ole?.id ?? '');
        const second = await signInAs(providerId, { sub: crypto.randomUUID(), email, name: 'Another Ole' });
        expect(refusal(second)).toBe('account_taken');
        expect(loginsOf(ole?.id ?? '')).toHaveLength(1);

        const adminSub = crypto.randomUUID();
        const adminEmail = `ada-${crypto.randomUUID()}@${domain}`;
        await signInAs(providerId, { sub: adminSub, email: adminEmail, name: 'Ada' });
        const ada = await getUserByEmail(adminEmail);
        setOrgRole(ada?.id ?? '', 'admin');
        const promoted = await signInAs(providerId, { sub: adminSub, email: adminEmail, name: 'Ada' });
        expect(refusal(promoted)).toBe('password_required');
    });

    test('making an SSO member an admin takes their SSO logins, mark, sessions and app passwords, by either role', async () => {
        for (const how of ['user.role', 'org role']) {
            const email = `lea-${crypto.randomUUID()}@${domain}`;
            const sub = crypto.randomUUID();
            const token = extractSessionToken((await signInAs(providerId, { sub, email, name: 'Lea' })).headers);
            const leaId = (await getUserByEmail(email))?.id ?? '';
            mark(leaId);
            const appPassword = await auth.api.createApiKey({
                body: { name: 'phone' },
                headers: { cookie: `better-auth.session_token=${token}` },
            });
            expect(await hasSession(token)).toBe(true);
            const promoted = await promote(leaId, how);
            expect({ how, status: promoted.status }).toEqual({ how, status: 200 });
            expect({ how, alive: await hasSession(token) }).toEqual({ how, alive: false });
            expect(loginsOf(leaId).filter((login) => login.providerId === providerId)).toHaveLength(0);
            const marked = getAuthDrizzleDb()
                .select()
                .from(userSchema)
                .where(eq(userSchema.id, leaId))
                .get()?.emailVerified;
            expect({ how, marked }).toEqual({ how, marked: false });
            await expect(verifyProtocolAuth(email, appPassword.key)).rejects.toThrow('Unauthorized');
            // Marked, the account would link again, so it is the admin guard that refuses it.
            mark(leaId);
            expect(refusal(await signInAs(providerId, { sub, email, name: 'Lea' }))).toBe('password_required');
        }
    });

    test('a marked member made an admin loses the mark and keeps their session, so SSO is refused after a demotion', async () => {
        for (const how of ['user.role', 'org role']) {
            const email = `rui-${crypto.randomUUID()}@${domain}`;
            const rui = await createTestUser(email, 'testpassword123', 'Rui');
            mark(rui.id);
            expect({ how, status: (await promote(rui.id, how)).status }).toEqual({ how, status: 200 });
            expect({ how, marked: (await getUserByEmail(email))?.emailVerified }).toEqual({ how, marked: false });
            expect({ how, alive: await hasSession(rui.sessionToken) }).toEqual({ how, alive: true });
            expect({ how, status: (await promote(rui.id, how, 'member')).status }).toEqual({ how, status: 200 });
            const res = await signInAs(providerId, { sub: crypto.randomUUID(), email, name: 'Rui' });
            expect({ how, refused: refusal(res) }).toEqual({ how, refused: 'account not linked' });
            expect(loginsOf(rui.id).map((login) => login.providerId)).toEqual(['credential']);
        }
    });

    test("a rename clears an admin's mark and keeps their session, so SSO is refused after a demotion", async () => {
        const email = `una-${crypto.randomUUID()}@${domain}`;
        const una = await createTestUser(email, 'testpassword123', 'Una');
        expect((await promote(una.id, 'user.role')).status).toBe(200);
        // No route marks an admin, so the mark is written directly.
        mark(una.id);
        const renamed = await post(ctx.alice.user.sessionToken, '/admin/update-user', {
            userId: una.id,
            data: { name: 'Una Renamed' },
        });
        expect(renamed.status).toBe(200);
        expect((await getUserByEmail(email))?.emailVerified).toBe(false);
        expect(await hasSession(una.sessionToken)).toBe(true);
        expect((await promote(una.id, 'user.role', 'member')).status).toBe(200);
        expect(refusal(await signInAs(providerId, { sub: crypto.randomUUID(), email, name: 'Una' }))).toBe(
            'account not linked',
        );
    });

    test("a change to a member's account keeps their SSO login, session and app password", async () => {
        const email = `pia-${crypto.randomUUID()}@${domain}`;
        const token = extractSessionToken(
            (await signInAs(providerId, { sub: crypto.randomUUID(), email, name: 'Pia' })).headers,
        );
        const piaId = (await getUserByEmail(email))?.id ?? '';
        const appPassword = await auth.api.createApiKey({
            body: { name: 'phone' },
            headers: { cookie: `better-auth.session_token=${token}` },
        });
        const renamed = await post(ctx.alice.user.sessionToken, '/admin/update-user', {
            userId: piaId,
            data: { name: 'Pia Renamed' },
        });
        expect(renamed.status).toBe(200);
        expect(await hasSession(token)).toBe(true);
        expect(loginsOf(piaId).filter((login) => login.providerId === providerId)).toHaveLength(1);
        expect((await verifyProtocolAuth(email, appPassword.key)).id).toBe(piaId);
    });

    test('a promotion whose clean-up failed is cleaned up by the next change to the account', async () => {
        const email = `noa-${crypto.randomUUID()}@${domain}`;
        const token = extractSessionToken(
            (await signInAs(providerId, { sub: crypto.randomUUID(), email, name: 'Noa' })).headers,
        );
        const noaId = (await getUserByEmail(email))?.id ?? '';
        const sessions = spyOn((await auth.$context).internalAdapter, 'deleteUserSessions');
        sessions.mockRejectedValueOnce(new Error('database is locked'));
        try {
            await promote(noaId, 'user.role');
        } finally {
            sessions.mockRestore();
        }
        expect(await hasSession(token)).toBe(true);
        const renamed = await post(ctx.alice.user.sessionToken, '/admin/update-user', {
            userId: noaId,
            data: { name: 'Noa Renamed' },
        });
        expect(renamed.status).toBe(200);
        expect(await hasSession(token)).toBe(false);
        expect(loginsOf(noaId).filter((login) => login.providerId === providerId)).toHaveLength(0);
    });

    test('after a promotion, a later change to the account ends none of its password sessions', async () => {
        const email = `kim-${crypto.randomUUID()}@${domain}`;
        const kim = await createTestUser(email, 'testpassword123', 'Kim');
        mark(kim.id);
        expect(
            (await signInAs(providerId, { sub: crypto.randomUUID(), email, name: 'Kim' })).headers.get('location'),
        ).toBe('http://localhost/');
        expect((await promote(kim.id, 'user.role')).status).toBe(200);
        const password = await createTestUser(email, 'testpassword123', 'Kim');
        const renamed = await post(ctx.alice.user.sessionToken, '/admin/update-user', {
            userId: kim.id,
            data: { name: 'Kim Renamed' },
        });
        expect(renamed.status).toBe(200);
        expect(await hasSession(password.sessionToken)).toBe(true);
    });

    test("an admin's password reset of an SSO member ends what the login gave, and the provider can't sign them in again", async () => {
        const email = `ivo-${crypto.randomUUID()}@${domain}`;
        const sub = crypto.randomUUID();
        const token = extractSessionToken((await signInAs(providerId, { sub, email, name: 'Ivo' })).headers);
        const ivoId = (await getUserByEmail(email))?.id ?? '';
        mark(ivoId);
        const appPassword = await auth.api.createApiKey({
            body: { name: 'phone' },
            headers: { cookie: `better-auth.session_token=${token}` },
        });
        const reset = await authedRequest(ctx.alice.user.sessionToken, `/settings/user/${ivoId}/password`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ password: 'new-password-1' }),
        });
        expect(reset.status).toBe(200);
        expect(await hasSession(token)).toBe(false);
        await expect(verifyProtocolAuth(email, appPassword.key)).rejects.toThrow('Unauthorized');
        expect(loginsOf(ivoId).map((login) => login.providerId)).toEqual(['credential']);
        expect((await getUserByEmail(email))?.emailVerified).toBe(false);
        expect(refusal(await signInAs(providerId, { sub, email, name: 'Ivo' }))).toBe('account not linked');
        expect(await signsIn(email, 'new-password-1')).toBe(true);
    });

    test('a provider whose domain is not proven signs nobody in', async () => {
        const unproven = crypto.randomUUID();
        await register(unproven, `stub-${crypto.randomUUID()}.com`);
        const res = await startSignIn(unproven);
        expect(res.status).toBe(401);
        expect(await res.text()).toContain('Provider domain has not been verified');
    });

    test('a login system on a private address that is not listed is refused', async () => {
        const error = await rejectionOf(
            register(crypto.randomUUID(), `stub-${crypto.randomUUID()}.com`, 'http://10.255.255.1'),
        );
        expect(error.message).toContain('is not publicly routable');
    });
});
