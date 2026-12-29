import { afterAll, describe, expect, spyOn, test } from 'bun:test';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Mount } from '../../lib/mount/mount';
import { pendingMoves } from '../../lib/mount/schema';
import { errnoOf } from '../../lib/storage';
import { createGetLocalDatabase } from '../fault-storage-helpers';
import { createTestMountConfig, seedFile, withFailingWrite } from '../mount-test-helpers';
import { rejectionOf } from '../rejection-test-helpers';
import { TEST_DATA_DIR } from '../test-env';
import { testUnlessRoot, whileUnreadable } from '../unreadable-test-helpers';
import { present } from '../wait-test-helpers';

const DIR = join(TEST_DATA_DIR, 'mount-pending-moves');
const CONFIG = createTestMountConfig('moves', 'local');
mkdirSync(DIR, { recursive: true });

afterAll(() => rmSync(DIR, { recursive: true, force: true }));

const newBaseDir = () => join(DIR, crypto.randomUUID());

async function openMount(baseDir: string): Promise<Mount> {
    const mount = await Mount.open('moves-owner', baseDir, CONFIG, createGetLocalDatabase(baseDir));
    await mount.init();
    return mount;
}

// Runs `act` and answers the base dir a kill right before or right after its disk rename leaves: a copy, taken at that
// moment.
async function killedAt(
    mount: Mount,
    baseDir: string,
    moment: 'before' | 'after',
    act: () => Promise<unknown>,
): Promise<string> {
    const left = newBaseDir();
    const rename = present(mount.storage.rename, 'the storage rename').bind(mount.storage);
    const spy = spyOn(mount.storage, 'rename').mockImplementation(async (from, to) => {
        if (moment === 'before') cpSync(baseDir, left, { recursive: true });
        await rename(from, to);
        if (moment === 'after') cpSync(baseDir, left, { recursive: true });
    });
    try {
        await act();
    } finally {
        spy.mockRestore();
    }
    return left;
}

type Items = { file: string; folder: string; inside: string; trashed: string; target: string };

async function seedDrive(mount: Mount): Promise<Items> {
    const root = (await mount.getRootFolder()).id;
    const text = (parent: string, name: string) =>
        seedFile(mount, parent, name, 'text/plain', name.length, Buffer.from(name));
    const folder = await mount.createFolder(root, 'Folder');
    const trashed = await text(folder, 'trashed.txt');
    await mount.trashPath(trashed);
    return {
        file: await text(folder, 'file.txt'),
        folder,
        inside: await text(folder, 'inside.txt'),
        trashed,
        target: await mount.createFolder(root, 'Target'),
    };
}

const readText = async (mount: Mount, id: string) => (await mount.readFile(id))?.text();

type Action = {
    name: string;
    reads: keyof Items;
    bytes: string;
    act: (mount: Mount, items: Items) => Promise<unknown>;
};

const ACTIONS: Action[] = [
    { name: 'trash', reads: 'file', bytes: 'file.txt', act: (m, i) => m.trashPath(i.file) },
    { name: 'restore', reads: 'trashed', bytes: 'trashed.txt', act: (m, i) => m.restorePath(i.trashed) },
    { name: 'rename', reads: 'file', bytes: 'file.txt', act: (m, i) => m.updatePath(i.file, { name: 'new.txt' }) },
    { name: 'move', reads: 'file', bytes: 'file.txt', act: (m, i) => m.updatePath(i.file, { parentId: i.target }) },
    {
        name: 'rename of a folder',
        reads: 'inside',
        bytes: 'inside.txt',
        act: (m, i) => m.updatePath(i.folder, { name: 'Renamed' }),
    },
];

describe('a kill in the middle of a move on a local drive', () => {
    const cases = ACTIONS.flatMap((action) => [
        { ...action, moment: 'before' as const },
        { ...action, moment: 'after' as const },
    ]);

    test.each(cases)('$name, killed $moment the disk rename, is undone at the next open', async (c) => {
        const baseDir = newBaseDir();
        const mount = await openMount(baseDir);
        const items = await seedDrive(mount);
        const place = await mount.getPath(items[c.reads]);

        const reopened = await openMount(await killedAt(mount, baseDir, c.moment, () => c.act(mount, items)));

        expect(await reopened.getPath(items[c.reads])).toEqual(place);
        expect(await readText(reopened, items[c.reads])).toBe(c.bytes);
        expect(reopened.db.select().from(pendingMoves).all()).toEqual([]);

        await c.act(reopened, items);
        expect(await readText(reopened, items[c.reads])).toBe(c.bytes);
        expect(reopened.db.select().from(pendingMoves).all()).toEqual([]);
    });
});

describe('a move that cannot be undone', () => {
    // A write of metadata.db fails and then the move back does, so the bytes stay at the new name and the row keeps the
    // old one.
    async function strand(mount: Mount, fileId: string, failing = 'UPDATE OF name ON paths'): Promise<void> {
        const rename = present(mount.storage.rename, 'the storage rename').bind(mount.storage);
        const spy = spyOn(mount.storage, 'rename').mockRejectedValue(new Error('EIO')).mockImplementationOnce(rename);
        try {
            await withFailingWrite(mount, failing, async () => {
                await rejectionOf(mount.updatePath(fileId, { name: 'new.txt' }));
            });
        } finally {
            spy.mockRestore();
        }
        expect(await mount.readFile(fileId)).toBeNull();
    }

    test('is finished by the same move again', async () => {
        const mount = await openMount(newBaseDir());
        const { file } = await seedDrive(mount);
        await strand(mount, file);

        expect((await mount.updatePath(file, { name: 'new.txt' })).name).toBe('new.txt');
        expect(await readText(mount, file)).toBe('file.txt');
    });

    // The second write that fails is the one that takes the move off the list.
    test.each(['UPDATE OF name ON paths', 'DELETE ON pending_moves'])(
        'is not undone once another file took the new name, after a failed %s',
        async (failing) => {
            const baseDir = newBaseDir();
            const mount = await openMount(baseDir);
            const { file, folder } = await seedDrive(mount);
            await strand(mount, file, failing);
            const other = await seedFile(mount, folder, 'new.txt', 'text/plain', 5, Buffer.from('other'));

            const reopened = await openMount(baseDir);

            expect(await readText(reopened, other)).toBe('other');
            expect(await reopened.readFile(file)).toBeNull();
        },
    );

    test('does not stop the drive from opening after a kill', async () => {
        const baseDir = newBaseDir();
        const mount = await openMount(baseDir);
        const { file, inside } = await seedDrive(mount);
        const left = await killedAt(mount, baseDir, 'after', () => mount.updatePath(file, { name: 'new.txt' }));
        const stuck = await Mount.open('moves-owner', left, CONFIG, createGetLocalDatabase(left));
        const spy = spyOn(stuck.storage, 'rename').mockRejectedValue(new Error('EIO'));
        try {
            await stuck.init();
            expect(spy).toHaveBeenCalledTimes(1);
        } finally {
            spy.mockRestore();
        }

        expect(await readText(stuck, inside)).toBe('inside.txt');
        expect(stuck.db.select().from(pendingMoves).all()).toEqual([]);
    });
});

testUnlessRoot('a move the disk refuses to undo says in the log where the bytes are', async () => {
    const baseDir = newBaseDir();
    const mount = await openMount(baseDir);
    const { file, target } = await seedDrive(mount);
    const left = await killedAt(mount, baseDir, 'after', () => mount.updatePath(file, { parentId: target }));
    const stuck = await Mount.open('moves-owner', left, CONFIG, createGetLocalDatabase(left));
    const log = spyOn(console, 'error').mockImplementation(() => {});
    try {
        await whileUnreadable(join(stuck.dataDir, 'Folder'), 'folder', () => stuck.init());
        expect(log.mock.calls.map(([line]) => line)).toContain(
            '[Mount] Could not move Target/file.txt back to Folder/file.txt:',
        );
    } finally {
        log.mockRestore();
    }
});

// Only its row would else move, and then it names the file somebody left at the new place.
testUnlessRoot('a file the disk refuses to look at does not take a leftover for its own bytes', async () => {
    const mount = await openMount(newBaseDir());
    const { file, folder, target } = await seedDrive(mount);
    const stored = join(mount.dataDir, await mount.getStorageKey(file));
    await Bun.write(join(mount.dataDir, 'Target', 'file.txt'), 'leftover');

    await whileUnreadable(stored, 'folder', async () => {
        expect(errnoOf(await rejectionOf(mount.updatePath(file, { parentId: target })))).toBe('EACCES');
    });

    expect((await mount.getPath(file))?.parentId).toBe(folder);
    expect(await readText(mount, file)).toBe('file.txt');
});

test('a listing that a full disk kept is gone with the next move', async () => {
    const baseDir = newBaseDir();
    const mount = await openMount(baseDir);
    const { file, folder, target } = await seedDrive(mount);
    await withFailingWrite(mount, 'DELETE ON pending_moves', async () => {
        await rejectionOf(mount.updatePath(file, { parentId: target, name: 'new.txt' }));
    });
    expect(mount.db.select().from(pendingMoves).all()).toEqual([{ pathId: file, toKey: 'Target/new.txt' }]);
    const other = await seedFile(mount, target, 'new.txt', 'text/plain', 5, Buffer.from('other'));

    const left = await killedAt(mount, baseDir, 'after', () => mount.updatePath(folder, { name: 'Renamed' }));
    const reopened = await openMount(left);

    expect(await readText(reopened, file)).toBe('file.txt');
    expect(await readText(reopened, other)).toBe('other');
});
