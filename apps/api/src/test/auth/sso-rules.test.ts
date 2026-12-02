import { beforeAll, describe, expect, test } from 'bun:test';
import type { ValidateUserInfoSource } from '@better-auth/core';
import { eq } from 'drizzle-orm';
import { account, ssoProvider, user as userSchema } from '../../../auth-schema';
import { app } from '../../app';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import { createGuestUser } from '../../lib/auth/guest-auth';
import { validateSsoLogin } from '../../lib/auth/sso';
import { updateServerConfig } from '../../lib/config/server-config';
import type { TestContext } from '../setup';
import { authedRequest, createTestUser, getTestContext } from '../setup';
import { registerProvider, setOrgRole } from '../sso-test-helpers';
import { SSO_STUB_ORIGIN } from '../test-env';

function newDomain(): string {
    return `acme-${crypto.randomUUID()}.com`;
}

function sso(action: ValidateUserInfoSource['action'], providerId: string): ValidateUserInfoSource {
    return { method: 'sso-oidc', action, sso: { providerId } };
}

// Eigen's own code reaches the plugin through auth.api; over HTTP only a provider's callback is open.
describe('the closed plugin routes', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    // better-auth routes the exact spelling only, so the rows in another spelling pin its router, not the guard.
    test('every SSO route but the callback answers 404 over HTTP, in any spelling', async () => {
        const owner = ctx.alice.user.sessionToken;
        const providerId = crypto.randomUUID();
        for (const [method, path] of [
            ['POST', '/auth/sso/register'],
            ['POST', '/auth/sso/update-provider'],
            ['POST', '/auth/sso/delete-provider'],
            ['POST', '/auth/sso/verify-domain'],
            ['POST', '/auth/sso/request-domain-verification'],
            ['GET', '/auth/sso/providers'],
            ['GET', `/auth/sso/get-provider?providerId=${providerId}`],
            ['GET', '/auth/sso/callback'],
            ['GET', `/auth/sso/saml2/sp/metadata?providerId=${providerId}`],
            ['POST', `/auth/sso/saml2/sp/acs/${providerId}`],
            ['POST', '/auth/sso/register/'],
            ['POST', '//auth/sso/register'],
            ['POST', '/auth//sso/register'],
            ['POST', '/auth/SSO/register'],
            ['POST', '/auth/x/../sso/register'],
            ['POST', '/auth/%73so/register'],
            ['GET', '/auth/sso/%E0%A4%A'],
            ['POST', `/auth/sso/callback/${providerId}`],
            ['GET', `/auth/sso/callback/${providerId}/`],
        ]) {
            const res = await authedRequest(owner, path, {
                method,
                ...(method === 'POST' ? { headers: { 'Content-Type': 'application/json' }, body: '{}' } : {}),
            });
            expect({ path, method, status: res.status }).toEqual({ path, method, status: 404 });
        }
    });

    test("a provider's callback and the sign-in start stay open", async () => {
        const callback = await app.handle(new Request(`http://localhost/auth/sso/callback/${crypto.randomUUID()}`));
        expect(callback.status).not.toBe(404);
        const start = await app.handle(
            new Request('http://localhost/auth/sign-in/sso', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ providerId: crypto.randomUUID(), callbackURL: 'http://localhost/' }),
            }),
        );
        expect(await start.text()).toContain('No provider found');
    });

    test('the owner still reaches the plugin through auth.api', async () => {
        const providerId = crypto.randomUUID();
        await registerProvider(ctx.alice.user.sessionToken, providerId, newDomain());
        expect(
            getAuthDrizzleDb().select().from(ssoProvider).where(eq(ssoProvider.providerId, providerId)).get(),
        ).toBeTruthy();
    });

    // A promotion ends the sessions of an account that has an SSO login, so unlinking it first would keep them.
    test('the organization invitations and unlinking a login are refused', async () => {
        for (const path of [
            '/organization/invite-member',
            '/organization/accept-invitation',
            '/organization/reject-invitation',
            '/organization/cancel-invitation',
            '/organization/get-invitation',
            '/organization/list-invitations',
            '/organization/list-user-invitations',
            '/unlink-account',
        ]) {
            const res = await authedRequest(ctx.alice.user.sessionToken, `/auth${path}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: '{}',
            });
            expect(res.status).toBe(404);
        }
    });

    test('only the owner may add a provider through the plugin', async () => {
        const admin = await createTestUser(`ada-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123', 'Ada');
        setOrgRole(admin.id, 'admin');
        for (const caller of [ctx.bob.user, admin]) {
            const added = registerProvider(caller.sessionToken, crypto.randomUUID(), newDomain());
            await expect(added).rejects.toThrow('SSO provider registration is disabled');
        }
        await registerProvider(ctx.alice.user.sessionToken, crypto.randomUUID(), newDomain());
    });

    // One provider per domain: the table holds it even when two adds race.
    test('the table refuses a second provider row for a domain', async () => {
        const domain = newDomain();
        await registerProvider(ctx.alice.user.sessionToken, crypto.randomUUID(), domain);
        const row = { id: crypto.randomUUID(), issuer: SSO_STUB_ORIGIN, providerId: crypto.randomUUID(), domain };
        expect(() => getAuthDrizzleDb().insert(ssoProvider).values(row).run()).toThrow('UNIQUE');
    });
});

// The guards on every SSO login, before better-auth writes anything.
describe('the SSO login guards', () => {
    let ctx: TestContext;
    let domain: string;
    let providerId: string;
    let guest: Awaited<ReturnType<typeof createGuestUser>>;

    beforeAll(async () => {
        ctx = await getTestContext();
        domain = newDomain();
        providerId = crypto.randomUUID();
        await registerProvider(ctx.alice.user.sessionToken, providerId, domain);
        // A guest from before the domain became a member domain.
        guest = await createGuestUser(`guest-${crypto.randomUUID()}@${domain}`);
        await updateServerConfig({ memberDomains: { [domain]: true } });
    });

    test('an address on the provider domain may create an account', async () => {
        const result = await validateSsoLogin({
            user: { email: `new@${domain}` },
            source: sso('create-user', providerId),
        });
        expect(result).toBeUndefined();
    });

    test('an address off the provider domain, or on a subdomain of it, is refused', async () => {
        for (const email of ['jan@other.org', `jan@sub.${domain}`, 'jan@test.eigen.is']) {
            const result = await validateSsoLogin({ user: { email }, source: sso('create-user', providerId) });
            expect(result?.error).toBe('address_not_allowed');
        }
    });

    test('the owner and an admin are refused by either role field, also as a list; a member signs in', async () => {
        const owner = { id: ctx.alice.user.id, email: `alice@${domain}` };
        expect((await validateSsoLogin({ user: owner, source: sso('sign-in', providerId) }))?.error).toBe(
            'password_required',
        );
        for (const label of ['org admin', 'org admin,member', 'user admin', 'user user,admin']) {
            const person = await createTestUser(`p-${crypto.randomUUID()}@${domain}`, 'testpassword123', label);
            const login = { user: { id: person.id, email: person.email }, source: sso('sign-in', providerId) };
            expect(await validateSsoLogin(login)).toBeUndefined();
            const [field, role] = label.split(' ');
            if (field === 'org') setOrgRole(person.id, role ?? '');
            else getAuthDrizzleDb().update(userSchema).set({ role }).where(eq(userSchema.id, person.id)).run();
            expect({ label, error: (await validateSsoLogin(login))?.error }).toEqual({
                label,
                error: 'password_required',
            });
        }
    });

    test('a guest is never linked', async () => {
        for (const action of ['sign-in', 'link-account'] as const) {
            const result = await validateSsoLogin({
                user: { id: guest.id, email: guest.email },
                source: sso(action, providerId),
            });
            expect(result?.error).toBe('address_not_allowed');
        }
    });

    test('an account that has a login from this provider takes no second one', async () => {
        const otto = await createTestUser(`otto-${crypto.randomUUID()}@${domain}`, 'testpassword123', 'Otto');
        const link = { user: { id: otto.id, email: otto.email }, source: sso('link-account', providerId) };
        expect(await validateSsoLogin(link)).toBeUndefined();
        const now = new Date();
        getAuthDrizzleDb()
            .insert(account)
            .values({
                id: crypto.randomUUID(),
                accountId: 'sub-1',
                providerId,
                userId: otto.id,
                createdAt: now,
                updatedAt: now,
            })
            .run();
        expect((await validateSsoLogin(link))?.error).toBe('account_taken');
    });

    test('a login that is not SSO passes unchanged', async () => {
        const source: ValidateUserInfoSource = { method: 'email-password', action: 'create-user' };
        expect(await validateSsoLogin({ user: { email: 'jan@other.org' }, source })).toBeUndefined();
    });
});
