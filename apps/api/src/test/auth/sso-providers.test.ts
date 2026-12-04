import { afterAll, afterEach, beforeAll, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import * as dns from 'node:dns/promises';
import type { AdminUserRow } from '@workspace/lib/types/admin';
import type { SsoDnsStep, SsoProvider, SsoProviderInput } from '@workspace/lib/types/sso';
import { eq } from 'drizzle-orm';
import { ssoProvider, user as userSchema, verification } from '../../../auth-schema';
import { auth, getAuthDrizzleDb } from '../../lib/auth/auth';
import { createGuestUser, requestOtp } from '../../lib/auth/guest-auth';
import { verifyProtocolAuth } from '../../lib/auth/protocol-auth';
import { isMemberDomainAddress, updateServerConfig } from '../../lib/config/server-config';
import { addRegistryEntry, getEntriesForTarget } from '../../lib/share/registry';
import { getUserByEmail, getUserById } from '../../lib/user';
import { testRef } from '../reference-test-helpers';
import type { TestContext } from '../setup';
import {
    assertJson,
    authedRequest,
    createTestUser,
    extractSessionToken,
    getTestContext,
    hasSession,
    rejectionOf,
} from '../setup';
import { loginsOf, mark, refusal, setOrgRole, signInAs, startLoginSystem, startSignIn } from '../sso-test-helpers';
import { SSO_STUB_ORIGIN } from '../test-env';

const SECRET = `secret-${crypto.randomUUID()}`;
const PROVIDERS = '/settings/sso/providers';
const MARK = '/settings/users/sso-mark';

function newDomain(): string {
    return `acme-${crypto.randomUUID()}.com`;
}

function input(domain: string, issuer = SSO_STUB_ORIGIN): SsoProviderInput {
    return { domain, issuer, clientId: 'eigen', clientSecret: SECRET };
}

function send(sessionToken: string, method: string, path: string, body?: object): Promise<Response> {
    return authedRequest(sessionToken, path, {
        method,
        ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
}

function unreadable(issuer: string): string {
    return `Eigen could not read the login system's settings at ${issuer}/.well-known/openid-configuration. Check the issuer address.`;
}

function storedRow(providerId: string) {
    return getAuthDrizzleDb().select().from(ssoProvider).where(eq(ssoProvider.providerId, providerId)).get();
}

function marked(userId: string): boolean | undefined {
    return getAuthDrizzleDb().select().from(userSchema).where(eq(userSchema.id, userId)).get()?.emailVerified;
}

describe('the owner routes for sign-in providers', () => {
    let ctx: TestContext;
    let stub: ReturnType<typeof Bun.serve>;

    const owner = (method: string, path: string, body?: object) =>
        send(ctx.alice.user.sessionToken, method, path, body);

    async function add(domain: string): Promise<SsoProvider> {
        return assertJson<SsoProvider>(await owner('POST', PROVIDERS, input(domain)));
    }

    async function dnsStep(providerId: string): Promise<SsoDnsStep> {
        return assertJson<SsoDnsStep>(await owner('GET', `${PROVIDERS}/${providerId}/dns-record`));
    }

    // The TXT lookup answers with the record the owner was shown, or finds nothing.
    async function check(providerId: string, guestIds: string[], record: string | null): Promise<Response> {
        const lookup = spyOn(dns, 'resolveTxt');
        if (record === null) lookup.mockRejectedValue(new Error('queryTxt ENOTFOUND'));
        else lookup.mockResolvedValue([[record]]);
        try {
            return await owner('POST', `${PROVIDERS}/${providerId}/dns-record/check`, { guestIds });
        } finally {
            lookup.mockRestore();
        }
    }

    async function prove(provider: SsoProvider, guestIds: string[] = []): Promise<SsoProvider> {
        const step = await dnsStep(provider.providerId);
        return assertJson<SsoProvider>(await check(provider.providerId, guestIds, step.record?.value ?? null));
    }

    async function remove(providerId: string): Promise<void> {
        expect((await owner('DELETE', `${PROVIDERS}/${providerId}`)).status).toBe(200);
    }

    async function listed(providerId: string): Promise<SsoProvider | undefined> {
        const list = await assertJson<SsoProvider[]>(await owner('GET', PROVIDERS));
        return list.find((provider) => provider.providerId === providerId);
    }

    beforeAll(async () => {
        stub = startLoginSystem();
        ctx = await getTestContext();
    });

    // The plugin allows the owner ten providers, which the other SSO test files share when they run in one process.
    afterEach(async () => {
        for (const { providerId } of getAuthDrizzleDb().select().from(ssoProvider).all()) await remove(providerId);
    });

    afterAll(() => stub.stop(true));

    test('a member and an admin get 403 from every owner route', async () => {
        const admin = await createTestUser(`ada-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123', 'Ada');
        setOrgRole(admin.id, 'admin');
        const providers = () => getAuthDrizzleDb().select().from(ssoProvider).all().length;
        const before = providers();
        for (const caller of [ctx.bob.user, admin]) {
            for (const [method, path, body] of [
                ['GET', PROVIDERS, undefined],
                ['POST', PROVIDERS, input(newDomain())],
                ['DELETE', `${PROVIDERS}/sso-x-com`, undefined],
                ['PUT', `${PROVIDERS}/sso-x-com/client-secret`, { clientSecret: 'stolen' }],
                ['GET', `${PROVIDERS}/sso-x-com/dns-record`, undefined],
                ['POST', `${PROVIDERS}/sso-x-com/dns-record/check`, { guestIds: [] }],
            ] as const) {
                const res = await send(caller.sessionToken, method, path, body);
                expect({ method, path, status: res.status }).toEqual({ method, path, status: 403 });
            }
        }
        expect(providers()).toBe(before);
    });

    test('an added provider is unproven, and no answer carries the client secret', async () => {
        const domain = newDomain();
        const res = await owner('POST', PROVIDERS, input(domain));
        const addText = await res.text();
        expect(res.status).toBe(200);
        expect(addText).not.toContain(SECRET);
        const added: SsoProvider = JSON.parse(addText);
        expect(added).toEqual({
            providerId: expect.stringMatching(/^sso-[0-9a-f]{16}$/),
            issuer: SSO_STUB_ORIGIN,
            domain,
            redirectUrl: expect.stringContaining(added.providerId),
            domainVerified: false,
        });
        expect(isMemberDomainAddress(`x@${domain}`)).toBe(false);

        const row = storedRow(added.providerId);
        const config = JSON.parse(row?.oidcConfig ?? '{}');
        expect(config.scopes).toEqual(['openid', 'email', 'profile']);
        expect(config.overrideUserInfo).toBe(false);
        expect(config.mapping).toBeUndefined();

        const list = await owner('GET', PROVIDERS);
        const listText = await list.text();
        expect(list.status).toBe(200);
        expect(listText).not.toContain(SECRET);
        expect(listText).not.toContain('oidcConfig');
        expect(JSON.parse(listText)).toContainEqual(added);
    });

    test('the domain is one host name in lower case, every field is required', async () => {
        const domain = newDomain();
        const added = await add(` ${domain.toUpperCase()} `);
        expect(added.domain).toBe(domain);

        for (const bad of [
            'a.com,b.com',
            'https://a.com',
            'a.com.',
            'a.com/x',
            'a.com:443',
            'localhost',
            '-a.com',
            ' ',
            '10.0.0.1',
            'acme.123',
        ]) {
            const res = await owner('POST', PROVIDERS, input(bad));
            expect({ bad, status: res.status }).toEqual({ bad, status: 400 });
        }
        for (const field of Object.keys(input(''))) {
            const res = await owner('POST', PROVIDERS, { ...input(newDomain()), [field]: '' });
            expect({ field, status: res.status }).toEqual({ field, status: 422 });
        }
    });

    test("the add takes the issuer and the addresses from the provider's settings page", async () => {
        const added = await assertJson<SsoProvider>(
            await owner('POST', PROVIDERS, input(newDomain(), `${SSO_STUB_ORIGIN}/`)),
        );
        expect(added.issuer).toBe(SSO_STUB_ORIGIN);
        const config = JSON.parse(storedRow(added.providerId)?.oidcConfig ?? '{}');
        expect(config).toMatchObject({
            issuer: SSO_STUB_ORIGIN,
            authorizationEndpoint: `${SSO_STUB_ORIGIN}/authorize`,
            tokenEndpoint: `${SSO_STUB_ORIGIN}/token`,
            jwksEndpoint: `${SSO_STUB_ORIGIN}/jwks`,
            userInfoEndpoint: `${SSO_STUB_ORIGIN}/userinfo`,
        });
    });

    test('pasted values are trimmed, and a secret of only spaces is refused', async () => {
        const added = await assertJson<SsoProvider>(
            await owner('POST', PROVIDERS, {
                ...input(newDomain(), ` ${SSO_STUB_ORIGIN} `),
                clientId: ' eigen ',
                clientSecret: `${SECRET}\n`,
            }),
        );
        const config = () => JSON.parse(storedRow(added.providerId)?.oidcConfig ?? '{}');
        expect(config()).toMatchObject({ clientId: 'eigen', clientSecret: SECRET });
        const secretRoute = `${PROVIDERS}/${added.providerId}/client-secret`;
        expect((await owner('PUT', secretRoute, { clientSecret: ' fresh\n' })).status).toBe(200);
        expect(config().clientSecret).toBe('fresh');
        expect((await owner('PUT', secretRoute, { clientSecret: ' \n' })).status).toBe(422);
        const blank = await owner('POST', PROVIDERS, { ...input(newDomain()), clientSecret: '  ' });
        expect(blank.status).toBe(422);
    });

    test("relative addresses are stored on the issuer's origin", async () => {
        const added = await assertJson<SsoProvider>(
            await owner('POST', PROVIDERS, input(newDomain(), `${SSO_STUB_ORIGIN}/relative`)),
        );
        expect(JSON.parse(storedRow(added.providerId)?.oidcConfig ?? '{}')).toMatchObject({
            authorizationEndpoint: `${SSO_STUB_ORIGIN}/relative/authorize`,
            tokenEndpoint: `${SSO_STUB_ORIGIN}/relative/token`,
            jwksEndpoint: `${SSO_STUB_ORIGIN}/relative/jwks`,
            userInfoEndpoint: `${SSO_STUB_ORIGIN}/relative/userinfo`,
        });
    });

    test('a login system that takes the secret only in the request body gets it there', async () => {
        const post = await assertJson<SsoProvider>(
            await owner('POST', PROVIDERS, input(newDomain(), `${SSO_STUB_ORIGIN}/post`)),
        );
        const basic = await add(newDomain());
        const method = (providerId: string) =>
            JSON.parse(storedRow(providerId)?.oidcConfig ?? '{}').tokenEndpointAuthentication;
        expect([method(post.providerId), method(basic.providerId)]).toEqual([
            'client_secret_post',
            'client_secret_basic',
        ]);
    });

    test("the issuer is the settings page's own, with the slash the owner left off", async () => {
        const added = await assertJson<SsoProvider>(
            await owner('POST', PROVIDERS, input(newDomain(), `${SSO_STUB_ORIGIN}/slash`)),
        );
        expect(added.issuer).toBe(`${SSO_STUB_ORIGIN}/slash/`);
        expect(storedRow(added.providerId)?.issuer).toBe(`${SSO_STUB_ORIGIN}/slash/`);
    });

    test('the settings page is read only from a public or listed origin, and a redirect is refused', async () => {
        const unlisted = await owner('POST', PROVIDERS, input(newDomain(), 'http://10.255.255.1/realms/acme'));
        expect(unlisted.status).toBe(400);
        expect(await unlisted.text()).toBe(
            'The login system is on a private network. List http://10.255.255.1 in EIGEN_SSO_PRIVATE_ORIGINS, then run ./eigen setup again.',
        );
        const listsPrivate = await owner('POST', PROVIDERS, input(newDomain(), `${SSO_STUB_ORIGIN}/private`));
        expect(listsPrivate.status).toBe(400);
        expect(await listsPrivate.text()).toBe(
            'The login system is on a private network. List its origin in EIGEN_SSO_PRIVATE_ORIGINS, then run ./eigen setup again.',
        );
        const moved = await owner('POST', PROVIDERS, input(newDomain(), `${SSO_STUB_ORIGIN}/moved`));
        expect(moved.status).toBe(400);
        expect(await moved.text()).toBe(unreadable(`${SSO_STUB_ORIGIN}/moved`));
        const incomplete = await owner('POST', PROVIDERS, input(newDomain(), `${SSO_STUB_ORIGIN}/incomplete`));
        expect(incomplete.status).toBe(400);
        expect(await incomplete.text()).toBe(
            `The login system's settings at ${SSO_STUB_ORIGIN}/incomplete/.well-known/openid-configuration are missing jwks_uri.`,
        );
        expect(getAuthDrizzleDb().select().from(ssoProvider).all()).toEqual([]);
    });

    test('a settings page that is not there, not reachable or not addresses answers one sentence', async () => {
        for (const path of [
            '/nothing',
            '/numeric-issuer',
            '/array-issuer',
            '/object-token',
            '/number-logout',
            '/object-methods',
        ]) {
            const res = await owner('POST', PROVIDERS, input(newDomain(), `${SSO_STUB_ORIGIN}${path}`));
            expect({ path, status: res.status, text: await res.text() }).toEqual({
                path,
                status: 400,
                text: unreadable(`${SSO_STUB_ORIGIN}${path}`),
            });
        }
        stub.stop(true);
        try {
            const res = await owner('POST', PROVIDERS, input(newDomain()));
            expect(res.status).toBe(400);
            expect(await res.text()).toBe(unreadable(SSO_STUB_ORIGIN));
        } finally {
            stub = startLoginSystem();
        }
        expect(getAuthDrizzleDb().select().from(ssoProvider).all()).toEqual([]);
    });

    test('an empty userinfo address on the settings page counts as none', async () => {
        const added = await assertJson<SsoProvider>(
            await owner('POST', PROVIDERS, input(newDomain(), `${SSO_STUB_ORIGIN}/empty-userinfo`)),
        );
        expect(JSON.parse(storedRow(added.providerId)?.oidcConfig ?? '{}').userInfoEndpoint).toBeUndefined();
    });

    test('a template issuer and a login system that takes only signed client keys are refused, and nothing is stored', async () => {
        const common = await owner('POST', PROVIDERS, input(newDomain(), `${SSO_STUB_ORIGIN}/common`));
        expect(common.status).toBe(400);
        expect(await common.text()).toBe(
            "The login system's issuer is a template (https://login.microsoftonline.com/{tenantid}/v2.0). Use the address for your own tenant, not common or organizations.",
        );
        const signed = await owner('POST', PROVIDERS, input(newDomain(), `${SSO_STUB_ORIGIN}/signed`));
        expect(signed.status).toBe(400);
        expect(await signed.text()).toBe(
            'This login system only accepts signed client keys, which Eigen does not support. Allow a client secret for this client.',
        );
        expect(getAuthDrizzleDb().select().from(ssoProvider).all()).toEqual([]);
    });

    test('a new client secret is stored, and the logins, the marks and the proven domain stay', async () => {
        const { domain, providerId } = await prove(await add(newDomain()));
        const profile = { sub: crypto.randomUUID(), email: `sid-${crypto.randomUUID()}@${domain}`, name: 'Sid' };
        expect((await signInAs(providerId, profile)).headers.get('location')).toBe('http://localhost/');
        const sid = await getUserByEmail(profile.email);
        const pia = await createTestUser(`pia-${crypto.randomUUID()}@${domain}`, 'testpassword123', 'Pia');
        mark(pia.id);
        const before = await listed(providerId);

        const fresh = `secret-${crypto.randomUUID()}`;
        const res = await owner('PUT', `${PROVIDERS}/${providerId}/client-secret`, { clientSecret: fresh });
        const text = await res.text();
        expect(res.status).toBe(200);
        expect(text).not.toContain(fresh);
        expect(JSON.parse(text)).toEqual(before);
        expect(JSON.parse(storedRow(providerId)?.oidcConfig ?? '{}').clientSecret).toBe(fresh);
        expect(storedRow(providerId)?.domainVerified).toBe(true);
        expect(loginsOf(sid?.id ?? '').map((login) => login.providerId)).toContain(providerId);
        expect(marked(pia.id)).toBe(true);
        expect((await signInAs(providerId, profile)).headers.get('location')).toBe('http://localhost/');

        const unknown = `${PROVIDERS}/sso-${crypto.randomUUID()}/client-secret`;
        expect((await owner('PUT', unknown, { clientSecret: fresh })).status).toBe(404);
        expect((await owner('PUT', `${PROVIDERS}/${providerId}/client-secret`, { clientSecret: '' })).status).toBe(422);
    });

    test('an admin marks members on a proven domain, and a marked account links at its next SSO sign-in', async () => {
        const { domain, providerId } = await prove(await add(newDomain()));
        const admin = await createTestUser(`ada-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123', 'Ada');
        setOrgRole(admin.id, 'admin');
        const pia = await createTestUser(`pia-${crypto.randomUUID()}@${domain}`, 'testpassword123', 'Pia');
        const pim = await createTestUser(`pim-${crypto.randomUUID()}@${domain}`, 'testpassword123', 'Pim');
        const piaProfile = { sub: crypto.randomUUID(), email: pia.email, name: 'Pia' };
        expect(refusal(await signInAs(providerId, piaProfile))).not.toBeNull();

        expect((await send(admin.sessionToken, 'PUT', MARK, { userIds: [pia.id, pim.id] })).status).toBe(200);
        expect([marked(pia.id), marked(pim.id)]).toEqual([true, true]);
        expect((await signInAs(providerId, piaProfile)).headers.get('location')).toBe('http://localhost/');
        expect(loginsOf(pia.id).map((login) => login.providerId)).toContain(providerId);

        const pat = await createTestUser(`pat-${crypto.randomUUID()}@${domain}`, 'testpassword123', 'Pat');
        expect((await owner('PUT', MARK, { userIds: [pat.id] })).status).toBe(200);
        expect(marked(pat.id)).toBe(true);
        expect((await send(ctx.bob.user.sessionToken, 'PUT', MARK, { userIds: [pat.id] })).status).toBe(403);

        const marks = () =>
            getAuthDrizzleDb().select({ id: userSchema.id, marked: userSchema.emailVerified }).from(userSchema).all();
        const before = marks();
        expect((await owner('PUT', MARK, { userIds: [] })).status).toBe(200);
        expect(marks()).toEqual(before);
    });

    test('one id that may not use SSO refuses the whole list', async () => {
        const { domain } = await prove(await add(newDomain()));
        const unproven = newDomain();
        await updateServerConfig({ memberDomains: { [unproven]: true } });
        await add(unproven);
        const pia = await createTestUser(`pia-${crypto.randomUUID()}@${domain}`, 'testpassword123', 'Pia');
        const now = new Date();
        const guest = getAuthDrizzleDb()
            .insert(userSchema)
            .values({
                id: crypto.randomUUID(),
                name: 'Gus',
                email: `gus-${crypto.randomUUID()}@${domain}`,
                emailVerified: false,
                role: 'guest',
                createdAt: now,
                updatedAt: now,
            })
            .returning()
            .get();
        const elsewhere = await createTestUser(`uli-${crypto.randomUUID()}@${unproven}`, 'testpassword123', 'Uli');
        for (const bad of [guest.id, ctx.bob.user.id, elsewhere.id, crypto.randomUUID()]) {
            const res = await owner('PUT', MARK, { userIds: [pia.id, bad] });
            expect({ bad, status: res.status }).toEqual({ bad, status: 400 });
            expect([marked(pia.id), marked(bad) ?? false]).toEqual([false, false]);
        }
    });

    test('each user row carries its SSO state, worked out on the server', async () => {
        const { domain, providerId } = await prove(await add(newDomain()));
        const unproven = newDomain();
        await updateServerConfig({ memberDomains: { [unproven]: true } });
        await add(unproven);
        const sid = { sub: crypto.randomUUID(), email: `sid-${crypto.randomUUID()}@${domain}`, name: 'Sid' };
        await signInAs(providerId, sid);
        const pia = await createTestUser(`pia-${crypto.randomUUID()}@${domain}`, 'testpassword123', 'Pia');
        mark(pia.id);
        const pim = await createTestUser(`pim-${crypto.randomUUID()}@${domain}`, 'testpassword123', 'Pim');
        const uli = await createTestUser(`uli-${crypto.randomUUID()}@${unproven}`, 'testpassword123', 'Uli');
        mark(uli.id);
        const rows = await assertJson<AdminUserRow[]>(await owner('GET', '/settings/users'));
        const state = (email: string) => rows.find((row) => row.email === email)?.sso;
        expect(state(sid.email)).toBe('linked');
        expect(state(pia.email)).toBe('allowed');
        expect(state(pim.email)).toBe('eligible');
        expect(state(uli.email)).toBeUndefined();
        expect(state(ctx.bob.user.email)).toBeUndefined();

        const guest = await createGuestUser(`gwen-${crypto.randomUUID()}@${newDomain()}`);
        const guestRows = await assertJson<AdminUserRow[]>(await owner('GET', '/settings/users/guests'));
        expect(guestRows.find((row) => row.id === guest.id)).toBeDefined();
        expect(guestRows.every((row) => row.sso === undefined)).toBe(true);
    });

    test('the owner and an admin on a proven domain have no SSO state, and the mark refuses them', async () => {
        const { domain } = await prove(await add(newDomain()));
        const ada = await createTestUser(`ada-${crypto.randomUUID()}@${domain}`, 'testpassword123', 'Ada');
        setOrgRole(ada.id, 'admin');
        // The admin plugin's role alone, as /admin/set-role writes it, is an admin too.
        const abe = await createTestUser(`abe-${crypto.randomUUID()}@${domain}`, 'testpassword123', 'Abe');
        getAuthDrizzleDb().update(userSchema).set({ role: 'user,admin' }).where(eq(userSchema.id, abe.id)).run();
        const olly = await createTestUser(`olly-${crypto.randomUUID()}@${domain}`, 'testpassword123', 'Olly');
        setOrgRole(olly.id, 'owner');
        try {
            const rows = await assertJson<AdminUserRow[]>(await owner('GET', '/settings/users'));
            for (const id of [ada.id, abe.id, olly.id]) {
                expect({ id, sso: rows.find((row) => row.id === id)?.sso }).toEqual({ id, sso: undefined });
                expect((await owner('PUT', MARK, { userIds: [id] })).status).toBe(400);
                expect(marked(id)).toBe(false);
            }
        } finally {
            setOrgRole(olly.id, 'member');
        }
    });

    test('a domain gets one provider, also when two adds race', async () => {
        const domain = newDomain();
        await add(domain);
        expect((await owner('POST', PROVIDERS, input(domain))).status).toBe(409);

        const raced = newDomain();
        const statuses = (await Promise.all([1, 2].map(() => owner('POST', PROVIDERS, input(raced))))).map(
            (res) => res.status,
        );
        expect(statuses.sort()).toEqual([200, 409]);
        const rows = getAuthDrizzleDb().select().from(ssoProvider).where(eq(ssoProvider.domain, raced)).all();
        expect(rows).toHaveLength(1);
    });

    test('the id is sso- and a hash of the domain, so any two domains get their own and a long one still proves', async () => {
        const label = `${crypto.randomUUID().replaceAll('-', '')}${'x'.repeat(28)}`;
        const long = await add(`${label}.com`);
        expect(long.providerId).toMatch(/^sso-[0-9a-f]{16}$/);
        expect((await prove(long)).domainVerified).toBe(true);
        expect((await add(`${label}.org`)).providerId).not.toBe(long.providerId);

        const name = crypto.randomUUID();
        const dashed = await add(`${name}-b.com`);
        const dotted = await add(`${name}.b.com`);
        expect(dotted.providerId).not.toBe(dashed.providerId);
    });

    test('the TXT record is named after Eigen, keeps its token, and is no longer shown once the domain is proven', async () => {
        const provider = await add(newDomain());
        const step = await dnsStep(provider.providerId);
        expect(step.record?.name).toBe(`_eigen-${provider.providerId}.${provider.domain}`);
        expect(step.record?.value).toHaveLength(24);
        expect((await dnsStep(provider.providerId)).record).toEqual(step.record);
        const proven = await prove(provider);
        expect(proven.domainVerified).toBe(true);
        expect((await dnsStep(provider.providerId)).record).toBeNull();
        const { url } = await assertJson<{ url: string }>(await startSignIn(provider.providerId));
        expect(new URL(url).searchParams.get('redirect_uri')).toBe(proven.redirectUrl);
    });

    test('the token the owner was shown still proves the domain after the plugin would have let it expire', async () => {
        const provider = await add(newDomain());
        const token = (await dnsStep(provider.providerId)).record?.value;
        // Any read of a verification value deletes the expired ones, such as a guest's code a week later.
        setSystemTime(Date.now() + 8 * 24 * 60 * 60 * 1000);
        try {
            await (await auth.$context).internalAdapter.findVerificationValue(crypto.randomUUID());
        } finally {
            setSystemTime();
        }
        expect((await dnsStep(provider.providerId)).record?.value).toBe(token);
        expect((await assertJson<SsoProvider>(await check(provider.providerId, [], token ?? ''))).domainVerified).toBe(
            true,
        );
    });

    test('the check proves the domain, makes it a member domain and deletes only the guests the owner confirmed', async () => {
        const provider = await add(newDomain());
        const { domain } = provider;
        const guests = [
            await createGuestUser(`gus-${crypto.randomUUID()}@${domain}`),
            await createGuestUser(`gia-${crypto.randomUUID()}@${domain}`),
        ];
        for (const guest of guests) await addRegistryEntry(ctx.alice.user.id, testRef(guest.email));
        const step = await dnsStep(provider.providerId);
        expect(step.guests.map((guest) => guest.id).sort()).toEqual(guests.map((guest) => guest.id).sort());
        const guestIds = guests.map((guest) => guest.id);
        const token = step.record?.value ?? '';

        const logged = spyOn(console, 'error');
        try {
            const missing = await check(provider.providerId, guestIds, null);
            expect(missing.status).toBe(409);
            expect(await missing.text()).toBe('The DNS record is not there yet. A change can take a while to show.');
            expect(logged).not.toHaveBeenCalled();
        } finally {
            logged.mockRestore();
        }
        expect(isMemberDomainAddress(`x@${domain}`)).toBe(false);
        for (const guest of guests) expect(await getUserById(guest.id)).not.toBeNull();

        const late = await createGuestUser(`lou-${crypto.randomUUID()}@${domain}`);
        const unconfirmed = await check(provider.providerId, guestIds, token);
        expect(unconfirmed.status).toBe(409);
        expect(await unconfirmed.text()).toBe('New guests signed in on this domain. Review the list again.');
        expect(isMemberDomainAddress(`x@${domain}`)).toBe(false);
        expect(storedRow(provider.providerId)?.domainVerified).toBe(false);
        for (const guest of [...guests, late]) expect(await getUserById(guest.id)).not.toBeNull();

        const all = [...guestIds, late.id];
        const proven = await assertJson<SsoProvider>(await check(provider.providerId, all, token));
        expect(proven.domainVerified).toBe(true);
        expect(isMemberDomainAddress(`x@${domain}`)).toBe(true);
        for (const guest of [...guests, late]) expect(await getUserById(guest.id)).toBeNull();
        for (const guest of guests) expect(await getEntriesForTarget(guest.email)).toEqual([]);
        const otp = await rejectionOf(requestOtp(`new-${crypto.randomUUID()}@${domain}`, crypto.randomUUID()));
        expect(otp.message).toBe('Not a guest address');
    });

    test('the check deletes the guests it reads after the domain became a member domain, never the ids it was sent', async () => {
        const provider = await add(newDomain());
        const guest = await createGuestUser(`gil-${crypto.randomUUID()}@${provider.domain}`);
        const step = await dnsStep(provider.providerId);
        const member = await createTestUser(`bea-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123', 'Bea');
        const proven = await check(provider.providerId, [guest.id, member.id], step.record?.value ?? '');
        expect(proven.status).toBe(200);
        expect(await getUserById(guest.id)).toBeNull();
        expect(await getUserById(member.id)).not.toBeNull();
    });

    test('a guest who signs in while the domain becomes a member domain stops the check before any delete', async () => {
        const provider = await add(newDomain());
        const guest = await createGuestUser(`gwen-${crypto.randomUUID()}@${provider.domain}`);
        const step = await dnsStep(provider.providerId);
        // The guest is made while the plugin looks the record up, after the check's first read of the guests.
        let late = '';
        const lookup = spyOn(dns, 'resolveTxt').mockImplementationOnce(async () => {
            late = (await createGuestUser(`lars-${crypto.randomUUID()}@${provider.domain}`)).id;
            return [[step.record?.value ?? '']];
        });
        let res: Response;
        try {
            res = await owner('POST', `${PROVIDERS}/${provider.providerId}/dns-record/check`, { guestIds: [guest.id] });
        } finally {
            lookup.mockRestore();
        }
        expect(res.status).toBe(409);
        expect(await getUserById(guest.id)).not.toBeNull();
        expect(isMemberDomainAddress(`x@${provider.domain}`)).toBe(true);
        expect((await listed(provider.providerId))?.domainVerified).toBe(false);
        expect((await dnsStep(provider.providerId)).record).toBeNull();
        const finished = await check(provider.providerId, [guest.id, late], step.record?.value ?? '');
        expect(finished.status).toBe(200);
        expect((await listed(provider.providerId))?.domainVerified).toBe(true);
        expect(await getUserById(guest.id)).toBeNull();
        expect(await getUserById(late)).toBeNull();
    });

    test('a check that failed while deleting guests finishes on a retry with the same list', async () => {
        const provider = await add(newDomain());
        const guests = [
            await createGuestUser(`hal-${crypto.randomUUID()}@${provider.domain}`),
            await createGuestUser(`hen-${crypto.randomUUID()}@${provider.domain}`),
        ];
        const guestIds = guests.map((guest) => guest.id);
        const token = (await dnsStep(provider.providerId)).record?.value ?? '';
        const adapter = (await auth.$context).internalAdapter;
        const deleteUser = adapter.deleteUser.bind(adapter);
        let calls = 0;
        const spy = spyOn(adapter, 'deleteUser').mockImplementation(async (userId) => {
            calls++;
            if (calls === 2) throw new Error('database is locked');
            return deleteUser(userId);
        });
        try {
            expect((await check(provider.providerId, guestIds, token)).status).toBe(500);
        } finally {
            spy.mockRestore();
        }
        expect(isMemberDomainAddress(`x@${provider.domain}`)).toBe(true);
        expect((await Promise.all(guestIds.map(getUserById))).filter(Boolean)).toHaveLength(1);
        expect((await listed(provider.providerId))?.domainVerified).toBe(false);
        expect((await check(provider.providerId, guestIds, token)).status).toBe(200);
        for (const id of guestIds) expect(await getUserById(id)).toBeNull();
    });

    test("a removed provider's logins, marks and sessions are gone; app passwords and the member domain stay", async () => {
        const provider = await prove(await add(newDomain()));
        const { domain, providerId } = provider;
        const ssoEmail = `sam-${crypto.randomUUID()}@${domain}`;
        const signedIn = await signInAs(providerId, { sub: crypto.randomUUID(), email: ssoEmail, name: 'Sam' });
        expect(signedIn.headers.get('location')).toBe('http://localhost/');
        const samToken = extractSessionToken(signedIn.headers);
        const sam = await getUserByEmail(ssoEmail);
        const samId = sam?.id ?? '';
        mark(samId);
        const appPassword = await auth.api.createApiKey({
            body: { name: 'phone' },
            headers: { cookie: `better-auth.session_token=${samToken}` },
        });
        const pia = await createTestUser(`pia-${crypto.randomUUID()}@${domain}`, 'testpassword123', 'Pia');
        mark(pia.id);
        // An account on a subdomain, which a pattern without the @ would also match.
        await updateServerConfig({ memberDomains: { [`sub.${domain}`]: true } });
        const pat = await createTestUser(`pat-${crypto.randomUUID()}@sub.${domain}`, 'testpassword123', 'Pat');
        mark(pat.id);

        await remove(providerId);

        expect(marked(samId)).toBe(false);
        expect(marked(pia.id)).toBe(false);
        expect(marked(pat.id)).toBe(true);
        expect(await hasSession(samToken)).toBe(false);
        expect(await hasSession(pia.sessionToken)).toBe(true);
        expect(await hasSession(ctx.alice.user.sessionToken)).toBe(true);
        expect((await verifyProtocolAuth(ssoEmail, appPassword.key)).id).toBe(samId);
        expect(loginsOf(samId).filter((login) => login.providerId === providerId)).toHaveLength(0);
        expect(storedRow(providerId)).toBeUndefined();
        const tokens = getAuthDrizzleDb()
            .select()
            .from(verification)
            .where(eq(verification.identifier, `_eigen-${providerId}`));
        expect(tokens.all()).toEqual([]);
        expect(isMemberDomainAddress(`x@${domain}`)).toBe(true);

        const again = await prove(await add(domain));
        expect(again.providerId).toBe(providerId);
        const piaProfile = { sub: crypto.randomUUID(), email: pia.email, name: 'Pia' };
        expect(refusal(await signInAs(providerId, piaProfile))).not.toBeNull();
        mark(pia.id);
        expect((await signInAs(providerId, piaProfile)).headers.get('location')).toBe('http://localhost/');
    });

    test('a remove that failed halfway finishes on a retry, and nobody signs in through the provider meanwhile', async () => {
        const { domain, providerId } = await prove(await add(newDomain()));
        const profile = { sub: crypto.randomUUID(), email: `yan-${crypto.randomUUID()}@${domain}`, name: 'Yan' };
        const yanToken = extractSessionToken((await signInAs(providerId, profile)).headers);
        const sessions = spyOn((await auth.$context).internalAdapter, 'deleteUserSessions');
        sessions.mockRejectedValueOnce(new Error('database is locked'));
        try {
            expect((await owner('DELETE', `${PROVIDERS}/${providerId}`)).status).toBe(500);
        } finally {
            sessions.mockRestore();
        }
        expect((await startSignIn(providerId)).status).toBe(401);
        await remove(providerId);
        expect(await hasSession(yanToken)).toBe(false);
        expect(storedRow(providerId)).toBeUndefined();
    });

    test('a provider id no owner route knows answers 404', async () => {
        const unknown = `sso-${crypto.randomUUID()}`;
        expect((await owner('DELETE', `${PROVIDERS}/${unknown}`)).status).toBe(404);
        expect((await owner('PUT', `${PROVIDERS}/${unknown}/client-secret`, { clientSecret: 'x' })).status).toBe(404);
        expect((await owner('GET', `${PROVIDERS}/${unknown}/dns-record`)).status).toBe(404);
        expect((await owner('POST', `${PROVIDERS}/${unknown}/dns-record/check`, { guestIds: [] })).status).toBe(404);
    });
});
