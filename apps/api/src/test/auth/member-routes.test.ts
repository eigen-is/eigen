import { beforeAll, describe, expect, test } from 'bun:test';
import { CREDENTIAL_PROVIDER_ID, MEMBER_NAME_MAX_LENGTH } from '@workspace/lib/constants/auth';
import type { AdminUserRow } from '@workspace/lib/types/admin';
import { MIN_PASSWORD_LENGTH } from '@workspace/lib/validation';
import { and, eq } from 'drizzle-orm';
import { account, member as memberSchema, teamMember, user as userSchema } from '../../../auth-schema';
import { auth, getAuthDrizzleDb } from '../../lib/auth/auth';
import { verifyProtocolAuth } from '../../lib/auth/protocol-auth';
import { getServerConfig } from '../../lib/config/server-config';
import { getOrgOwner, getOrgRole, getUserByEmail, getUserById } from '../../lib/user';
import type { TestContext, TestUser } from '../setup';
import {
    app,
    assertJson,
    authedRequest,
    createTestGuest,
    createTestUser,
    getTestContext,
    hasSession,
    signsIn,
} from '../setup';
import { setOrgRole } from '../sso-test-helpers';

const PASSWORD = 'testpassword123';
const NEW_PASSWORD = 'new-password-1';
const NEEDS_PASSWORD = 'An admin signs in only with a password, so make this person an admin with a new password';

function address(local: string): string {
    return `${local}-${crypto.randomUUID().slice(0, 8)}@test.eigen.is`;
}

function send(sessionToken: string, method: string, path: string, body?: object): Promise<Response> {
    return authedRequest(sessionToken, path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        ...(body && { body: JSON.stringify(body) }),
    });
}

function signedOut(method: string, path: string, body: object): Promise<Response> {
    return app.handle(
        new Request(`http://localhost${path}`, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        }),
    );
}

function dropCredential(userId: string): void {
    getAuthDrizzleDb()
        .delete(account)
        .where(and(eq(account.userId, userId), eq(account.providerId, CREDENTIAL_PROVIDER_ID)))
        .run();
}

function isMarked(userId: string): boolean | undefined {
    return getAuthDrizzleDb().select().from(userSchema).where(eq(userSchema.id, userId)).get()?.emailVerified;
}

describe('the member routes', () => {
    let ctx: TestContext;
    let admin: TestUser;

    beforeAll(async () => {
        ctx = await getTestContext();
        admin = await createTestUser(address('route-admin'), PASSWORD, 'Route Admin');
        setOrgRole(admin.id, 'admin');
    });

    const create = (sessionToken: string, body: object) => send(sessionToken, 'POST', '/settings/users', body);
    const setRole = (sessionToken: string, userId: string, body: object) =>
        send(sessionToken, 'PUT', `/settings/user/${userId}/role`, body);

    async function rowOf(userId: string): Promise<AdminUserRow | undefined> {
        const rows = await assertJson<AdminUserRow[]>(await send(admin.sessionToken, 'GET', '/settings/users'));
        return rows.find((row) => row.id === userId);
    }

    describe('POST /settings/users', () => {
        test('makes a member and an admin in one request each, in the default team, who sign in', async () => {
            const defaultTeamId = getServerConfig()?.defaultTeamId ?? '';
            for (const role of ['member', 'admin'] as const) {
                const email = address(`made-${role}`);
                const res = await create(admin.sessionToken, { name: `Made ${role}`, email, password: PASSWORD, role });
                const { id } = await assertJson<{ id: string }>(res);
                expect(await signsIn(email, PASSWORD)).toBe(true);
                expect((await getUserById(id))?.role).toBe('user');
                expect({ role, orgRole: await getOrgRole(id) }).toEqual({ role, orgRole: role });
                const teams = getAuthDrizzleDb()
                    .select()
                    .from(teamMember)
                    .where(and(eq(teamMember.userId, id), eq(teamMember.teamId, defaultTeamId)))
                    .all();
                expect(teams).toHaveLength(1);
                expect((await rowOf(id))?.promotionNeedsPassword).toBe(false);
            }
        });

        test("is an admin's: a member's call is 403 and no session is 401, and neither makes an account", async () => {
            const email = address('not-made');
            const body = { name: 'Not Made', email, password: PASSWORD, role: 'member' };
            expect((await create(ctx.bob.user.sessionToken, body)).status).toBe(403);
            expect((await signedOut('POST', '/settings/users', body)).status).toBe(401);
            expect(await getUserByEmail(email)).toBeNull();
        });

        test('without a password, an address off every sign-on domain is 400 and makes nothing', async () => {
            const email = address('no-password');
            const res = await create(admin.sessionToken, { name: 'No Password', email, role: 'member' });
            expect(res.status).toBe(400);
            expect(await res.text()).toBe(
                'SSO is only for a member, not an admin, whose address is on a proven SSO domain and uses only letters, digits, dots, hyphens and underscores',
            );
            expect(await getUserByEmail(email)).toBeNull();
        });

        test.each([
            ['role owner', { name: 'Made Owner', password: PASSWORD, role: 'owner' }],
            ['an omitted role', { name: 'No Role', password: PASSWORD }],
            [
                'a name over 100 characters',
                { name: 'x'.repeat(MEMBER_NAME_MAX_LENGTH + 1), password: PASSWORD, role: 'member' },
            ],
        ])('%s is 422 and makes nothing', async (_, body) => {
            const email = address('refused');
            const res = await create(admin.sessionToken, { ...body, email });
            expect(res.status).toBe(422);
            expect(await getUserByEmail(email)).toBeNull();
        });

        test('an outside, reserved or malformed address and a short password are 400 and make nothing', async () => {
            for (const [email, password] of [
                [`jan-${crypto.randomUUID()}@other.org`, PASSWORD],
                ['postmaster@test.eigen.is', PASSWORD],
                ['not-an-address', PASSWORD],
                [address('short'), 'short'],
            ]) {
                const res = await create(admin.sessionToken, { name: 'Refused', email, password, role: 'member' });
                expect({ email, status: res.status }).toEqual({ email, status: 400 });
                expect(await getUserByEmail(email)).toBeNull();
            }
        });

        test('a taken address is 409 and leaves its account as it was', async () => {
            const res = await create(admin.sessionToken, {
                name: 'Refused',
                email: ctx.bob.user.email,
                password: NEW_PASSWORD,
                role: 'member',
            });
            expect(res.status).toBe(409);
            expect(await res.text()).toBe('An account with this address already exists');
            const taken = getAuthDrizzleDb().select().from(userSchema).where(eq(userSchema.email, ctx.bob.user.email));
            expect(taken.all()).toHaveLength(1);
            expect(await signsIn(ctx.bob.user.email, PASSWORD)).toBe(true);
        });
    });

    describe('PUT /settings/user/:userId/role', () => {
        test('makes a member an admin and back; requireAdmin follows and user.role is untouched', async () => {
            const max = await createTestUser(address('max'), PASSWORD, 'Max');
            expect((await send(max.sessionToken, 'GET', '/settings/users')).status).toBe(403);

            const promoted = await setRole(admin.sessionToken, max.id, { role: 'admin' });
            expect(await assertJson<{ success: boolean }>(promoted)).toEqual({ success: true });
            expect(await getOrgRole(max.id)).toBe('admin');
            expect((await getUserById(max.id))?.role).toBe('user');
            expect((await send(max.sessionToken, 'GET', '/settings/users')).status).toBe(200);

            expect((await setRole(admin.sessionToken, max.id, { role: 'member' })).status).toBe(200);
            expect(await getOrgRole(max.id)).toBe('member');
            expect((await send(max.sessionToken, 'GET', '/settings/users')).status).toBe(403);
        });

        test("is an admin's: a member's call is 403 and no session is 401", async () => {
            const nils = await createTestUser(address('nils'), PASSWORD, 'Nils');
            expect((await setRole(ctx.bob.user.sessionToken, nils.id, { role: 'admin' })).status).toBe(403);
            expect((await signedOut('PUT', `/settings/user/${nils.id}/role`, { role: 'admin' })).status).toBe(401);
            expect(await getOrgRole(nils.id)).toBe('member');
        });

        test('a role but admin or member is 422 and changes nothing', async () => {
            const olga = await createTestUser(address('olga'), PASSWORD, 'Olga');
            for (const role of ['owner', 'user', 'admin,member', '']) {
                const res = await setRole(admin.sessionToken, olga.id, { role });
                expect({ role, status: res.status }).toEqual({ role, status: 422 });
            }
            expect(await getOrgRole(olga.id)).toBe('member');
        });

        test('an omitted role is 422 and changes nothing', async () => {
            const piet = await createTestUser(address('piet'), PASSWORD, 'Piet');
            expect((await setRole(admin.sessionToken, piet.id, {})).status).toBe(422);
            expect((await setRole(admin.sessionToken, piet.id, { password: NEW_PASSWORD })).status).toBe(422);
            expect(await getOrgRole(piet.id)).toBe('member');
            expect(await signsIn(piet.email, PASSWORD)).toBe(true);
        });

        test("the owner's row is refused, for an admin and for the owner herself, and her password stays", async () => {
            for (const caller of [admin, ctx.alice.user]) {
                for (const body of [{ role: 'member' }, { role: 'admin', password: NEW_PASSWORD }]) {
                    const res = await setRole(caller.sessionToken, ctx.alice.user.id, body);
                    expect(res.status).toBe(403);
                    expect(await res.text()).toBe("The owner's role can't be changed");
                }
            }
            expect((await getOrgOwner())?.id).toBe(ctx.alice.user.id);
            expect(await hasSession(ctx.alice.user.sessionToken)).toBe(true);
            expect(await signsIn(ctx.alice.user.email, PASSWORD)).toBe(true);
        });

        test('a guest and an account outside the org are 400, an unknown id 404', async () => {
            const guest = await createTestGuest('Role Guest');
            const orphan = await createTestUser(address('orphan'), PASSWORD, 'Orphan');
            getAuthDrizzleDb().delete(memberSchema).where(eq(memberSchema.userId, orphan.id)).run();
            for (const id of [guest.id, orphan.id]) {
                const res = await setRole(admin.sessionToken, id, { role: 'admin' });
                expect(res.status).toBe(400);
                expect(await res.text()).toBe('Only a member of the organization has a role');
            }
            expect(await getOrgRole(orphan.id)).toBeNull();
            const unknown = await setRole(admin.sessionToken, '00000000000000000000000000000000', { role: 'admin' });
            expect(unknown.status).toBe(404);
        });

        test('a password member is promoted without a password, keeps their sign-ins and loses the mark', async () => {
            const pia = await createTestUser(address('pia'), PASSWORD, 'Pia');
            getAuthDrizzleDb().update(userSchema).set({ emailVerified: true }).where(eq(userSchema.id, pia.id)).run();
            const appPassword = await auth.api.createApiKey({
                body: { name: 'phone' },
                headers: { cookie: `better-auth.session_token=${pia.sessionToken}` },
            });
            expect((await setRole(admin.sessionToken, pia.id, { role: 'admin' })).status).toBe(200);
            expect(await getOrgRole(pia.id)).toBe('admin');
            expect(await hasSession(pia.sessionToken)).toBe(true);
            expect((await verifyProtocolAuth(pia.email, appPassword.key, 'mail')).id).toBe(pia.id);
            expect(isMarked(pia.id)).toBe(false);
        });

        test('a member with no password is refused without one, and with one becomes an admin who signs in', async () => {
            const rik = await createTestUser(address('rik'), PASSWORD, 'Rik');
            dropCredential(rik.id);
            const refused = await setRole(admin.sessionToken, rik.id, { role: 'admin' });
            expect(refused.status).toBe(400);
            expect(await refused.text()).toBe(NEEDS_PASSWORD);
            expect(await getOrgRole(rik.id)).toBe('member');

            const res = await setRole(admin.sessionToken, rik.id, { role: 'admin', password: NEW_PASSWORD });
            expect(res.status).toBe(200);
            expect(await getOrgRole(rik.id)).toBe('admin');
            expect(await signsIn(rik.email, NEW_PASSWORD)).toBe(true);
        });

        test('a password with role member, or a short one, is 400 and writes nothing', async () => {
            const sam = await createTestUser(address('sam'), PASSWORD, 'Sam');
            const withMember = await setRole(admin.sessionToken, sam.id, { role: 'member', password: NEW_PASSWORD });
            expect(withMember.status).toBe(400);
            expect(await withMember.text()).toBe('A password is set only when someone is made an admin');
            const short = await setRole(admin.sessionToken, sam.id, { role: 'admin', password: 'short' });
            expect(short.status).toBe(400);
            expect(await short.text()).toBe(`The password needs at least ${MIN_PASSWORD_LENGTH} characters.`);
            expect(await getOrgRole(sam.id)).toBe('member');
            expect(await signsIn(sam.email, PASSWORD)).toBe(true);
            expect(await hasSession(sam.sessionToken)).toBe(true);
        });

        test('a failure past the password keeps the role, and a retry with the same password finishes', async () => {
            const tea = await createTestUser(address('tea'), PASSWORD, 'Tea');
            dropCredential(tea.id);
            const sqlite = getAuthDrizzleDb().$client;
            sqlite.run(
                `CREATE TRIGGER fail_role BEFORE UPDATE OF role ON member WHEN NEW.user_id = '${tea.id}'
                 BEGIN SELECT RAISE(ABORT, 'disk full'); END`,
            );
            try {
                const failed = await setRole(admin.sessionToken, tea.id, { role: 'admin', password: NEW_PASSWORD });
                expect(failed.status).toBe(500);
            } finally {
                sqlite.run('DROP TRIGGER fail_role');
            }
            expect(await getOrgRole(tea.id)).toBe('member');
            const retry = await setRole(admin.sessionToken, tea.id, { role: 'admin', password: NEW_PASSWORD });
            expect(retry.status).toBe(200);
            expect(await getOrgRole(tea.id)).toBe('admin');
            expect(await signsIn(tea.email, NEW_PASSWORD)).toBe(true);
        });
    });

    describe('the org role is the one admin role', () => {
        test("a member whose user.role is 'admin' gains nothing", async () => {
            const uwe = await createTestUser(address('uwe'), PASSWORD, 'Uwe');
            getAuthDrizzleDb().update(userSchema).set({ role: 'admin' }).where(eq(userSchema.id, uwe.id)).run();
            expect((await send(uwe.sessionToken, 'GET', '/settings/users')).status).toBe(403);
            expect((await setRole(uwe.sessionToken, ctx.bob.user.id, { role: 'admin' })).status).toBe(403);
            const team = await send(uwe.sessionToken, 'POST', '/auth/organization/create-team', {
                name: 'Uwe team',
                organizationId: getServerConfig()?.orgId,
            });
            expect(team.status).toBe(403);
            expect((await rowOf(uwe.id))?.role).toBe('member');
        });

        test("an org role list such as 'admin,member' is no admin", async () => {
            const vera = await createTestUser(address('vera'), PASSWORD, 'Vera');
            setOrgRole(vera.id, 'admin,member');
            expect((await send(vera.sessionToken, 'GET', '/settings/users')).status).toBe(403);
            expect((await setRole(vera.sessionToken, ctx.bob.user.id, { role: 'admin' })).status).toBe(403);
        });
    });

    describe('the closed routes', () => {
        test("better-auth's admin routes are not mounted", async () => {
            for (const [method, path] of [
                ['POST', '/auth/admin/create-user'],
                ['POST', '/auth/admin/set-role'],
                ['POST', '/auth/admin/update-user'],
                ['POST', '/auth/admin/remove-user'],
                ['GET', '/auth/admin/list-users'],
                ['POST', '/auth/admin/set-user-password'],
                ['POST', '/auth/admin/impersonate-user'],
            ]) {
                const res = await send(ctx.alice.user.sessionToken, method, path, method === 'POST' ? {} : undefined);
                expect({ path, status: res.status }).toEqual({ path, status: 404 });
            }
        });

        test("better-auth's update-user is 404 for a member and a guest, and their row stays as it was", async () => {
            const wim = await createTestUser(address('wim'), PASSWORD, 'Wim');
            const guest = await createTestGuest('Renaming Guest');
            for (const person of [wim, guest]) {
                const before = await getUserById(person.id);
                const res = await send(person.sessionToken, 'POST', '/auth/update-user', {
                    name: 'x'.repeat(MEMBER_NAME_MAX_LENGTH + 1),
                });
                expect(res.status).toBe(404);
                expect(await getUserById(person.id)).toEqual(before);
            }
        });

        // better-auth routes the exact spelling only, so the other spellings pin its router, not the closed list.
        test('every organization route Eigen does not use answers 404, in any spelling', async () => {
            const closed = [
                ['POST', 'create'],
                ['POST', 'update'],
                ['POST', 'delete'],
                ['GET', 'get-full-organization'],
                ['GET', 'get-organization'],
                ['GET', 'list'],
                ['POST', 'check-slug'],
                ['POST', 'has-permission'],
                ['GET', 'get-active-member'],
                ['POST', 'update-member-role'],
                ['POST', 'remove-member'],
                ['POST', 'set-active-team'],
                ['GET', 'list-user-teams'],
                ['GET', 'list-team-members'],
            ];
            for (const [method, route] of closed) {
                for (const path of [
                    `/auth/organization/${route}`,
                    `/auth/organization/${route}/`,
                    `/auth//organization/${route}`,
                    `/auth/organization/${route?.toUpperCase()}`,
                ]) {
                    const res = await send(
                        ctx.alice.user.sessionToken,
                        method ?? '',
                        path,
                        method === 'POST' ? {} : undefined,
                    );
                    expect({ path, status: res.status }).toEqual({ path, status: 404 });
                }
            }
        });

        test('the organization routes Eigen uses still answer an admin', async () => {
            const orgId = getServerConfig()?.orgId ?? '';
            const token = admin.sessionToken;
            expect((await send(token, 'POST', '/auth/organization/set-active', { organizationId: orgId })).status).toBe(
                200,
            );
            for (const path of [
                `/auth/organization/list-members?organizationId=${orgId}`,
                `/auth/organization/get-active-member-role?organizationId=${orgId}`,
                `/auth/organization/list-teams?organizationId=${orgId}`,
            ]) {
                expect({ path, status: (await send(token, 'GET', path)).status }).toEqual({ path, status: 200 });
            }
            const team = await assertJson<{ id: string }>(
                await send(token, 'POST', '/auth/organization/create-team', {
                    name: 'Open team',
                    organizationId: orgId,
                }),
            );
            const teamId = team.id;
            const userId = ctx.bob.user.id;
            for (const [path, body] of [
                ['/auth/organization/update-team', { teamId, data: { name: 'Open team renamed' } }],
                ['/auth/organization/add-team-member', { teamId, userId }],
                ['/auth/organization/remove-team-member', { teamId, userId }],
                ['/auth/organization/remove-team', { teamId, organizationId: orgId }],
            ] as const) {
                expect({ path, status: (await send(token, 'POST', path, body)).status }).toEqual({ path, status: 200 });
            }
        });
    });

    describe('the roster is for admins', () => {
        const role = (query: string) => `/auth/organization/get-active-member-role?${query}`;

        // Every read of a team's name or another member's role, also with the organization taken from the session.
        function rosterReads(orgId: string): string[] {
            return [
                `/auth/organization/list-teams?organizationId=${orgId}`,
                '/auth/organization/list-teams',
                `/auth/organization/list-members?organizationId=${orgId}`,
                '/auth/organization/list-members',
                role(`organizationId=${orgId}&userId=${ctx.alice.user.id}`),
                role(`userId=${ctx.alice.user.id}`),
            ];
        }

        test("a member and a guest are refused every team's name and everyone else's role", async () => {
            const orgId = getServerConfig()?.orgId ?? '';
            const xia = await createTestUser(address('xia'), PASSWORD, 'Xia');
            await assertJson(
                await send(xia.sessionToken, 'POST', '/auth/organization/set-active', { organizationId: orgId }),
            );
            const guest = await createTestGuest('Roster Guest');
            for (const person of [xia, guest]) {
                for (const path of rosterReads(orgId)) {
                    const { message } = await assertJson<{ message: string }>(
                        await send(person.sessionToken, 'GET', path),
                        403,
                    );
                    expect({ path, message }).toEqual({ path, message: 'Admin or owner role required' });
                }
            }
        });

        test('a member still reads their own role, with or without naming themselves', async () => {
            const orgId = getServerConfig()?.orgId ?? '';
            const yara = await createTestUser(address('yara'), PASSWORD, 'Yara');
            for (const path of [role(`organizationId=${orgId}`), role(`organizationId=${orgId}&userId=${yara.id}`)]) {
                expect(await assertJson<{ role: string }>(await send(yara.sessionToken, 'GET', path))).toEqual({
                    role: 'member',
                });
            }
        });

        test('an admin and the owner read it all', async () => {
            const orgId = getServerConfig()?.orgId ?? '';
            for (const { sessionToken } of [admin, ctx.alice.user]) {
                await assertJson(
                    await send(sessionToken, 'POST', '/auth/organization/set-active', { organizationId: orgId }),
                );
                for (const path of rosterReads(orgId)) {
                    expect({ path, status: (await send(sessionToken, 'GET', path)).status }).toEqual({
                        path,
                        status: 200,
                    });
                }
            }
        });

        test('signed out, each answers 401', async () => {
            for (const path of rosterReads(getServerConfig()?.orgId ?? '')) {
                const res = await app.handle(new Request(`http://localhost${path}`));
                expect({ path, status: res.status }).toEqual({ path, status: 401 });
            }
        });

        // The route stays open to a member, so its answer must not carry the roster.
        test("a member's set-active names no team and no other member", async () => {
            const orgId = getServerConfig()?.orgId ?? '';
            const { sessionToken } = await createTestUser(address('zev'), PASSWORD, 'Zev');
            const active = await assertJson<object>(
                await send(sessionToken, 'POST', '/auth/organization/set-active', { organizationId: orgId }),
            );
            expect(Object.keys(active).sort()).toEqual(['createdAt', 'id', 'logo', 'metadata', 'name', 'slug']);
        });
    });

    test('a row says whether making the person an admin needs a password', async () => {
        const withPassword = await createTestUser(address('yan'), PASSWORD, 'Yan');
        const withoutPassword = await createTestUser(address('zoe'), PASSWORD, 'Zoe');
        dropCredential(withoutPassword.id);
        const withLogin = await createTestUser(address('ari'), PASSWORD, 'Ari');
        const now = new Date();
        getAuthDrizzleDb()
            .insert(account)
            .values({
                id: crypto.randomUUID(),
                accountId: crypto.randomUUID(),
                providerId: `stub-${crypto.randomUUID()}`,
                userId: withLogin.id,
                createdAt: now,
                updatedAt: now,
            })
            .run();
        expect((await rowOf(withPassword.id))?.promotionNeedsPassword).toBe(false);
        expect((await rowOf(withoutPassword.id))?.promotionNeedsPassword).toBe(true);
        expect((await rowOf(withLogin.id))?.promotionNeedsPassword).toBe(true);
    });
});
