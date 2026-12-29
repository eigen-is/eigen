import { beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONTAINER_MEDIA_FOLDER } from '@workspace/lib/constants/container';
import type { ServerStorageType } from '@workspace/lib/types/settings';
import { SSEventType } from '@workspace/lib/types/sse';
import { eq, inArray } from 'drizzle-orm';
import { PATHS } from '../../lib/config/paths';
import { updateServerSettings } from '../../lib/config/server-settings';
import { storageUnavailable } from '../../lib/core';
import { evictHome, getHome } from '../../lib/home/get-home';
import type { Home } from '../../lib/home/home';
import type { Mount } from '../../lib/mount';
import { paths } from '../../lib/mount/schema';
import { LocalStorage } from '../../lib/storage/local-storage';
import { VERSIONS_FOLDER_NAME } from '../../lib/versioning/versions-folder';
import { FakeS3Server } from '../fake-s3-server';
import { rejectionOf } from '../rejection-test-helpers';
import { createTestUserOnStorage } from '../setup';
import { TEST_DATA_DIR } from '../test-env';

// Emptying the trash deletes item after item, and an item can be gone or restored by the time its
// turn comes. That item is skipped, and the rest still goes.
describe('emptyTrash', () => {
    let home: Home;
    let mount: Mount;
    let rootId: string;

    const useStorage = async (storageType: ServerStorageType): Promise<void> => {
        const user = await createTestUserOnStorage(storageType, 'Empty Trash');
        home = await getHome(user.id);
        [mount] = home.drive.getMounts();
        rootId = (await home.drive.getRootFolder(mount.id)).id;
    };

    beforeEach(() => useStorage('local-id'));

    const createFile = async (parentId: string, name: string) =>
        (await home.drive.createFileFromData(mount.id, parentId, name, 'text/plain', Buffer.from(name), home.user)).id;

    // A person's trash of a part of a document is refused, so the mount trashes it directly.
    const trashedPart = async (parentId: string): Promise<{ document: string; media: string; part: string }> => {
        const document = await mount.createFolder(parentId, 'Deck.eigendoc', 'doc');
        const media = await mount.createFolder(document, CONTAINER_MEDIA_FOLDER);
        const part = await createFile(media, 'part.png');
        await mount.trashPath(part);
        return { document, media, part };
    };

    test('a part the document delete took with it is skipped', async () => {
        const { document: folder, part: child } = await trashedPart(rootId);
        const other = await createFile(rootId, 'other.txt');
        await home.drive.deletePath(mount.id, other, home.user);
        await home.drive.deletePath(mount.id, folder, home.user);
        // The trash lists the newest first, so the folder comes before its child and the other file.
        const earlier = new Date(Date.now() - 60 * 1000);
        await mount.db
            .update(paths)
            .set({ trashedAt: earlier })
            .where(inArray(paths.id, [child, other]));

        // The part is gone by its turn, which is no failure, so nothing is logged.
        const errors = spyOn(console, 'error');
        try {
            await home.drive.emptyTrash(mount.id, home.user);
            expect(errors).not.toHaveBeenCalled();
        } finally {
            errors.mockRestore();
        }

        expect(await mount.listTrash()).toEqual([]);
        expect(await mount.getPath(other)).toBeNull();
    });

    // The query asks the tree for the folders under it, so its size can't reach SQLite's variable cap.
    test('a folder delete takes a part trashed on its own from a document deep inside it, and no plain item', async () => {
        const folder = await home.drive.createFolder(mount.id, rootId, 'Outer', home.user);
        const middle = await home.drive.createFolder(mount.id, folder.id, 'Middle', home.user);
        const { document, part } = await trashedPart(middle.id);
        const loner = await createFile(middle.id, 'loner.txt');
        await home.drive.deletePath(mount.id, loner, home.user);
        await home.drive.deletePath(mount.id, folder.id, home.user);

        expect(await mount.permanentlyDeleteFromTrash(folder.id)).not.toBeNull();

        expect(await mount.getPath(document)).toBeNull();
        expect(await mount.getPath(part)).toBeNull();
        expect((await mount.getPath(loner))?.trashedAt).toBeInstanceOf(Date);
    });

    test('an item restored before its turn is kept', async () => {
        const restored = await createFile(rootId, 'restored.txt');
        const deleted = await createFile(rootId, 'deleted.txt');
        await home.drive.deletePath(mount.id, deleted, home.user);
        await home.drive.deletePath(mount.id, restored, home.user);

        const permanentlyDelete = mount.permanentlyDeleteFromTrash.bind(mount);
        const spy = spyOn(mount, 'permanentlyDeleteFromTrash').mockImplementation(async (pathId) => {
            if (pathId === restored) await mount.restorePath(pathId);
            return permanentlyDelete(pathId);
        });
        try {
            await home.drive.emptyTrash(mount.id, home.user);
        } finally {
            spy.mockRestore();
        }

        expect((await mount.getPath(restored))?.trashedAt).toBeNull();
        expect(await mount.getPath(deleted)).toBeNull();
    });

    // A failed read costs only the event, so the delete still goes, but it is logged.
    test('a failed members read is logged, and the delete still goes', async () => {
        const file = await createFile(rootId, 'logged.txt');
        await home.drive.deletePath(mount.id, file, home.user);
        const members = spyOn(home.drive, 'membersToTell').mockRejectedValue(new Error('auth db unavailable'));
        const errors = spyOn(console, 'error').mockImplementation(() => {});
        try {
            await home.drive.permanentlyDelete(mount.id, file, home.user);
            expect(errors.mock.calls.flat().some((arg) => String(arg).includes('auth db unavailable'))).toBe(true);
        } finally {
            members.mockRestore();
            errors.mockRestore();
        }

        expect(await mount.getPath(file)).toBeNull();
    });

    // Rows and objects straight into the metadata and the store, as files trashed one at a time would leave them.
    // `objects` is the folder the store keeps its objects in.
    const seedTrash = (
        count: number,
        { objects = mount.dataDir, folder }: { objects?: string; folder?: string } = {},
    ): { id: string; key: string }[] => {
        const files = Array.from({ length: count }, () => {
            const id = crypto.randomUUID();
            return { id, key: `${id}.bin` };
        });
        const trashedAt = new Date();
        for (let start = 0; start < files.length; start += 500) {
            mount.db
                .insert(paths)
                .values(
                    files.slice(start, start + 500).map(({ id, key }, i) => ({
                        id,
                        file: key,
                        name: `f-${start + i}.bin`,
                        type: 'file' as const,
                        parentId: folder ?? rootId,
                        ownerId: home.user.id,
                        mimeType: 'application/octet-stream',
                        size: 1,
                        ...(folder === undefined && { trashedAt, trashedFrom: rootId }),
                    })),
                )
                .run();
        }
        for (const { key } of files) writeFileSync(join(objects, key), 'x');
        return files;
    };

    // A trashed folder of 1,000 files, which fills one request, and `loose` files beside it. The trash lists the newest
    // first, so the folder's turn comes first. Its files cost one item, where trashed one at a time each costs its own.
    const seedFullRequest = async (loose: number, objects = mount.dataDir) => {
        const files = seedTrash(loose, { objects });
        const { id } = await home.drive.createFolder(mount.id, rootId, 'Full request', home.user);
        const inFolder = seedTrash(1000, { objects, folder: id });
        await home.drive.deletePath(mount.id, id, home.user);
        await mount.db
            .update(paths)
            .set({ trashedAt: new Date(Date.now() + 60 * 1000) })
            .where(eq(paths.id, id));
        return { items: [{ id }, ...files], loose: files, files: [...inFolder, ...files] };
    };

    const onDisk = async (files: { key: string }[]) =>
        (await Promise.all(files.map(({ key }) => mount.storage.exists(key)))).filter(Boolean).length;

    // A selection's delete forever and an emptied trash are one batch each, whose rows go per item.
    const deleteAll = (files: { id: string }[]) => ({
        emptyTrash: () => home.drive.emptyTrash(mount.id, home.user),
        permanentlyDeletePaths: () =>
            home.drive.permanentlyDeletePaths(
                mount.id,
                files.map(({ id }) => id),
                home.user,
            ),
    });

    test.each([
        ['emptyTrash', '1,001 files trashed one at a time'],
        ['permanentlyDeletePaths', 'a folder of 1,000 files and one more'],
    ] as const)('%s of %s sends a request per thousand', async (call) => {
        const loose = call === 'emptyTrash' ? seedTrash(1001) : undefined;
        const { items, files } = loose ? { items: loose, files: loose } : await seedFullRequest(1);
        const deleteMany = spyOn(mount.storage, 'deleteMany');
        try {
            await deleteAll(items)[call]();
            expect(deleteMany.mock.calls.map(([keys]) => keys.length)).toEqual([1000, 1]);
        } finally {
            deleteMany.mockRestore();
        }
        expect(await mount.listTrash()).toEqual([]);
        expect(await onDisk(files)).toBe(0);
    });

    // A folder of 700,000 files is past what a spread into push can take as arguments, and every object still goes.
    test.each(['emptyTrash', 'permanentlyDeletePaths'] as const)(
        '%s of one item holding 700,000 files sends every key',
        async (call) => {
            const files = seedTrash(1);
            const permanentlyDelete = mount.permanentlyDeleteFromTrash.bind(mount);
            const huge = spyOn(mount, 'permanentlyDeleteFromTrash').mockImplementation(async (pathId) => {
                await permanentlyDelete(pathId);
                return Array.from({ length: 700_000 }, (_, i) => ({ id: `f${i}`, file: `f${i}.bin`, thumbnail: null }));
            });
            const deleteMany = spyOn(mount.storage, 'deleteMany').mockImplementation(async () => []);
            try {
                await deleteAll(files)[call]();
                expect(deleteMany.mock.calls.reduce((sum, [keys]) => sum + keys.length, 0)).toBe(700_000);
            } finally {
                huge.mockRestore();
                deleteMany.mockRestore();
            }
        },
    );

    // The rows are gone before the events, so an event that throws, as on a closing mount, still lets the objects go.
    test('a failed delete event is logged, and the objects still go', async () => {
        const files = seedTrash(2);
        const emit = spyOn(home.drive, 'emit').mockImplementation(() => {
            throw new Error('mount closing');
        });
        const errors = spyOn(console, 'error').mockImplementation(() => {});
        try {
            expect(await deleteAll(files).permanentlyDeletePaths()).toEqual({ failed: [] });
            expect(errors.mock.calls.flat().some((arg) => String(arg).includes('mount closing'))).toBe(true);
        } finally {
            emit.mockRestore();
            errors.mockRestore();
        }
        expect(await mount.listTrash()).toEqual([]);
        expect(await onDisk(files)).toBe(0);
    });

    // The rows of a chunk go before its request, so a failed request leaves its objects behind, logged. The batch stops
    // there, and what it had not reached stays in the trash.
    test('a failed request fails the emptying, and the item it had not reached stays in the trash', async () => {
        const { loose, files } = await seedFullRequest(1);
        const deleteMany = spyOn(mount.storage, 'deleteMany').mockImplementation(async () => {
            throw storageUnavailable(new Error('bucket down'));
        });
        const warn = spyOn(console, 'warn').mockImplementation(() => {});
        try {
            // Bun's `rejects` hangs on this call (seen on 1.4.5, not reduced further), so the error is caught and matched.
            const failure = await rejectionOf(home.drive.emptyTrash(mount.id, home.user));
            expect(failure).toMatchObject({ status: 500, message: 'Storage unavailable' });
            expect(deleteMany).toHaveBeenCalledTimes(1);
            expect(warn.mock.calls.filter((call) => call.join(' ').includes('stays behind'))).toHaveLength(1000);
        } finally {
            deleteMany.mockRestore();
            warn.mockRestore();
        }
        expect((await mount.listTrash()).map(({ id }) => id)).toEqual(loose.map(({ id }) => id));
        expect(await onDisk(files)).toBe(1001);
    });

    // The request goes before the next file's rows, so a failed one fails exactly the files that stay in the trash.
    test('a failed request fails the selected file it held back and every later one, which stay in the trash', async () => {
        const { items, loose } = await seedFullRequest(2);
        const deleteMany = spyOn(mount.storage, 'deleteMany').mockImplementation(async () => {
            throw storageUnavailable(new Error('bucket down'));
        });
        const warn = spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const result = await deleteAll(items).permanentlyDeletePaths();
            expect(result.failed).toEqual(loose.map(({ id }) => ({ id, message: 'Storage unavailable' })));
            expect(deleteMany).toHaveBeenCalledTimes(1);
        } finally {
            deleteMany.mockRestore();
            warn.mockRestore();
        }
        expect((await mount.listTrash()).map(({ id }) => id).sort()).toEqual(loose.map(({ id }) => id).sort());
    });

    // Every row and object of the selection has gone or been logged by the time the last chunk fails, so the call says
    // nothing failed.
    test('a failed last request still answers the selection as deleted, and its objects stay behind, logged', async () => {
        const files = seedTrash(3);
        const deleteMany = spyOn(mount.storage, 'deleteMany').mockImplementation(async () => {
            throw storageUnavailable(new Error('bucket down'));
        });
        const warn = spyOn(console, 'warn').mockImplementation(() => {});
        try {
            expect(await deleteAll(files).permanentlyDeletePaths()).toEqual({ failed: [] });
            expect(deleteMany).toHaveBeenCalledTimes(1);
            expect(warn.mock.calls.filter((call) => call.join(' ').includes('stays behind'))).toHaveLength(3);
        } finally {
            deleteMany.mockRestore();
            warn.mockRestore();
        }
        expect(await mount.listTrash()).toEqual([]);
        expect(await onDisk(files)).toBe(3);
    });

    test('an aborted download signal in the middle of an emptied trash still deletes the object of every row that went', async () => {
        const { files } = await seedFullRequest(1);
        const permanentlyDelete = mount.permanentlyDeleteFromTrash.bind(mount);
        // The rows of the folder went and no request has, so both requests come after it.
        const closing = spyOn(mount, 'permanentlyDeleteFromTrash').mockImplementationOnce(async (pathId) => {
            const removed = await permanentlyDelete(pathId);
            mount.downloads.abort();
            return removed;
        });
        const warn = spyOn(console, 'warn').mockImplementation(() => {});
        let logged: number;
        try {
            await home.drive.emptyTrash(mount.id, home.user);
            logged = warn.mock.calls.filter((call) => call.join(' ').includes('stays behind')).length;
        } finally {
            closing.mockRestore();
            warn.mockRestore();
        }
        expect(await mount.listTrash()).toEqual([]);
        expect(logged).toBe(0);
        expect(await onDisk(files)).toBe(0);
    });

    test('an emptied trash over S3 sends a DeleteObjects per thousand keys, and a key it refuses stays behind, logged', async () => {
        const backing = join(TEST_DATA_DIR, `empty-trash-s3-${crypto.randomUUID()}`);
        const fake = new FakeS3Server(new LocalStorage(backing));
        await updateServerSettings({ defaults: { mount: { s3Config: await fake.start() } } });
        const warn = spyOn(console, 'warn').mockImplementation(() => {});
        try {
            await useStorage('s3');
            const { files } = await seedFullRequest(1, join(backing, PATHS.DRIVE.DATA_DIR));
            const refused = files[500];
            fake.faults.set(refused.key, 'deny');

            await home.drive.emptyTrash(mount.id, home.user);

            expect(fake.batchDeletes.map((keys) => keys.length)).toEqual([1000, 1]);
            const logged = warn.mock.calls
                .map((call) => call.join(' '))
                .filter((line) => line.includes('stays behind'));
            expect(logged).toHaveLength(1);
            expect(logged[0]).toContain(refused.key);
            expect(await mount.listTrash()).toEqual([]);
            for (const { key } of files) expect(await fake.store.exists(key)).toBe(key === refused.key);
        } finally {
            warn.mockRestore();
            await evictHome(home.user.id);
            await updateServerSettings({ defaults: { mount: { s3Config: undefined } } });
            await fake.stop();
            rmSync(backing, { recursive: true, force: true });
        }
    });

    // The expectation is the fixture's: every row the trash holds goes, each object of a file among them goes once, and
    // each item in the trash gets one delete event, as when every item went on its own.
    test.each(['local-id', 'local-fullnames'] as const)(
        'an emptied trash on %s deletes the rows and objects of each item, as one by one',
        async (storage) => {
            await useStorage(storage);
            const before = mount.db.select({ id: paths.id }).from(paths).all();
            const live = await home.drive.createFolder(mount.id, rootId, 'Live', home.user);
            const keptFile = await createFile(live.id, 'kept.txt');
            const a = await createFile(rootId, 'a.txt');
            const b = (await home.drive.createFolder(mount.id, rootId, 'B', home.user)).id;
            const b1 = await createFile(b, 'b1.txt');
            const sub = (await home.drive.createFolder(mount.id, b, 'Sub', home.user)).id;
            const b2 = await createFile(sub, 'b2.txt');
            const c1 = await createFile(live.id, 'c1.txt');
            const d = await mount.createFolder(rootId, 'D.eigendoc', 'doc');
            const dMedia = await mount.createFolder(d, CONTAINER_MEDIA_FOLDER);
            const p1 = await createFile(dMedia, 'p1.png');
            const dVersions = await mount.createFolder(d, VERSIONS_FOLDER_NAME);
            // A person adds nothing to versions/, so the snapshot's row and object go in directly.
            const v1 = crypto.randomUUID();
            mount.db
                .insert(paths)
                .values({
                    id: v1,
                    file: mount.isPathBased ? 'v1.db' : `${v1}.db`,
                    name: 'v1.db',
                    type: 'file',
                    parentId: dVersions,
                    ownerId: home.user.id,
                    mimeType: 'application/octet-stream',
                    inDocument: true,
                })
                .run();
            writeFileSync(join(mount.dataDir, (await mount.findStorageKey(v1)) ?? ''), 'v');
            // A part trashed on its own from a live document stays in the trash as its own item.
            const { document: liveDoc, media: liveDocMedia, part: p2 } = await trashedPart(rootId);
            // A part trashed on its own from a document in a folder that went to the trash after it.
            const g = (await home.drive.createFolder(mount.id, rootId, 'G', home.user)).id;
            const { document: gDoc, media: gDocMedia, part: p3 } = await trashedPart(g);
            for (const item of [a, b, c1, d, g]) await home.drive.deletePath(mount.id, item, home.user);

            const deletedFiles = [a, b1, b2, c1, p1, v1, p2, p3];
            const deleted = [...deletedFiles, b, sub, d, dMedia, dVersions, g, gDoc, gDocMedia];
            const kept = [...before.map((row) => row.id), live.id, keptFile, liveDoc, liveDocMedia];
            const keys = await Promise.all(deletedFiles.map(async (id) => (await mount.findStorageKey(id)) ?? ''));
            for (const key of keys) expect(await mount.storage.exists(key)).toBe(true);
            const rowIds = () =>
                new Set(
                    mount.db
                        .select({ id: paths.id })
                        .from(paths)
                        .all()
                        .map((row) => row.id),
                );
            expect(rowIds()).toEqual(new Set([...kept, ...deleted]));

            const deleteMany = spyOn(mount.storage, 'deleteMany');
            const emit = spyOn(home.drive, 'emit');
            try {
                await home.drive.emptyTrash(mount.id, home.user);
                // On `local` a folder's bytes go as a whole, so its files send no key. No key goes twice.
                const sent = deleteMany.mock.calls.flatMap(([batch]) => batch);
                expect(new Set(sent).size).toBe(sent.length);
                for (const key of sent) expect(keys).toContain(key);
                if (!mount.isPathBased) expect(sent.length).toBe(keys.length);
                const deleteEvents = emit.mock.calls
                    .filter(
                        ([type]) =>
                            type === SSEventType.DRIVE_FILE_DELETED || type === SSEventType.DRIVE_FOLDER_DELETED,
                    )
                    .map(([type, path]) => `${type} ${path.id}`);
                expect(deleteEvents.sort()).toEqual(
                    [
                        `${SSEventType.DRIVE_FILE_DELETED} ${a}`,
                        `${SSEventType.DRIVE_FOLDER_DELETED} ${b}`,
                        `${SSEventType.DRIVE_FILE_DELETED} ${c1}`,
                        `${SSEventType.DRIVE_FOLDER_DELETED} ${d}`,
                        `${SSEventType.DRIVE_FILE_DELETED} ${p2}`,
                        `${SSEventType.DRIVE_FOLDER_DELETED} ${g}`,
                        `${SSEventType.DRIVE_FILE_DELETED} ${p3}`,
                    ].sort(),
                );
            } finally {
                deleteMany.mockRestore();
                emit.mockRestore();
            }

            expect(rowIds()).toEqual(new Set(kept));
            for (const key of keys) expect(await mount.storage.exists(key)).toBe(false);
        },
    );
});
