import { afterAll, describe, expect, spyOn, test } from 'bun:test';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { MountConfig } from '@workspace/lib/types/mount';
import { sql } from 'drizzle-orm';
import type { DatabaseConfig, SchemaType } from '../../lib/core';
import { ManagedDatabase } from '../../lib/core';
import { Mount } from '../../lib/mount/mount';
import * as sizes from '../../lib/mount/sizes';
import { createTestMountConfig, overwriteFile, seedFile, TEST_ACTOR } from '../mount-test-helpers';
import { rejectionOf } from '../rejection-test-helpers';
import { TEST_DATA_DIR } from '../test-env';

const DIR = join(TEST_DATA_DIR, `mount-total-size-${crypto.randomUUID()}`);
const OWNER_ID = 'total-size-owner';
mkdirSync(DIR, { recursive: true });

afterAll(() => rmSync(DIR, { recursive: true, force: true }));

type OpenMount = { mount: Mount; root: string; close: () => Promise<void> };

async function openMount(config: MountConfig): Promise<OpenMount> {
    const opened: ManagedDatabase<SchemaType>[] = [];
    const getLocalDatabase = async <S extends SchemaType>(dbConfig: DatabaseConfig<S>, relativePath: string) => {
        const db = new ManagedDatabase(dbConfig, join(DIR, relativePath));
        await db.open(0);
        opened.push(db);
        return db;
    };
    const mount = await Mount.open(OWNER_ID, DIR, config, getLocalDatabase);
    await mount.init();
    return {
        mount,
        root: (await mount.getRootFolder()).id,
        close: async () => {
            await mount.backgroundDone();
            await mount.closeAllDatabases();
            for (const db of opened) await db.close();
        },
    };
}

// The quota's meaning of a drive's size: every file row, trashed ones included, read straight from the table.
function summed(mount: Mount): number {
    const [{ total }] = mount.db.all<{ total: number }>(
        sql`SELECT COALESCE(SUM(size), 0) AS total FROM paths WHERE type = 'file'`,
    );
    return total;
}

function bytes(length: number): Buffer {
    return Buffer.alloc(length, 120);
}

// A small fixed-seed generator, so a failing sequence replays the same way.
function random(seed: number): () => number {
    let state = seed;
    return () => {
        state = (state * 1664525 + 1013904223) % 2 ** 32;
        return state / 2 ** 32;
    };
}

const backends: MountConfig['storageType'][] = ['local', 'local-key'];

describe("a mount's total size", () => {
    for (const storageType of backends) {
        test(`on ${storageType}, every kind of write keeps it equal to the summed file rows`, async () => {
            const { mount, root, close } = await openMount(createTestMountConfig(`kinds-${storageType}`, storageType));
            try {
                const check = () => expect(mount.totalSize).toBe(summed(mount));
                check();
                const folder = await mount.createFolder(root, 'Folder');
                check();
                const file = await seedFile(mount, folder, 'a.txt', 'text/plain', 10, bytes(10));
                expect(mount.totalSize).toBe(10);
                check();
                await overwriteFile(mount, file, bytes(25));
                expect(mount.totalSize).toBe(25);
                await overwriteFile(mount, file, bytes(3));
                check();
                // A document's sync stores its bytes first and then sets the row's size.
                const synced = await seedFile(mount, folder, 'data.db', 'application/x-sqlite3', 5, bytes(40));
                sizes.setFileSize(mount, synced, { size: 40 });
                expect(mount.totalSize).toBe(43);
                check();
                await mount.trashPath(file);
                check();
                await mount.restorePath(file);
                check();
                await mount.updatePath(file, { parentId: root });
                check();
                const { path: copied } = await mount.copyPath(
                    mount,
                    await mount.listCopy(await mount.getActivePath(folder)),
                    root,
                    'Folder copy',
                    (id) => mount.deletePath(id),
                    TEST_ACTOR,
                );
                expect(mount.totalSize).toBe(83);
                check();
                await mount.deletePath(file);
                check();
                await mount.deletePath(copied.id);
                expect(mount.totalSize).toBe(40);
                check();
                await mount.trashPath(folder);
                await mount.permanentlyDeleteFromTrash(folder);
                expect(mount.totalSize).toBe(0);
                check();
            } finally {
                await close();
            }
        });

        test(`on ${storageType}, 200 random writes keep it equal to the summed file rows at every step`, async () => {
            const { mount, root, close } = await openMount(createTestMountConfig(`random-${storageType}`, storageType));
            const next = random(storageType === 'local' ? 7 : 11);
            const pick = <T>(items: readonly T[]): T | undefined => items[Math.floor(next() * items.length)];
            const rows = () =>
                mount.db.all<{ id: string; type: string; trashed: number }>(
                    sql`SELECT id, type, trashedAt IS NOT NULL AS trashed FROM paths WHERE parentId IS NOT NULL`,
                );
            const live = (type: 'file' | 'folder') => rows().filter((r) => r.type === type && !r.trashed);
            const folders = () => [root, ...live('folder').map((r) => r.id)];
            let names = 0;
            const name = () => `n${names++}`;
            const ops: Record<string, () => Promise<unknown>> = {
                upload: async () => {
                    const size = Math.floor(next() * 500);
                    await seedFile(mount, pick(folders()) ?? root, name(), 'text/plain', size, bytes(size));
                },
                folder: () => mount.createFolder(pick(folders()) ?? root, name()),
                overwrite: async () => {
                    const file = pick(live('file'));
                    if (file) await overwriteFile(mount, file.id, bytes(Math.floor(next() * 500)));
                },
                deleteFile: async () => {
                    const file = pick(live('file'));
                    if (file) await mount.deletePath(file.id);
                },
                deleteFolder: async () => {
                    const folder = pick(live('folder'));
                    if (folder) await mount.deletePath(folder.id);
                },
                trash: async () => {
                    const item = pick(rows().filter((r) => !r.trashed));
                    if (item) await mount.trashPath(item.id);
                },
                restore: async () => {
                    const item = pick(await mount.listTrash());
                    if (item) await mount.restorePath(item.id);
                },
                move: async () => {
                    const item = pick(rows().filter((r) => !r.trashed));
                    if (item) await mount.updatePath(item.id, { parentId: pick(folders()) ?? root, name: name() });
                },
                copy: async () => {
                    const item = pick(rows().filter((r) => !r.trashed));
                    if (!item) return;
                    const tree = await mount.listCopy(await mount.getActivePath(item.id));
                    await mount.copyPath(mount, tree, root, name(), (id) => mount.deletePath(id), TEST_ACTOR);
                },
                emptyTrash: async () => {
                    for (const item of await mount.listTrash()) await mount.permanentlyDeleteFromTrash(item.id);
                },
            };
            const kinds = Object.keys(ops);
            try {
                for (let step = 0; step < 200; step++) {
                    const kind = kinds[Math.floor(next() * kinds.length)];
                    // A move into its own subtree, or a restore whose name is taken, is refused; the size must hold.
                    await ops[kind]().catch(() => {});
                    expect({ step, kind, size: mount.totalSize }).toEqual({ step, kind, size: summed(mount) });
                }
                expect(summed(mount)).toBeGreaterThan(0);
            } finally {
                await close();
            }
        });
    }

    test('a write whose transaction rolls back leaves it as it was', async () => {
        const { mount, root, close } = await openMount(createTestMountConfig('rollback', 'local-key'));
        const failAfterWrite = () =>
            spyOn(sizes, 'shiftSizesAround').mockImplementationOnce((_tx, _id, write) => {
                write();
                throw new Error('the walk up failed');
            });
        try {
            const kept = await seedFile(mount, root, 'kept.txt', 'text/plain', 7, bytes(7));
            const folder = await mount.createFolder(root, 'Folder');
            await seedFile(mount, folder, 'inside.txt', 'text/plain', 9, bytes(9));
            expect(mount.totalSize).toBe(16);

            const failing = failAfterWrite();
            expect(await rejectionOf(seedFile(mount, root, 'lost.txt', 'text/plain', 50, bytes(50)))).toBeInstanceOf(
                Error,
            );
            failing.mockRestore();
            expect(mount.totalSize).toBe(summed(mount));

            const failingDelete = failAfterWrite();
            expect(await rejectionOf(mount.deletePath(kept))).toBeInstanceOf(Error);
            failingDelete.mockRestore();
            expect(mount.totalSize).toBe(summed(mount));

            const failingSubtree = failAfterWrite();
            expect(await rejectionOf(mount.deletePath(folder))).toBeInstanceOf(Error);
            failingSubtree.mockRestore();
            expect(mount.totalSize).toBe(16);
            expect(summed(mount)).toBe(16);
        } finally {
            await close();
        }
    });

    // An update that clears the folder sizes leaves the next read to compute them, the trashed ones included.
    test('a mount whose folder sizes were cleared reads the summed file rows', async () => {
        const { mount, root, close } = await openMount(createTestMountConfig('cleared', 'local-key'));
        try {
            const folder = await mount.createFolder(root, 'Folder');
            await seedFile(mount, await mount.createFolder(folder, 'Inner'), 'a.txt', 'text/plain', 12, bytes(12));
            const trashed = await mount.createFolder(root, 'Trashed');
            await seedFile(mount, trashed, 'b.txt', 'text/plain', 30, bytes(30));
            await mount.trashPath(trashed);
            mount.db.run(sql`UPDATE paths SET size = NULL WHERE type != 'file'`);

            expect(mount.totalSize).toBe(42);
            expect(mount.totalSize).toBe(summed(mount));
        } finally {
            await close();
        }
    });

    test('a mount that opens again starts from the summed file rows', async () => {
        const config = createTestMountConfig('reopen', 'local-key');
        const first = await openMount(config);
        await seedFile(first.mount, first.root, 'a.txt', 'text/plain', 12, bytes(12));
        const trashed = await seedFile(first.mount, first.root, 'b.txt', 'text/plain', 30, bytes(30));
        await first.mount.trashPath(trashed);
        await first.close();

        const second = await openMount(config);
        try {
            expect(second.mount.totalSize).toBe(42);
            expect(second.mount.totalSize).toBe(summed(second.mount));
        } finally {
            await second.close();
        }
    });
});
