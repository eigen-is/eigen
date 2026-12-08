// A move, copy, trash, restore or delete forever acts on every path it names in one request. An id already gone is
// skipped, except by a copy, one the caller may not change fails alone with its reason, and the rest still goes
// through. A select-all used to send a request per path, and the rate limit refused the rest.
import { beforeAll, describe, expect, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { MAX_BULK_PATH_IDS } from '@workspace/lib/constants/mount';
import type { BulkResult } from '@workspace/lib/types/bulk';
import type { DriveCopyResult, DrivePath } from '@workspace/lib/types/drive';
import { teamOwnerId } from '@workspace/lib/types/owner';
import { getPublicConfig } from '../../lib/config/server-config';
import { getHome } from '../../lib/home';
import type { TestContext, TestUser } from '../setup';
import {
    addMember,
    addTeamMount,
    assertJson,
    authedRequest,
    bulkFailures,
    countLoopTurns,
    createTeam,
    createTestUser,
    createTestUserOnStorage,
    driveCopy,
    driveDeleteForever,
    driveGet,
    driveGetList,
    driveMove,
    drivePost,
    drivePut,
    driveRestore,
    driveTrash,
    driveUpload,
    firstMountId,
    getTestContext,
} from '../setup';

const MOUNT = 'default';

let ctx: TestContext;
let alice: TestUser;
let rootId: string;

beforeAll(async () => {
    ctx = await getTestContext();
    alice = ctx.alice.user;
    rootId = (await driveGet<DrivePath>(alice.sessionToken, alice.id, MOUNT, 'root')).id;
});

function folder(name: string, parentId = rootId): Promise<DrivePath> {
    return drivePost<DrivePath>(alice.sessionToken, alice.id, MOUNT, `folder/${parentId}`, {
        folderName: `${name}-${crypto.randomUUID()}`,
    });
}

function file(parentId: string, name: string, user = alice): Promise<DrivePath> {
    return driveUpload(user.sessionToken, alice.id, MOUNT, parentId, new File([name], name));
}

function path(id: string): Promise<DrivePath> {
    return driveGet<DrivePath>(alice.sessionToken, alice.id, MOUNT, `path/${id}`);
}

async function shareWithBob(pathId: string): Promise<void> {
    await drivePut(alice.sessionToken, alice.id, MOUNT, `path/${pathId}/acl`, {
        add: [{ id: ctx.bob.user.email, read: true, write: true }],
    });
}

describe('A bulk move', () => {
    test('moves every path it names, skips one already gone, and a taken name fails alone', async () => {
        const source = await folder('move-source');
        const target = await folder('move-target');
        const a = await file(source.id, 'a.txt');
        const b = await file(source.id, 'b.txt');
        const clash = await file(source.id, 'taken.txt');
        await file(target.id, 'taken.txt');
        const gone = await file(source.id, 'gone.txt');
        expect((await driveTrash(alice.sessionToken, alice.id, MOUNT, [gone.id])).status).toBe(200);

        const res = await driveMove(alice.sessionToken, alice.id, MOUNT, [a.id, clash.id, gone.id, b.id], target.id);

        const { failed } = await assertJson<BulkResult>(res);
        expect(failed.map((f) => f.id)).toEqual([clash.id]);
        expect((await path(a.id)).parentId).toBe(target.id);
        expect((await path(b.id)).parentId).toBe(target.id);
        expect((await path(clash.id)).parentId).toBe(source.id);
    });

    // On `local` the disk folds a non-ASCII case pair into one file, so the name check folds them too.
    test('into a name the disk folds alike fails alone and moves no bytes, on a path-based mount', async () => {
        const user = await createTestUserOnStorage('local-fullnames', 'Fold Move');
        const home = await getHome(user.id);
        const [mount] = home.drive.getMounts();
        const root = await home.drive.getRootFolder(mount.id);
        if (!root) throw new Error('no root');
        const source = await home.drive.createFolder(mount.id, root.id, 'source', home.user);
        const target = await home.drive.createFolder(mount.id, root.id, 'target', home.user);
        const upload = (parentId: string, name: string) =>
            home.drive.createFileFromData(mount.id, parentId, name, 'text/plain', Buffer.from(name), home.user);
        const moved = await upload(source.id, 'Écran.txt');
        await upload(target.id, 'écran.txt');

        const { failed } = await home.drive.movePaths(mount.id, [moved.id], target.id, home.user);

        expect(failed).toEqual([
            { id: moved.id, message: 'A file or folder named "Écran.txt" already exists in this directory' },
        ]);
        expect(readdirSync(join(mount.dataDir, 'source'))).toEqual(['Écran.txt']);
        expect(readdirSync(join(mount.dataDir, 'target'))).toEqual(['écran.txt']);
    });

    test('a path the caller may not move fails alone, and the rest moves', async () => {
        const shared = await folder('move-shared');
        const target = await folder('move-shared-target');
        await shareWithBob(shared.id);
        await shareWithBob(target.id);
        const allowed = await file(shared.id, 'allowed.txt');
        const hidden = await file(await folder('move-private').then((f) => f.id), 'hidden.txt');

        const res = await driveMove(ctx.bob.user.sessionToken, alice.id, MOUNT, [hidden.id, allowed.id], target.id);

        expect(await assertJson<BulkResult>(res)).toEqual({
            failed: [{ id: hidden.id, message: 'No permission to move this item' }],
        });
        expect((await path(allowed.id)).parentId).toBe(target.id);
        expect((await path(hidden.id)).parentId).not.toBe(target.id);
    });

    test('into a target folder in the trash, every path fails and none moves', async () => {
        const target = await folder('move-gone-target');
        const a = await file(rootId, `gone-target-${crypto.randomUUID()}.txt`);
        const b = await file(rootId, `gone-target-${crypto.randomUUID()}.txt`);
        expect((await driveTrash(alice.sessionToken, alice.id, MOUNT, [target.id])).status).toBe(200);

        const res = await driveMove(alice.sessionToken, alice.id, MOUNT, [a.id, b.id], target.id);

        expect(await assertJson<BulkResult>(res)).toEqual({
            failed: [
                { id: a.id, message: 'Parent folder not found' },
                { id: b.id, message: 'Parent folder not found' },
            ],
        });
        expect((await path(a.id)).parentId).toBe(rootId);
    });

    test('on a mount that does not exist, the whole request is a 404', async () => {
        const to = { targetOwnerId: alice.id, targetMountId: MOUNT, targetParentId: rootId };
        expect((await driveMove(alice.sessionToken, alice.id, 'no-such-mount', ['a', 'b'], rootId)).status).toBe(404);
        expect((await driveCopy(alice.sessionToken, alice.id, 'no-such-mount', ['a'], to)).status).toBe(404);
        expect((await driveRestore(alice.sessionToken, alice.id, 'no-such-mount', ['a'])).status).toBe(404);
    });

    test('naming no path, more than the cap, or an id longer than a file name is refused', async () => {
        const tooMany = Array.from({ length: MAX_BULK_PATH_IDS + 1 }, (_, i) => `id-${i}`);
        const move = (ids: string[]) => driveMove(alice.sessionToken, alice.id, MOUNT, ids, rootId);
        expect((await move([])).status).toBe(422);
        expect((await move(tooMany)).status).toBe(422);
        expect((await move(['x'.repeat(256)])).status).toBe(422);
        expect((await driveTrash(alice.sessionToken, alice.id, MOUNT, tooMany)).status).toBe(422);
    });
});

describe('A bulk copy', () => {
    test('answers the copies in the order of the ids, each under a free name', async () => {
        const source = await folder('copy-source');
        const target = await folder('copy-target');
        const a = await file(source.id, 'a.txt');
        const b = await file(source.id, 'b.txt');
        await file(target.id, 'b.txt');
        const to = { targetOwnerId: alice.id, targetMountId: MOUNT, targetParentId: target.id };

        const res = await driveCopy(alice.sessionToken, alice.id, MOUNT, [b.id, a.id], to);

        const { failed, copies } = await assertJson<DriveCopyResult>(res);
        expect(failed).toEqual([]);
        expect(copies.map((copy) => [copy.name, copy.parentId])).toEqual([
            ['b (2).txt', target.id],
            ['a.txt', target.id],
        ]);
    });

    test('an id named twice is copied once', async () => {
        const target = await folder('copy-twice');
        const a = await file(rootId, `twice-${crypto.randomUUID()}.txt`);
        const to = { targetOwnerId: alice.id, targetMountId: MOUNT, targetParentId: target.id };

        const res = await driveCopy(alice.sessionToken, alice.id, MOUNT, [a.id, a.id], to);

        expect((await assertJson<DriveCopyResult>(res)).copies.map((copy) => copy.name)).toEqual([a.name]);
    });

    test('a source the caller may not read fails alone, and the rest is copied', async () => {
        const shared = await folder('copy-shared');
        await shareWithBob(shared.id);
        const readable = await file(shared.id, 'readable.txt');
        const hidden = await file((await folder('copy-private')).id, 'hidden.txt');
        const to = { targetOwnerId: alice.id, targetMountId: MOUNT, targetParentId: shared.id };

        const res = await driveCopy(ctx.bob.user.sessionToken, alice.id, MOUNT, [hidden.id, readable.id], to);

        const { failed, copies } = await assertJson<DriveCopyResult>(res);
        expect(failed).toEqual([{ id: hidden.id, message: 'No read permission on source' }]);
        expect(copies.map((copy) => copy.name)).toEqual(['readable (2).txt']);
    });

    test('a source gone meanwhile fails, so every id is a copy or a failure', async () => {
        const source = await folder('copy-gone');
        const a = await file(source.id, 'a.txt');
        const trashed = await file(source.id, 'trashed.txt');
        await driveTrash(alice.sessionToken, alice.id, MOUNT, [trashed.id]);
        const to = { targetOwnerId: alice.id, targetMountId: MOUNT, targetParentId: source.id };

        const res = await driveCopy(alice.sessionToken, alice.id, MOUNT, [trashed.id, 'never-made', a.id], to);

        const { failed, copies } = await assertJson<DriveCopyResult>(res);
        expect(failed).toEqual([
            { id: trashed.id, message: 'File is in trash' },
            { id: 'never-made', message: 'Path not found' },
        ]);
        expect(copies.map((copy) => copy.name)).toEqual(['a (2).txt']);
    });

    test('into a folder the caller can read but not write, every id fails and nothing is copied', async () => {
        const bob = ctx.bob.user;
        const target = await folder('copy-read-only');
        await drivePut(alice.sessionToken, alice.id, MOUNT, `path/${target.id}/acl`, {
            add: [{ id: bob.email, read: true, write: false }],
        });
        const bobRoot = (await driveGet<DrivePath>(bob.sessionToken, bob.id, MOUNT, 'root')).id;
        const a = await driveUpload(bob.sessionToken, bob.id, MOUNT, bobRoot, new File(['a'], 'ro.txt'));
        const before = await driveGetList(bob.sessionToken, bob.id, MOUNT, `folder/${bobRoot}`);
        const to = { targetOwnerId: alice.id, targetMountId: MOUNT, targetParentId: target.id };

        const res = await driveCopy(bob.sessionToken, bob.id, MOUNT, [a.id, a.id], to);

        expect(await assertJson<DriveCopyResult>(res)).toEqual({
            failed: [{ id: a.id, message: 'No write permission on target folder' }],
            copies: [],
        });
        expect(await driveGetList(bob.sessionToken, bob.id, MOUNT, `folder/${bobRoot}`)).toEqual(before);
        expect(await driveGetList(alice.sessionToken, alice.id, MOUNT, `folder/${target.id}`)).toEqual([]);
    });
});

describe('A bulk trash', () => {
    test('leaves a path shared directly with the caller and trashes one they reach through a folder', async () => {
        const shared = await folder('trash-shared');
        await shareWithBob(shared.id);
        const inside = await file(shared.id, 'inside.txt', ctx.bob.user);
        const direct = await file(rootId, `direct-${crypto.randomUUID()}.txt`);
        await shareWithBob(direct.id);

        const res = await driveTrash(ctx.bob.user.sessionToken, alice.id, MOUNT, [direct.id, inside.id]);

        expect(await assertJson<BulkResult>(res)).toEqual({ failed: [] });
        expect((await path(inside.id)).trashedAt).not.toBeNull();
        const left = await path(direct.id);
        expect(left.trashedAt).toBeNull();
        expect(left.acl ?? []).toEqual([]);
    });

    test.each([
        ['folder', 'child'],
        ['child', 'folder'],
    ])('trashes a folder and its child named %s first as one, so the folder restores whole', async (first) => {
        const parent = await folder('trash-parent');
        const child = await file(parent.id, 'child.txt');
        const ids = first === 'folder' ? [parent.id, child.id] : [child.id, parent.id];

        const res = await driveTrash(alice.sessionToken, alice.id, MOUNT, ids);

        expect(await assertJson<BulkResult>(res)).toEqual({ failed: [] });
        expect((await path(child.id)).trashedAt).not.toBeNull();
        expect(await bulkFailures(await driveRestore(alice.sessionToken, alice.id, MOUNT, [parent.id]))).toEqual([]);
        expect((await path(child.id)).trashedAt).toBeNull();
        expect((await path(child.id)).parentId).toBe(parent.id);
    });

    test('a path the caller may not trash fails alone', async () => {
        const shared = await folder('trash-mixed');
        await drivePut(alice.sessionToken, alice.id, MOUNT, `path/${shared.id}/acl`, {
            add: [{ id: ctx.bob.user.email, read: true, write: true }],
        });
        const allowed = await file(shared.id, 'allowed.txt');
        const hidden = await file((await folder('trash-private')).id, 'hidden.txt');

        const res = await driveTrash(ctx.bob.user.sessionToken, alice.id, MOUNT, [hidden.id, allowed.id]);

        expect(await assertJson<BulkResult>(res)).toEqual({
            failed: [{ id: hidden.id, message: 'No write permission' }],
        });
        expect((await path(allowed.id)).trashedAt).not.toBeNull();
        expect((await path(hidden.id)).trashedAt).toBeNull();
    });

    test('keeps the event loop turning through two thousand files', async () => {
        const user = await createTestUser(`bulk-trash-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123', 'Bulk');
        const home = await getHome(user.id);
        const [mount] = home.drive.getMounts();
        const root = (await driveGet<DrivePath>(user.sessionToken, user.id, mount.id, 'root')).id;
        const ids: string[] = [];
        for (let i = 0; i < 2000; i++) {
            const bytes = Buffer.from(`${i}`);
            ids.push(
                (await home.drive.createFileFromData(mount.id, root, `${i}.txt`, 'text/plain', bytes, home.user)).id,
            );
        }

        const turns = countLoopTurns();
        const res = await driveTrash(user.sessionToken, user.id, mount.id, ids);
        turns.stop();

        expect(await assertJson<BulkResult>(res)).toEqual({ failed: [] });
        const left = await driveGetList(user.sessionToken, user.id, mount.id, `folder/${root}`);
        expect(left.filter((item) => item.type === 'file')).toEqual([]);
        expect(turns.read()).toBeGreaterThanOrEqual(ids.length);
    }, 120_000);
});

describe('A bulk restore and delete forever', () => {
    test('restore brings back every path it names and skips one not in the trash', async () => {
        const a = await file(rootId, `restore-a-${crypto.randomUUID()}.txt`);
        const b = await file(rootId, `restore-b-${crypto.randomUUID()}.txt`);
        const live = await file(rootId, `restore-live-${crypto.randomUUID()}.txt`);
        await driveTrash(alice.sessionToken, alice.id, MOUNT, [a.id, b.id]);

        const res = await driveRestore(alice.sessionToken, alice.id, MOUNT, [a.id, live.id, b.id]);

        expect(await assertJson<BulkResult>(res)).toEqual({ failed: [] });
        expect((await path(a.id)).trashedAt).toBeNull();
        expect((await path(b.id)).trashedAt).toBeNull();
    });

    test('restores a folder before a child trashed on its own before it, whichever comes first', async () => {
        const pairs = await Promise.all(
            [0, 1].map(async () => {
                const parent = await folder('restore-parent');
                return { parent, child: await file(parent.id, 'child.txt') };
            }),
        );
        await driveTrash(
            alice.sessionToken,
            alice.id,
            MOUNT,
            pairs.map((pair) => pair.child.id),
        );
        // trashedAt counts whole seconds, and the folder has to be the newer one.
        await Bun.sleep(1100);
        await driveTrash(
            alice.sessionToken,
            alice.id,
            MOUNT,
            pairs.map((pair) => pair.parent.id),
        );
        const [childFirst, folderFirst] = pairs;

        const res = await driveRestore(alice.sessionToken, alice.id, MOUNT, [
            childFirst.child.id,
            childFirst.parent.id,
            folderFirst.parent.id,
            folderFirst.child.id,
        ]);

        expect(await assertJson<BulkResult>(res)).toEqual({ failed: [] });
        for (const { parent, child } of pairs) {
            expect((await path(parent.id)).parentId).toBe(rootId);
            expect((await path(child.id)).parentId).toBe(parent.id);
        }
    });

    test('delete forever removes every path it names, a folder with its child, and skips one not in the trash', async () => {
        const parent = await folder('forever-parent');
        const child = await file(parent.id, 'child.txt');
        const a = await file(rootId, `forever-a-${crypto.randomUUID()}.txt`);
        const live = await file(rootId, `forever-live-${crypto.randomUUID()}.txt`);
        await driveTrash(alice.sessionToken, alice.id, MOUNT, [parent.id, a.id]);

        const res = await driveDeleteForever(alice.sessionToken, alice.id, MOUNT, [parent.id, child.id, live.id, a.id]);

        expect(await assertJson<BulkResult>(res)).toEqual({ failed: [] });
        const trash = await driveGetList(alice.sessionToken, alice.id, MOUNT, 'trash');
        expect(trash.filter((item) => [parent.id, child.id, a.id].includes(item.id))).toEqual([]);
        expect((await path(live.id)).trashedAt).toBeNull();
    });

    test('someone who is not an owner of the drive is refused the whole list', async () => {
        const shared = await folder('forever-shared');
        await shareWithBob(shared.id);
        const a = await file(shared.id, 'a.txt');
        await driveTrash(alice.sessionToken, alice.id, MOUNT, [a.id]);

        const bob = ctx.bob.user.sessionToken;
        expect((await driveRestore(bob, alice.id, MOUNT, [a.id])).status).toBe(403);
        expect((await driveDeleteForever(bob, alice.id, MOUNT, [a.id])).status).toBe(403);
        expect((await path(a.id)).trashedAt).not.toBeNull();
    });

    test('a member of a team restores and deletes forever in its drive', async () => {
        const bob = ctx.bob.user;
        const { orgId } = getPublicConfig();
        await authedRequest(alice.sessionToken, '/auth/organization/set-active', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ organizationId: orgId }),
        });
        const teamId = await createTeam(ctx, orgId, `Bulk ${crypto.randomUUID()}`);
        await addMember(ctx, teamId, bob.id);
        await addTeamMount(ctx, teamId, 'Bulk');
        const team = teamOwnerId(teamId);
        const mount = await firstMountId(bob.sessionToken, team);
        const root = (await driveGet<DrivePath>(bob.sessionToken, team, mount, 'root')).id;
        const upload = (name: string) => driveUpload(bob.sessionToken, team, mount, root, new File([name], name));
        const kept = await upload('kept.txt');
        const erased = await upload('erased.txt');
        await driveTrash(bob.sessionToken, team, mount, [kept.id, erased.id]);

        expect(await bulkFailures(await driveRestore(bob.sessionToken, team, mount, [kept.id]))).toEqual([]);
        expect(await bulkFailures(await driveDeleteForever(bob.sessionToken, team, mount, [erased.id]))).toEqual([]);

        expect((await driveGet<DrivePath>(bob.sessionToken, team, mount, `path/${kept.id}`)).trashedAt).toBeNull();
        expect(await driveGetList(bob.sessionToken, team, mount, 'trash')).toEqual([]);
    });
});
