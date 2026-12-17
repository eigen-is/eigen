import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { DrivePath } from '@workspace/lib/types/drive';
import { teamOwnerId } from '@workspace/lib/types/owner';
import { and, eq } from 'drizzle-orm';
import { member as memberSchema, teamMember as teamMemberSchema, team as teamSchema } from '../../../auth-schema';
import { auth, getAuthDrizzleDb } from '../../lib/auth/auth';
import { getServerConfig, updateServerConfig } from '../../lib/config/server-config';
import { getServerSettings, updateServerSettings } from '../../lib/config/server-settings';
import * as mailer from '../../lib/mailer/mailer';
import { getUserByEmail } from '../../lib/user';
import type { TestContext } from '../setup';
import { assertJson, authedRequest, eventually, extractSessionToken, getTestContext } from '../setup';

const JSON_HEADERS = { 'Content-Type': 'application/json' };
const PASSWORD = 'testpassword123';

// The new user hook joins the organization and, when setup's team is pinned and still there, that team too.
describe('a new user joins the default team', () => {
    let ctx: TestContext;
    let orgId: string;
    let setupTeamId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        orgId = getServerConfig()?.orgId ?? '';
        // The test org has exactly the team setup made, named after it.
        const setupTeam = getAuthDrizzleDb()
            .select({ id: teamSchema.id })
            .from(teamSchema)
            .where(and(eq(teamSchema.organizationId, orgId), eq(teamSchema.name, 'Test Organization')))
            .get();
        setupTeamId = setupTeam?.id ?? '';
    });

    function isOrgMember(userId: string): boolean {
        return (
            getAuthDrizzleDb()
                .select({ id: memberSchema.id })
                .from(memberSchema)
                .where(and(eq(memberSchema.userId, userId), eq(memberSchema.organizationId, orgId)))
                .get() !== undefined
        );
    }

    function teamIdsOf(userId: string): string[] {
        return getAuthDrizzleDb()
            .select({ teamId: teamMemberSchema.teamId })
            .from(teamMemberSchema)
            .where(eq(teamMemberSchema.userId, userId))
            .all()
            .map((row) => row.teamId);
    }

    async function adminCreatesUser(local: string): Promise<{ id: string; email: string }> {
        const email = `${local}-${crypto.randomUUID().slice(0, 8)}@test.eigen.is`;
        const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/users', {
            method: 'POST',
            headers: JSON_HEADERS,
            body: JSON.stringify({ email, password: PASSWORD, name: local, role: 'member' }),
        });
        const created = await assertJson<{ id: string }>(res);
        return { id: created.id, email };
    }

    test('setup pins the team it made', () => {
        const pinned = getServerConfig()?.defaultTeamId ?? '';
        expect(pinned).toBe(setupTeamId);
        const team = getAuthDrizzleDb()
            .select({ name: teamSchema.name, organizationId: teamSchema.organizationId })
            .from(teamSchema)
            .where(eq(teamSchema.id, pinned))
            .get();
        expect(team).toEqual({ name: 'Test Organization', organizationId: orgId });
    });

    test('a user an admin creates in Admin → Users is in the default team', async () => {
        const user = await adminCreatesUser('admin-made');
        expect(isOrgMember(user.id)).toBe(true);
        expect(teamIdsOf(user.id)).toEqual([setupTeamId]);
    });

    test('a share to the default team made before the user existed reaches them', async () => {
        const root = await assertJson<DrivePath>(
            await authedRequest(ctx.alice.user.sessionToken, `/drive/${ctx.alice.user.id}/default/root`),
        );
        const folder = await assertJson<DrivePath>(
            await authedRequest(ctx.alice.user.sessionToken, `/drive/${ctx.alice.user.id}/default/folder/${root.id}`, {
                method: 'POST',
                headers: JSON_HEADERS,
                body: JSON.stringify({ folderName: `everyone-${crypto.randomUUID()}` }),
            }),
        );
        // A share reaches every member by opening their Home, so the default team here is a new one nobody is in yet.
        const team = await auth.api.createTeam({
            body: { name: `Empty ${crypto.randomUUID()}`, organizationId: orgId },
        });
        const shared = await authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/default/path/${folder.id}/acl`,
            {
                method: 'PUT',
                headers: JSON_HEADERS,
                body: JSON.stringify({ add: [{ id: teamOwnerId(team.id), read: true, write: false }] }),
            },
        );
        expect(shared.status).toBe(200);
        try {
            await updateServerConfig({ defaultTeamId: team.id });
            const user = await adminCreatesUser('late-joiner');
            const signIn = await auth.api.signInEmail({
                returnHeaders: true,
                body: { email: user.email, password: PASSWORD },
            });
            const token = extractSessionToken(signIn.headers);

            await eventually(async () => {
                const paths = await assertJson<DrivePath[]>(
                    await authedRequest(token, `/drive/${user.id}/shared/with-me`),
                );
                return paths.find((p) => p.id === folder.id);
            }, 'the team share in the new user’s Shared with me');
        } finally {
            await updateServerConfig({ defaultTeamId: setupTeamId });
        }
    });

    test('a member removed from the default team stays out after signing in again', async () => {
        const user = await adminCreatesUser('removed');
        const active = await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/set-active', {
            method: 'POST',
            headers: JSON_HEADERS,
            body: JSON.stringify({ organizationId: orgId }),
        });
        expect(active.status).toBe(200);
        const removed = await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/remove-team-member', {
            method: 'POST',
            headers: JSON_HEADERS,
            body: JSON.stringify({ teamId: setupTeamId, userId: user.id }),
        });
        expect(removed.status).toBe(200);
        expect(teamIdsOf(user.id)).toEqual([]);

        await auth.api.signInEmail({ body: { email: user.email, password: PASSWORD } });
        expect(isOrgMember(user.id)).toBe(true);
        expect(teamIdsOf(user.id)).toEqual([]);
    });

    test('a guest gets no team row', async () => {
        const openSignup = getServerSettings().guests.openSignup;
        await updateServerSettings({ guests: { openSignup: true } });
        const send = spyOn(mailer, 'sendMail').mockResolvedValue(true);
        try {
            const email = `guest-${crypto.randomUUID()}@external.com`;
            const requested = await ctx.app.handle(
                new Request('http://localhost/guest-auth/request-otp', {
                    method: 'POST',
                    headers: JSON_HEADERS,
                    body: JSON.stringify({ email }),
                }),
            );
            expect(requested.status).toBe(200);
            const otp = send.mock.calls
                .find((c) => c[0].to.some((t) => t.address === email))?.[0]
                .text.match(/\b(\d{6})\b/)?.[1];
            const verified = await ctx.app.handle(
                new Request('http://localhost/guest-auth/verify-otp', {
                    method: 'POST',
                    headers: JSON_HEADERS,
                    body: JSON.stringify({ email, otp }),
                }),
            );
            expect(verified.status).toBe(200);

            const guest = await getUserByEmail(email);
            expect(guest?.role).toBe('guest');
            expect(isOrgMember(guest?.id ?? '')).toBe(false);
            expect(teamIdsOf(guest?.id ?? '')).toEqual([]);
        } finally {
            send.mockRestore();
            await updateServerSettings({ guests: { openSignup } });
        }
    });

    describe('without a default team to join', () => {
        afterAll(async () => {
            await updateServerConfig({ defaultTeamId: setupTeamId });
        });

        test('a deleted default team still lets the user join the organization', async () => {
            const gone = await auth.api.createTeam({
                body: { name: `Gone ${crypto.randomUUID()}`, organizationId: orgId },
            });
            await updateServerConfig({ defaultTeamId: gone.id });
            getAuthDrizzleDb().delete(teamSchema).where(eq(teamSchema.id, gone.id)).run();

            const user = await adminCreatesUser('after-delete');
            expect(isOrgMember(user.id)).toBe(true);
            expect(teamIdsOf(user.id)).toEqual([]);
        });

        test('an install with no pinned default team joins the user to the organization only', async () => {
            await updateServerConfig({ defaultTeamId: undefined });

            const user = await adminCreatesUser('unpinned');
            expect(isOrgMember(user.id)).toBe(true);
            expect(teamIdsOf(user.id)).toEqual([]);
        });
    });
});
