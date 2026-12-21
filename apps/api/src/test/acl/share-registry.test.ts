import { beforeAll, describe, expect, test } from 'bun:test';
import { teamOwnerId } from '@workspace/lib/types';
import type { CalendarItem, SharedCalendar, SharedWithMeCalendar } from '@workspace/lib/types/calendar';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { AttachmentReference } from '@workspace/lib/types/drive-reference';
import type { AddressObject, EmailDraft } from '@workspace/lib/types/mail';
import type { Notification } from '@workspace/lib/types/notification';
import { createGuestUser } from '../../lib/auth/guest-auth';
import { getPublicConfig } from '../../lib/config/server-config';
import { updateServerSettings } from '../../lib/config/server-settings';
import { getHome } from '../../lib/home';
import { reconcileShares } from '../../lib/share';
import { getEntriesForTarget } from '../../lib/share/registry';
import { getUserByEmail } from '../../lib/user';
import { mailing } from '../mail-test-helpers';
import type { TestContext } from '../setup';
import {
    addMember,
    addTeamMount,
    assertJson,
    authedRequest,
    createTeam,
    createTestUser,
    driveGet,
    drivePost,
    drivePut,
    extractSessionToken,
    firstMountId,
    freshUser,
    getTestContext,
} from '../setup';
import { findOrFail, present } from '../wait-test-helpers';

describe('Share Registry', () => {
    let ctx: TestContext;
    let aliceRootId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        const rootRes = await authedRequest(ctx.alice.user.sessionToken, `/drive/${ctx.alice.user.id}/default/root`);
        aliceRootId = (await assertJson<DrivePath>(rootRes)).id;
    });

    // A calendar of Alice's own per test, so no test reads the shares another one saved.
    async function newCalendar(): Promise<string> {
        const res = await authedRequest(ctx.alice.user.sessionToken, `/calendar/${ctx.alice.user.id}/calendars`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: `Registry ${crypto.randomUUID()}` }),
        });
        return (await assertJson<CalendarItem>(res)).id;
    }

    function shareCalendar(calendarId: string, shares: { targetId: string; permission: string }[]): Promise<Response> {
        return authedRequest(ctx.alice.user.sessionToken, `/calendar/${ctx.alice.user.id}/calendars/${calendarId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ shares }),
        });
    }

    function newFolder(ownerId: string, mountId: string, parentId: string, name: string): Promise<DrivePath> {
        return drivePost<DrivePath>(ctx.alice.user.sessionToken, ownerId, mountId, `folder/${parentId}`, {
            folderName: `${name}-${crypto.randomUUID()}`,
        });
    }

    function shareFolder(
        ownerId: string,
        mountId: string,
        pathId: string,
        id: string,
        write = false,
    ): Promise<unknown> {
        return drivePut(ctx.alice.user.sessionToken, ownerId, mountId, `path/${pathId}/acl`, {
            add: [{ id, read: true, write }],
        });
    }

    async function sharedWithMe(token: string, userId: string): Promise<DrivePath[]> {
        return assertJson<DrivePath[]>(await authedRequest(token, `/drive/${userId}/shared/with-me`));
    }

    // A team with a local drive Alice can write to, as its owner id and the drive's mount and root.
    async function teamDrive(
        name: string,
    ): Promise<{ teamId: string; owner: string; mountId: string; rootId: string }> {
        const teamId = await createTeam(ctx, getPublicConfig().orgId, `${name} ${crypto.randomUUID()}`);
        const owner = teamOwnerId(teamId);
        await addMember(ctx, teamId, ctx.alice.user.id);
        await addTeamMount(ctx, teamId, 'Team Drive');
        const mountId = await firstMountId(ctx.alice.user.sessionToken, owner);
        const root = await driveGet<DrivePath>(ctx.alice.user.sessionToken, owner, mountId, 'root');
        return { teamId, owner, mountId, rootId: root.id };
    }

    describe('Registry entries on share', () => {
        test('share calendar with existing user creates no registry entry, user gets share', async () => {
            const calendarId = await newCalendar();
            expect(
                (await shareCalendar(calendarId, [{ targetId: ctx.bob.user.email, permission: 'read' }])).status,
            ).toBe(200);

            const sharedRes = await authedRequest(ctx.bob.user.sessionToken, `/calendar/${ctx.bob.user.id}/shared`);
            const shared = await assertJson<SharedCalendar[]>(sharedRes);
            expect(findOrFail(shared, (s) => s.calendarId === calendarId).permission).toBe('read');
            expect(await getEntriesForTarget(ctx.bob.user.email)).not.toContain(ctx.alice.user.id);
        });

        test('a calendar shared with a member by id is saved and writes no registry entry', async () => {
            const calendarId = await newCalendar();
            const res = await shareCalendar(calendarId, [
                { targetId: ctx.bob.user.email, permission: 'read' },
                { targetId: ctx.charlie.user.id, permission: 'read' },
            ]);
            expect(res.status).toBe(200);
            expect(await getEntriesForTarget(ctx.charlie.user.id)).toEqual([]);
        });
    });

    describe('Pull routes', () => {
        test('GET /calendar/:ownerId/shared-with-me returns shared calendars', async () => {
            const calendarId = await newCalendar();
            expect(
                (await shareCalendar(calendarId, [{ targetId: ctx.bob.user.email, permission: 'read' }])).status,
            ).toBe(200);
            const res = await authedRequest(ctx.bob.user.sessionToken, `/calendar/${ctx.alice.user.id}/shared-with-me`);
            const results = await assertJson<SharedWithMeCalendar[]>(res);
            expect(findOrFail(results, (r) => r.calendarId === calendarId).permission).toBe('read');
        });

        test('GET /drive/:ownerId/shared/with-me returns shared paths', async () => {
            const folder = await newFolder(ctx.alice.user.id, 'default', aliceRootId, 'registry-test-shared');
            await shareFolder(ctx.alice.user.id, 'default', folder.id, ctx.bob.user.email);
            const results = await sharedWithMe(ctx.bob.user.sessionToken, ctx.bob.user.id);
            expect(findOrFail(results, (r) => r.id === folder.id).name).toBe(folder.name);
        });

        test('unshared user gets empty results from pull routes', async () => {
            const calendarId = await newCalendar();
            expect(
                (await shareCalendar(calendarId, [{ targetId: ctx.bob.user.email, permission: 'read' }])).status,
            ).toBe(200);
            const folder = await newFolder(ctx.alice.user.id, 'default', aliceRootId, 'registry-test-shared');
            await shareFolder(ctx.alice.user.id, 'default', folder.id, ctx.bob.user.email);

            const calRes = await authedRequest(
                ctx.charlie.user.sessionToken,
                `/calendar/${ctx.alice.user.id}/shared-with-me`,
            );
            const calResults = await assertJson<SharedWithMeCalendar[]>(calRes);
            expect(calResults.map((r) => r.calendarId)).not.toContain(calendarId);
            const driveResults = await sharedWithMe(ctx.charlie.user.sessionToken, ctx.charlie.user.id);
            expect(driveResults.map((r) => r.id)).not.toContain(folder.id);
        });
    });

    describe('Reconciliation', () => {
        test('a share waits for a guest, and none waits for a colleague who has no account yet', async () => {
            const colleague = `newuser-${crypto.randomUUID()}@test.eigen.is`;
            const pendingGuest = `pending-${crypto.randomUUID()}@other.example`;
            const calendarId = await newCalendar();
            expect(
                (
                    await shareCalendar(calendarId, [
                        { targetId: ctx.bob.user.email, permission: 'read' },
                        { targetId: colleague, permission: 'write' },
                    ])
                ).status,
            ).toBe(400);

            const folder = await newFolder(ctx.alice.user.id, 'default', aliceRootId, 'registry-pending-test');
            const shareWith = (id: string) =>
                authedRequest(
                    ctx.alice.user.sessionToken,
                    `/drive/${ctx.alice.user.id}/default/path/${folder.id}/acl`,
                    {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ add: [{ id, read: true, write: true }] }),
                    },
                );
            expect((await shareWith(colleague)).status).toBe(400);
            expect((await shareWith(pendingGuest)).status).toBe(200);

            // The colleague's account appears: nothing was waiting for it
            const newUser = await createTestUser(colleague, 'testpassword123', 'New User');
            const sharedRes = await authedRequest(newUser.sessionToken, `/calendar/${newUser.id}/shared`);
            const shared = await assertJson<SharedCalendar[]>(sharedRes);
            expect(shared.map((s) => s.calendarId)).not.toContain(calendarId);
            const drivePaths = await sharedWithMe(newUser.sessionToken, newUser.id);
            expect(drivePaths.map((s) => s.id)).not.toContain(folder.id);

            // The guest signs in: the share that waited for the address arrives
            const guest = await createGuestUser(pendingGuest);
            await reconcileShares(guest);
            const guestPaths = await (await getHome(guest.id)).drive.getSharedPathsWithMe();
            expect(guestPaths.filter((s) => s.id === folder.id)).toHaveLength(1);
        });

        test('new team member receives team-shared calendar and drive items via registry', async () => {
            const teamId = await createTeam(ctx, getPublicConfig().orgId, `Registry Test Team ${crypto.randomUUID()}`);
            const calendarId = await newCalendar();
            expect(
                (
                    await shareCalendar(calendarId, [
                        { targetId: ctx.bob.user.email, permission: 'read' },
                        { targetId: `team_${teamId}`, permission: 'write' },
                    ])
                ).status,
            ).toBe(200);
            const folder = await newFolder(ctx.alice.user.id, 'default', aliceRootId, 'team-registry-test');
            await shareFolder(ctx.alice.user.id, 'default', folder.id, `team_${teamId}`, true);

            // A user who is NOT yet on the team
            const teamUser = await freshUser('Team User');
            const sharedCalendars = async () =>
                assertJson<SharedCalendar[]>(
                    await authedRequest(teamUser.sessionToken, `/calendar/${teamUser.id}/shared`),
                );
            expect((await sharedCalendars()).map((s) => s.calendarId)).not.toContain(calendarId);
            expect((await sharedWithMe(teamUser.sessionToken, teamUser.id)).map((s) => s.id)).not.toContain(folder.id);

            // Joining the team runs the teamMember.create.after hook
            await addMember(ctx, teamId, teamUser.id);

            expect(findOrFail(await sharedCalendars(), (s) => s.calendarId === calendarId).permission).toBe('write');
            expect((await sharedWithMe(teamUser.sessionToken, teamUser.id)).map((s) => s.id)).toContain(folder.id);
        });

        test('idempotency: reconciliation called twice produces no duplicates', async () => {
            const pendingGuest = `pending-${crypto.randomUUID()}@other.example`;
            const folder = await newFolder(ctx.alice.user.id, 'default', aliceRootId, 'registry-pending-test');
            await shareFolder(ctx.alice.user.id, 'default', folder.id, pendingGuest, true);
            const guest = await createGuestUser(pendingGuest);
            await reconcileShares(guest);

            // Call reconciliation again, as each sign-in does
            await reconcileShares(guest);

            const drivePaths = await (await getHome(guest.id)).drive.getSharedPathsWithMe();
            expect(drivePaths.filter((s) => s.id === folder.id)).toHaveLength(1);
        });

        test('a guest receives a team-owned drive item from a team_ registry source', async () => {
            const team = await teamDrive('Team Source');
            // A folder OWNED by the team: sharing it to a guest's address mints a team_ SOURCE entry.
            const folder = await newFolder(team.owner, team.mountId, team.rootId, 'team-source-registry-test');
            const email = `team-source-${crypto.randomUUID()}@other.example`;
            await shareFolder(team.owner, team.mountId, folder.id, email);
            expect(await getEntriesForTarget(email)).toEqual([team.owner]);

            // The guest signs in, which reconciles: the team_ source must now be delivered.
            const guest = await createGuestUser(email);
            await reconcileShares(guest);
            const { drive } = await getHome(guest.id);
            expect((await drive.getSharedPathsWithMe()).filter((s) => s.id === folder.id)).toHaveLength(1);

            // Idempotency: a second reconcile produces no duplicate row.
            await reconcileShares(guest);
            expect((await drive.getSharedPathsWithMe()).filter((s) => s.id === folder.id)).toHaveLength(1);
        });

        test('new team member receives a team-owned drive item from a team_ registry source', async () => {
            // Two teams: the source owns the drive path, the target is the ACL entry it is granted to.
            const source = await teamDrive('Member Source');
            const targetTeamId = await createTeam(ctx, getPublicConfig().orgId, `Member Target ${crypto.randomUUID()}`);
            const targetOwner = teamOwnerId(targetTeamId);
            const folder = await newFolder(source.owner, source.mountId, source.rootId, 'team-member-source-test');

            // Team-to-team grant on a team-owned path: mints a team_ SOURCE entry for the target team.
            await shareFolder(source.owner, source.mountId, folder.id, targetOwner);
            expect(await getEntriesForTarget(targetOwner)).toEqual([source.owner]);

            // A user who joins the target team only afterwards: the ACL fan-out already passed them by.
            const member = await freshUser('Team Member User');
            expect((await sharedWithMe(member.sessionToken, member.id)).map((p) => p.id)).not.toContain(folder.id);

            // Joining fires afterAddTeamMember, which reconciles the team's shares.
            await addMember(ctx, targetTeamId, member.id);
            expect((await sharedWithMe(member.sessionToken, member.id)).map((p) => p.id)).toContain(folder.id);
        });

        test('mail-grant on a team doc admits a closed-signup guest and delivers the item + notification', async () => {
            const team = await teamDrive('Team Grant');
            const doc = await drivePost<DrivePath>(
                ctx.alice.user.sessionToken,
                team.owner,
                team.mountId,
                `folder/${team.rootId}/create/doc`,
                { fileName: `team-grant-doc-${crypto.randomUUID()}` },
            );
            const guestEmail = `team-guest-${crypto.randomUUID()}@external.com`;

            await updateServerSettings({ guests: { openSignup: false } });
            try {
                await mailing(async ({ spy, to: mailsTo }) => {
                    const ref: AttachmentReference = {
                        type: 'reference',
                        ownerId: team.owner,
                        mountId: team.mountId,
                        id: doc.id,
                        name: doc.name,
                        driveType: 'doc',
                        mimeType: 'application/eigendoc',
                    };
                    const to: AddressObject = { value: [{ address: guestEmail, name: '' }], text: guestEmail };
                    const mail = {
                        subject: 'Team grant',
                        text: 'see attached',
                        html: '<p>see attached</p>',
                        to,
                        driveReferences: [ref],
                    };
                    const draft = await assertJson<EmailDraft>(
                        await authedRequest(ctx.alice.user.sessionToken, `/mail/${ctx.alice.user.id}/message/draft`, {
                            method: 'PUT',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ mail }),
                        }),
                    );
                    const sendRes = await authedRequest(
                        ctx.alice.user.sessionToken,
                        `/mail/${ctx.alice.user.id}/message/send`,
                        {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                mail: { ...draft, to, driveReferences: [ref] },
                                grantAccessRefIds: [doc.id],
                            }),
                        },
                    );
                    expect(sendRes.status).toBe(200);
                    expect(await getEntriesForTarget(guestEmail)).toEqual([team.owner]);

                    // request-otp admits the closed-signup guest solely on the registry entry.
                    spy.mockClear();
                    const otpRes = await ctx.app.handle(
                        new Request('http://localhost/guest-auth/request-otp', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ email: guestEmail }),
                        }),
                    );
                    expect(otpRes.status).toBe(200);

                    const otp = present(mailsTo(guestEmail)[0], 'the code mail').text.match(/\b(\d{6})\b/)?.[1];
                    if (!otp) throw new Error('OTP not found in email body');

                    const verifyRes = await ctx.app.handle(
                        new Request('http://localhost/guest-auth/verify-otp', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ email: guestEmail, otp }),
                        }),
                    );
                    expect(verifyRes.status).toBe(200);
                    const guestToken = extractSessionToken(verifyRes.headers);
                    const guest = await getUserByEmail(guestEmail);
                    if (!guest) throw new Error('guest user not created');

                    // The team-owned doc reaches the guest's shared-with-me mirror via reconciliation.
                    expect((await sharedWithMe(guestToken, guest.id)).map((p) => p.id)).toContain(doc.id);

                    // ...and a share notification is persisted for the guest.
                    const notifs = await assertJson<Notification[]>(
                        await authedRequest(guestToken, `/notifications/${guest.id}`),
                    );
                    expect(notifs.map((n) => n.tag)).toContain(`share:${team.owner}:${team.mountId}:${doc.id}`);
                });
            } finally {
                await updateServerSettings({ guests: { openSignup: true } });
            }
        });
    });
});
