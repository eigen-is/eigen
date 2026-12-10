// A move, copy, trash, restore or delete forever acts on every path it names in one request. An id already gone is
// skipped, except by a copy, one the caller may not change fails alone with its reason, and the rest still goes
// through. A select-all used to send a request per path, and the rate limit refused the rest.
import { Database } from 'bun:sqlite';
import { afterEach, beforeAll, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { MAX_BULK_IDS } from '@workspace/lib/constants/bulk';
import type { BulkResult } from '@workspace/lib/types/bulk';
import type { DriveCopyResult, DrivePath } from '@workspace/lib/types/drive';
import { teamOwnerId } from '@workspace/lib/types/owner';
import { sql } from 'drizzle-orm';
import { getPublicConfig } from '../../lib/config/server-config';
import { getHome } from '../../lib/home';
import { Mount } from '../../lib/mount';
import { paths } from '../../lib/mount/schema';
import type { TestContext, TestUser } from '../setup';
import {
    addMember,
    addTeamMount,
    assertJson,
    authedRequest,
    bulkFailures,
    capUserDrive,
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

    // Otherwise an editor of one folder could move what it holds to where they may only read.
    test('into a folder the caller may read but not write, every path fails and none moves', async () => {
        const shared = await folder('move-writable');
        const readOnly = await folder('move-read-only');
        await shareWithBob(shared.id);
        await drivePut(alice.sessionToken, alice.id, MOUNT, `path/${readOnly.id}/acl`, {
            add: [{ id: ctx.bob.user.email, read: true, write: false }],
        });
        const item = await file(shared.id, 'stays.txt');

        const res = await driveMove(ctx.bob.user.sessionToken, alice.id, MOUNT, [item.id], readOnly.id);

        expect(await assertJson<BulkResult>(res)).toEqual({
            failed: [{ id: item.id, message: 'No write permission on target folder' }],
        });
        expect((await path(item.id)).parentId).toBe(shared.id);
    });

    // A move takes the item out of its folder, so write on the item alone does not let it leave.
    test('out of a folder the caller may only read, the path fails and stays', async () => {
        const readOnly = await folder('move-from-read-only');
        const target = await folder('move-from-target');
        await drivePut(alice.sessionToken, alice.id, MOUNT, `path/${readOnly.id}/acl`, {
            add: [{ id: ctx.bob.user.email, read: true, write: false }],
        });
        await shareWithBob(target.id);
        const item = await file(readOnly.id, 'held.txt');
        await shareWithBob(item.id);

        const res = await driveMove(ctx.bob.user.sessionToken, alice.id, MOUNT, [item.id], target.id);

        expect(await assertJson<BulkResult>(res)).toEqual({
            failed: [{ id: item.id, message: 'No write permission on source folder' }],
        });
        expect((await path(item.id)).parentId).toBe(readOnly.id);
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
        const long = 'x'.repeat(256);
        expect((await driveMove(alice.sessionToken, alice.id, MOUNT, ['a'], long)).status).toBe(422);
        for (const to of [
            { targetOwnerId: long, targetMountId: MOUNT, targetParentId: rootId },
            { targetOwnerId: alice.id, targetMountId: long, targetParentId: rootId },
            { targetOwnerId: alice.id, targetMountId: MOUNT, targetParentId: long },
        ]) {
            expect((await driveCopy(alice.sessionToken, alice.id, MOUNT, ['a'], to)).status).toBe(422);
        }
        const tooMany = Array.from({ length: MAX_BULK_IDS + 1 }, (_, i) => `id-${i}`);
        const move = (ids: string[]) => driveMove(alice.sessionToken, alice.id, MOUNT, ids, rootId);
        expect((await move([])).status).toBe(422);
        expect((await move(tooMany)).status).toBe(422);
        expect((await move(['x'.repeat(256)])).status).toBe(422);
        expect((await driveTrash(alice.sessionToken, alice.id, MOUNT, tooMany)).status).toBe(422);
    });
});

// The root has no folder to leave, so a move or a rename of it is refused on every storage, as a trash of it is.
describe.each(['local-fullnames', 'local-id'] as const)('The mount root on %s', (storage) => {
    let user: TestUser;
    let mountId: string;
    let root: DrivePath;

    beforeAll(async () => {
        user = await createTestUserOnStorage(storage, 'Root Mover');
        mountId = await firstMountId(user.sessionToken, user.id);
        root = await driveGet<DrivePath>(user.sessionToken, user.id, mountId, 'root');
    });

    test('fails a bulk move alone and stays where it is', async () => {
        const target = await drivePost<DrivePath>(user.sessionToken, user.id, mountId, `folder/${root.id}`, {
            folderName: 'target',
        });
        const res = await driveMove(user.sessionToken, user.id, mountId, [root.id], target.id);
        expect(await bulkFailures(res)).toEqual(['Cannot move or rename root folder']);
        expect(await driveGet<DrivePath>(user.sessionToken, user.id, mountId, 'root')).toEqual(root);
    });

    test('refuses a rename', async () => {
        const res = await authedRequest(user.sessionToken, `/drive/${user.id}/${mountId}/path/${root.id}/rename`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ newName: 'renamed' }),
        });
        expect(res.status).toBe(400);
        expect(await driveGet<DrivePath>(user.sessionToken, user.id, mountId, 'root')).toEqual(root);
    });
});

// A name is checked through the unique index on names, so a create or a move into a big folder reads one row, not
// the folder. A non-ASCII name is no exception, on `local` too.
describe('A name check in a big folder on a path-based mount', () => {
    let home: Awaited<ReturnType<typeof getHome>>;
    let mount: Mount;
    let big: DrivePath;

    beforeAll(async () => {
        const user = await createTestUserOnStorage('local-fullnames', 'Big Folder');
        home = await getHome(user.id);
        [mount] = home.drive.getMounts();
        const root = await home.drive.getRootFolder(mount.id);
        if (!root) throw new Error('no root');
        big = await home.drive.createFolder(mount.id, root.id, 'big', home.user);
        const now = new Date();
        const rows = Array.from({ length: 3000 }, (_, i) => ({
            id: crypto.randomUUID(),
            file: `Équipe ${i}.txt`,
            name: `Équipe ${i}.txt`,
            type: 'file' as const,
            parentId: big.id,
            ownerId: big.ownerId,
            mimeType: 'text/plain',
            createdAt: now,
            updatedAt: now,
        }));
        for (let i = 0; i < rows.length; i += 500)
            mount.db
                .insert(paths)
                .values(rows.slice(i, i + 500))
                .run();
    });

    // Every statement SQLite prepares while fn runs. A mount's database wraps its client, so the spy sits on the class.
    async function statementsOf(fn: () => unknown): Promise<string[]> {
        const spy = spyOn(Database.prototype, 'prepare');
        try {
            await fn();
            return spy.mock.calls.map(([query]) => query);
        } finally {
            spy.mockRestore();
        }
    }

    const siblingList = /from "paths" where \("paths"\."parentId" = \? and "paths"\."trashedAt" is null\)$/;

    test('looking up a non-ASCII name runs one statement on the unique index', async () => {
        const seen = await statementsOf(() => mount.hasLiveChild(big.id, 'équipe x.txt'));

        expect(seen).toHaveLength(1);
        const plan = mount.db.all<{ detail: string }>(sql.raw(`EXPLAIN QUERY PLAN ${seen[0]}`));
        expect(plan.map((row) => row.detail).join()).toContain('idx_paths_unique_active_name');
    });

    test('a bulk move of non-ASCII names into it reads no sibling list', async () => {
        const root = await home.drive.getRootFolder(mount.id);
        if (!root) throw new Error('no root');
        const source = await home.drive.createFolder(mount.id, root.id, 'source', home.user);
        const moved = await Promise.all(
            ['Ölfarbe.txt', 'Ärger.txt', 'Été.txt'].map((name) =>
                home.drive.createFileFromData(mount.id, source.id, name, 'text/plain', Buffer.from(name), home.user),
            ),
        );

        let failed: BulkResult['failed'] = [];
        const seen = await statementsOf(async () => {
            ({ failed } = await home.drive.movePaths(
                mount.id,
                moved.map((m) => m.id),
                big.id,
                home.user,
            ));
        });

        expect(failed).toEqual([]);
        expect(seen.filter((query) => siblingList.test(query))).toEqual([]);
        expect(readdirSync(join(mount.dataDir, 'big')).sort()).toEqual(['Ärger.txt', 'Été.txt', 'Ölfarbe.txt'].sort());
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

    test('reads each source row twice, for its checks and right before its bytes', async () => {
        const source = await folder('copy-reads');
        const target = await folder('copy-reads-target');
        const files = [await file(source.id, 'a.txt'), await file(source.id, 'b.txt'), await file(source.id, 'c.txt')];
        const to = { targetOwnerId: alice.id, targetMountId: MOUNT, targetParentId: target.id };
        const reads = spyOn(Mount.prototype, 'getActivePath');
        try {
            const res = await driveCopy(
                alice.sessionToken,
                alice.id,
                MOUNT,
                files.map((f) => f.id),
                to,
            );

            expect((await assertJson<DriveCopyResult>(res)).failed).toEqual([]);
            const readIds = reads.mock.calls.map(([id]) => id);
            expect(files.map((f) => readIds.filter((id) => id === f.id).length)).toEqual([2, 2, 2]);
        } finally {
            reads.mockRestore();
        }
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

// A bulk copy reads what is left of the target drive once, then takes each copy that lands off it, in the order of
// the ids. A drive capped at 2 MB with three 400 KB files has room for two more of them.
describe('A bulk copy near a full drive', () => {
    const KB = 1024;

    async function nearlyFull(names: readonly string[]) {
        const user = await createTestUser(`bulk-room-${crypto.randomUUID()}@test.eigen.is`, 'pw-12345678', 'Room');
        const root = (await driveGet<DrivePath>(user.sessionToken, user.id, MOUNT, 'root')).id;
        const files: DrivePath[] = [];
        for (const name of names) {
            const bytes = new File([new Uint8Array(400 * KB)], name);
            files.push(await driveUpload(user.sessionToken, user.id, MOUNT, root, bytes));
        }
        const restore = await capUserDrive(user.id, MOUNT, 2);
        const to = { targetOwnerId: user.id, targetMountId: MOUNT, targetParentId: root };
        const copy = (ids: string[]) => driveCopy(user.sessionToken, user.id, MOUNT, ids, to);
        return { user, files, restore, copy };
    }

    test("reads the drive's file totals once, not once per item", async () => {
        const { files, restore, copy } = await nearlyFull(['a.bin', 'b.bin']);
        const totals = spyOn(Mount.prototype, 'getFileTotals');
        try {
            const { failed } = await assertJson<DriveCopyResult>(await copy(files.map((f) => f.id)));

            expect(failed).toEqual([]);
            expect(totals).toHaveBeenCalledTimes(1);
        } finally {
            totals.mockRestore();
            await restore();
        }
    });

    test('copies the items that fit and refuses the rest with the quota message', async () => {
        const { files, restore, copy } = await nearlyFull(['a.bin', 'b.bin', 'c.bin']);
        try {
            const [a, b, c] = files;
            const { failed, copies } = await assertJson<DriveCopyResult>(await copy([a.id, b.id, c.id]));

            expect(copies.map((copied) => copied.name)).toEqual(['a (2).bin', 'b (2).bin']);
            expect(failed).toEqual([{ id: c.id, message: 'Not enough storage left' }]);
        } finally {
            await restore();
        }
    });

    test('an item whose write fails leaves its room to the items after it', async () => {
        const { user, files, restore, copy } = await nearlyFull(['gone.bin', 'a.bin', 'b.bin']);
        try {
            const [gone, a, b] = files;
            const { mount } = await (await getHome(user.id)).drive.resolveFile(MOUNT, gone.id);
            expect(await mount.storage.delete(await mount.getStorageKey(gone.id))).toBe(true);

            const { failed, copies } = await assertJson<DriveCopyResult>(await copy([gone.id, a.id, b.id]));

            expect(failed).toEqual([{ id: gone.id, message: 'Stored data not found' }]);
            expect(copies.map((copied) => copied.name)).toEqual(['a (2).bin', 'b (2).bin']);
        } finally {
            await restore();
        }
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

    test('keeps the event loop turning between the files it trashes', async () => {
        const user = await createTestUser(`bulk-trash-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123', 'Bulk');
        const home = await getHome(user.id);
        const [mount] = home.drive.getMounts();
        const root = (await driveGet<DrivePath>(user.sessionToken, user.id, mount.id, 'root')).id;
        const ids: string[] = [];
        for (let i = 0; i < 200; i++) {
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
    });
});

describe('A bulk restore and delete forever', () => {
    afterEach(() => setSystemTime());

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
        setSystemTime(new Date(Date.now() + 2_000));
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
