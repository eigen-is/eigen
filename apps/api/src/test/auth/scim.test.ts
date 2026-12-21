import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { auth } from '../../lib/auth/auth';
import { createGuestUser } from '../../lib/auth/guest-auth';
import { verifyProtocolAuth } from '../../lib/auth/protocol-auth';
import { getPublicConfig, updateServerConfig } from '../../lib/config/server-config';
import { addTeamAlias, setTeamAddress } from '../../lib/team/set-team-address';
import { getOrgRole, getUserByEmail, getUserById } from '../../lib/user';
import { restoreEnvAfterEach } from '../env-test-helpers';
import { securityLogLines, securityLogLinesSince } from '../security-log-test-helpers';
import type { TestContext, TestUser } from '../setup';
import {
    app,
    assertJson,
    createTeam,
    createTestUser,
    freshUser,
    getTestContext,
    hasSession,
    newDomain,
    signsIn,
} from '../setup';
import { loginsOf, registerProvider, setDeactivatedAt, setDomainVerified, setOrgRole } from '../sso-test-helpers';
import { present } from '../wait-test-helpers';

const TOKEN = 'scim-test-token';
const SCIM = 'application/scim+json';
const USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
const ERROR_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:Error';
const LIST_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';
const PASSWORD = 'testpassword123';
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

function opensImap(email: string, password: string): Promise<boolean> {
    return verifyProtocolAuth(email, password, 'mail').then(
        () => true,
        () => false,
    );
}

describe('SCIM', () => {
    restoreEnvAfterEach(['EIGEN_SCIM_TOKEN', 'MAIL_DOMAIN']);
    let ctx: TestContext;
    let domain: string;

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

    function freshAddress(local: string): string {
        return `${local}-${crypto.randomUUID().slice(0, 8)}@${domain}`;
    }

    // A member on the proven domain with a password, an app password and a session, so a test sees each way in end.
    async function member(local: string): Promise<TestUser & { appPassword: string }> {
        const created = await createTestUser(freshAddress(local), PASSWORD, local);
        const { key } = await auth.api.createApiKey({
            body: { name: 'phone' },
            headers: { cookie: `better-auth.session_token=${created.sessionToken}` },
        });
        return { ...created, appPassword: key };
    }

    function linesAbout(before: number, userId: string): Record<string, unknown>[] {
        return securityLogLinesSince(before, { kind: 'admin', target: userId });
    }

    beforeAll(async () => {
        ctx = await getTestContext();
        domain = newDomain();
        const { providerId } = await registerProvider(ctx.alice.user.sessionToken, crypto.randomUUID(), domain);
        setDomainVerified(providerId, true);
        await updateServerConfig({ memberDomains: { [domain]: true } });
    });

    beforeEach(() => {
        process.env['EIGEN_SCIM_TOKEN'] = TOKEN;
    });

    describe('the key', () => {
        const ROUTES = [
            ['GET', '/ServiceProviderConfig'],
            ['GET', '/Users'],
            ['GET', '/Users/x'],
            ['POST', '/Users'],
            ['PUT', '/Users/x'],
            ['DELETE', '/Users/x'],
            ['GET', '/Groups'],
            ['POST', '/Groups'],
            ['PATCH', '/Groups/x'],
        ] as const;

        test('unset or empty, every route answers an empty 404, as for an unknown path, even to a body that is no JSON', async () => {
            for (const value of [undefined, '']) {
                if (value === undefined) delete process.env['EIGEN_SCIM_TOKEN'];
                else process.env['EIGEN_SCIM_TOKEN'] = value;
                for (const [method, path] of ROUTES) {
                    const res = await scim(method, path, method === 'GET' ? undefined : '{not json');
                    expect({ method, path, status: res.status, body: await res.text() }).toEqual({
                        method,
                        path,
                        status: 404,
                        body: '',
                    });
                }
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

        test('a missing or wrong key gets a 401 in SCIM shape naming the Bearer scheme on every route, and the scheme name may be in any case', async () => {
            for (const [method, path] of ROUTES) {
                for (const authorization of ['', `Bearer ${TOKEN}x`, `Basic ${TOKEN}`]) {
                    const res = await scim(method, path, undefined, authorization);
                    expect({
                        method,
                        path,
                        body: await scimJson(res, 401),
                        scheme: res.headers.get('www-authenticate'),
                    }).toEqual({
                        method,
                        path,
                        body: { schemas: [ERROR_SCHEMA], status: '401', detail: 'Unauthorized' },
                        scheme: 'Bearer',
                    });
                }
            }
            expect((await scim('GET', '/Users', undefined, `bearer ${TOKEN}`)).status).toBe(200);
        });
    });

    test('the server says it supports none of the optional parts, all six named', async () => {
        const config = await scimJson(await scim('GET', '/ServiceProviderConfig'), 200);
        expect(config).toEqual({
            schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'],
            patch: { supported: false },
            bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
            filter: { supported: false, maxResults: 0 },
            changePassword: { supported: false },
            sort: { supported: false },
            etag: { supported: false },
            authenticationSchemes: [
                {
                    type: 'oauthbearertoken',
                    name: 'Bearer token',
                    description: 'The key the operator set on the server, sent as a bearer token',
                    primary: true,
                },
            ],
        });
    });

    test('the lists of people and groups are empty, and a group is never written', async () => {
        await member('listed');
        const empty = { schemas: [LIST_SCHEMA], totalResults: 0, itemsPerPage: 0, startIndex: 1, Resources: [] };
        expect(await scimJson(await scim('GET', '/Users'), 200)).toEqual(empty);
        expect(await scimJson(await scim('GET', '/Groups'), 200)).toEqual(empty);
        for (const [method, path] of [
            ['POST', '/Groups'],
            ['GET', '/Groups/x'],
            ['PUT', '/Groups/x'],
            ['PATCH', '/Groups/x'],
            ['DELETE', '/Groups/x'],
        ]) {
            const body = await scimJson(await scim(method, path, { displayName: 'Staff' }), 501);
            expect({ method, path, status: body['status'] }).toEqual({ method, path, status: '501' });
        }
    });

    describe('POST /Users', () => {
        test('makes a member without a password, marked for SSO, named once, and answers with what it got', async () => {
            const email = freshAddress('Nia.Stub');
            const sent = person(email);
            const before = securityLogLines().length;

            const answer = await scimJson(await scim('POST', '/Users', sent), 201);
            const created = present(await getUserByEmail(email), 'the new account');
            expect(answer).toEqual({ ...sent, id: created.id, active: true });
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

        test('without a display name takes the given and family name, and without those the address', async () => {
            const ola = freshAddress('ola');
            const named = person(ola, { displayName: undefined, name: { givenName: 'Ola', familyName: 'Nord' } });
            await scimJson(await scim('POST', '/Users', named), 201);
            expect((await getUserByEmail(ola))?.name).toBe('Ola Nord');

            const bo = freshAddress('bo');
            await scimJson(await scim('POST', '/Users', person(bo, { displayName: ' ', name: undefined })), 201);
            expect((await getUserByEmail(bo))?.name).toBe(bo.split('@')[0]);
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
            expect(await getUserByEmail(work)).not.toBeNull();
            expect(await getUserByEmail(other)).toBeNull();

            const first = freshAddress('rui');
            const second = freshAddress('second');
            const unmarked = person(first, { emails: [{ value: first }, { value: second }] });
            await scimJson(await scim('POST', '/Users', unmarked), 201);
            expect(await getUserByEmail(first)).not.toBeNull();
            expect(await getUserByEmail(second)).toBeNull();
        });

        test('for a member who has the address answers with their id and changes nothing, the name included', async () => {
            const kai = await member('kai');
            const before = securityLogLines().length;
            const sent = person(kai.email.toUpperCase(), { displayName: 'Someone Else' });

            for (let i = 0; i < 2; i++) {
                expect(await scimJson(await scim('POST', '/Users', sent), 200)).toEqual({
                    ...sent,
                    id: kai.id,
                    active: true,
                });
            }
            const after = present(await getUserById(kai.id), 'kai');
            expect([after.name, after.emailVerified]).toEqual(['kai', false]);
            expect(await hasSession(kai.sessionToken)).toBe(true);
            expect(linesAbout(before, kai.id)).toEqual([]);
        });

        test('with active false deactivates a member who is still in, and a repeat writes nothing', async () => {
            const lea = await member('lea');
            const before = securityLogLines().length;
            const sent = person(lea.email, { active: false });

            expect(await scimJson(await scim('POST', '/Users', sent), 200)).toEqual({
                ...sent,
                id: lea.id,
                active: false,
            });
            const at = present(await getUserById(lea.id), 'lea').deactivatedAt;
            expect(at).toBeInstanceOf(Date);
            expect(await hasSession(lea.sessionToken)).toBe(false);
            expect(await scimJson(await scim('POST', '/Users', sent), 200)).toMatchObject({ active: false });
            expect((await getUserById(lea.id))?.deactivatedAt).toEqual(at);
            expect(linesAbout(before, lea.id).map((line) => [line['by'], line['action']])).toEqual([
                ['scim', 'user.deactivated'],
            ]);
        });

        test('with active false and no account makes nothing and answers 400', async () => {
            const email = freshAddress('gone');
            const body = await scimJson(await scim('POST', '/Users', person(email, { active: false })), 400);
            expect(body['schemas']).toEqual([ERROR_SCHEMA]);
            expect(await getUserByEmail(email)).toBeNull();
        });

        test('never reactivates: a deactivated account answers with its id and active false, and stays as it was', async () => {
            const mo = await member('mo');
            const at = new Date('2026-03-01T09:00:00Z');
            setDeactivatedAt(mo.id, at);
            const before = securityLogLines().length;
            const sent = person(mo.email);

            expect(await scimJson(await scim('POST', '/Users', sent), 200)).toEqual({
                ...sent,
                id: mo.id,
                active: false,
            });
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
            for (const email of [team, alias, `webmaster@${domain}`]) {
                expect({ email, body: await scimJson(await scim('POST', '/Users', person(email)), 403) }).toEqual({
                    email,
                    body: { schemas: [ERROR_SCHEMA], status: '403', detail: expect.any(String) },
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
            expect(answers.map((res) => res.status)).toContain(201);
            for (const res of answers) {
                expect(res.headers.get('content-type')).toStartWith(SCIM);
                expect(await res.text()).not.toContain('UNIQUE');
            }
            expect(await getUserByEmail(email)).not.toBeNull();
        });

        test.each([
            ['no JSON', '{"emails": ['],
            ['no object', '[]'],
            ['no address', JSON.stringify({ userName: 'x', active: true })],
            [
                'active that is neither true nor false',
                JSON.stringify({ emails: [{ value: 'x@y.z', primary: true }], active: 'maybe' }),
            ],
        ])('a body with %s is a 400 in SCIM shape', async (_, body) => {
            expect(await scimJson(await scim('POST', '/Users', body), 400)).toMatchObject({
                schemas: [ERROR_SCHEMA],
                status: '400',
            });
        });
    });

    describe('PUT /Users/:id', () => {
        test('active false deactivates first: sessions end, the password and app password stop, and nothing else changes', async () => {
            const ivo = await member('ivo');
            const before = securityLogLines().length;
            // People who leave often lose their address in the login system first.
            const sent = person('', { emails: [], displayName: 'Ivo Renamed', active: false });

            expect(await scimJson(await scim('PUT', `/Users/${ivo.id}`, sent), 200)).toEqual({
                ...sent,
                id: ivo.id,
                active: false,
            });
            const after = present(await getUserById(ivo.id), 'ivo');
            expect(after.deactivatedAt).toBeInstanceOf(Date);
            expect([after.name, after.email]).toEqual(['ivo', ivo.email]);
            expect(await hasSession(ivo.sessionToken)).toBe(false);
            expect(await signsIn(ivo.email, PASSWORD)).toBe(false);
            expect(await opensImap(ivo.email, ivo.appPassword)).toBe(false);
            expect(linesAbout(before, ivo.id)).toEqual([
                { at: expect.any(String), kind: 'admin', by: 'scim', action: 'user.deactivated', target: ivo.id },
            ]);
        });

        test('active true with a new name and address answers with what it got and changes nothing', async () => {
            const jo = await member('jo');
            const sent = person(freshAddress('jo-new'), { displayName: 'Jo Renamed' });
            expect(await scimJson(await scim('PUT', `/Users/${jo.id}`, sent), 200)).toEqual({
                ...sent,
                id: jo.id,
                active: true,
            });
            const after = present(await getUserById(jo.id), 'jo');
            expect([after.name, after.email, after.deactivatedAt]).toEqual(['jo', jo.email, null]);
            expect(await opensImap(jo.email, jo.appPassword)).toBe(true);
        });

        test('takes active as the string "False" too, as some login systems send it', async () => {
            const uma = await member('uma');
            await scimJson(await scim('PUT', `/Users/${uma.id}`, person(uma.email, { active: 'False' })), 200);
            expect((await getUserById(uma.id))?.deactivatedAt).toBeInstanceOf(Date);
        });

        test('active true on a deactivated account answers active false and writes nothing', async () => {
            const pia = await member('pia');
            const at = new Date('2026-03-01T09:00:00Z');
            setDeactivatedAt(pia.id, at);
            const before = securityLogLines().length;
            expect(await scimJson(await scim('PUT', `/Users/${pia.id}`, person(pia.email)), 200)).toMatchObject({
                id: pia.id,
                active: false,
            });
            expect((await getUserById(pia.id))?.deactivatedAt).toEqual(at);
            expect(linesAbout(before, pia.id)).toEqual([]);
        });
    });

    describe('PATCH /Users/:id', () => {
        test('is a 501 that changes nothing, never a 404 a login system takes as gone', async () => {
            const ona = await member('ona');
            const patch = { Operations: [{ op: 'replace', path: 'active', value: false }] };
            expect(await scimJson(await scim('PATCH', `/Users/${ona.id}`, patch), 501)).toEqual({
                schemas: [ERROR_SCHEMA],
                status: '501',
                detail: 'Eigen takes the whole person by PUT',
            });
            expect((await getUserById(ona.id))?.deactivatedAt).toBeNull();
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
            expect(await opensImap(ute.email, ute.appPassword)).toBe(false);

            expect((await scim('DELETE', `/Users/${ute.id}`)).status).toBe(204);
            expect((await getUserById(ute.id))?.deactivatedAt).toEqual(at);
            expect(linesAbout(before, ute.id).map((line) => [line['by'], line['action']])).toEqual([
                ['scim', 'user.deactivated'],
            ]);
        });
    });

    test('GET /Users/:id answers the member as Eigen holds them', async () => {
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

    test('a member whose domain is no longer proven is a 403 to GET, PUT and DELETE, so the login system keeps trying, and stays active', async () => {
        const lapsed = newDomain();
        const { providerId } = await registerProvider(ctx.alice.user.sessionToken, crypto.randomUUID(), lapsed);
        setDomainVerified(providerId, true);
        await updateServerConfig({ memberDomains: { [lapsed]: true } });
        const email = `lu-${crypto.randomUUID().slice(0, 8)}@${lapsed}`;
        await scimJson(await scim('POST', '/Users', person(email)), 201);
        const lu = present(await getUserByEmail(email), 'lu');
        setDomainVerified(providerId, false);
        const offDomain = await freshUser('Off Domain');

        for (const id of [lu.id, offDomain.id]) {
            for (const [method, body] of [
                ['GET', undefined],
                ['PUT', person(email, { active: false })],
                ['DELETE', undefined],
            ] as const) {
                expect({ id, method, body: await scimJson(await scim(method, `/Users/${id}`, body), 403) }).toEqual({
                    id,
                    method,
                    body: { schemas: [ERROR_SCHEMA], status: '403', detail: SSO_LAPSED },
                });
            }
            expect((await getUserById(id))?.deactivatedAt).toBeNull();
        }
    });

    test('the owner, an admin, a guest and an unknown id are a 404 to GET, PUT and DELETE, and change nothing', async () => {
        const admin = await member('ada');
        setOrgRole(admin.id, 'admin');
        const guest = await createGuestUser(`guest-${crypto.randomUUID()}@external-${crypto.randomUUID()}.com`);
        const ids = [ctx.alice.user.id, admin.id, guest.id, crypto.randomUUID()];
        for (const id of ids) {
            for (const [method, body] of [
                ['GET', undefined],
                ['PUT', person('x@y.z', { active: false })],
                ['DELETE', undefined],
            ] as const) {
                const res = await scim(method, `/Users/${id}`, body);
                expect({ id, method, status: res.status }).toEqual({ id, method, status: 404 });
            }
        }
        for (const user of [ctx.alice.user, admin, guest]) {
            expect((await getUserById(user.id))?.deactivatedAt).toBeNull();
        }
        expect(await hasSession(admin.sessionToken)).toBe(true);
    });
});
