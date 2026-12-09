import { afterEach, beforeAll, describe, expect, mock, setSystemTime, spyOn, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { orgOwnerId, teamOwnerId } from '@workspace/lib/types/owner';
import type { HomeSizeResponse, MyTeam } from '@workspace/lib/types/settings';
import { getUserHomePath } from '../../lib/config/paths';
import { getPublicConfig, getServerConfig } from '../../lib/config/server-config';
import { ApiError } from '../../lib/core';
import { evictHome, getHome, getTeamHome } from '../../lib/home/get-home';
import type { HomeSettings } from '../../lib/home/home';
import { sizeHome, sizeUserHome } from '../../lib/home/home-jobs';
import { testRef } from '../reference-test-helpers';
import type { TestContext } from '../setup';
import {
    addMember,
    addTeamMount,
    assertJson,
    authedRequest,
    createTeam,
    createTestGuest,
    createTestUser,
    findOrFail,
    getTestContext,
} from '../setup';

describe('Home', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    test('get home size returns valid structure', async () => {
        const { data, error } = await ctx.alice.api.home({ ownerId: ctx.alice.user.id }).size.get();

        expect(error).toBeNull();
        expect(data).toBeDefined();
        expect(typeof data!.homeData.used).toBe('number');
        expect(typeof data!.homeData.max).toBe('number');
        expect(typeof data!.drive.default.used).toBe('number');
        expect(typeof data!.drive.default.max).toBe('number');
        expect(typeof data!.total.used).toBe('number');
        expect(typeof data!.total.max).toBe('number');
        expect(data!.total.max).toBeGreaterThan(0);
    });

    test('total.used = homeData.used + drive.default.used', async () => {
        const { data } = await ctx.alice.api.home({ ownerId: ctx.alice.user.id }).size.get();

        expect(data!.total.used).toBe(data!.homeData.used + data!.drive.default.used);
    });

    test('Bob has his own separate home', async () => {
        const { data, error } = await ctx.bob.api.home({ ownerId: ctx.bob.user.id }).size.get();

        expect(error).toBeNull();
        expect(data).toBeDefined();
        expect(typeof data!.total.used).toBe('number');
    });

    test('ownerId spoofing on size endpoint is rejected with 403', async () => {
        const spoofed = await authedRequest(ctx.bob.user.sessionToken, `/home/${ctx.alice.user.id}/size`);
        expect(spoofed.status).toBe(403);
    });

    test('zip endpoint returns 404 (not yet implemented)', async () => {
        const res = await authedRequest(ctx.alice.user.sessionToken, `/home/${ctx.alice.user.id}/zip`);

        expect(res.status).toBe(404);
    });
});

describe('home: my-teams', () => {
    let ctx: TestContext;
    let teamId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        const orgId = getServerConfig()!.orgId;

        // Set active org
        await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/set-active', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ organizationId: orgId }),
        });

        // Create a team
        const teamRes = await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/create-team', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'Test Team', organizationId: orgId }),
        });
        const teamData = await assertJson<{ id: string }>(teamRes);
        teamId = teamData.id;

        // Add alice and bob to team
        await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/add-team-member', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ teamId, userId: ctx.alice.user.id }),
        });
        await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/add-team-member', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ teamId, userId: ctx.bob.user.id }),
        });
    });

    test("returns teams with each member's reference and today's address", async () => {
        const res = await authedRequest(ctx.alice.user.sessionToken, `/home/${ctx.alice.user.id}/my-teams`);
        const teams = await assertJson<MyTeam[]>(res);

        const team = findOrFail(teams, (t) => t.id === teamId, 'Test team not found');
        expect(team.name).toBe('Test Team');
        const members = team.members.map((member) => [member.ref, member.email]);
        expect(members).toContainEqual([testRef(ctx.alice.user.id), ctx.alice.user.email]);
        expect(members).toContainEqual([testRef(ctx.bob.user.id), ctx.bob.user.email]);
        expect(team.members[0]).toHaveProperty('name');
        expect(Array.isArray(team.mounts)).toBe(true);
        expect(Array.isArray(team.calendars)).toBe(true);
    });

    test('does not return teams for non-member', async () => {
        const res = await authedRequest(ctx.charlie.user.sessionToken, `/home/${ctx.charlie.user.id}/my-teams`);
        const teams = await assertJson<MyTeam[]>(res);
        const team = teams.find((t) => t.id === teamId);
        expect(team).toBeUndefined();
    });

    test('rejects request for another user', async () => {
        const res = await authedRequest(ctx.bob.user.sessionToken, `/home/${ctx.alice.user.id}/my-teams`);
        expect(res.status).toBe(403);
    });

    afterEach(() => mock.restore());

    function myTeams(): Promise<MyTeam[]> {
        return authedRequest(ctx.alice.user.sessionToken, `/home/${ctx.alice.user.id}/my-teams`).then((res) =>
            assertJson<MyTeam[]>(res),
        );
    }

    test('logs a failed mount read and still lists every team, the others with their mounts', async () => {
        const orgId = getPublicConfig().orgId;
        const liveTeam = await createTeam(ctx, orgId, `Live ${crypto.randomUUID()}`);
        const brokenTeam = await createTeam(ctx, orgId, `Broken ${crypto.randomUUID()}`);
        for (const id of [liveTeam, brokenTeam]) {
            await addMember(ctx, id, ctx.alice.user.id);
            await addTeamMount(ctx, id, 'Drive');
        }

        const broken = await getHome(teamOwnerId(brokenTeam));
        spyOn(broken.drive, 'getRootFolder').mockRejectedValue(new Error('metadata.db is unreadable'));
        const errors = spyOn(console, 'error').mockImplementation(() => {});
        const teams = await myTeams();
        expect(errors).toHaveBeenCalledWith(expect.stringContaining(brokenTeam), expect.anything());
        expect(findOrFail(teams, (t) => t.id === brokenTeam).mounts).toEqual([]);
        expect(findOrFail(teams, (t) => t.id === liveTeam).mounts.map((m) => m.name)).toEqual(['Drive']);
    });

    test("lists a team's enabled mounts only", async () => {
        const team = await createTeam(ctx, getPublicConfig().orgId, `Mounts ${crypto.randomUUID()}`);
        await addMember(ctx, team, ctx.alice.user.id);
        const home = await getTeamHome(teamOwnerId(team));
        await home.addMount({ name: 'On', storageType: 'local' });
        const off = await home.addMount({ name: 'Off', storageType: 'local' });
        await home.updateMount(off.id, { enabled: false });

        const teams = await myTeams();
        expect(findOrFail(teams, (t) => t.id === team).mounts.map((m) => m.name)).toEqual(['On']);
    });

    test('logs nothing for a team with its calendar off, the default', async () => {
        const errors = spyOn(console, 'error').mockImplementation(() => {});
        const teams = await myTeams();
        expect(findOrFail(teams, (t) => t.id === teamId).calendars).toEqual([]);
        expect(errors).not.toHaveBeenCalled();
    });
});

describe('Home init', () => {
    test("sweeps a settings file's staged copy a crash left a day ago, and keeps a young one", async () => {
        const user = await createTestUser(`sweep-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123', 'Sweep');
        await getHome(user.id);
        await evictHome(user.id);
        const staged = join(getUserHomePath(user.id), `.settings.json.tmp-${crypto.randomUUID()}`);
        writeFileSync(staged, '{}');

        await getHome(user.id);
        expect(existsSync(staged)).toBe(true);
        await evictHome(user.id);

        // The sweep reads a file's change time, which no test can set, so the clock moves instead.
        setSystemTime(new Date(Date.now() + 25 * 60 * 60 * 1000));
        try {
            await getHome(user.id);
        } finally {
            setSystemTime();
        }
        expect(existsSync(staged)).toBe(false);
        // This Home's last request is a day ahead, so it would never idle out.
        await evictHome(user.id);
    });

    test('a fresh user home saves its default mount in settings.json and opens it', async () => {
        const user = await createTestUser(`fresh-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123', 'Fresh');
        const home = await getHome(user.id);

        const saved: HomeSettings = JSON.parse(readFileSync(join(getUserHomePath(user.id), 'settings.json'), 'utf8'));
        expect(saved.mounts?.['default']?.enabled).toBe(true);
        expect(home.drive.getMountConfig('default').isDefault).toBe(true);
    });

    test('a default mount switched off in settings.json stays off', async () => {
        const user = await createTestUser(`mount-off-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123', 'Off');
        const home = await getHome(user.id);
        await home.settings.set({ mounts: { default: { enabled: false } } });
        await evictHome(user.id);

        const reopened = await getHome(user.id);
        expect(reopened.drive.getMounts().map((mount) => mount.config.id)).not.toContain('default');
    });

    test('the size route answers the same for an open home as for the same home read cold', async () => {
        const user = await createTestUser(`size-live-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123', 'Live');
        const home = await getHome(user.id);
        const root = await home.drive.getRootFolder('default');
        if (!root) throw new Error('The default mount has no root folder');
        const kept = Buffer.from('kept bytes');
        await home.drive.createFileFromData('default', root.id, 'kept.txt', 'text/plain', kept, home.user);
        const trashed = await home.drive.createFileFromData(
            'default',
            root.id,
            'trashed.txt',
            'text/plain',
            Buffer.from('trashed bytes still count'),
            home.user,
        );
        await home.drive.deletePath('default', trashed.id, home.user);

        const live = await assertJson<HomeSizeResponse>(
            await authedRequest(user.sessionToken, `/home/${user.id}/size`),
        );
        expect(live.drive.default.used).toBe(kept.length + trashed.size);
        expect(live).toEqual(await sizeUserHome(user.id));
        await evictHome(user.id);
        expect(await sizeUserHome(user.id)).toEqual(live);
    });

    test('a user home whose default mount is off still answers its size, files included', async () => {
        const user = await createTestUser(`size-off-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123', 'Size');
        const home = await getHome(user.id);
        const root = await home.drive.getRootFolder('default');
        if (!root) throw new Error('The default mount has no root folder');
        await home.drive.createFileFromData(
            'default',
            root.id,
            'note.txt',
            'text/plain',
            Buffer.from('some bytes'),
            home.user,
        );
        const before = await sizeHome(home, []);
        expect(before.drive.default.used).toBeGreaterThan(0);
        await home.settings.set({ mounts: { default: { enabled: false } } });
        await evictHome(user.id);

        const reopened = await getHome(user.id);
        expect(await sizeHome(reopened, [])).toEqual(before);
    });
});

function thrownBy(read: () => unknown): unknown {
    try {
        read();
    } catch (err) {
        return err;
    }
    return undefined;
}

describe('Home parts', () => {
    let ctx: TestContext;
    let orgId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        const config = getServerConfig();
        if (!config) throw new Error('No server config');
        orgId = config.orgId;
    });

    test('a part the home lacks answers 404', async () => {
        const team = await getHome(teamOwnerId(await createTeam(ctx, orgId, 'Parts Team')));
        const org = await getHome(orgOwnerId(orgId));

        for (const err of [thrownBy(() => team.notifications), thrownBy(() => org.drive)]) {
            expect(err).toBeInstanceOf(ApiError);
            expect(err).toMatchObject({ status: 404 });
        }
    });

    test('notify reaches user and guest homes, and a team home drops it', async () => {
        const user = await getHome(ctx.alice.user.id);
        const guest = await getHome((await createTestGuest('Parts Guest')).id);
        const team = await getHome(teamOwnerId(await createTeam(ctx, orgId, 'Parts Team Two')));

        user.notify({ type: 'share', title: 'Notify user' });
        guest.notify({ type: 'share', title: 'Notify guest' });
        expect(() => team.notify({ type: 'share', title: 'Notify team' })).not.toThrow();

        expect(user.notifications.list().map((n) => n.title)).toContain('Notify user');
        expect(guest.notifications.list().map((n) => n.title)).toContain('Notify guest');
    });
});
