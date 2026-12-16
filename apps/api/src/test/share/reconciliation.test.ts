import { afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { DrivePath } from '@workspace/lib/types';
import { teamOwnerId } from '@workspace/lib/types';
import type { CalendarItem } from '@workspace/lib/types/calendar';
import { createGuestUser, requestOtp, verifyOtpAndSignIn } from '../../lib/auth/guest-auth';
import { getServerConfig } from '../../lib/config/server-config';
import * as getHomeModule from '../../lib/home/get-home';
import { evictHome, getHome } from '../../lib/home/get-home';
import * as relay from '../../lib/home/home-relay';
import * as mailer from '../../lib/mailer/mailer';
import { reconcileShares } from '../../lib/share';
import { addRegistryEntry } from '../../lib/share/registry';
import type { User } from '../../lib/user';
import { getUserByEmail, getUserById } from '../../lib/user';
import * as userRows from '../../lib/user/user';
import { testRef } from '../reference-test-helpers';
import type { TestContext } from '../setup';
import {
    addMember,
    addTeamMount,
    assertJson,
    authedRequest,
    createTeam,
    createTestUser,
    driveGet,
    eventually,
    extractSessionToken,
    findOrFail,
    firstMountId,
    freshUser,
    getTestContext,
    guestSessionToken,
} from '../setup';

describe('share reconciliation', () => {
    let ctx: TestContext;
    const spies: { mockRestore(): void }[] = [];

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    afterEach(() => {
        for (const spy of spies.splice(0)) spy.mockRestore();
    });

    async function aliceCalendar(name: string, shares: { targetId: string; permission: string }[]) {
        const created = await assertJson<CalendarItem>(
            await authedRequest(ctx.alice.user.sessionToken, `/calendar/${ctx.alice.user.id}/calendars`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name }),
            }),
        );
        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/calendar/${ctx.alice.user.id}/calendars/${created.id}`,
            {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ shares }),
            },
        );
        expect(res.status).toBe(200);
        return created;
    }

    async function storedPermission(userId: string, calendarId: string) {
        const home = await getHome(userId);
        const entries = await home.calendar.getSharedCalendars();
        return findOrFail(entries, (entry) => entry.calendarId === calendarId).permission;
    }

    test('a member stores the strongest permission, their teams included', async () => {
        const defaultTeamId = getServerConfig()?.defaultTeamId;
        if (!defaultTeamId) throw new Error('the test server has no default team');
        const created = await freshUser('Newcomer');
        const calendar = await aliceCalendar('Read by name, written by team', [
            { targetId: created.id, permission: 'read' },
            { targetId: teamOwnerId(defaultTeamId), permission: 'write' },
        ]);

        expect(await storedPermission(created.id, calendar.id)).toBe('write');
    });

    test('joining a team delivers its shares', async () => {
        const orgId = getServerConfig()?.orgId;
        if (!orgId) throw new Error('the test server has no org');
        await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/set-active', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ organizationId: orgId }),
        });
        const teamId = await createTeam(ctx, orgId, `Recon join ${crypto.randomUUID()}`);
        const calendar = await aliceCalendar('Shared with a team', [
            { targetId: teamOwnerId(teamId), permission: 'read' },
        ]);
        await addMember(ctx, teamId, ctx.bob.user.id);

        expect(await storedPermission(ctx.bob.user.id, calendar.id)).toBe('read');
    });

    // A guest's home has no calendar, so a calendar pull would scan the owner's calendar for nothing.
    test('a guest sign-in delivers shared paths and pulls no calendars', async () => {
        const email = `recon-guest-${crypto.randomUUID()}@external.com`;
        const root = await assertJson<DrivePath>(
            await authedRequest(ctx.alice.user.sessionToken, `/drive/${ctx.alice.user.id}/default/root`),
        );
        const folderName = `recon-guest-${crypto.randomUUID()}`;
        const folder = await assertJson<DrivePath>(
            await authedRequest(ctx.alice.user.sessionToken, `/drive/${ctx.alice.user.id}/default/folder/${root.id}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ folderName }),
            }),
        );
        const acl = await authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/default/path/${folder.id}/acl`,
            {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ add: [{ id: email, read: true, write: false }] }),
            },
        );
        expect(acl.status).toBe(200);
        const sent = spyOn(mailer, 'sendMail').mockResolvedValue(true);
        const aliceCalendars = (await getHome(ctx.alice.user.id)).calendar;
        const calendarShares = spyOn(aliceCalendars, 'getSharedWith');
        spies.push(sent, calendarShares);

        await requestOtp(email, '192.0.2.71');
        const otp = sent.mock.calls[0]?.[0].text.match(/\b(\d{6})\b/)?.[1];
        if (!otp) throw new Error('no code in the mail');
        const signIn = await verifyOtpAndSignIn(email, otp, { ip: '192.0.2.71', browser: null });
        const sessionToken = extractSessionToken(signIn.headers);
        const guest = await getUserByEmail(email);
        if (!guest) throw new Error('guest missing');

        const shared = await assertJson<DrivePath[]>(
            await authedRequest(sessionToken, `/drive/${guest.id}/shared/with-me`),
        );
        expect(shared.some((path) => path.name === folderName)).toBe(true);
        expect(calendarShares).not.toHaveBeenCalled();
    });

    async function aliceFolderAndRoot(): Promise<{ root: DrivePath; folder: DrivePath }> {
        const alice = await getHome(ctx.alice.user.id);
        const root = await assertJson<DrivePath>(
            await authedRequest(ctx.alice.user.sessionToken, `/drive/${ctx.alice.user.id}/default/root`),
        );
        const folder = await alice.drive.createFolder('default', root.id, crypto.randomUUID(), alice.user);
        return { root, folder };
    }

    async function aliceShares(parentId: string, id: string): Promise<DrivePath> {
        const alice = await getHome(ctx.alice.user.id);
        const name = `${crypto.randomUUID()}.txt`;
        const file = await alice.drive.createFileFromData(
            'default',
            parentId,
            name,
            'text/plain',
            Buffer.from('x'),
            alice.user,
        );
        await alice.drive.updateACLDelta(
            'default',
            file.id,
            { add: [{ id, read: true, write: false }] },
            undefined,
            undefined,
            alice.user,
        );
        await relay.drainHomeDeliveries();
        return file;
    }

    async function sharedWithMe(token: string, userId: string): Promise<string[]> {
        const list = await assertJson<DrivePath[]>(await authedRequest(token, `/drive/${userId}/shared/with-me`));
        return list.map((path) => path.id);
    }

    test('a guest who first signs in while a shared folder is in the trash sees the file after the restore', async () => {
        const alice = await getHome(ctx.alice.user.id);
        const email = `recon-trash-${crypto.randomUUID()}@external.com`;
        const { folder } = await aliceFolderAndRoot();
        const file = await aliceShares(folder.id, email);

        await alice.drive.deletePath('default', folder.id, alice.user);
        const { user: created, sessionToken } = await guestSignsIn(email);
        await relay.drainHomeDeliveries();
        expect(await sharedWithMe(sessionToken, created.id)).not.toContain(file.id);
        await alice.drive.restorePath('default', folder.id, alice.user);

        expect(await sharedWithMe(sessionToken, created.id)).toContain(file.id);
    });

    test('a member who joins a team while its shared file is in the trash sees it after the restore', async () => {
        const orgId = getServerConfig()?.orgId;
        if (!orgId) throw new Error('the test server has no org');
        await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/set-active', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ organizationId: orgId }),
        });
        const teamId = await createTeam(ctx, orgId, `Recon trash ${crypto.randomUUID()}`);
        const alice = await getHome(ctx.alice.user.id);
        const { root } = await aliceFolderAndRoot();
        const file = await aliceShares(root.id, teamOwnerId(teamId));
        const member = await freshUser('M');

        await alice.drive.deletePath('default', file.id, alice.user);
        await addMember(ctx, teamId, member.id);
        await relay.drainHomeDeliveries();
        await alice.drive.restorePath('default', file.id, alice.user);

        expect(await sharedWithMe(member.sessionToken, member.id)).toContain(file.id);
    });

    // A guest's first sign-in, which reconciles the shares that waited for the address.
    async function guestSignsIn(email: string): Promise<{ user: User; sessionToken: string }> {
        const guest = await createGuestUser(email);
        await reconcileShares(guest);
        return { user: guest, sessionToken: await guestSessionToken(guest.id) };
    }

    // Only a guest is shared with by address, so only a guest's address is in the registry.
    async function newcomer(label: string): Promise<{ user: User; sessionToken: string }> {
        const email = `recon-${label}-${crypto.randomUUID()}@external.com`;
        const guest = await createGuestUser(email);
        return { user: guest, sessionToken: await guestSessionToken(guest.id) };
    }

    test('a path the home refuses does not stop the rest of what that owner shares', async () => {
        const { user } = await newcomer('refused');
        const { folder } = await aliceFolderAndRoot();
        const files = [await aliceShares(folder.id, user.email), await aliceShares(folder.id, user.email)];
        await addRegistryEntry(ctx.alice.user.id, testRef(user.email));
        const receive = spyOn((await getHome(user.id)).drive, 'receiveSharedPathChange');
        receive.mockClear();
        receive.mockRejectedValueOnce(new Error('This home refuses the first path'));
        const errors = spyOn(console, 'error').mockImplementation(() => {});
        spies.push(receive, errors);

        await reconcileShares(user);

        const received = receive.mock.calls.map(([path]) => path.id);
        expect(received.sort()).toEqual(files.map((file) => file.id).sort());
        const logged = errors.mock.calls.map((call) => String(call[0]));
        expect(logged.some((line) => line.includes(`drive:acl-change to ${user.id}`))).toBe(true);
    });

    // An owner whose account was deleted leaves registry entries behind, and their home can still list the paths.
    test('a pull from an owner whose user row is gone pushes the newcomer nothing', async () => {
        const { user } = await newcomer('gone');
        const { folder } = await aliceFolderAndRoot();
        await aliceShares(folder.id, user.email);
        await addRegistryEntry(ctx.alice.user.id, testRef(user.email));
        const receive = spyOn((await getHome(user.id)).drive, 'receiveSharedPathChange');
        receive.mockClear();
        const lookUp = userRows.getUserById;
        const gone = spyOn(userRows, 'getUserById').mockImplementation(async (id) =>
            id === ctx.alice.user.id ? null : lookUp(id),
        );
        spies.push(receive, gone);

        await reconcileShares(user);

        expect(receive.mock.calls).toEqual([]);
    });

    test('a shared path arrives from the user who shared it, or from a team by its name', async () => {
        const orgId = getServerConfig()?.orgId;
        if (!orgId) throw new Error('the test server has no org');
        await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/set-active', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ organizationId: orgId }),
        });
        const teamName = `Recon actor ${crypto.randomUUID()}`;
        const teamId = await createTeam(ctx, orgId, teamName);
        await addMember(ctx, teamId, ctx.alice.user.id);
        await addTeamMount(ctx, teamId, 'Actor drive');
        const team = teamOwnerId(teamId);
        const { user } = await newcomer('actor');
        const { folder } = await aliceFolderAndRoot();
        const fromAlice = await aliceShares(folder.id, user.email);
        const alice = await getHome(ctx.alice.user.id);
        const teamDrive = (await getHome(team)).drive;
        const mountId = await firstMountId(ctx.alice.user.sessionToken, team);
        const root = await driveGet(ctx.alice.user.sessionToken, team, mountId, 'root');
        const fromTeam = await teamDrive.createFileFromData(
            mountId,
            root.id,
            `${crypto.randomUUID()}.txt`,
            'text/plain',
            Buffer.from('x'),
            alice.user,
        );
        await teamDrive.updateACLDelta(
            mountId,
            fromTeam.id,
            { add: [{ id: user.email, read: true, write: false }] },
            undefined,
            undefined,
            alice.user,
        );
        await relay.drainHomeDeliveries();
        await addRegistryEntry(ctx.alice.user.id, testRef(user.email));
        await addRegistryEntry(team, testRef(user.email));
        const receive = spyOn((await getHome(user.id)).drive, 'receiveSharedPathChange');
        receive.mockClear();
        spies.push(receive);

        await reconcileShares(user);

        const actors = new Map(receive.mock.calls.map(([path, , actor, name]) => [path.id, [actor, name]]));
        expect(actors.get(fromAlice.id)).toEqual([ctx.alice.user.id, ctx.alice.user.name]);
        expect(actors.get(fromTeam.id)).toEqual([undefined, teamName]);
    });

    // A sign-in waits for its pull, so the pull must not wait for a fan-out that can take as long as a team is large.
    test('the pull of a path does not wait for a change to that path that is still being delivered', async () => {
        const { user, sessionToken } = await newcomer('unordered');
        const slow = await newcomer('slow');
        const alice = await getHome(ctx.alice.user.id);
        const { folder } = await aliceFolderAndRoot();
        const file = await aliceShares(folder.id, user.email);
        await addRegistryEntry(ctx.alice.user.id, testRef(user.email));
        const getHomeInTurn = getHomeModule.getHomeInTurn;
        const gate = Promise.withResolvers<void>();
        spies.push(
            spyOn(getHomeModule, 'getHomeInTurn').mockImplementation(async (ownerId) => {
                if (ownerId === slow.user.id) await gate.promise;
                return getHomeInTurn(ownerId);
            }),
        );

        let pulled = false;
        try {
            await alice.drive.updateACLDelta(
                'default',
                file.id,
                { add: [{ id: slow.user.email, read: true, write: false }] },
                undefined,
                undefined,
                alice.user,
            );
            const pulling = reconcileShares(user).then(() => {
                pulled = true;
            });
            // The delivery to the slow newcomer stays held until the pull is done, so a pull that waited for it fails.
            await eventually(async () => pulled || undefined, 'the pull while the delivery is held');
            await pulling;
        } finally {
            gate.resolve();
        }

        await relay.drainHomeDeliveries();
        expect(await sharedWithMe(sessionToken, user.id)).toContain(file.id);
    });

    // Reconciliation waits on pulls from other homes, and the newcomer's home may close meanwhile.
    test('a delivery reopens a home that closed during a slow pull', async () => {
        const stamp = Date.now();
        const owner = await createTestUser(`recon-owner-${stamp}@test.eigen.is`, 'testpassword123', 'Owner');
        const created = await createTestUser(`recon-new-${stamp}@test.eigen.is`, 'testpassword123', 'Newcomer');
        const user = await getUserById(created.id);
        if (!user) throw new Error('newcomer missing');
        const orgId = getServerConfig()?.orgId;
        if (!orgId) throw new Error('the test server has no org');
        await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/set-active', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ organizationId: orgId }),
        });
        const teamId = await createTeam(ctx, orgId, `Recon slow ${stamp}`);
        await addRegistryEntry(owner.id, testRef(teamOwnerId(teamId)));
        await getHome(user.id);

        let openGate: () => void = () => {};
        const gate = new Promise<void>((resolve) => {
            openGate = resolve;
        });
        let reached: () => void = () => {};
        const pulling = new Promise<void>((resolve) => {
            reached = resolve;
        });
        const share = { calendarId: `gated-${stamp}`, name: 'Gated', color: '#000000', permission: 'read' as const };
        spies.push(
            spyOn((await getHome(owner.id)).calendar, 'getSharedWith').mockImplementation(async () => {
                reached();
                await gate;
                return [share];
            }),
        );

        const running = reconcileShares(user, teamId);
        await pulling;
        await evictHome(user.id);
        openGate();
        await running;

        expect(await storedPermission(user.id, share.calendarId)).toBe('read');
    });

    // A member sees the team's own paths in its drive and holds no row for them, so leaving decides what lists.
    describe('leaving a team', () => {
        async function teamWithDrive(label: string): Promise<{ teamId: string; team: string; mountId: string }> {
            const orgId = getServerConfig()?.orgId;
            if (!orgId) throw new Error('the test server has no org');
            await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/set-active', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ organizationId: orgId }),
            });
            const teamId = await createTeam(ctx, orgId, `Recon ${label} ${crypto.randomUUID()}`);
            await addMember(ctx, teamId, ctx.alice.user.id);
            await addTeamMount(ctx, teamId, `${label} drive`);
            const team = teamOwnerId(teamId);
            return { teamId, team, mountId: await firstMountId(ctx.alice.user.sessionToken, team) };
        }

        async function teamShares(team: string, mountId: string, id: string): Promise<DrivePath> {
            const alice = await getHome(ctx.alice.user.id);
            const teamDrive = (await getHome(team)).drive;
            const root = await driveGet(ctx.alice.user.sessionToken, team, mountId, 'root');
            const name = `${crypto.randomUUID()}.txt`;
            const file = await teamDrive.createFileFromData(
                mountId,
                root.id,
                name,
                'text/plain',
                Buffer.from('x'),
                alice.user,
            );
            await teamDrive.updateACLDelta(
                mountId,
                file.id,
                { add: [{ id, read: true, write: false }] },
                undefined,
                undefined,
                alice.user,
            );
            await relay.drainHomeDeliveries();
            return file;
        }

        async function removeMember(teamId: string, userId: string): Promise<void> {
            await assertJson(
                await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/remove-team-member', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ teamId, userId }),
                }),
            );
            await relay.drainHomeDeliveries();
        }

        test("a member who leaves lists the team's paths shared with them by name", async () => {
            const { teamId, team, mountId } = await teamWithDrive('left by name');
            const member = await freshUser('Leaver');
            await addMember(ctx, teamId, member.id);
            const file = await teamShares(team, mountId, member.id);
            expect(await sharedWithMe(member.sessionToken, member.id)).not.toContain(file.id);

            await removeMember(teamId, member.id);

            expect(await sharedWithMe(member.sessionToken, member.id)).toContain(file.id);
        });

        test('a member who leaves no longer lists a path shared with the team only', async () => {
            const { teamId, team } = await teamWithDrive('left team only');
            const member = await freshUser('Leaver');
            await addMember(ctx, teamId, member.id);
            const { root } = await aliceFolderAndRoot();
            const file = await aliceShares(root.id, team);
            expect(await sharedWithMe(member.sessionToken, member.id)).toContain(file.id);

            await removeMember(teamId, member.id);

            expect(await sharedWithMe(member.sessionToken, member.id)).not.toContain(file.id);
        });

        test('a member who leaves keeps a path shared with them both by name and through the team', async () => {
            const { teamId, team } = await teamWithDrive('left both');
            const member = await freshUser('Leaver');
            await addMember(ctx, teamId, member.id);
            const { root } = await aliceFolderAndRoot();
            const file = await aliceShares(root.id, team);
            const alice = await getHome(ctx.alice.user.id);
            await alice.drive.updateACLDelta(
                'default',
                file.id,
                { add: [{ id: member.id, read: true, write: false }] },
                undefined,
                undefined,
                alice.user,
            );
            await relay.drainHomeDeliveries();

            await removeMember(teamId, member.id);

            expect(await sharedWithMe(member.sessionToken, member.id)).toContain(file.id);
        });

        test("a member who rejoins no longer lists the team's path shared with them by name", async () => {
            const { teamId, team, mountId } = await teamWithDrive('rejoined');
            const member = await freshUser('Rejoiner');
            await addMember(ctx, teamId, member.id);
            const file = await teamShares(team, mountId, member.id);
            await removeMember(teamId, member.id);

            await addMember(ctx, teamId, member.id);
            await relay.drainHomeDeliveries();

            expect(await sharedWithMe(member.sessionToken, member.id)).not.toContain(file.id);
        });

        // The row from the other team stays after the leave, and the join asks no owner about it.
        test("a member who joins the team owning a path once shared with their old team doesn't list it", async () => {
            const owning = await teamWithDrive('owning');
            const other = await teamWithDrive('other');
            const member = await freshUser('Mover');
            await addMember(ctx, other.teamId, member.id);
            const file = await teamShares(owning.team, owning.mountId, other.team);
            expect(await sharedWithMe(member.sessionToken, member.id)).toContain(file.id);
            await removeMember(other.teamId, member.id);

            await addMember(ctx, owning.teamId, member.id);
            await relay.drainHomeDeliveries();

            expect(await sharedWithMe(member.sessionToken, member.id)).not.toContain(file.id);
        });
    });
});
