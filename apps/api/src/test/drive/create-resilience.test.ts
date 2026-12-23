import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { SSEventType } from '@workspace/lib/types/sse';
import { COLLAB_DB_CONFIG } from '../../lib/collab/db-config';
import type { Drive } from '../../lib/drive/drive';
import { getHome } from '../../lib/home';
import { createMountConfig } from '../../lib/mount';
import type { Mount } from '../../lib/mount/mount';
import * as tempFiles from '../../lib/mount/temp-files';
import type { User } from '../../lib/user';
import { VERSIONS_FOLDER_NAME } from '../../lib/versioning/versions-folder';
import type { FaultStorage } from '../fault-storage-helpers';
import { createFaultMount, registerFaultMount, settleContainer, unregisterFaultMount } from '../fault-storage-helpers';
import { seedFile } from '../mount-test-helpers';
import { rejectionOf, statusOf } from '../rejection-test-helpers';
import { collectSSE, getTestContext } from '../setup';
import { TEST_DATA_DIR } from '../test-env';
import { eventually, findOrFail, present } from '../wait-test-helpers';

// Drive.create over a FaultStorage mount: a provisioning failure must leave no container row, since a
// surviving row occupies the name and 503s on every later open. A failed upload leaves no temp behind.

const TEST_DIR = join(TEST_DATA_DIR, 'create-resilience');
const MOUNT_ID = 'fault-create';

let drive: Drive;
let mount: Mount;
let fault: FaultStorage;
let user: User;
let ownerId: string;
let rootId: string;

beforeAll(async () => {
    const ctx = await getTestContext();
    ownerId = ctx.alice.user.id;
    mkdirSync(TEST_DIR, { recursive: true });
    const home = await getHome(ownerId);
    drive = home.drive;
    user = home.user;
    ({ mount, fault } = await createFaultMount(ownerId, TEST_DIR, MOUNT_ID));
    await mount.init();
    registerFaultMount(drive, mount);
    rootId = (await mount.getRootFolder()).id;
});

// Injections are per-test: a leaked one would fail the NEXT test's teardown, not its assertions.
afterEach(() => {
    fault.failNextExists = 0;
    fault.failNextWrites = 0;
    fault.failReadKeys.clear();
});

afterAll(async () => {
    unregisterFaultMount(drive, MOUNT_ID);
    await mount.closeAllDatabases();
    rmSync(TEST_DIR, { recursive: true, force: true });
});

describe('Drive.create is atomic under degraded storage', () => {
    test('a failed document provisioning leaves no row, emits nothing, and a same-name retry succeeds', async () => {
        const sse = await collectSSE(ownerId);

        fault.failNextExists = 1; // the create-mode probe for the container's data.db
        expect((await rejectionOf(drive.create(MOUNT_ID, rootId, 'Notes', 'doc', user))).message).toBe(
            'injected exists failure (503)',
        );

        const listing = await drive.getFolderContents(MOUNT_ID, rootId);
        expect(listing.find((p) => p.name === 'Notes.eigendoc')).toBeUndefined();
        sse.stop();
        expect(sse.events.some((e) => e.type === SSEventType.DRIVE_FILE_CREATED)).toBe(false);

        const created = await drive.create(MOUNT_ID, rootId, 'Notes', 'doc', user);
        expect(created.name).toBe('Notes.eigendoc');
    });

    test('a card chat whose comment index is unreachable leaves no chat row and retries cleanly', async () => {
        const board = await drive.create(MOUNT_ID, rootId, 'Board', 'stickies', user);
        const chatFolder = present(await mount.getChildByName(board.id, 'chat'), 'the chat folder');
        const commentsDb = present(await mount.getChildByName(board.id, 'comments.db'), 'the comments.db');
        await settleContainer(mount, board.id);

        // The chat's own data.db provisions fine; only the GET of the board's comment index fails,
        // so the failure lands in seedCommentRow — after ChatRoom.create already succeeded.
        fault.failReadKeys.add(await mount.getStorageKey(commentsDb.id));
        const sse = await collectSSE(ownerId);

        expect((await rejectionOf(drive.create(MOUNT_ID, chatFolder.id, 'Card 1', 'chat', user))).message).toBe(
            'Storage unavailable',
        );

        expect(await mount.getChildByName(chatFolder.id, 'Card 1.eigenchat')).toBeNull();
        sse.stop();
        expect(sse.events.some((e) => e.type === SSEventType.DRIVE_FILE_CREATED)).toBe(false);

        fault.failReadKeys.clear();
        const card = await drive.create(MOUNT_ID, chatFolder.id, 'Card 1', 'chat', user);
        expect(card.name).toBe('Card 1.eigenchat');
    });

    test('a data.db row whose storage object is gone 410s on open, and an empty one 503s (mustExist stays strict)', async () => {
        const doc = await drive.create(MOUNT_ID, rootId, 'Vanishing', 'doc', user);
        const dataDb = present(await mount.getChildByName(doc.id, 'data.db'), 'the data.db');
        await settleContainer(mount, doc.id);
        const key = await mount.getStorageKey(dataDb.id);

        await fault.inner.delete(key);
        expect(await statusOf(mount.withDatabase(COLLAB_DB_CONFIG, dataDb.id, async () => {}))).toBe(410);

        // A 0-byte object is the same refusal one layer down: ManagedDatabase's mustExist guard
        // must not open an empty working copy as a fresh database.
        await fault.inner.write(key, new Uint8Array(0));
        expect(await statusOf(mount.withDatabase(COLLAB_DB_CONFIG, dataDb.id, async () => {}))).toBe(503);
    });

    test('a data.db file deleted from a local mount 410s on open', async () => {
        const home = await getHome(ownerId);
        const settings = await home.settings.set({
            mounts: { 'local-gone': { storageType: 'local', maxSizeMB: 100, enabled: true, name: 'Local' } },
        });
        await drive.addMount(createMountConfig('local-gone', present(settings.mounts, 'the mounts')['local-gone']));
        const localMount = findOrFail(drive.getMounts(), (m) => m.id === 'local-gone');
        const localRoot = await localMount.getRootFolder();
        const doc = await drive.create('local-gone', localRoot.id, 'Vanishing', 'doc', user);
        // The mount stays in the shared home, so the broken document goes, or a later backup of every
        // home in this process reports it.
        try {
            const dataDb = present(await localMount.getChildByName(doc.id, 'data.db'), 'the data.db');
            await settleContainer(localMount, doc.id);

            rmSync(join(localMount.dataDir, await localMount.getStorageKey(dataDb.id)));
            expect(await statusOf(localMount.withDatabase(COLLAB_DB_CONFIG, dataDb.id, async () => {}))).toBe(410);
        } finally {
            await localMount.deletePath(doc.id);
        }
    });
});

describe('Version restore under degraded storage', () => {
    test('a version saved while its upload fails restores from its staged copy', async () => {
        const doc = await drive.create(MOUNT_ID, rootId, 'Outage Version', 'vector', user);
        const seeded = await drive.getCollabDocument(MOUNT_ID, doc.id);
        seeded.doc.getMap('meta').set('marker', 'saved');
        await drive.closeCollabDocument(MOUNT_ID, doc.id);
        await settleContainer(mount, doc.id);

        // The version's PUT is the only write; retries are held (FaultMount), so it stays a staged copy.
        fault.failNextWrites = 1;
        const saved = await drive.saveVersion(MOUNT_ID, doc.id);
        await eventually(() => fault.failNextWrites === 0, 'the failed write');
        const versions = present(await mount.getChildByName(doc.id, VERSIONS_FOLDER_NAME), 'the versions folder');
        const version = present(await mount.getChildByName(versions.id, saved.name), 'the saved version');
        const versionKey = await mount.getStorageKey(version.id);
        expect(await fault.inner.exists(versionKey)).toBe(false);

        const document = await drive.getCollabDocument(MOUNT_ID, doc.id);
        document.doc.getMap('meta').set('marker', 'later');
        await drive.restoreContainer(MOUNT_ID, doc.id, saved.name, user);
        expect(document.doc.getMap('meta').get('marker')).toBe('saved');
        await drive.closeCollabDocument(MOUNT_ID, doc.id);
        await settleContainer(mount, doc.id);
    });

    test('a version whose staged copy the ack unlinks before the read restores from the stored object', async () => {
        const doc = await drive.create(MOUNT_ID, rootId, 'Acked Version', 'vector', user);
        const seeded = await drive.getCollabDocument(MOUNT_ID, doc.id);
        seeded.doc.getMap('meta').set('marker', 'saved');
        await drive.closeCollabDocument(MOUNT_ID, doc.id);
        await settleContainer(mount, doc.id);

        fault.failNextWrites = 1;
        const saved = await drive.saveVersion(MOUNT_ID, doc.id);
        await eventually(() => fault.failNextWrites === 0, 'the failed write');

        const document = await drive.getCollabDocument(MOUNT_ID, doc.id);
        document.doc.getMap('meta').set('marker', 'later');
        // The retry lands and unlinks the staged copy after downloadToTemp picked it.
        const replaceTempFrom = tempFiles.replaceTempFrom;
        const spy = spyOn(tempFiles, 'replaceTempFrom').mockImplementationOnce(async (mount, tempId, source) => {
            await present(mount.uploadQueue, 'the upload queue').drain({ flushNow: true });
            return replaceTempFrom(mount, tempId, source);
        });
        try {
            await drive.restoreContainer(MOUNT_ID, doc.id, saved.name, user);
            expect(spy).toHaveBeenCalled();
        } finally {
            spy.mockRestore();
        }
        expect(document.doc.getMap('meta').get('marker')).toBe('saved');
        await drive.closeCollabDocument(MOUNT_ID, doc.id);
        await settleContainer(mount, doc.id);
    });
});

describe('Drive.uploadFiles under degraded storage', () => {
    // More files than land at once, so some still wait when the PUT fails.
    test('one failed PUT of many files answers its error, lands the others and leaves no temp file', async () => {
        const names = Array.from({ length: 100 }, (_, i) => `${i}.txt`);
        const form = new FormData();
        for (const name of names) form.append('file', new File([name], name));
        const request = new Request('http://localhost/upload', { method: 'POST', body: form });
        const folderId = await mount.createFolder(rootId, 'Many files');
        const before = new Set(readdirSync(mount.tmpDir));

        fault.failNextWrites = 1;
        expect((await rejectionOf(drive.uploadFiles(MOUNT_ID, folderId, request, 1024, user))).message).toBe(
            'injected upload failure (503)',
        );
        const landed = (await drive.getFolderContents(MOUNT_ID, folderId)).map(({ name }) => name);
        expect(landed).toHaveLength(names.length - 1);
        expect(new Set(landed).isSubsetOf(new Set(names))).toBe(true);
        // The thumbnail job removes the temp file of an upload that landed.
        await mount.backgroundDone();
        expect(readdirSync(mount.tmpDir).filter((entry) => !before.has(entry))).toEqual([]);
    });
});

describe('Drive.writeFileContent overtaken by a trash', () => {
    // Off `local` a trash of a folder above takes no lock the overwrite holds, so the PUT lands in the trashed file.
    test('a save whose folder is trashed during its PUT succeeds and tells those who see the trash', async () => {
        const folderId = await mount.createFolder(rootId, 'Overtaken');
        const fileId = await seedFile(mount, folderId, 'inside.txt', 'text/plain', 3, Buffer.from('old'));
        const sse = await collectSSE(ownerId);
        fault.parkWrites = true;
        try {
            const write = drive.writeFileContent(MOUNT_ID, fileId, Buffer.from('newer'), { user });
            await fault.waitForParked(() => true);
            await mount.trashPath(folderId);
            await fault.releaseOldestParked();
            const { path } = await write;
            expect(path).toMatchObject({ id: fileId, size: 5 });
            expect(path.trashedAt).not.toBeNull();
        } finally {
            fault.parkWrites = false;
            sse.stop();
        }
        expect(sse.events.some((e) => e.type === SSEventType.DRIVE_FILE_UPLOADED)).toBe(true);
        expect(await (await mount.readFile(fileId))?.text()).toBe('newer');
    });
});
