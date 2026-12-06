import { beforeAll, describe, expect, test } from 'bun:test';
import type { ValidateUserInfoSource } from '@better-auth/core';
import { eq } from 'drizzle-orm';
import { ssoProvider, user as userSchema } from '../../../auth-schema';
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
    test("every SSO route but a provider's callback answers 404 over HTTP, in any spelling", async () => {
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

    // A promotion ends the sessions of an account that has an SSO login, so unlinking it first would keep them.
    test('the organization invitations and unlinking a login are refused', async () => {
        for (const [method, path] of [
            ['POST', '/organization/invite-member'],
            ['POST', '/organization/accept-invitation'],
            ['POST', '/organization/reject-invitation'],
            ['POST', '/organization/cancel-invitation'],
            ['GET', '/organization/get-invitation'],
            ['GET', '/organization/list-invitations'],
            ['GET', '/organization/list-user-invitations'],
            ['POST', '/unlink-account'],
        ]) {
            const res = await authedRequest(ctx.alice.user.sessionToken, `/auth${path}`, {
                method,
                ...(method === 'POST' ? { headers: { 'Content-Type': 'application/json' }, body: '{}' } : {}),
            });
            expect({ path, status: res.status }).toEqual({ path, status: 404 });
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

    test('an address off the provider domain, on a subdomain of it, or with a second @ is refused', async () => {
        for (const email of ['jan@other.org', `jan@sub.${domain}`, 'jan@test.eigen.is', `jan@other.org@${domain}`]) {
            const result = await validateSsoLogin({ user: { email }, source: sso('create-user', providerId) });
            expect(result?.error).toBe('address_not_allowed');
        }
    });

    test('the owner and an org admin are refused, also as a list; user.role grants nothing', async () => {
        const owner = { id: ctx.alice.user.id, email: `alice@${domain}` };
        expect((await validateSsoLogin({ user: owner, source: sso('sign-in', providerId) }))?.error).toBe(
            'password_required',
        );
        for (const [label, refused] of [
            ['org admin', true],
            ['org admin,member', true],
            ['user admin', false],
            ['user user,admin', false],
        ] as const) {
            const person = await createTestUser(`p-${crypto.randomUUID()}@${domain}`, 'testpassword123', label);
            const login = { user: { id: person.id, email: person.email }, source: sso('sign-in', providerId) };
            expect(await validateSsoLogin(login)).toBeUndefined();
            const [field, role] = label.split(' ');
            if (field === 'org') setOrgRole(person.id, role ?? '');
            else getAuthDrizzleDb().update(userSchema).set({ role }).where(eq(userSchema.id, person.id)).run();
            expect({ label, error: (await validateSsoLogin(login))?.error }).toEqual({
                label,
                error: refused ? 'password_required' : undefined,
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

    test('a login that is not SSO passes unchanged', async () => {
        const source: ValidateUserInfoSource = { method: 'email-password', action: 'create-user' };
        expect(await validateSsoLogin({ user: { email: 'jan@other.org' }, source })).toBeUndefined();
    });
});
