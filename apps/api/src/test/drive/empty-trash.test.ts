import { beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONTAINER_MEDIA_FOLDER } from '@workspace/lib/constants/container';
import { SSEventType } from '@workspace/lib/types/sse';
import { inArray } from 'drizzle-orm';
import { storageUnavailable } from '../../lib/core';
import { getHome } from '../../lib/home/get-home';
import type { Home } from '../../lib/home/home';
import type { Mount } from '../../lib/mount';
import { paths } from '../../lib/mount/schema';
import { VERSIONS_FOLDER_NAME } from '../../lib/versioning/versions-folder';
import { createTestUserOnStorage } from '../setup';

// Emptying the trash deletes item after item, and an item can be gone or restored by the time its
// turn comes. That item is skipped, and the rest still goes.
describe('emptyTrash', () => {
    let home: Home;
    let mount: Mount;
    let rootId: string;

    beforeEach(async () => {
        const user = await createTestUserOnStorage('local-id', 'Empty Trash');
        home = await getHome(user.id);
        [mount] = home.drive.getMounts();
        rootId = (await home.drive.getRootFolder(mount.id)).id;
    });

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

        expect(await mount.permanentlyDeleteFromTrash(folder.id)).toBe(true);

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

    // Rows and objects straight into the metadata and the store, as 2,500 files trashed one at a time would leave them.
    const seedTrash = async (count: number): Promise<{ id: string; key: string }[]> => {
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
                        parentId: rootId,
                        ownerId: home.user.id,
                        mimeType: 'application/octet-stream',
                        size: 1,
                        trashedAt,
                        trashedFrom: rootId,
                    })),
                )
                .run();
        }
        for (const { key } of files) writeFileSync(join(mount.dataDir, key), 'x');
        return files;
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

    test.each(['emptyTrash', 'permanentlyDeletePaths'] as const)(
        '%s of 1,001 files trashed one at a time sends a request per thousand',
        async (call) => {
            const files = await seedTrash(1001);
            const deleteMany = spyOn(mount.storage, 'deleteMany');
            try {
                await deleteAll(files)[call]();
                expect(deleteMany.mock.calls.map(([keys]) => keys.length)).toEqual([1000, 1]);
            } finally {
                deleteMany.mockRestore();
            }
            expect(await mount.listTrash()).toEqual([]);
            expect(await onDisk(files)).toBe(0);
        },
    );

    // The rows of a chunk go before its request, so a failed request leaves its objects behind, logged. The batch stops
    // there, and what it had not reached stays in the trash.
    test('a failed request fails the emptying, and the item it had not reached stays in the trash', async () => {
        const files = await seedTrash(1001);
        const deleteMany = spyOn(mount.storage, 'deleteMany').mockImplementation(async () => {
            throw storageUnavailable(new Error('bucket down'));
        });
        const warn = spyOn(console, 'warn').mockImplementation(() => {});
        try {
            await expect(home.drive.emptyTrash(mount.id, home.user)).rejects.toMatchObject({
                status: 503,
                message: 'Storage unavailable',
            });
            expect(deleteMany).toHaveBeenCalledTimes(1);
            expect(warn.mock.calls.filter((call) => call.join(' ').includes('stays behind'))).toHaveLength(1000);
        } finally {
            deleteMany.mockRestore();
            warn.mockRestore();
        }
        expect(await mount.listTrash()).toHaveLength(1);
        expect(await onDisk(files)).toBe(1001);
    });

    // The file whose delete sent the failed request is gone, and fails with it.
    test('a failed request fails the selected file that sent it and the one it had not reached', async () => {
        const files = await seedTrash(1001);
        const deleteMany = spyOn(mount.storage, 'deleteMany').mockImplementation(async () => {
            throw storageUnavailable(new Error('bucket down'));
        });
        const warn = spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const result = await deleteAll(files).permanentlyDeletePaths();
            expect(result.failed).toEqual([
                { id: files[999].id, message: 'Storage unavailable' },
                { id: files[1000].id, message: 'Storage unavailable' },
            ]);
            expect(deleteMany).toHaveBeenCalledTimes(1);
        } finally {
            deleteMany.mockRestore();
            warn.mockRestore();
        }
        expect((await mount.listTrash()).map((item) => item.id)).toEqual([files[1000].id]);
    });

    test('a mount close stops the emptying with no request, and the objects it held stay behind', async () => {
        const files = await seedTrash(1001);
        const deleteMany = spyOn(mount.storage, 'deleteMany');
        const permanentlyDelete = mount.permanentlyDeleteFromTrash.bind(mount);
        let calls = 0;
        const closing = spyOn(mount, 'permanentlyDeleteFromTrash').mockImplementation(async (pathId, batch) => {
            if (++calls === 600) mount.downloads.abort();
            return permanentlyDelete(pathId, batch);
        });
        const warn = spyOn(console, 'warn').mockImplementation(() => {});
        try {
            await expect(home.drive.emptyTrash(mount.id, home.user)).rejects.toMatchObject({
                status: 503,
                message: 'Mount is closing',
            });
            expect(deleteMany).not.toHaveBeenCalled();
            expect(warn.mock.calls.filter((call) => call.join(' ').includes('stays behind'))).toHaveLength(599);
        } finally {
            deleteMany.mockRestore();
            closing.mockRestore();
            warn.mockRestore();
        }
        expect(await mount.listTrash()).toHaveLength(402);
        expect(await onDisk(files)).toBe(1001);
    });

    // The expectation is the fixture's: every row the trash holds goes, each object of a file among them goes once, and
    // each item in the trash gets one delete event, as when every item went on its own.
    test('an emptied trash deletes the rows and objects of each item, as one by one', async () => {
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
                file: `${v1}.db`,
                name: 'v1.db',
                type: 'file',
                parentId: dVersions,
                ownerId: home.user.id,
                mimeType: 'application/octet-stream',
                inDocument: true,
            })
            .run();
        writeFileSync(join(mount.dataDir, `${v1}.db`), 'v');
        // A part trashed on its own from a live document stays in the trash as its own item.
        const { document: liveDoc, media: liveDocMedia, part: p2 } = await trashedPart(rootId);
        // A part trashed on its own from a document in a folder that went to the trash after it.
        const g = (await home.drive.createFolder(mount.id, rootId, 'G', home.user)).id;
        const { document: gDoc, media: gDocMedia, part: p3 } = await trashedPart(g);
        for (const item of [a, b, c1, d, g]) await home.drive.deletePath(mount.id, item, home.user);

        const deletedFiles = [a, b1, b2, c1, p1, v1, p2, p3];
        const deleted = [...deletedFiles, b, sub, d, dMedia, dVersions, g, gDoc, gDocMedia];
        const kept = [...before.map((row) => row.id), live.id, keptFile, liveDoc, liveDocMedia];
        const keyRows = mount.db.select({ file: paths.file }).from(paths).where(inArray(paths.id, deletedFiles)).all();
        const keys = keyRows.map((row) => row.file);
        const rowIds = () =>
            new Set(
                mount.db
                    .select({ id: paths.id })
                    .from(paths)
                    .all()
                    .map((row) => row.id),
            );
        expect(rowIds()).toEqual(new Set([...kept, ...deleted]));
        expect(keys).toHaveLength(deletedFiles.length);

        const deleteMany = spyOn(mount.storage, 'deleteMany');
        const emit = spyOn(home.drive, 'emit');
        try {
            await home.drive.emptyTrash(mount.id, home.user);
            expect(deleteMany.mock.calls.flatMap(([sent]) => sent).sort()).toEqual(keys.sort());
            const deleteEvents = emit.mock.calls
                .filter(
                    ([type]) => type === SSEventType.DRIVE_FILE_DELETED || type === SSEventType.DRIVE_FOLDER_DELETED,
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
    });
});
