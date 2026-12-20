import { beforeAll, describe, expect, test } from 'bun:test';
import type { ValidateUserInfoSource } from '@better-auth/core';
import { eq } from 'drizzle-orm';
import { ssoProvider, user as userSchema } from '../../../auth-schema';
import { app } from '../../app';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import { createGuestUser } from '../../lib/auth/guest-auth';
import { validateSsoLogin } from '../../lib/auth/sso';
import { updateServerConfig } from '../../lib/config/server-config';
import { rejectionOf } from '../rejection-test-helpers';
import type { TestContext } from '../setup';
import { authedRequest, createTestUser, freshUser, getTestContext, newDomain } from '../setup';
import { LOGIN_PAGE, registerProvider, setOrgRole, startSignIn } from '../sso-test-helpers';
import { SSO_STUB_ORIGIN } from '../test-env';

// A login as better-auth hands it to the guards: the address lower-cased, and the login system's claims as they came.
function login(
    action: ValidateUserInfoSource['action'],
    providerId: string,
    user: { id?: string; email: string },
): Parameters<typeof validateSsoLogin>[0] {
    return { user, source: { method: 'sso-oidc', action, sso: { providerId, profile: { email: user.email } } } };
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
        expect(callback.status).toBe(302);
        expect(callback.headers.get('location')).toBe(`${LOGIN_PAGE}?error=state_not_found`);
        const start = await startSignIn(crypto.randomUUID());
        expect(await start.text()).toContain('No provider found');
    });

    const start = (type: string, body: string) =>
        app.handle(
            new Request('http://localhost/auth/sign-in/sso', {
                method: 'POST',
                headers: { 'Content-Type': type },
                body,
            }),
        );
    const refusal = 'Sign-in must return to a page of this server';

    test("the sign-in start returns only to a page on this server's own addresses", async () => {
        const providerId = crypto.randomUUID();
        const asJson = (body: object) => start('application/json', JSON.stringify({ providerId, ...body }));
        const pages = { callbackURL: LOGIN_PAGE, errorCallbackURL: LOGIN_PAGE };
        // As long as a way back may be; one character more is refused.
        const longest = 'http://localhost:3004/space/services?q='.padEnd(8192, 'x');
        // A browser's address is in canonical form. The state would store anything else escaped, longer than it is.
        const withCharacter = (code: number) => `${LOGIN_PAGE}?redirect=/space/${String.fromCharCode(code)}`;
        const encoded = `${LOGIN_PAGE}?redirect=${encodeURIComponent(String.fromCharCode(0x4e00).repeat(900))}`;
        for (const [what, body] of [
            ['no way back for a failure', { callbackURL: LOGIN_PAGE }],
            ['another site', { ...pages, callbackURL: 'https://evil.example/space/login' }],
            ['another site for a failure', { ...pages, errorCallbackURL: 'https://evil.example/space/login' }],
            ['another site for a new member', { ...pages, newUserCallbackURL: 'https://evil.example/login' }],
            ["the login system's own site", { ...pages, callbackURL: `${SSO_STUB_ORIGIN}/space/login` }],
            ['a path', { ...pages, callbackURL: '/space/login' }],
            ['a way back past the cap', { ...pages, errorCallbackURL: `${longest}x` }],
            ['a way back that is no text', { ...pages, callbackURL: 42 }],
            ['a control character', { ...pages, callbackURL: withCharacter(0x1) }],
            ['a lone surrogate', { ...pages, errorCallbackURL: withCharacter(0xd800) }],
            ['a character past ASCII', { ...pages, newUserCallbackURL: withCharacter(0x4e00) }],
            ['a quote', { ...pages, callbackURL: withCharacter(0x22) }],
            ['a backslash, which canonical form keeps in a query', { ...pages, errorCallbackURL: withCharacter(0x5c) }],
            ['a space', { ...pages, callbackURL: withCharacter(0x20) }],
            ['a host in capitals', { ...pages, callbackURL: 'http://LOCALHOST:3004/space/login' }],
        ] as const) {
            const res = await asJson(body);
            const refused = (await res.text()).includes(refusal);
            expect({ what, status: res.status, refused }).toEqual({ what, status: 400, refused: true });
        }
        for (const body of [
            pages,
            { callbackURL: 'http://localhost:3004/space/services?error=access_denied', errorCallbackURL: longest },
            { ...pages, newUserCallbackURL: 'http://localhost:3001/mail/box/inbox' },
            { ...pages, callbackURL: encoded },
        ]) {
            expect(await (await asJson(body)).text()).toContain('No provider found');
        }
    });

    // The plugin takes JSON only, so a form body never reaches it, also one whose type names JSON too.
    test('a form body is refused before the plugin reads it', async () => {
        const providerId = crypto.randomUUID();
        for (const type of [
            'application/x-www-form-urlencoded',
            'application/x-www-form-urlencoded, application/json',
        ]) {
            for (const callbackURL of ['https://evil.example/space/login', LOGIN_PAGE]) {
                const body = new URLSearchParams({ providerId, callbackURL, errorCallbackURL: LOGIN_PAGE }).toString();
                const res = await start(type, body);
                expect({ type, callbackURL, status: res.status }).toEqual({ type, callbackURL, status: 415 });
            }
        }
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
        const admin = await freshUser('Ada');
        setOrgRole(admin.id, 'admin');
        for (const caller of [ctx.bob.user, admin]) {
            const added = registerProvider(caller.sessionToken, crypto.randomUUID(), newDomain());
            expect((await rejectionOf(added)).message).toContain('SSO provider registration is disabled');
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
        setProven(true);
        await updateServerConfig({ memberDomains: { [domain]: true } });
    });

    function setProven(domainVerified: boolean): void {
        getAuthDrizzleDb()
            .update(ssoProvider)
            .set({ domainVerified })
            .where(eq(ssoProvider.providerId, providerId))
            .run();
    }

    test('an address on the provider domain may create an account', async () => {
        expect(await validateSsoLogin(login('create-user', providerId, { email: `new@${domain}` }))).toBeUndefined();
    });

    // A removal marks the provider unproven first, so a sign-in at its last moment leaves nothing behind.
    test('a provider that is no longer proven signs nobody in', async () => {
        setProven(false);
        try {
            for (const action of ['create-user', 'sign-in', 'link-account'] as const) {
                const result = await validateSsoLogin(login(action, providerId, { email: `new@${domain}` }));
                expect({ action, error: result?.error }).toEqual({ action, error: 'address_not_allowed' });
            }
        } finally {
            setProven(true);
        }
    });

    test('an address off the provider domain or on a subdomain of it is refused as off the domain', async () => {
        for (const email of ['jan@other.org', `jan@sub.${domain}`, 'jan@test.eigen.is']) {
            const result = await validateSsoLogin(login('create-user', providerId, { email }));
            expect({ email, error: result?.error }).toEqual({ email, error: 'address_off_domain' });
        }
    });

    test('an address with a second @ ending on the provider domain is refused', async () => {
        const result = await validateSsoLogin(login('create-user', providerId, { email: `jan@other.org@${domain}` }));
        expect(result?.error).toBe('address_not_allowed');
    });

    test('an email claim that is no single text is refused', async () => {
        const email = `new@${domain}`;
        for (const claim of [[email], undefined, 42]) {
            const signIn = login('create-user', providerId, { email });
            const result = await validateSsoLogin({
                ...signIn,
                source: { ...signIn.source, sso: { providerId, profile: { email: claim } } },
            });
            expect({ claim, error: result?.error }).toEqual({ claim, error: 'address_not_allowed' });
        }
    });

    test('the owner and an org admin are refused, also as a list; user.role grants nothing', async () => {
        const owner = { id: ctx.alice.user.id, email: `alice@${domain}` };
        expect((await validateSsoLogin(login('sign-in', providerId, owner)))?.error).toBe('password_required');
        for (const [label, refused] of [
            ['org admin', true],
            ['org admin,member', true],
            ['user admin', false],
            ['user user,admin', false],
        ] as const) {
            const person = await createTestUser(`p-${crypto.randomUUID()}@${domain}`, 'testpassword123', label);
            const signIn = login('sign-in', providerId, { id: person.id, email: person.email });
            expect(await validateSsoLogin(signIn)).toBeUndefined();
            const [field, role] = label.split(' ');
            if (field === 'org') setOrgRole(person.id, role ?? '');
            else getAuthDrizzleDb().update(userSchema).set({ role }).where(eq(userSchema.id, person.id)).run();
            expect({ label, error: (await validateSsoLogin(signIn))?.error }).toEqual({
                label,
                error: refused ? 'password_required' : undefined,
            });
        }
    });

    test('a guest is never linked', async () => {
        for (const action of ['sign-in', 'link-account'] as const) {
            const result = await validateSsoLogin(login(action, providerId, { id: guest.id, email: guest.email }));
            expect(result?.error).toBe('address_not_allowed');
        }
    });

    test('a login that is not SSO passes unchanged', async () => {
        const source: ValidateUserInfoSource = { method: 'email-password', action: 'create-user' };
        expect(await validateSsoLogin({ user: { email: 'jan@other.org' }, source })).toBeUndefined();
    });
});
