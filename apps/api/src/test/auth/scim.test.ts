import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { account, ssoProvider, user as userTable } from '../../../auth-schema';
import { auth, getAuthDrizzleDb } from '../../lib/auth/auth';
import { createGuestUser } from '../../lib/auth/guest-auth';
import { verifyProtocolAuth } from '../../lib/auth/protocol-auth';
import { getPublicConfig, updateServerConfig } from '../../lib/config/server-config';
import { addTeamAlias, setTeamAddress } from '../../lib/team/set-team-address';
import type { User } from '../../lib/user';
import { getOrgRole, getUserByEmail, getUserById } from '../../lib/user';
import { createMember } from '../../lib/user/member';
import { scimRouter } from '../../routes/scim';
import { restoreEnvAfterEach } from '../env-test-helpers';
import { statusOf } from '../rejection-test-helpers';
import { securityLogLines, securityLogLinesSince } from '../security-log-test-helpers';
import type { TestContext, TestUser } from '../setup';
import {
    app,
    assertJson,
    createTeam,
    createTestUser,
    extractSessionToken,
    freshUser,
    getTestContext,
    newDomain,
} from '../setup';
import {
    loginsOf,
    registerProvider,
    setDeactivatedAt,
    setDomainVerified,
    setOrgRole,
    signInAs,
    startLoginSystem,
} from '../sso-test-helpers';
import { SSO_STUB_ORIGIN } from '../test-env';
import { present } from '../wait-test-helpers';

const TOKEN = 'scim-test-token';
const SCIM = 'application/scim+json';
const USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
const ERROR_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:Error';
const LIST_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';
const SSO_LAPSED = "SSO does not take this member's address, such as when its domain is no longer proven";

function scim(method: string, path: string, body?: object | string, authorization = `Bearer ${TOKEN}`) {
    return app.handle(
        new Request(`http://localhost/scim/v2${path}`, {
            method,
            headers: { 'Content-Type': SCIM, Authorization: authorization, 'X-Real-IP': '10.68.0.1' },
            body: typeof body === 'string' ? body : body && JSON.stringify(body),
        }),
    );
}

async function scimJson(res: Response, status: number): Promise<Record<string, unknown>> {
    expect(res.headers.get('content-type')).toStartWith(SCIM);
    return assertJson(res, status);
}

describe('SCIM', () => {
    restoreEnvAfterEach(['EIGEN_SCIM_TOKEN', 'MAIL_DOMAIN']);
    let ctx: TestContext;
    let stub: ReturnType<typeof Bun.serve>;
    let domain: string;
    let providerId: string;

    // A person as authentik's SCIM provider sends them, with keys Eigen never reads.
    function person(email: string, extra: object = {}): Record<string, unknown> {
        return {
            schemas: [USER_SCHEMA],
            userName: email.split('@')[0],
            name: { formatted: 'Nia Stub', givenName: 'Nia', familyName: 'Stub' },
            displayName: 'Nia Stub',
            emails: [{ value: email, type: 'other', primary: true }],
            active: true,
            externalId: crypto.randomUUID(),
            photos: [{ value: 'https://auth.example.com/nia.png', type: 'photo' }],
            locale: 'de-DE',
            ...extra,
        };
    }

    function patch(...operations: unknown[]): object {
        return { schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations: operations };
    }

    function freshAddress(local: string): string {
        return `${local}-${crypto.randomUUID().slice(0, 8)}@${domain}`;
    }

    // A domain of its own whose provider, at the test's login system, is proven.
    async function provenDomain(): Promise<{ providerId: string; domain: string }> {
        const proven = { providerId: crypto.randomUUID(), domain: newDomain() };
        await registerProvider(ctx.alice.user.sessionToken, proven.providerId, proven.domain);
        setDomainVerified(proven.providerId, true);
        await updateServerConfig({ memberDomains: { [proven.domain]: true } });
        return proven;
    }

    // A member on the proven domain, with a password and a session.
    function member(local: string): Promise<TestUser> {
        return createTestUser(freshAddress(local), 'testpassword123', local);
    }

    // A member the login system made an account for, who never signed in.
    async function provisioned(local: string): Promise<User> {
        const email = freshAddress(local);
        await scimJson(await scim('POST', '/Users', person(email)), 201);
        return present(await getUserByEmail(email), local);
    }

    // The cookie of a browser in which the person at that address signed in by SSO.
    async function signedInBySso(email: string): Promise<Headers> {
        const res = await signInAs(providerId, { sub: crypto.randomUUID(), email });
        return new Headers({ cookie: `better-auth.session_token=${extractSessionToken(res.headers)}` });
    }

    function linesAbout(before: number, userId: string): Record<string, unknown>[] {
        return securityLogLinesSince(before, { kind: 'admin', target: userId });
    }

    beforeAll(async () => {
        stub = startLoginSystem();
        ctx = await getTestContext();
        ({ providerId, domain } = await provenDomain());
    });

    afterAll(() => stub.stop(true));

    beforeEach(() => {
        process.env['EIGEN_SCIM_TOKEN'] = TOKEN;
    });

    describe('the key', () => {
        test('unset or empty, a route answers an empty 404, as for an unknown path, even to a body that is no JSON', async () => {
            for (const value of [undefined, '']) {
                if (value === undefined) delete process.env['EIGEN_SCIM_TOKEN'];
                else process.env['EIGEN_SCIM_TOKEN'] = value;
                const res = await scim('POST', '/Users', '{not json');
                expect({ value, status: res.status, body: await res.text() }).toEqual({ value, status: 404, body: '' });
            }
        });

        test("unset, the app's refusal of another site's request is no SCIM answer either", async () => {
            delete process.env['EIGEN_SCIM_TOKEN'];
            const res = await app.handle(
                new Request('http://localhost/scim/v2/Users', {
                    method: 'POST',
                    headers: { 'Content-Type': SCIM, Origin: 'https://evil.example', 'X-Real-IP': '10.68.0.1' },
                    body: '{}',
                }),
            );
            expect(res.status).toBe(403);
            expect(res.headers.get('content-type')).not.toStartWith(SCIM);
        });

        test('on every route a wrong or missing key gets a 401 in SCIM shape naming the Bearer scheme, and nothing changes', async () => {
            const { id, email } = await member('keyless');
            expect(scimRouter.routes.map(({ method, path }) => `${method} ${path}`)).toContain(
                'DELETE /scim/v2/Users/:id',
            );
            for (const { method, path } of scimRouter.routes) {
                const url = path.slice('/scim/v2'.length).replace(/:id|\*/, id);
                const verb = method === 'ALL' ? 'PUT' : method;
                const body = verb === 'GET' ? undefined : person(email, { active: false });
                for (const authorization of ['', `Bearer ${TOKEN}x`]) {
                    const res = await scim(verb, url, body, authorization);
                    expect({
                        route: `${method} ${path}`,
                        authorization,
                        body: await scimJson(res, 401),
                        scheme: res.headers.get('www-authenticate'),
                    }).toEqual({
                        route: `${method} ${path}`,
                        authorization,
                        body: { schemas: [ERROR_SCHEMA], status: '401', detail: 'Unauthorized' },
                        scheme: 'Bearer',
                    });
                }
            }
            expect((await getUserById(id))?.deactivatedAt).toBeNull();
        });
    });

    describe('GET /ServiceProviderConfig', () => {
        test('of the six optional parts names only PATCH as supported', async () => {
            const config = await scimJson(await scim('GET', '/ServiceProviderConfig'), 200);
            const parts = ['bulk', 'filter', 'changePassword', 'sort', 'etag'];
            expect(config).toMatchObject({
                patch: { supported: true },
                ...Object.fromEntries(parts.map((part) => [part, { supported: false }])),
            });
        });
    });

    describe('the lists and groups', () => {
        test('the lists of people and groups are empty, and a group is never written', async () => {
            await member('listed');
            const empty = { schemas: [LIST_SCHEMA], totalResults: 0, itemsPerPage: 0, startIndex: 1, Resources: [] };
            expect(await scimJson(await scim('GET', '/Users'), 200)).toEqual(empty);
            expect(await scimJson(await scim('GET', '/Groups'), 200)).toEqual(empty);
            const refused = { schemas: [ERROR_SCHEMA], status: '501', detail: 'Eigen does not sync groups' };
            expect(await scimJson(await scim('POST', '/Groups', { displayName: 'Staff' }), 501)).toEqual(refused);
            expect(await scimJson(await scim('PUT', '/Groups/staff', { displayName: 'Staff' }), 501)).toEqual(refused);
        });
    });

    describe('POST /Users', () => {
        test('makes a member without a password, marked for SSO, named once, and answers with what it got', async () => {
            const email = freshAddress('Nia.Stub');
            const sent = person(email);
            const before = securityLogLines().length;

            const answer = await scimJson(await scim('POST', '/Users', sent), 201);
            const created = present(await getUserByEmail(email), 'the new account');
            expect(answer).toEqual({ ...sent, id: created.id });
            expect(created.email).toBe(email.toLowerCase());
            expect(created.name).toBe('Nia Stub');
            expect(created.emailVerified).toBe(true);
            expect(loginsOf(created.id)).toEqual([]);
            expect(await getOrgRole(created.id)).toBe('member');
            expect(linesAbout(before, created.id)).toEqual([
                {
                    at: expect.any(String),
                    kind: 'admin',
                    by: 'scim',
                    action: 'user.created',
                    target: created.id,
                    role: 'member',
                    ssoOnly: true,
                },
            ]);
        });

        test('without a display name is named after the address, whatever its name parts say', async () => {
            for (const displayName of [undefined, ' ']) {
                const email = freshAddress('ola');
                await scimJson(await scim('POST', '/Users', person(email, { displayName })), 201);
                expect({ displayName, name: (await getUserByEmail(email))?.name }).toEqual({
                    displayName,
                    name: email.split('@')[0],
                });
            }
        });

        test('takes the email marked primary, and the first when none is marked', async () => {
            const work = freshAddress('pia');
            const other = freshAddress('other');
            const marked = person(other, {
                emails: [
                    { value: other, primary: false },
                    { value: work, primary: true },
                ],
            });
            await scimJson(await scim('POST', '/Users', marked), 201);
            expect((await getUserByEmail(work))?.email).toBe(work);
            expect(await getUserByEmail(other)).toBeNull();

            const first = freshAddress('rui');
            const second = freshAddress('second');
            const unmarked = person(first, { emails: [{ value: first }, { value: second }] });
            await scimJson(await scim('POST', '/Users', unmarked), 201);
            expect((await getUserByEmail(first))?.email).toBe(first);
            expect(await getUserByEmail(second)).toBeNull();
        });

        test('takes a body sent in chunks, as some login systems do, and refuses one past 1 MiB', async () => {
            const chunked = (text: string) =>
                app.handle(
                    new Request('http://localhost/scim/v2/Users', {
                        method: 'POST',
                        headers: {
                            'Content-Type': SCIM,
                            Authorization: `Bearer ${TOKEN}`,
                            'Transfer-Encoding': 'chunked',
                        },
                        body: new Response(text).body,
                    }),
                );
            const sent = person(`chunked-${crypto.randomUUID()}@${domain}`);
            await scimJson(await chunked(JSON.stringify(sent)), 201);
            await scimJson(await chunked(JSON.stringify({ ...sent, photos: 'x'.repeat(1024 * 1024) })), 413);
        });

        test('for a member who has the address answers with their id and changes nothing, the name included', async () => {
            const kai = await member('kai');
            const before = securityLogLines().length;
            const sent = person(kai.email.toUpperCase(), { displayName: 'Someone Else' });

            for (let i = 0; i < 2; i++) {
                expect(await scimJson(await scim('POST', '/Users', sent), 200)).toEqual({ ...sent, id: kai.id });
            }
            const after = present(await getUserById(kai.id), 'kai');
            expect([after.name, after.emailVerified, after.deactivatedAt]).toEqual(['kai', false, null]);
            expect(linesAbout(before, kai.id)).toEqual([]);
        });

        test('with active false deactivates a member who is still in, and a repeat writes nothing', async () => {
            const lea = await member('lea');
            const before = securityLogLines().length;
            const sent = person(lea.email, { active: false });

            expect(await scimJson(await scim('POST', '/Users', sent), 200)).toEqual({ ...sent, id: lea.id });
            const at = present(await getUserById(lea.id), 'lea').deactivatedAt;
            expect(at).toBeInstanceOf(Date);
            expect(await scimJson(await scim('POST', '/Users', sent), 200)).toMatchObject({ active: false });
            expect((await getUserById(lea.id))?.deactivatedAt).toEqual(at);
            expect(linesAbout(before, lea.id).map((line) => [line['by'], line['action']])).toEqual([
                ['scim', 'user.deactivated'],
            ]);
        });

        test('with active false and no account makes nothing and answers 400', async () => {
            const email = freshAddress('gone');
            expect(await scimJson(await scim('POST', '/Users', person(email, { active: false })), 400)).toEqual({
                schemas: [ERROR_SCHEMA],
                status: '400',
                detail: 'An inactive person gets no account',
            });
            expect(await getUserByEmail(email)).toBeNull();
        });

        test('never reactivates: a deactivated account answers with its id and what it got, and stays as it was', async () => {
            const mo = await member('mo');
            const at = new Date('2026-03-01T09:00:00Z');
            setDeactivatedAt(mo.id, at);
            const before = securityLogLines().length;
            const sent = person(mo.email);

            expect(await scimJson(await scim('POST', '/Users', sent), 200)).toEqual({ ...sent, id: mo.id });
            expect((await getUserById(mo.id))?.deactivatedAt).toEqual(at);
            expect(linesAbout(before, mo.id)).toEqual([]);
        });

        test('refuses with 403 an admin, a guest, another domain and an address SSO does not take, and makes nothing', async () => {
            const admin = await member('ada');
            setOrgRole(admin.id, 'admin');
            const guest = await createGuestUser(`guest-${crypto.randomUUID()}@external-${crypto.randomUUID()}.com`);
            const offDomain = await freshUser('Off Domain');
            const addresses = [
                admin.email,
                guest.email,
                offDomain.email,
                ctx.alice.user.email,
                `new-${crypto.randomUUID()}@other-${crypto.randomUUID()}.com`,
                freshAddress('kai+x'),
            ];
            for (const email of addresses) {
                const res = await scim('POST', '/Users', person(email, { active: false }));
                expect({ email, status: res.status }).toEqual({ email, status: 403 });
            }
            expect(await getUserByEmail(present(addresses[5], 'the plus address'))).toBeNull();
            for (const user of [admin, offDomain, ctx.alice.user]) {
                expect((await getUserById(user.id))?.deactivatedAt).toBeNull();
            }
            expect(await getOrgRole(admin.id)).toBe('admin');
        });

        test('refuses with 403 a team address, a team alias and a reserved address, and makes nothing', async () => {
            process.env['MAIL_DOMAIN'] = domain;
            const teamId = await createTeam(ctx, getPublicConfig().orgId, `SCIM Team ${crypto.randomUUID()}`);
            const team = freshAddress('desk');
            await setTeamAddress(teamId, { address: team, mailbox: true, internalOnly: false });
            const alias = present(await addTeamAlias(teamId, freshAddress('press')), 'the alias');
            for (const [email, detail] of [
                [team, 'A team uses this address'],
                [alias, 'A team uses this address'],
                [`webmaster@${domain}`, 'This address is reserved'],
            ]) {
                expect({ email, body: await scimJson(await scim('POST', '/Users', person(email)), 403) }).toEqual({
                    email,
                    body: { schemas: [ERROR_SCHEMA], status: '403', detail },
                });
                expect(await getUserByEmail(email)).toBeNull();
            }
        });

        test('two POSTs at once for one new address make one account, and neither answer shows a database error', async () => {
            const email = freshAddress('twin');
            const answers = await Promise.all([
                scim('POST', '/Users', person(email)),
                scim('POST', '/Users', person(email)),
            ]);
            // The other answer may be a 500 from the unique address, which the login system's retry links.
            expect(answers.filter((res) => res.status === 201)).toHaveLength(1);
            for (const res of answers) {
                expect(res.headers.get('content-type')).toStartWith(SCIM);
                expect(await res.text()).not.toContain('UNIQUE');
            }
            expect(getAuthDrizzleDb().select().from(userTable).where(eq(userTable.email, email)).all()).toHaveLength(1);
        });

        test.each([
            ['no JSON', '{"emails": ['],
            ['no object', '[]'],
            ['no address', JSON.stringify({ userName: 'x', active: true })],
            ['active null', JSON.stringify({ emails: [{ value: 'x@y.z', primary: true }], active: null })],
            ['active as a string', JSON.stringify({ emails: [{ value: 'x@y.z', primary: true }], active: 'False' })],
        ])('a body with %s is a 400 in SCIM shape', async (_, body) => {
            expect(await scimJson(await scim('POST', '/Users', body), 400)).toMatchObject({
                schemas: [ERROR_SCHEMA],
                status: '400',
            });
        });
    });

    describe('PUT /Users/:id', () => {
        test('active false deactivates first, ending the app password, and nothing else changes', async () => {
            const ivo = await member('ivo');
            const { key } = await auth.api.createApiKey({
                body: { name: 'phone' },
                headers: { cookie: `better-auth.session_token=${ivo.sessionToken}` },
            });
            const before = securityLogLines().length;
            // People who leave often lose their address in the login system first.
            const sent = person('', { emails: [], displayName: 'Ivo Renamed', active: false });

            expect(await scimJson(await scim('PUT', `/Users/${ivo.id}`, sent), 200)).toEqual({ ...sent, id: ivo.id });
            const after = present(await getUserById(ivo.id), 'ivo');
            expect(after.deactivatedAt).toBeInstanceOf(Date);
            expect([after.name, after.email]).toEqual(['ivo', ivo.email]);
            expect(await statusOf(verifyProtocolAuth(ivo.email, key, 'mail'))).toBe(401);
            expect(linesAbout(before, ivo.id)).toEqual([
                { at: expect.any(String), kind: 'admin', by: 'scim', action: 'user.deactivated', target: ivo.id },
            ]);
        });

        test('active false on a deactivated account keeps its date and writes nothing', async () => {
            const uma = await member('uma');
            const at = new Date('2026-03-01T09:00:00Z');
            setDeactivatedAt(uma.id, at);
            const before = securityLogLines().length;
            const sent = person(uma.email, { active: false });
            expect((await scimJson(await scim('PUT', `/Users/${uma.id}`, sent), 200))['active']).toBe(false);
            expect((await getUserById(uma.id))?.deactivatedAt).toEqual(at);
            expect(linesAbout(before, uma.id)).toEqual([]);
        });

        test('active true with a new name and address, for someone who signed in before, answers with what it got and changes nothing', async () => {
            const jo = await member('jo');
            const sent = person(freshAddress('jo-new'), { displayName: 'Jo Renamed' });
            expect(await scimJson(await scim('PUT', `/Users/${jo.id}`, sent), 200)).toEqual({ ...sent, id: jo.id });
            const after = present(await getUserById(jo.id), 'jo');
            expect([after.name, after.email, after.deactivatedAt]).toEqual(['jo', jo.email, null]);
        });

        test('active false deactivates in any case and with the schema in front', async () => {
            for (const name of ['Active', `${USER_SCHEMA}:active`]) {
                const zoe = await member('zoe');
                const { active: _, ...sent } = person(zoe.email);
                const off = { ...sent, [name]: false };
                expect(await scimJson(await scim('PUT', `/Users/${zoe.id}`, off), 200)).toEqual({ ...off, id: zoe.id });
                expect({ name, at: (await getUserById(zoe.id))?.deactivatedAt }).toEqual({
                    name,
                    at: expect.any(Date),
                });
            }
        });

        test('active true on a deactivated account answers with what it got and writes nothing', async () => {
            const pia = await member('pia');
            const at = new Date('2026-03-01T09:00:00Z');
            setDeactivatedAt(pia.id, at);
            const before = securityLogLines().length;
            const sent = person(pia.email);
            expect(await scimJson(await scim('PUT', `/Users/${pia.id}`, sent), 200)).toEqual({ ...sent, id: pia.id });
            expect((await getUserById(pia.id))?.deactivatedAt).toEqual(at);
            expect(linesAbout(before, pia.id)).toEqual([]);
        });
    });

    describe('PUT /Users/:id with a new address', () => {
        const moved = {
            schemas: [ERROR_SCHEMA],
            status: '404',
            detail: 'This person signs in to another account, so POST them again',
        };

        test('before the first sign-in is a 404, so the login system links the account its person will use and can end it', async () => {
            const first = await provisioned('nia');
            const email = freshAddress('nia-new');
            const sent = person(email);
            expect(await scimJson(await scim('PUT', `/Users/${first.id}`, sent), 404)).toEqual(moved);

            const answer = await scimJson(await scim('POST', '/Users', sent), 201);
            const second = present(await getUserByEmail(email), 'the account at the new address');
            expect(answer).toEqual({ ...sent, id: second.id });
            const headers = await signedInBySso(email);
            expect((await auth.api.getSession({ headers }))?.user.id).toBe(second.id);

            await scimJson(await scim('PUT', `/Users/${second.id}`, { ...sent, active: false }), 200);
            expect(await auth.api.getSession({ headers })).toBeNull();
            expect((await getUserById(second.id))?.deactivatedAt).toBeInstanceOf(Date);
            const left = present(await getUserById(first.id), 'the first account');
            expect([left.email, left.deactivatedAt]).toEqual([first.email, null]);
        });

        test('is a 404 each time, and a change back links the first account again', async () => {
            const first = await provisioned('ria');
            const away = person(freshAddress('ria-new'));
            for (let i = 0; i < 2; i++) await scimJson(await scim('PUT', `/Users/${first.id}`, away), 404);
            const second = await scimJson(await scim('POST', '/Users', away), 201);

            const back = person(first.email);
            await scimJson(await scim('PUT', `/Users/${second['id']}`, back), 404);
            expect(await scimJson(await scim('POST', '/Users', back), 200)).toEqual({ ...back, id: first.id });
        });

        test('is a 404 for a deactivated account nobody signed in to, which stays deactivated', async () => {
            const { id } = await provisioned('sil');
            const at = new Date('2026-03-01T09:00:00Z');
            setDeactivatedAt(id, at);
            await scimJson(await scim('PUT', `/Users/${id}`, person(freshAddress('sil-new'))), 404);
            expect((await getUserById(id))?.deactivatedAt).toEqual(at);
        });

        test('and active false is a 404 too once the person signed in at the new address, so the POST ends that account', async () => {
            const first = await provisioned('noa');
            const email = freshAddress('noa-new');
            const headers = await signedInBySso(email);
            const second = present(await getUserByEmail(email), 'the account the sign-in made');
            const sent = person(email, { active: false });

            expect(await scimJson(await scim('PUT', `/Users/${first.id}`, sent), 404)).toEqual(moved);
            expect((await getUserById(first.id))?.deactivatedAt).toBeInstanceOf(Date);
            expect((await auth.api.getSession({ headers }))?.user.id).toBe(second.id);

            expect(await scimJson(await scim('POST', '/Users', sent), 200)).toEqual({ ...sent, id: second.id });
            expect((await getUserById(second.id))?.deactivatedAt).toBeInstanceOf(Date);
            expect(await auth.api.getSession({ headers })).toBeNull();
        });

        test('and active false deactivates an account nobody signed in to', async () => {
            const { id } = await provisioned('tia');
            const sent = person(freshAddress('tia-new'), { active: false });
            expect(await scimJson(await scim('PUT', `/Users/${id}`, sent), 200)).toEqual({ ...sent, id });
            expect((await getUserById(id))?.deactivatedAt).toBeInstanceOf(Date);
        });

        test('keeps the link of an account with a way in or a past sign-in', async () => {
            const invited = await createMember({
                name: 'Password nobody used',
                email: freshAddress('ulf'),
                password: 'testpassword123',
            });
            const unlinked = await provisioned('vera');
            await signedInBySso(unlinked.email);
            // As removing the provider leaves them.
            getAuthDrizzleDb().delete(account).where(eq(account.userId, unlinked.id)).run();

            for (const { id, name, email } of [invited, unlinked]) {
                const sent = person(freshAddress('new'));
                expect({ name, answer: await scimJson(await scim('PUT', `/Users/${id}`, sent), 200) }).toEqual({
                    name,
                    answer: { ...sent, id },
                });
                const after = present(await getUserById(id), name);
                expect([after.email, after.deactivatedAt]).toEqual([email, null]);
            }
        });

        test('keeps the link when the address is the same in another case, missing, or one a POST would refuse', async () => {
            process.env['MAIL_DOMAIN'] = domain;
            const teamId = await createTeam(ctx, getPublicConfig().orgId, `SCIM Team ${crypto.randomUUID()}`);
            const team = freshAddress('desk');
            await setTeamAddress(teamId, { address: team, mailbox: true, internalOnly: false });
            const admin = await member('ada');
            setOrgRole(admin.id, 'admin');
            const { id, email } = await provisioned('wes');

            for (const address of [
                email.toUpperCase(),
                undefined,
                `wes@other-${crypto.randomUUID()}.com`,
                team,
                `webmaster@${domain}`,
                admin.email,
            ]) {
                const sent = person(email, { emails: address ? [{ value: address, primary: true }] : [] });
                const res = await scim('PUT', `/Users/${id}`, sent);
                expect({ address, answer: await scimJson(res, 200) }).toEqual({ address, answer: { ...sent, id } });
            }
            const after = present(await getUserById(id), 'wes');
            expect([after.email, after.deactivatedAt]).toEqual([email, null]);
        });
    });

    describe('a person SSO and SCIM know by the same id', () => {
        // The account a person signs in to at their address.
        async function memberBySso(sub: string, email: string, at = providerId): Promise<User> {
            await signInAs(at, { sub, email });
            return present(await getUserByEmail(email), email);
        }

        // Set once everyone signed in, as the test's login system signs in under one issuer alone.
        function setIssuer(id: string, issuer: string): void {
            getAuthDrizzleDb().update(ssoProvider).set({ issuer }).where(eq(ssoProvider.providerId, id)).run();
        }

        test('a POST links the account they sign in to when their address changed since, whatever case the new one is in', async () => {
            const externalId = crypto.randomUUID();
            const ada = await memberBySso(externalId, freshAddress('ada'));
            const email = freshAddress('ada-new');
            const sent = person(email.toUpperCase(), { externalId });
            expect(await scimJson(await scim('POST', '/Users', sent), 200)).toEqual({ ...sent, id: ada.id });
            expect(await getUserByEmail(email)).toBeNull();
        });

        test('a POST links the account they sign in to, not that of a colleague who has their new address here', async () => {
            const externalId = crypto.randomUUID();
            const tom = await memberBySso(externalId, freshAddress('tom'));
            const colleague = await member('tom-new');
            const sent = person(colleague.email, { externalId, active: false });
            expect(await scimJson(await scim('POST', '/Users', sent), 200)).toEqual({ ...sent, id: tom.id });
            expect((await getUserById(tom.id))?.deactivatedAt).toBeInstanceOf(Date);
            expect((await getUserById(colleague.id))?.deactivatedAt).toBeNull();
        });

        test('an inactive PUT to an unused account they were linked to first ends their own and is a 404, so the POST after it links theirs', async () => {
            const unused = await provisioned('ria');
            const externalId = crypto.randomUUID();
            const ria = await memberBySso(externalId, freshAddress('ria-before'));
            const sent = person(freshAddress('ria-now'), { externalId, active: false });
            await scimJson(await scim('PUT', `/Users/${unused.id}`, sent), 404);
            expect((await getUserById(ria.id))?.deactivatedAt).toBeInstanceOf(Date);
            expect(await scimJson(await scim('POST', '/Users', sent), 200)).toEqual({ ...sent, id: ria.id });
        });

        describe('a person linked to a colleague by an address both had', () => {
            let colleague: User;
            let own: User;
            let externalId: string;

            beforeEach(async () => {
                colleague = await memberBySso(crypto.randomUUID(), freshAddress('jan'));
                externalId = crypto.randomUUID();
                const sent = person(colleague.email, { externalId });
                expect((await scimJson(await scim('POST', '/Users', sent), 200))['id']).toBe(colleague.id);
                own = await memberBySso(externalId, freshAddress('jana'));
            });

            test('is a 404 at a PUT, and the POST after it links their own account', async () => {
                const sent = person(own.email, { externalId });
                await scimJson(await scim('PUT', `/Users/${colleague.id}`, sent), 404);
                expect(await scimJson(await scim('POST', '/Users', sent), 200)).toEqual({ ...sent, id: own.id });
            });

            test.each([
                ['their address', 404, () => [{ value: own.email, primary: true }]],
                ['no address', 200, () => []],
                ['an address SSO does not take', 200, () => [{ value: 'jana@elsewhere.example', primary: true }]],
            ])('an inactive PUT with %s ends their own account, not the colleague', async (_, status, emails) => {
                const sent = person(own.email, { externalId, emails: emails(), active: false });
                await scimJson(await scim('PUT', `/Users/${colleague.id}`, sent), status);
                expect((await getUserById(own.id))?.deactivatedAt).toBeInstanceOf(Date);
                expect((await getUserById(colleague.id))?.deactivatedAt).toBeNull();
            });
        });

        test('an inactive PUT to their account with a password ends the one they sign in to as well', async () => {
            const withPassword = await member('uwe');
            const externalId = crypto.randomUUID();
            const bySso = await memberBySso(externalId, freshAddress('uwe-new'));
            const sent = person(bySso.email, { externalId });
            await scimJson(await scim('PUT', `/Users/${withPassword.id}`, sent), 200);
            expect((await getUserById(withPassword.id))?.deactivatedAt).toBeNull();

            await scimJson(await scim('PUT', `/Users/${withPassword.id}`, { ...sent, active: false }), 200);
            expect((await getUserById(withPassword.id))?.deactivatedAt).toBeInstanceOf(Date);
            expect((await getUserById(bySso.id))?.deactivatedAt).toBeInstanceOf(Date);
        });

        test('a POST links the account on the domain they are on now, and before they sign in there the one they have', async () => {
            const externalId = crypto.randomUUID();
            const second = await provenDomain();
            const first = await memberBySso(externalId, freshAddress('liv'));
            const sent = person(`liv@${second.domain}`, { externalId });
            expect(await scimJson(await scim('POST', '/Users', sent), 200)).toEqual({ ...sent, id: first.id });

            const moved = await memberBySso(externalId, `liv@${second.domain}`, second.providerId);
            expect(await scimJson(await scim('POST', '/Users', sent), 200)).toEqual({ ...sent, id: moved.id });
            const back = person(first.email, { externalId });
            expect(await scimJson(await scim('POST', '/Users', back), 200)).toEqual({ ...back, id: first.id });
        });

        test.each(['POST', 'PUT', 'PATCH', 'DELETE'] as const)(
            "an inactive %s ends their account on each of two domains, and nobody else's",
            async (method) => {
                const externalId = crypto.randomUUID();
                const second = await provenDomain();
                const first = await memberBySso(externalId, freshAddress('mia'));
                const moved = await memberBySso(externalId, `mia@${second.domain}`, second.providerId);
                expect(moved.id).not.toBe(first.id);
                const bystander = await memberBySso(crypto.randomUUID(), `bo@${second.domain}`, second.providerId);
                // authentik gives each application an issuer of its own.
                setIssuer(second.providerId, `${SSO_STUB_ORIGIN}/application/o/second/`);
                const before = securityLogLines().length;

                const off = person(moved.email, { externalId, active: false });
                const bodies = { POST: off, PUT: off, PATCH: patch({ op: 'replace', value: { active: false } }) };
                const path = method === 'POST' ? '/Users' : `/Users/${first.id}`;
                const res = await scim(method, path, method === 'DELETE' ? undefined : bodies[method]);
                expect(res.status).toBe(method === 'DELETE' ? 204 : 200);
                for (const { id } of [first, moved]) {
                    expect((await getUserById(id))?.deactivatedAt).toBeInstanceOf(Date);
                    expect(linesAbout(before, id)).toHaveLength(1);
                }
                expect((await getUserById(bystander.id))?.deactivatedAt).toBeNull();
            },
        );

        test.each([
            ['of an admin', (id: string, _: string) => setOrgRole(id, 'admin')],
            ['on a domain that is not proven', (_: string, at: string) => setDomainVerified(at, false)],
        ])('a DELETE leaves their other account active when it is one %s', async (_, change) => {
            const externalId = crypto.randomUUID();
            const second = await provenDomain();
            const first = await memberBySso(externalId, freshAddress('eva'));
            const moved = await memberBySso(externalId, `eva@${second.domain}`, second.providerId);
            change(moved.id, second.providerId);
            expect((await scim('DELETE', `/Users/${first.id}`)).status).toBe(204);
            expect((await getUserById(first.id))?.deactivatedAt).toBeInstanceOf(Date);
            expect((await getUserById(moved.id))?.deactivatedAt).toBeNull();
        });

        test('is nobody at another login system that gives out the same id: it is not linked, and a disable leaves it alone', async () => {
            const externalId = crypto.randomUUID();
            const other = await provenDomain();
            const ours = await memberBySso(externalId, freshAddress('kim'));
            const theirs = await memberBySso(externalId, `kim@${other.domain}`, other.providerId);
            const onlyOurs = crypto.randomUUID();
            await memberBySso(onlyOurs, freshAddress('jan'));
            setIssuer(other.providerId, 'https://login.other.example');

            await scimJson(await scim('POST', '/Users', person(`jan@${other.domain}`, { externalId: onlyOurs })), 201);
            await scimJson(await scim('PUT', `/Users/${ours.id}`, person(ours.email, { active: false })), 200);
            expect((await getUserById(ours.id))?.deactivatedAt).toBeInstanceOf(Date);
            expect((await getUserById(theirs.id))?.deactivatedAt).toBeNull();
        });

        test('is found by address when the id is missing or one nobody signed in with', async () => {
            const { id, email } = await memberBySso(crypto.randomUUID(), freshAddress('noor'));
            for (const externalId of [undefined, crypto.randomUUID()]) {
                const answer = await scimJson(await scim('POST', '/Users', person(email, { externalId })), 200);
                expect({ externalId, id: answer['id'] }).toEqual({ externalId, id });
            }
        });
    });

    describe('PATCH /Users/:id', () => {
        test.each([
            ['Entra ID', { op: 'Replace', path: 'active', value: 'False' }],
            ['Entra ID with its compliance flag', { op: 'replace', path: 'active', value: false }],
            ['Okta, without a path', { op: 'replace', value: { active: false } }],
            ['an empty path', { op: 'replace', path: '', value: { active: false } }],
            ['the full attribute name', { op: 'Add', path: `${USER_SCHEMA}:Active`, value: 'false' }],
        ])('active false as %s sends it deactivates once and answers the member as GET does', async (_, operation) => {
            const ona = await member('ona');
            const before = securityLogLines().length;
            const answer = await scimJson(await scim('PATCH', `/Users/${ona.id}`, patch(operation)), 200);
            const at = present(await getUserById(ona.id), 'ona').deactivatedAt;
            expect(at).toBeInstanceOf(Date);
            expect(answer).toMatchObject({ id: ona.id, active: false });
            expect(answer).toEqual(await scimJson(await scim('GET', `/Users/${ona.id}`), 200));

            await scimJson(await scim('PATCH', `/Users/${ona.id}`, patch(operation)), 200);
            expect((await getUserById(ona.id))?.deactivatedAt).toEqual(at);
            expect(linesAbout(before, ona.id)).toEqual([
                { at: expect.any(String), kind: 'admin', by: 'scim', action: 'user.deactivated', target: ona.id },
            ]);
        });

        test('active false beside other changes deactivates, wherever it stands, and changes nothing else', async () => {
            const rename = { op: 'Replace', path: 'displayName', value: 'Renamed' };
            const off = { op: 'Replace', path: 'active', value: 'False' };
            const on = { op: 'Replace', path: 'active', value: 'True' };
            for (const operations of [
                [rename, off],
                [off, rename, on],
                [{ op: 'replace', value: { displayName: 'Renamed', active: false } }],
            ]) {
                const una = await member('una');
                await scimJson(await scim('PATCH', `/Users/${una.id}`, patch(...operations)), 200);
                const after = present(await getUserById(una.id), 'una');
                expect([after.name, after.email]).toEqual(['una', una.email]);
                expect(after.deactivatedAt).toBeInstanceOf(Date);
            }
        });

        test('a change of anything else is a 200 with the member as Eigen holds them', async () => {
            const tao = await member('tao');
            const sent = patch(
                { op: 'Add', path: 'emails[type eq "work"].value', value: freshAddress('tao-new') },
                { op: 'Remove', path: 'nickName' },
                { op: 'replace', value: { displayName: 'Tao Renamed', 'name.givenName': 'Tao' } },
                { op: 'Replace', path: 'active', value: 'True' },
            );
            expect(await scimJson(await scim('PATCH', `/Users/${tao.id}`, sent), 200)).toMatchObject({
                id: tao.id,
                userName: tao.email,
                displayName: 'tao',
                active: true,
            });
            const after = present(await getUserById(tao.id), 'tao');
            expect([after.name, after.email, after.deactivatedAt]).toEqual(['tao', tao.email, null]);
        });

        test('active true on a deactivated account answers active false and writes nothing', async () => {
            const eli = await member('eli');
            const at = new Date('2026-03-01T09:00:00Z');
            setDeactivatedAt(eli.id, at);
            const before = securityLogLines().length;
            const sent = patch({ op: 'Replace', path: 'active', value: 'True' });
            expect(await scimJson(await scim('PATCH', `/Users/${eli.id}`, sent), 200)).toMatchObject({ active: false });
            expect((await getUserById(eli.id))?.deactivatedAt).toEqual(at);
            expect(linesAbout(before, eli.id)).toEqual([]);
        });

        test('a PATCH Eigen cannot read is a 400 that changes nothing, also beside an active false it can', async () => {
            const ian = await member('ian');
            const unreadable = '"active" must be true or false';
            const noList = 'A PATCH needs a list of "Operations"';
            const noTarget = 'An operation needs a "path" or a value that names attributes';
            for (const [body, detail] of [
                [patch({ op: 'Replace', path: 'active', value: 'no' }), unreadable],
                [patch({ op: 'Replace', path: 'active', value: 'False' }, { op: 'Add', value: 'x' }), noTarget],
                [patch({ op: 'Remove', path: 'active' }), unreadable],
                [patch({ op: 'replace', value: { active: 0 } }), unreadable],
                [patch({ op: 'replace', value: [{ active: false }] }), noTarget],
                [patch({ op: 'replace', Path: 'active', Value: false }), noTarget],
                [{ active: false }, noList],
                [patch('active'), noList],
            ] as const) {
                expect({ body, answer: await scimJson(await scim('PATCH', `/Users/${ian.id}`, body), 400) }).toEqual({
                    body,
                    answer: { schemas: [ERROR_SCHEMA], status: '400', detail },
                });
            }
            expect((await getUserById(ian.id))?.deactivatedAt).toBeNull();
        });

        test('a PATCH past 1 MiB is a 413, and one without the key a 401, and neither deactivates', async () => {
            const { id } = await member('big-patch');
            const off = { op: 'replace', path: 'active', value: false };
            const big = { ...patch(off), padding: 'x'.repeat(1024 * 1024) };
            await scimJson(await scim('PATCH', `/Users/${id}`, big), 413);
            await scimJson(await scim('PATCH', `/Users/${id}`, big, ''), 401);
            expect((await getUserById(id))?.deactivatedAt).toBeNull();
        });
    });

    describe('DELETE /Users/:id', () => {
        test('deactivates and deletes nothing, and a repeat answers 204 and writes nothing', async () => {
            const ute = await member('ute');
            const before = securityLogLines().length;
            const res = await scim('DELETE', `/Users/${ute.id}`);
            expect(res.status).toBe(204);
            expect(await res.text()).toBe('');
            const at = present(await getUserById(ute.id), 'ute').deactivatedAt;
            expect(at).toBeInstanceOf(Date);

            expect((await scim('DELETE', `/Users/${ute.id}`)).status).toBe(204);
            expect((await getUserById(ute.id))?.deactivatedAt).toEqual(at);
            expect(linesAbout(before, ute.id).map((line) => [line['by'], line['action']])).toEqual([
                ['scim', 'user.deactivated'],
            ]);
        });
    });

    describe('GET /Users/:id', () => {
        test('answers the member as Eigen holds them', async () => {
            const vic = await member('vic');
            expect(await scimJson(await scim('GET', `/Users/${vic.id}`), 200)).toEqual({
                schemas: [USER_SCHEMA],
                id: vic.id,
                userName: vic.email,
                displayName: 'vic',
                emails: [{ value: vic.email, primary: true }],
                active: true,
            });
        });

        test('answers a deactivated member with active false', async () => {
            const wim = await member('wim');
            setDeactivatedAt(wim.id, new Date('2026-03-01T09:00:00Z'));
            expect((await scimJson(await scim('GET', `/Users/${wim.id}`), 200))['active']).toBe(false);
        });
    });

    describe('a deactivation that stopped halfway', () => {
        test('is finished by the retry: the session that was left ends, and the first date stays', async () => {
            const off = patch({ op: 'replace', path: 'active', value: false });
            for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
                const ada = await member('ada');
                const at = new Date('2026-03-01T09:00:00Z');
                setDeactivatedAt(ada.id, at);
                const headers = new Headers({ cookie: `better-auth.session_token=${ada.sessionToken}` });
                expect((await auth.api.getSession({ headers }))?.user.id).toBe(ada.id);

                const path = method === 'POST' ? '/Users' : `/Users/${ada.id}`;
                const body = method === 'PATCH' ? off : person(ada.email, { active: false });
                const res = await scim(method, path, method === 'DELETE' ? undefined : body);
                expect({ method, status: res.status }).toEqual({ method, status: method === 'DELETE' ? 204 : 200 });
                expect({ method, session: await auth.api.getSession({ headers }) }).toEqual({ method, session: null });
                expect((await getUserById(ada.id))?.deactivatedAt).toEqual(at);
            }
        });
    });

    describe('who GET, PUT, PATCH and DELETE by id reach', () => {
        test('a member whose domain is no longer proven is a 403 to GET, PUT, PATCH and DELETE, so the login system keeps trying, and stays active', async () => {
            const lapsed = await provenDomain();
            const email = `lu@${lapsed.domain}`;
            await scimJson(await scim('POST', '/Users', person(email)), 201);
            const lu = present(await getUserByEmail(email), 'lu');
            setDomainVerified(lapsed.providerId, false);
            const offDomain = await freshUser('Off Domain');

            for (const id of [lu.id, offDomain.id]) {
                for (const [method, body] of [
                    ['GET', undefined],
                    ['PUT', person(email, { active: false })],
                    ['PATCH', patch({ op: 'replace', path: 'active', value: false })],
                    ['DELETE', undefined],
                ] as const) {
                    expect({ id, method, body: await scimJson(await scim(method, `/Users/${id}`, body), 403) }).toEqual(
                        {
                            id,
                            method,
                            body: { schemas: [ERROR_SCHEMA], status: '403', detail: SSO_LAPSED },
                        },
                    );
                }
                expect((await getUserById(id))?.deactivatedAt).toBeNull();
            }
        });

        test('the owner, an admin, a guest and an unknown id are a 404 to GET, PUT, PATCH and DELETE, and change nothing', async () => {
            const admin = await member('ada');
            setOrgRole(admin.id, 'admin');
            const guest = await createGuestUser(`guest-${crypto.randomUUID()}@external-${crypto.randomUUID()}.com`);
            const ids = [ctx.alice.user.id, admin.id, guest.id, crypto.randomUUID()];
            for (const id of ids) {
                for (const [method, body] of [
                    ['GET', undefined],
                    ['PUT', person('x@y.z', { active: false })],
                    ['PATCH', patch({ op: 'replace', path: 'active', value: false })],
                    ['DELETE', undefined],
                ] as const) {
                    const res = await scim(method, `/Users/${id}`, body);
                    expect({ id, method, status: res.status }).toEqual({ id, method, status: 404 });
                }
            }
            for (const user of [ctx.alice.user, admin, guest]) {
                expect((await getUserById(user.id))?.deactivatedAt).toBeNull();
            }
        });
    });
});
