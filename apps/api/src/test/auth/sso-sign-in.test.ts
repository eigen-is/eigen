import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import * as dns from 'node:dns/promises';
import { and, eq } from 'drizzle-orm';
import {
    account,
    mailAddress,
    member as memberSchema,
    session,
    ssoProvider,
    teamMember,
    user as userSchema,
} from '../../../auth-schema';
import { app } from '../../app';
import { APP_PASSWORD_FRESH_MS, auth, getAuthDrizzleDb } from '../../lib/auth/auth';
import { verifyProtocolAuth } from '../../lib/auth/protocol-auth';
import { getMailDomain, getPublicConfig, updateServerConfig } from '../../lib/config/server-config';
import { getUserByEmail } from '../../lib/user';
import { rejectionOf, statusOf } from '../rejection-test-helpers';
import { securityLogLines, securityLogLinesSince, securityLogText } from '../security-log-test-helpers';
import type { TestContext } from '../setup';
import {
    assertJson,
    authedRequest,
    createTeam,
    createTestUser,
    extractSessionToken,
    firstMountId,
    freshUser,
    getTestContext,
    hasSession,
    signsIn,
} from '../setup';
import {
    beginSignIn,
    codeFor,
    codesSent,
    LOGIN_PAGE,
    loginsOf,
    mark,
    refusal,
    registerProvider,
    returnWith,
    setDeactivatedAt,
    setOrgRole,
    signInAs,
    startLoginSystem,
    startSignIn,
} from '../sso-test-helpers';
import { SSO_STUB_ORIGIN } from '../test-env';
import { present } from '../wait-test-helpers';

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
        await proveWithPlugin(id);
        await updateServerConfig({ memberDomains: { [onDomain]: true } });
    }

    async function proveWithPlugin(id: string): Promise<void> {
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
    }

    beforeAll(async () => {
        stub = startLoginSystem();
        ctx = await getTestContext();
        domain = `stub-${crypto.randomUUID()}.com`;
        providerId = crypto.randomUUID();
        await register(providerId, domain);
        await prove(providerId, domain);
    });

    function promote(userId: string, password?: string): Promise<Response> {
        return authedRequest(ctx.alice.user.sessionToken, `/settings/user/${userId}/role`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ role: 'admin', password }),
        });
    }

    afterAll(() => stub.stop(true));

    test('a first sign-in makes a member of the default team, whose first request works', async () => {
        const email = `jan-${crypto.randomUUID()}@${domain}`;
        const res = await signInAs(providerId, { sub: crypto.randomUUID(), email, name: 'Jan Stub' });
        expect(res.status).toBe(302);
        expect(res.headers.get('location')).toBe(LOGIN_PAGE);
        const created = await getUserByEmail(email);
        expect(created?.name).toBe('Jan Stub');
        // An account SSO made signs in by its login, so it needs no mark and gets none.
        expect(created?.emailVerified).toBe(false);
        const defaultTeamId = present(getPublicConfig().defaultTeamId, 'the default team');
        const joined = getAuthDrizzleDb()
            .select()
            .from(teamMember)
            .where(and(eq(teamMember.userId, created?.id ?? ''), eq(teamMember.teamId, defaultTeamId)))
            .all();
        expect(joined).toHaveLength(1);
        expect(await firstMountId(extractSessionToken(res.headers), created?.id ?? '')).toBeString();
    });

    test('a first sign-in without a name, or with only spaces, names the member by their address', async () => {
        for (const name of [undefined, '  ']) {
            const local = `kim-${crypto.randomUUID()}`;
            await signInAs(providerId, { sub: crypto.randomUUID(), email: `${local}@${domain}`, name });
            expect((await getUserByEmail(`${local}@${domain}`))?.name).toBe(local);
        }
    });

    test('a second sign-in as the same person reuses the account', async () => {
        const profile = { sub: crypto.randomUUID(), email: `eva-${crypto.randomUUID()}@${domain}`, name: 'Eva Stub' };
        await signInAs(providerId, profile);
        const res = await signInAs(providerId, profile);
        expect(res.headers.get('location')).toBe(LOGIN_PAGE);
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
        expect((await signInAs(providerId, max)).headers.get('location')).toBe(LOGIN_PAGE);
        expect(tokensOf(max.email)).toEqual(none);
        await signInAs(providerId, ute);
        expect(tokensOf(ute.email)).toEqual(none);
    });

    test('an existing account is linked only once marked', async () => {
        const email = `ida-${crypto.randomUUID()}@${domain}`;
        const ida = await createTestUser(email, 'testpassword123', 'Ida');
        const profile = { sub: crypto.randomUUID(), email, name: 'Ida' };
        expect(refusal(await signInAs(providerId, profile))).toBe('account not linked');
        expect(loginsOf(ida.id).filter((login) => login.providerId === providerId)).toHaveLength(0);
        mark(ida.id);
        expect((await signInAs(providerId, profile)).headers.get('location')).toBe(LOGIN_PAGE);
        expect(loginsOf(ida.id).filter((login) => login.providerId === providerId)).toHaveLength(1);
    });

    test('a deactivated member lands on the login page as deactivated with no session, linked or only marked', async () => {
        const sessionsOf = (userId: string) =>
            getAuthDrizzleDb().select().from(session).where(eq(session.userId, userId)).all().length;
        const profile = { sub: crypto.randomUUID(), email: `nia-${crypto.randomUUID()}@${domain}`, name: 'Nia' };
        await signInAs(providerId, profile);
        const nia = present(await getUserByEmail(profile.email), 'the linked member');
        setDeactivatedAt(nia.id, new Date());
        const refused = await signInAs(providerId, profile);
        expect(refused.headers.get('location')?.startsWith(LOGIN_PAGE)).toBe(true);
        expect(refusal(refused)).toBe('account_deactivated');
        expect(sessionsOf(nia.id)).toBe(1);
        setDeactivatedAt(nia.id, null);
        expect((await signInAs(providerId, profile)).headers.get('location')).toBe(LOGIN_PAGE);
        expect(sessionsOf(nia.id)).toBe(2);

        const email = `otto-${crypto.randomUUID()}@${domain}`;
        const otto = await createTestUser(email, 'testpassword123', 'Otto');
        mark(otto.id);
        setDeactivatedAt(otto.id, new Date());
        const before = sessionsOf(otto.id);
        const logins = loginsOf(otto.id);
        const marked = await signInAs(providerId, { sub: crypto.randomUUID(), email, name: 'Otto' });
        expect(refusal(marked)).toBe('account_deactivated');
        expect(sessionsOf(otto.id)).toBe(before);
        expect(loginsOf(otto.id)).toEqual(logins);
    });

    // better-auth lower-cases an address before the guards see it, and the Kelvin sign lower-cases to a plain k.
    test('a look-alike address from the login system links no account and makes none', async () => {
        const kelvin = String.fromCharCode(0x212a);
        const nbsp = String.fromCharCode(0xa0);
        const kim = await createTestUser(`kim-${crypto.randomUUID()}@${domain}`, 'testpassword123', 'Kim');
        mark(kim.id);
        const kai = `kai-${crypto.randomUUID()}@${domain}`;
        const lia = `lia-${crypto.randomUUID()}@${domain}`;
        for (const email of [
            `${kelvin}${kim.email.slice(1)}`,
            `${kelvin}${kai.slice(1)}`,
            ` ${lia}`,
            `${nbsp}${lia}`,
        ]) {
            const res = await signInAs(providerId, { sub: crypto.randomUUID(), email, name: 'Kim' });
            expect({ email, page: res.headers.get('location')?.split('?')[0], error: refusal(res) }).toEqual({
                email,
                page: LOGIN_PAGE,
                error: 'address_not_allowed',
            });
            if (email.toLowerCase() !== kim.email) expect(await getUserByEmail(email)).toBeNull();
        }
        expect(loginsOf(kim.id).filter((login) => login.providerId === providerId)).toHaveLength(0);
        expect(await getUserByEmail(kai)).toBeNull();
        expect(await getUserByEmail(lia)).toBeNull();
    });

    // A quoted, tagged or dotted local part names the same mailbox as a plain one at many mail servers.
    test('an address with a local part SSO does not take is refused and makes no account', async () => {
        for (const email of [`"postmaster"@${domain}`, `postmaster+x@${domain}`, `.jan@${domain}`]) {
            const res = await signInAs(providerId, { sub: crypto.randomUUID(), email, name: 'Odd' });
            expect({ email, error: refusal(res) }).toEqual({ email, error: 'address_not_allowed' });
            expect(await getUserByEmail(email)).toBeNull();
        }
        const email = `Jan.Doe-1@${domain}`;
        const res = await signInAs(providerId, { sub: crypto.randomUUID(), email, name: 'Jan Doe' });
        expect(res.headers.get('location')).toBe(LOGIN_PAGE);
        expect((await getUserByEmail(email.toLowerCase()))?.email).toBe(email.toLowerCase());
    });

    test('an address in capitals from the login system signs in and links the marked account', async () => {
        const kim = await createTestUser(`kim-${crypto.randomUUID()}@${domain}`, 'testpassword123', 'Kim');
        mark(kim.id);
        const email = `K${kim.email.slice(1)}`;
        const res = await signInAs(providerId, { sub: crypto.randomUUID(), email, name: 'Kim' });
        expect(res.headers.get('location')).toBe(LOGIN_PAGE);
        expect(loginsOf(kim.id).filter((login) => login.providerId === providerId)).toHaveLength(1);
    });

    const createMember = (body: object) =>
        authedRequest(ctx.alice.user.sessionToken, '/settings/users', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });

    test('a member an admin made without a password has none, is marked, and their first sign-in opens the account', async () => {
        const email = `kai-${crypto.randomUUID()}@${domain}`;
        const { id } = await assertJson<{ id: string }>(await createMember({ name: 'Kai', email, role: 'member' }));
        expect(loginsOf(id)).toEqual([]);
        expect((await getUserByEmail(email))?.emailVerified).toBe(true);
        const res = await signInAs(providerId, { sub: crypto.randomUUID(), email, name: 'Kai' });
        expect(res.headers.get('location')).toBe(LOGIN_PAGE);
        expect(loginsOf(id).map((login) => login.providerId)).toEqual([providerId]);
    });

    test('an address typed with spaces and capitals is stored trimmed and lower-cased, and the first sign-in opens it', async () => {
        const email = `lea-${crypto.randomUUID()}@${domain}`;
        const body = { name: 'Lea', email: ` ${email.toUpperCase()} `, role: 'member' };
        const { id } = await assertJson<{ id: string }>(await createMember(body));
        expect((await getUserByEmail(email))?.id).toBe(id);
        const res = await signInAs(providerId, { sub: crypto.randomUUID(), email, name: 'Lea' });
        expect(res.headers.get('location')).toBe(LOGIN_PAGE);
        expect(loginsOf(id).map((login) => login.providerId)).toEqual([providerId]);
    });

    // The login system's own address must be plain to sign in, so a passwordless account with any other could never.
    test("without a password, an admin, an unproven provider's address and one that isn't plain are 400 and make nothing", async () => {
        const SSO_ONLY =
            'SSO is only for a member, not an admin, whose address is on a proven SSO domain and uses only letters, digits, dots, hyphens and underscores';
        const unproven = `stub-${crypto.randomUUID()}.com`;
        await register(crypto.randomUUID(), unproven);
        for (const [email, role] of [
            [`ada-${crypto.randomUUID()}@${domain}`, 'admin'],
            [`ivo-${crypto.randomUUID()}@${unproven}`, 'member'],
            [`j${String.fromCharCode(0xfc)}rgen-${crypto.randomUUID()}@${domain}`, 'member'],
            // A Kelvin sign would lower-case to a plain k, so the address is checked as it was typed.
            [`${String.fromCharCode(0x212a)}ai-${crypto.randomUUID()}@${domain}`, 'member'],
            [`kai+x-${crypto.randomUUID()}@${domain}`, 'member'],
        ]) {
            const res = await createMember({ name: 'Refused', email, role });
            expect({ email, status: res.status, reason: await res.text() }).toEqual({
                email,
                status: 400,
                reason: SSO_ONLY,
            });
            expect(await getUserByEmail(email)).toBeNull();
        }
    });

    test("a member made with a password on a provider's domain keeps it and is not marked", async () => {
        const email = `mia-${crypto.randomUUID()}@${domain}`;
        // Typed with the DNS root's dot, which the account's address never has.
        const body = { name: 'Mia', email: `${email}.`, password: 'testpassword123', role: 'member' };
        const { id } = await assertJson<{ id: string }>(await createMember(body));
        expect(loginsOf(id).map((login) => login.providerId)).toEqual(['credential']);
        expect((await getUserByEmail(email))?.emailVerified).toBe(false);
        expect(await signsIn(email, 'testpassword123')).toBe(true);
    });

    // better-auth's password sign-in is asked too, so the rule Eigen applies stays the rule better-auth has.
    test('with a password, an address better-auth takes at sign-in signs in, and any other is 400 and makes nothing', async () => {
        const password = 'testpassword123';
        const cyrillic = `stub-${crypto.randomUUID()}.xn--p1ai`;
        const munich = `stub-${crypto.randomUUID()}.xn--mnchen-3ya.de`;
        for (const international of [cyrillic, munich]) {
            await register(crypto.randomUUID(), international);
            await updateServerConfig({ memberDomains: { [international]: true } });
        }
        const tag = crypto.randomUUID();
        for (const email of [`jan+${tag}@${domain}`, `o'brien-${tag}@${domain}`, `jan-${tag}@${munich}`]) {
            await assertJson<{ id: string }>(await createMember({ name: 'Taken', email, password, role: 'member' }));
            expect({ email, signsIn: await signsIn(email, password) }).toEqual({ email, signsIn: true });
        }
        for (const email of [
            `j${String.fromCharCode(0xfc)}rgen-${tag}@${domain}`,
            `.jan-${tag}@${domain}`,
            `a..b-${tag}@${domain}`,
            `a&b-${tag}@${domain}`,
            `jan-${tag}@${cyrillic}`,
        ]) {
            const res = await createMember({ name: 'Refused', email, password, role: 'member' });
            expect({ email, status: res.status, reason: await res.text() }).toEqual({
                email,
                status: 400,
                reason: `${email} is not a valid email address`,
            });
            expect(await getUserByEmail(email)).toBeNull();
            const refused = await rejectionOf(auth.api.signInEmail({ body: { email, password } }));
            expect({ email, refused: refused.message }).toEqual({ email, refused: 'Invalid email' });
        }
    });

    test('an address with a second @, a second sub and an admin are refused at the callback', async () => {
        const twoAts = `max@other.org@${domain}`;
        const smuggled = await signInAs(providerId, { sub: crypto.randomUUID(), email: twoAts, name: 'Max' });
        expect(refusal(smuggled)).toBe('address_not_allowed');
        expect(await getUserByEmail(twoAts)).toBeNull();

        const email = `ole-${crypto.randomUUID()}@${domain}`;
        await signInAs(providerId, { sub: crypto.randomUUID(), email, name: 'Ole' });
        const ole = present(await getUserByEmail(email), 'the new member');
        mark(ole.id);
        const second = await signInAs(providerId, { sub: crypto.randomUUID(), email, name: 'Another Ole' });
        expect(refusal(second)).toBe('account_taken');
        expect(loginsOf(ole.id)).toHaveLength(1);

        const adminSub = crypto.randomUUID();
        const adminEmail = `ada-${crypto.randomUUID()}@${domain}`;
        await signInAs(providerId, { sub: adminSub, email: adminEmail, name: 'Ada' });
        const ada = await getUserByEmail(adminEmail);
        setOrgRole(ada?.id ?? '', 'admin');
        const promoted = await signInAs(providerId, { sub: adminSub, email: adminEmail, name: 'Ada' });
        expect(refusal(promoted)).toBe('password_required');
    });

    test('making an SSO member an admin needs a password, and takes their SSO logins, mark, sessions and app passwords', async () => {
        const email = `lea-${crypto.randomUUID()}@${domain}`;
        const sub = crypto.randomUUID();
        const token = extractSessionToken((await signInAs(providerId, { sub, email, name: 'Lea' })).headers);
        const leaId = (await getUserByEmail(email))?.id ?? '';
        mark(leaId);
        const appPassword = await auth.api.createApiKey({
            body: { name: 'phone' },
            headers: { cookie: `better-auth.session_token=${token}` },
        });

        const refused = await promote(leaId);
        expect(refused.status).toBe(400);
        expect(await hasSession(token)).toBe(true);
        expect(loginsOf(leaId).filter((login) => login.providerId === providerId)).toHaveLength(1);

        expect((await promote(leaId, 'new-password-1')).status).toBe(200);
        expect(await hasSession(token)).toBe(false);
        expect(loginsOf(leaId).filter((login) => login.providerId === providerId)).toHaveLength(0);
        expect((await getUserByEmail(email))?.emailVerified).toBe(false);
        expect(await statusOf(verifyProtocolAuth(email, appPassword.key, 'mail'))).toBe(401);
        expect(await signsIn(email, 'new-password-1')).toBe(true);
        // Marked, the account would link again, so it is the admin guard that refuses it.
        mark(leaId);
        expect(refusal(await signInAs(providerId, { sub, email, name: 'Lea' }))).toBe('password_required');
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
        expect(await statusOf(verifyProtocolAuth(email, appPassword.key, 'mail'))).toBe(401);
        expect(loginsOf(ivoId).map((login) => login.providerId)).toEqual(['credential']);
        expect((await getUserByEmail(email))?.emailVerified).toBe(false);
        expect(refusal(await signInAs(providerId, { sub, email, name: 'Ivo' }))).toBe('account not linked');
        expect(await signsIn(email, 'new-password-1')).toBe(true);
    });

    // Signed in this long ago: by default a minute past the app password's limit, as a session left open for days is.
    async function age(token: string, ms = APP_PASSWORD_FRESH_MS + 60_000): Promise<void> {
        const signedIn = await auth.api.getSession({
            headers: new Headers({ cookie: `better-auth.session_token=${token}` }),
        });
        getAuthDrizzleDb()
            .update(session)
            .set({ createdAt: new Date(Date.now() - ms) })
            .where(eq(session.id, signedIn?.session.id ?? ''))
            .run();
    }

    const createAppPassword = (token: string) =>
        authedRequest(token, '/auth/api-key/create', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'phone' }),
        });

    test('a member without a password makes an app password only from a fresh session', async () => {
        const email = `pia-${crypto.randomUUID()}@${domain}`;
        const token = extractSessionToken(
            (await signInAs(providerId, { sub: crypto.randomUUID(), email, name: 'Pia' })).headers,
        );
        expect((await createAppPassword(token)).status).toBe(200);

        await age(token);
        const refused = await createAppPassword(token);
        expect(refused.status).toBe(403);
        expect(((await refused.json()) as { code: string }).code).toBe('SESSION_NOT_FRESH');
    });

    // Pins the limit where better-auth's freshAge had it, a day.
    test('a session a minute inside the day still makes one', async () => {
        const email = `ria-${crypto.randomUUID()}@${domain}`;
        const token = extractSessionToken(
            (await signInAs(providerId, { sub: crypto.randomUUID(), email, name: 'Ria' })).headers,
        );
        await age(token, APP_PASSWORD_FRESH_MS - 60_000);
        expect((await createAppPassword(token)).status).toBe(200);
    });

    test('a confirm asks the login system to sign the person in again', async () => {
        const start = await app.handle(
            new Request('http://localhost/auth/sign-in/sso', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    providerId,
                    callbackURL: LOGIN_PAGE,
                    errorCallbackURL: LOGIN_PAGE,
                    additionalParams: { prompt: 'login' },
                }),
            }),
        );
        const { url } = await assertJson<{ url: string }>(start);
        expect(new URL(url).searchParams.get('prompt')).toBe('login');
    });

    test('a password member and a call on the server make an app password from any session', async () => {
        const member = await freshUser('Rob');
        await age(member.sessionToken);
        expect((await createAppPassword(member.sessionToken)).status).toBe(200);

        const email = `uwe-${crypto.randomUUID()}@${domain}`;
        await age(
            extractSessionToken((await signInAs(providerId, { sub: crypto.randomUUID(), email, name: 'Uwe' })).headers),
        );
        const userId = (await getUserByEmail(email))?.id ?? '';
        const created = await auth.api.createApiKey({ body: { name: 'phone', userId } });
        expect(created.referenceId).toBe(userId);
    });

    // A rogue login system sends the person on to the honest one, which returns them to its own redirect address with
    // a code but the rogue's state. A callback that found the provider in the state would hand the code to the rogue,
    // whose owner could then redeem it as the person.
    test("a code returned with another provider's state reaches no token endpoint and signs nobody in", async () => {
        const rogueId = crypto.randomUUID();
        const rogueDomain = `rogue-${crypto.randomUUID()}.com`;
        await register(rogueId, rogueDomain, `${SSO_STUB_ORIGIN}/rogue`);
        await prove(rogueId, rogueDomain);
        const honest = await beginSignIn(providerId);
        const viaRogue = await beginSignIn(rogueId);
        const code = codeFor({ sub: crypto.randomUUID(), email: `vic-${crypto.randomUUID()}@${domain}`, name: 'Vic' });

        await returnWith({ ...viaRogue, redirectUri: honest.redirectUri }, code);
        const stolen = codesSent.find((sent) => sent.at === '/rogue/token')?.code ?? '';
        const attacker = await returnWith(await beginSignIn(providerId), stolen);

        expect({
            sentTo: codesSent.filter((sent) => sent.code === code).map((sent) => sent.at),
            attackerSignedIn: attacker.headers
                .getSetCookie()
                .some((cookie) => cookie.startsWith('better-auth.session_token=')),
        }).toEqual({ sentTo: [], attackerSignedIn: false });
    });

    test('a refusal and a state that cannot be read land on the login page with a code', async () => {
        const off = await signInAs(providerId, { sub: crypto.randomUUID(), email: 'max@other.org', name: 'Max' });
        expect(off.headers.get('location')?.split('?')[0]).toBe(LOGIN_PAGE);
        const signIn = await beginSignIn(providerId);
        const code = codeFor({ sub: crypto.randomUUID(), email: `kim-${crypto.randomUUID()}@${domain}`, name: 'Kim' });
        const lost = await returnWith({ ...signIn, state: 'not-a-state' }, code);
        expect(lost.headers.get('location')?.split('?')[0]).toBe(LOGIN_PAGE);
        expect(refusal(lost)).toBe('state_mismatch');
    });

    // A role address is reserved on the mail domain only, so this provider signs people in for the mail domain.
    test('a first sign-in as a role address lands on the login page as reserved', async () => {
        const mailProviderId = crypto.randomUUID();
        await register(mailProviderId, getMailDomain());
        await prove(mailProviderId, getMailDomain());
        try {
            const email = `postmaster@${getMailDomain()}`;
            const res = await signInAs(mailProviderId, { sub: crypto.randomUUID(), email, name: 'Post Master' });
            expect(res.headers.get('location')?.split('?')[0]).toBe(LOGIN_PAGE);
            expect(refusal(res)).toBe('address_reserved');
            expect(await getUserByEmail(email)).toBeNull();
        } finally {
            getAuthDrizzleDb().delete(ssoProvider).where(eq(ssoProvider.providerId, mailProviderId)).run();
        }
    });

    test("a first sign-in with a team's address lands on the login page as reserved", async () => {
        const mailProviderId = crypto.randomUUID();
        await register(mailProviderId, getMailDomain());
        await prove(mailProviderId, getMailDomain());
        try {
            const teamId = await createTeam(ctx, getPublicConfig().orgId, 'SSO Sales');
            const email = `sales-${crypto.randomUUID()}@${getMailDomain()}`;
            getAuthDrizzleDb().insert(mailAddress).values({ address: email, teamId }).run();
            const res = await signInAs(mailProviderId, { sub: crypto.randomUUID(), email, name: 'Sales Person' });
            expect(res.headers.get('location')?.split('?')[0]).toBe(LOGIN_PAGE);
            expect(refusal(res)).toBe('address_reserved');
            expect(await getUserByEmail(email)).toBeNull();
        } finally {
            getAuthDrizzleDb().delete(ssoProvider).where(eq(ssoProvider.providerId, mailProviderId)).run();
        }
    });

    // As when the DNS step stopped after the plugin's proof.
    test('a first sign-in on a proven domain that is no member domain yet lands on the login page as not allowed', async () => {
        const halfwayId = crypto.randomUUID();
        const halfway = `stub-${crypto.randomUUID()}.com`;
        await register(halfwayId, halfway);
        await proveWithPlugin(halfwayId);
        const email = `ivo-${crypto.randomUUID()}@${halfway}`;
        const res = await signInAs(halfwayId, { sub: crypto.randomUUID(), email, name: 'Ivo' });
        expect(res.headers.get('location')?.split('?')[0]).toBe(LOGIN_PAGE);
        expect(refusal(res)).toBe('address_not_allowed');
        expect(await getUserByEmail(email)).toBeNull();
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

    describe('the security log', () => {
        test('a sign-in through the provider writes ok with the provider', async () => {
            const email = `log-${crypto.randomUUID()}@${domain}`;
            const before = securityLogLines().length;
            const res = await signInAs(providerId, { sub: crypto.randomUUID(), email, name: 'Log Stub' });
            expect(res.headers.get('location')).toBe(LOGIN_PAGE);
            const created = present(await getUserByEmail(email), 'the new member');
            expect(securityLogLinesSince(before, { who: created.id })).toEqual([
                expect.objectContaining({
                    via: 'web',
                    method: 'sso',
                    outcome: 'ok',
                    who: created.id,
                    provider: providerId,
                }),
            ]);
        });

        test('a refused first sign-in writes failed with the refusal and no address', async () => {
            const email = `max-${crypto.randomUUID()}@other.org`;
            const before = securityLogLines().length;
            const res = await signInAs(providerId, { sub: crypto.randomUUID(), email, name: 'Max' });
            expect(refusal(res)).toBe('address_off_domain');
            expect(await getUserByEmail(email)).toBeNull();
            const [line] = securityLogLinesSince(before, { provider: providerId });
            expect(line).toMatchObject({
                method: 'sso',
                outcome: 'failed',
                reason: 'address_off_domain',
                provider: providerId,
            });
            expect(line).not.toHaveProperty('who');
            expect(securityLogText()).not.toContain(email);
        });

        test('a callback with a bad state writes no line', async () => {
            const signIn = await beginSignIn(providerId);
            const code = codeFor({
                sub: crypto.randomUUID(),
                email: `kim-${crypto.randomUUID()}@${domain}`,
                name: 'Kim',
            });
            const before = securityLogLines().length;
            expect(refusal(await returnWith({ ...signIn, state: 'not-a-state' }, code))).toBe('state_mismatch');
            expect(securityLogLinesSince(before, { provider: providerId })).toEqual([]);
        });

        test('a code the login system refuses after an accepted state writes failed with the provider', async () => {
            const signIn = await beginSignIn(providerId);
            const before = securityLogLines().length;
            expect(refusal(await returnWith(signIn, 'never-issued'))).toBe('invalid_provider');
            expect(securityLogLinesSince(before, { provider: providerId })).toEqual([
                expect.objectContaining({ method: 'sso', outcome: 'failed', reason: 'invalid_provider' }),
            ]);
        });

        // better-auth sends an `error` the browser brings back on before it checks the provider, so neither is trusted.
        describe('a code the browser brought back', () => {
            const ip = '198.51.100.61';
            async function comeBack(provider: string, error: string): Promise<Response> {
                const signIn = await beginSignIn(providerId);
                const callback = new URL(signIn.redirectUri);
                callback.pathname = callback.pathname.replace(providerId, provider);
                callback.searchParams.set('state', signIn.state);
                callback.searchParams.set('error', error);
                return app.handle(new Request(callback, { headers: { cookie: signIn.cookies, 'X-Real-IP': ip } }));
            }

            test("writes failed with the login system's code and no provider", async () => {
                const before = securityLogLines().length;
                expect(refusal(await comeBack(providerId, 'access_denied'))).toBe('access_denied');
                const lines = securityLogLinesSince(before, { ip });
                expect(lines).toEqual([
                    expect.objectContaining({ method: 'sso', outcome: 'failed', reason: 'access_denied' }),
                ]);
                expect(lines[0]).not.toHaveProperty('provider');
            });

            test("names no provider at another configured provider's callback, nor a made-up one", async () => {
                const otherId = crypto.randomUUID();
                await register(otherId, `other-${crypto.randomUUID()}.com`);
                const before = securityLogLines().length;
                expect(refusal(await comeBack(otherId, 'access_denied'))).toBe('access_denied');
                await comeBack('break-glass-admin', 'access_denied');
                const lines = securityLogLinesSince(before, { ip });
                expect(lines).toEqual([
                    expect.objectContaining({ method: 'sso', reason: 'access_denied' }),
                    expect.objectContaining({ method: 'sso', reason: 'access_denied' }),
                ]);
                for (const line of lines) expect(line).not.toHaveProperty('provider');
            });

            test('reads other for a code that is not shaped as one, such as an address or a long text', async () => {
                const before = securityLogLines().length;
                await comeBack(providerId, 'someone@example.com');
                await comeBack(providerId, 'x'.repeat(65));
                const lines = securityLogLinesSince(before, { ip });
                expect(lines.map((line) => line['reason'])).toEqual(['other', 'other']);
                for (const line of lines) expect(line).not.toHaveProperty('provider');
            });
        });
    });
});
