import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import type { DrivePath } from '@workspace/lib/types';
import { teamOwnerId } from '@workspace/lib/types';
import { getPublicConfig } from '../../lib/config/server-config';
import type { TestContext } from '../setup';
import {
    addMember,
    addTeamMount,
    assertJson,
    authedRequest,
    bulkFailures,
    createTeam,
    driveGet,
    driveGetPermission,
    driveMove,
    drivePost,
    drivePut,
    firstMountId,
    getTestContext,
} from '../setup';
import { findOrFail } from '../wait-test-helpers';

const BOB_EMAIL = 'bob@test.eigen.is';
const CHARLIE_EMAIL = 'charlie@test.eigen.is';

async function putACL(token: string, ownerId: string, mountId: string, pathId: string, body: Record<string, unknown>) {
    return authedRequest(token, `/drive/${ownerId}/${mountId}/path/${pathId}/acl`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
}

async function movePath(token: string, ownerId: string, mountId: string, pathId: string, targetParentId: string) {
    return driveMove(token, ownerId, mountId, [pathId], targetParentId);
}

describe('Sharing Restricted', () => {
    let ctx: TestContext;
    let aliceMountId: string;
    let aliceRootId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        aliceMountId = await firstMountId(ctx.alice.user.sessionToken, ctx.alice.user.id);
        const root = await driveGet(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, 'root');
        aliceRootId = root.id;
    });

    describe('default behavior (unrestricted)', () => {
        let folderId: string;

        beforeAll(async () => {
            const folder = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: 'Unrestricted Folder' },
            );
            folderId = folder.id;

            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderId}/acl`, {
                add: [{ id: BOB_EMAIL, read: true, write: true }],
            });
        });

        test('sharingRestricted defaults to false', async () => {
            const path = await driveGet(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${folderId}`,
            );
            expect(path.sharingRestricted).toBe(false);
        });

        test('editor can modify ACL when unrestricted', async () => {
            const res = await putACL(ctx.bob.user.sessionToken, ctx.alice.user.id, aliceMountId, folderId, {
                add: [{ id: CHARLIE_EMAIL, read: true, write: false }],
            });
            expect(res.status).toBe(200);

            const path = await driveGet(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${folderId}`,
            );
            expect<unknown[] | null>(path.acl).toContainEqual({ id: ctx.charlie.user.id, read: true, write: false });
        });

        test("an editor's sharingRestricted is dropped: the save answers 200 and the item stays unrestricted", async () => {
            const own = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: `Editor Restricts ${crypto.randomUUID()}` },
            );
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${own.id}/acl`, {
                add: [{ id: BOB_EMAIL, read: true, write: true }],
            });

            const res = await putACL(ctx.bob.user.sessionToken, ctx.alice.user.id, aliceMountId, own.id, {
                sharingRestricted: true,
            });
            expect(res.status).toBe(200);
            const path = await driveGet(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${own.id}`);
            expect(path.sharingRestricted).toBe(false);
        });
    });

    describe('owner restricts sharing', () => {
        let folderId: string;

        beforeEach(async () => {
            const folder = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: `Restricted Folder ${crypto.randomUUID()}` },
            );
            folderId = folder.id;

            // Share with Bob (write) and enable restriction in the same call
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderId}/acl`, {
                add: [{ id: BOB_EMAIL, read: true, write: true }],
                sharingRestricted: true,
            });
        });

        test('sharingRestricted is persisted', async () => {
            const path = await driveGet(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${folderId}`,
            );
            expect(path.sharingRestricted).toBe(true);
        });

        test('editor is blocked from modifying ACL', async () => {
            const res = await putACL(ctx.bob.user.sessionToken, ctx.alice.user.id, aliceMountId, folderId, {
                add: [{ id: CHARLIE_EMAIL, read: true, write: false }],
            });
            expect(res.status).toBe(403);

            const path = await driveGet(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${folderId}`,
            );
            expect<unknown>(path.acl).toEqual([{ id: ctx.bob.user.id, read: true, write: true }]);
        });

        test('editor is blocked from changing visibility', async () => {
            const res = await putACL(ctx.bob.user.sessionToken, ctx.alice.user.id, aliceMountId, folderId, {
                visibility: 'public-read',
            });
            expect(res.status).toBe(403);

            const path = await driveGet(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${folderId}`,
            );
            expect(path.visibility).toBe('private');
        });

        test('editor cannot toggle sharingRestricted flag', async () => {
            const res = await putACL(ctx.bob.user.sessionToken, ctx.alice.user.id, aliceMountId, folderId, {
                sharingRestricted: false,
            });
            expect(res.status).toBe(403);

            const path = await driveGet(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${folderId}`,
            );
            expect(path.sharingRestricted).toBe(true);
        });

        test('editor can still edit content (write is not affected)', async () => {
            const subfolder = await drivePost(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${folderId}`,
                { folderName: 'Bob Can Still Write' },
            );
            expect(subfolder.name).toBe('Bob Can Still Write');
        });

        test('owner can still modify ACL', async () => {
            const res = await putACL(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, folderId, {
                add: [{ id: CHARLIE_EMAIL, read: true, write: false }],
            });
            expect(res.status).toBe(200);

            const path = await driveGet(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${folderId}`,
            );
            expect<unknown[] | null>(path.acl).toContainEqual({ id: ctx.charlie.user.id, read: true, write: false });
        });

        test('owner can change visibility while restricted', async () => {
            const res = await putACL(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, folderId, {
                visibility: 'public-read',
            });
            expect(res.status).toBe(200);

            const path = await driveGet(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${folderId}`,
            );
            expect(path.visibility).toBe('public-read');
        });

        test('owner can unrestrict', async () => {
            const res = await putACL(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, folderId, {
                sharingRestricted: false,
            });
            expect(res.status).toBe(200);

            const path = await driveGet(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${folderId}`,
            );
            expect(path.sharingRestricted).toBe(false);
        });

        test('editor can modify ACL after owner unrestricts', async () => {
            const unrestrict = { sharingRestricted: false };
            expect(
                (await putACL(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, folderId, unrestrict))
                    .status,
            ).toBe(200);
            const res = await putACL(ctx.bob.user.sessionToken, ctx.alice.user.id, aliceMountId, folderId, {
                add: [{ id: CHARLIE_EMAIL, read: true, write: false }],
            });
            expect(res.status).toBe(200);
            const path = await driveGet(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `path/${folderId}`,
            );
            expect<unknown[] | null>(path.acl).toContainEqual({ id: ctx.charlie.user.id, read: true, write: false });
        });
    });

    describe('viewer cannot modify ACL regardless of restriction', () => {
        let folderId: string;

        beforeAll(async () => {
            const folder = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: 'Viewer Test Folder' },
            );
            folderId = folder.id;

            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderId}/acl`, {
                add: [{ id: BOB_EMAIL, read: true, write: false }],
            });
        });

        test('viewer cannot modify ACL (no write, no restriction needed)', async () => {
            const res = await putACL(ctx.bob.user.sessionToken, ctx.alice.user.id, aliceMountId, folderId, {
                add: [{ id: BOB_EMAIL, read: true, write: true }],
            });
            expect(res.status).toBe(403);
        });
    });

    describe('inherited write access + restricted child', () => {
        let parentId: string;
        let childId: string;

        beforeAll(async () => {
            const parent = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: 'Reshare Inherited Parent' },
            );
            parentId = parent.id;

            // Share parent with Bob (write)
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${parentId}/acl`, {
                add: [{ id: BOB_EMAIL, read: true, write: true }],
            });

            // Create restricted child
            const child = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${parentId}`,
                { folderName: 'Restricted Child' },
            );
            childId = child.id;

            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${childId}/acl`, {
                sharingRestricted: true,
            });
        });

        test('Bob has inherited write on child', async () => {
            const write = await driveGetPermission(ctx.bob.user.sessionToken, ctx.alice.user.id, aliceMountId, childId);
            expect(write.canWrite).toBe(true);
        });

        test('Bob is blocked from modifying ACL on restricted child despite inherited write', async () => {
            const res = await putACL(ctx.bob.user.sessionToken, ctx.alice.user.id, aliceMountId, childId, {
                add: [{ id: CHARLIE_EMAIL, read: true, write: false }],
            });
            expect(res.status).toBe(403);
        });

        test('Bob can still create content in restricted child', async () => {
            const subfolder = await drivePost(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${childId}`,
                { folderName: 'Content OK' },
            );
            expect(subfolder.name).toBe('Content OK');
        });
    });

    // A move can land the item in a folder open to more people, so it is a change of access like sharing.
    describe('only the owner moves a restricted item', () => {
        let parentId: string;
        let targetId: string;

        beforeAll(async () => {
            const parent = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: 'Restricted Move Parent' },
            );
            parentId = parent.id;
            const target = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: 'Restricted Move Target' },
            );
            targetId = target.id;
            for (const id of [parentId, targetId]) {
                await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${id}/acl`, {
                    add: [{ id: BOB_EMAIL, read: true, write: true }],
                });
            }
        });

        async function restrictedDoc(name: string): Promise<DrivePath> {
            const doc = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${parentId}/create/doc`,
                { fileName: name },
            );
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${doc.id}/acl`, {
                sharingRestricted: true,
            });
            return doc;
        }

        async function parentOf(pathId: string): Promise<string | null> {
            const path = await driveGet(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${pathId}`);
            return path.parentId;
        }

        test('an editor by name cannot move it, and can still rename it', async () => {
            const doc = await restrictedDoc('Stays Put');
            const res = await movePath(ctx.bob.user.sessionToken, ctx.alice.user.id, aliceMountId, doc.id, targetId);
            expect(await bulkFailures(res)).toEqual(['Moving is restricted by the owner']);
            expect(await parentOf(doc.id)).toBe(parentId);

            const renamed = await authedRequest(
                ctx.bob.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${doc.id}/rename`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ newName: 'Renamed By Bob' }),
                },
            );
            expect(renamed.status).toBe(200);
        });

        test('the owner can move it', async () => {
            const doc = await restrictedDoc('Owner Moves');
            const res = await movePath(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, doc.id, targetId);
            expect(await bulkFailures(res)).toEqual([]);
            expect(await parentOf(doc.id)).toBe(targetId);
        });

        // The flag is the item's own, so an item inside a restricted folder moves as freely as it shares.
        test('an editor by name can move an unrestricted item out of a restricted folder', async () => {
            const inner = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${parentId}`,
                { folderName: 'Restricted Outer' },
            );
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${inner.id}/acl`, {
                sharingRestricted: true,
            });
            const item = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${inner.id}/create/doc`,
                { fileName: 'Free Inside' },
            );
            const res = await movePath(ctx.bob.user.sessionToken, ctx.alice.user.id, aliceMountId, item.id, targetId);
            expect(await bulkFailures(res)).toEqual([]);
            expect(await parentOf(item.id)).toBe(targetId);
        });
    });

    describe('sharingRestricted shows in Shared with me', () => {
        let folderId: string;

        beforeEach(async () => {
            const folder = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
                { folderName: `Propagation Test ${crypto.randomUUID()}` },
            );
            folderId = folder.id;

            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderId}/acl`, {
                add: [{ id: BOB_EMAIL, read: true, write: true }],
                sharingRestricted: true,
            });
        });

        test('Bob sees sharingRestricted in shared-with-me', async () => {
            const res = await authedRequest(ctx.bob.user.sessionToken, `/drive/${ctx.bob.user.id}/shared/with-me`);
            const data = await assertJson<DrivePath[]>(res);
            const shared = findOrFail(data, (item) => item.id === folderId);
            expect(shared.sharingRestricted).toBe(true);
        });

        test('a change of sharingRestricted shows too', async () => {
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${folderId}/acl`, {
                sharingRestricted: false,
            });

            const res = await authedRequest(ctx.bob.user.sessionToken, `/drive/${ctx.bob.user.id}/shared/with-me`);
            const data = await assertJson<DrivePath[]>(res);
            const shared = findOrFail(data, (item) => item.id === folderId);
            expect(shared.sharingRestricted).toBe(false);
        });
    });

    describe('team-owned paths', () => {
        let teamOwner: string;
        let teamMountId: string;
        let teamRootId: string;
        let folderId: string;

        beforeAll(async () => {
            const teamId = await createTeam(ctx, getPublicConfig().orgId, 'Reshare Test Team');
            teamOwner = teamOwnerId(teamId);
            for (const userId of [ctx.alice.user.id, ctx.bob.user.id]) {
                await addMember(ctx, teamId, userId);
            }
            await addTeamMount(ctx, teamId, 'Reshare Team Drive');
            teamMountId = await firstMountId(ctx.alice.user.sessionToken, teamOwner);
            teamRootId = (await driveGet(ctx.alice.user.sessionToken, teamOwner, teamMountId, 'root')).id;
        });

        // A folder shared with Charlie, who is no team member, then restricted.
        beforeEach(async () => {
            const folder = await drivePost(
                ctx.alice.user.sessionToken,
                teamOwner,
                teamMountId,
                `folder/${teamRootId}`,
                { folderName: `Team Restricted Folder ${crypto.randomUUID()}` },
            );
            folderId = folder.id;

            await drivePut(ctx.alice.user.sessionToken, teamOwner, teamMountId, `path/${folderId}/acl`, {
                add: [{ id: CHARLIE_EMAIL, read: true, write: true }],
                sharingRestricted: true,
            });
        });

        test('team member (alice) can modify ACL on restricted team path', async () => {
            const res = await putACL(ctx.alice.user.sessionToken, teamOwner, teamMountId, folderId, {
                add: [{ id: ctx.charlie.user.id, read: true, write: true }],
            });
            expect(res.status).toBe(200);
        });

        test('team member (bob) can modify ACL on restricted team path', async () => {
            const res = await putACL(ctx.bob.user.sessionToken, teamOwner, teamMountId, folderId, {
                add: [{ id: ctx.charlie.user.id, read: true, write: true }],
            });
            expect(res.status).toBe(200);
        });

        test('team member can toggle sharingRestricted on team path', async () => {
            const res = await putACL(ctx.bob.user.sessionToken, teamOwner, teamMountId, folderId, {
                sharingRestricted: false,
            });
            expect(res.status).toBe(200);

            const path = await driveGet(ctx.bob.user.sessionToken, teamOwner, teamMountId, `path/${folderId}`);
            expect(path.sharingRestricted).toBe(false);
        });

        test('non-team-member editor (charlie) is blocked on restricted team path', async () => {
            const res = await putACL(ctx.charlie.user.sessionToken, teamOwner, teamMountId, folderId, {
                add: [{ id: 'external@example.com', read: true, write: false }],
            });
            expect(res.status).toBe(403);
        });

        test('non-team-member cannot toggle sharingRestricted on team path', async () => {
            const res = await putACL(ctx.charlie.user.sessionToken, teamOwner, teamMountId, folderId, {
                sharingRestricted: false,
            });
            expect(res.status).toBe(403);

            const path = await driveGet(ctx.alice.user.sessionToken, teamOwner, teamMountId, `path/${folderId}`);
            expect(path.sharingRestricted).toBe(true);
        });

        test('a team member moves a restricted team path, a non-member editor cannot', async () => {
            const target = await drivePost(
                ctx.alice.user.sessionToken,
                teamOwner,
                teamMountId,
                `folder/${teamRootId}`,
                { folderName: `Team Move Target ${crypto.randomUUID()}` },
            );
            await drivePut(ctx.alice.user.sessionToken, teamOwner, teamMountId, `path/${target.id}/acl`, {
                add: [{ id: CHARLIE_EMAIL, read: true, write: true }],
            });
            const doc = await drivePost(
                ctx.alice.user.sessionToken,
                teamOwner,
                teamMountId,
                `folder/${folderId}/create/doc`,
                { fileName: 'Team Restricted Doc' },
            );
            await drivePut(ctx.alice.user.sessionToken, teamOwner, teamMountId, `path/${doc.id}/acl`, {
                sharingRestricted: true,
            });

            const refused = await movePath(ctx.charlie.user.sessionToken, teamOwner, teamMountId, doc.id, target.id);
            expect(await bulkFailures(refused)).toEqual(['Moving is restricted by the owner']);
            const moved = await movePath(ctx.bob.user.sessionToken, teamOwner, teamMountId, doc.id, target.id);
            expect(await bulkFailures(moved)).toEqual([]);
        });
    });
});
