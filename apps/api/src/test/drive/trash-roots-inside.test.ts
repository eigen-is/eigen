import { describe, expect, spyOn, test } from 'bun:test';
import { CONTAINER_MEDIA_FOLDER } from '@workspace/lib/constants/container';
import { SSEventType } from '@workspace/lib/types/sse';
import { deleteFailedCopy } from '../../lib/drive/trash';
import { getHome } from '../../lib/home/get-home';
import { createTestUserOnStorage } from '../setup';

// A delete for good of a folder takes along only the parts of a document trashed from inside it. A plain item
// trashed from inside stays in the trash, and its restore lands at the root.
describe.each(['local-fullnames', 'local-id'] as const)('a delete for good on %s', (storageType) => {
    test('a failed copy keeps a file someone put into it and trashed', async () => {
        const user = await createTestUserOnStorage(storageType, 'Trash Roots Inside');
        const home = await getHome(user.id);
        const [mount] = home.drive.getMounts();
        const rootId = (await home.drive.getRootFolder(mount.id)).id;
        const copy = await home.drive.createFolder(mount.id, rootId, 'Copy', home.user);
        const data = Buffer.from('not the copy');
        const own = await home.drive.createFileFromData(mount.id, copy.id, 'own.txt', 'text/plain', data, home.user);
        await home.drive.deletePath(mount.id, own.id, home.user);

        await deleteFailedCopy(home.drive, mount, copy, new Set([copy.id]), home.user);

        expect(await mount.getPath(copy.id)).toBeNull();
        const kept = await mount.getPath(own.id);
        expect(kept?.trashedAt).toBeInstanceOf(Date);
        expect(kept?.size).toBe(data.length);
        expect(mount.totalSize).toBe(data.length);
        await mount.restorePath(own.id);
        expect((await mount.getActivePath(own.id)).parentId).toBe(rootId);
        expect(await (await mount.readFile(own.id))?.text()).toBe('not the copy');
    });

    test('a document deleted from the trash takes a part trashed on its own, with an event of its own', async () => {
        const user = await createTestUserOnStorage(storageType, 'Trash Roots Parts');
        const home = await getHome(user.id);
        const [mount] = home.drive.getMounts();
        const rootId = (await home.drive.getRootFolder(mount.id)).id;
        const documentId = await mount.createFolder(rootId, 'Deck.eigendoc', 'doc');
        const media = await mount.createFolder(documentId, CONTAINER_MEDIA_FOLDER);
        const part = await home.drive.createFileFromData(
            mount.id,
            media,
            'part.png',
            'image/png',
            Buffer.from('p'),
            home.user,
        );
        // A person's trash of a part is refused, so the mount trashes it directly.
        await mount.trashPath(part.id);
        await home.drive.deletePath(mount.id, documentId, home.user);

        const emit = spyOn(home.drive, 'emit');
        try {
            await home.drive.permanentlyDelete(mount.id, documentId, home.user);
            expect(emit.mock.calls.map(([type, path]) => `${type} ${path.id}`)).toEqual([
                `${SSEventType.DRIVE_FOLDER_DELETED} ${documentId}`,
                `${SSEventType.DRIVE_FILE_DELETED} ${part.id}`,
            ]);
        } finally {
            emit.mockRestore();
        }
        expect(await mount.getPath(part.id)).toBeNull();
        expect(mount.totalSize).toBe(0);
    });
});
