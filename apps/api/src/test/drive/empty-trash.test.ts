import { beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { CONTAINER_MEDIA_FOLDER } from '@workspace/lib/constants/container';
import { inArray } from 'drizzle-orm';
import { getHome } from '../../lib/home/get-home';
import type { Home } from '../../lib/home/home';
import type { Mount } from '../../lib/mount';
import { paths } from '../../lib/mount/schema';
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
    const trashedPart = async (parentId: string): Promise<{ document: string; part: string }> => {
        const document = await mount.createFolder(parentId, 'Deck.eigendoc', 'doc');
        const part = await createFile(await mount.createFolder(document, CONTAINER_MEDIA_FOLDER), 'part.png');
        await mount.trashPath(part);
        return { document, part };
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
});
