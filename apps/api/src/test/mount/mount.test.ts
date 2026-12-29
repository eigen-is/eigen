import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { testRef } from '@workspace/lib/test/reference';
import type { MountConfig } from '@workspace/lib/types/mount';
import type { SQL } from 'drizzle-orm';
import { eq, inArray, sql } from 'drizzle-orm';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { DatabaseConfig, ManagedDatabase, SchemaType } from '../../lib/core';
import {
    ApiError,
    computeEtag,
    eventLoopTurn,
    isEnoent,
    StaleWriteError,
    storageGone,
    storageUnavailable,
} from '../../lib/core';
import { captureCollabSource } from '../../lib/document/transform/collab-source';
import { BUSY_MESSAGE } from '../../lib/document/transform/runner';
import { getUniqueFileName } from '../../lib/drive/naming';
import type { ContentExtractor } from '../../lib/mount/content-reindex-queue';
import { CONTENT_REINDEX_CAP_SECONDS, ContentReindexQueue } from '../../lib/mount/content-reindex-queue';
import { descendantIds } from '../../lib/mount/helpers';
import { Mount } from '../../lib/mount/mount';
import { buildStorageKey, trashStorageKey } from '../../lib/mount/names';
import { paths } from '../../lib/mount/schema';
import {
    clearContentDirty,
    clearPathContent,
    getContentDirtyPaths,
    markContentIndexed,
    upsertPathContent,
} from '../../lib/mount/search-index';
import * as tempFiles from '../../lib/mount/temp-files';
import { purgeTrash } from '../../lib/mount/trash';
import { LocalStorage } from '../../lib/storage/local-storage';
import { DEFAULT_RETENTION } from '../../lib/versioning/retention';
import { replaceContainerDataDb, snapshotContainerDataDb } from '../../lib/versioning/snapshot';
import { SNAPSHOT_NAME_FORMAT } from '../../lib/versioning/timestamp';
import { VERSIONS_FOLDER_NAME } from '../../lib/versioning/versions-folder';
import { createGetLocalDatabase, docSchema, FaultStorage, openMountMetadata } from '../fault-storage-helpers';
import { createTestMountConfig, overwriteFile, seedFile, TEST_ACTOR, withFailingWrite } from '../mount-test-helpers';
import { rejectionOf, statusOf } from '../rejection-test-helpers';
import { TEST_DATA_DIR } from '../test-env';
import { countLoopTurns, eventually, present } from '../wait-test-helpers';

const TEST_DIR = join(TEST_DATA_DIR, 'mount');
const OWNER_ID = 'test-owner-id';

function sha256(content: string): string {
    return new Bun.CryptoHasher('sha256').update(content).digest('hex');
}

beforeAll(() => {
    mkdirSync(TEST_DIR, { recursive: true });
});

afterAll(() => {
    try {
        rmSync(TEST_DIR, { recursive: true, force: true });
    } catch {}
});

afterEach(() => setSystemTime());

// A trash time is stored in whole seconds, so a test that compares one holds the clock on a whole second.
function holdClockOnWholeSecond(): Date {
    const now = new Date(Math.floor(Date.now() / 1000) * 1000);
    setSystemTime(now);
    return now;
}

// Resolves once the next call on the lock of pathId has queued: withPathLock takes or waits on the lock before
// its first await.
function queuedOnPathLock(mount: Mount, pathId: string): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    const withPathLock = mount.withPathLock.bind(mount);
    const spy = spyOn(mount, 'withPathLock').mockImplementation(<T>(id: string, fn: () => Promise<T>): Promise<T> => {
        const locked = withPathLock(id, fn);
        if (id === pathId) {
            spy.mockRestore();
            resolve();
        }
        return locked;
    });
    return promise;
}

describe('buildStorageKey', () => {
    test('appends extension when valid', () => {
        expect(buildStorageKey('abc-123', 'report.pdf')).toBe('abc-123.pdf');
    });

    test('lowercases extension', () => {
        expect(buildStorageKey('abc-123', 'photo.JPG')).toBe('abc-123.jpg');
    });

    test('returns id for no extension', () => {
        expect(buildStorageKey('abc-123', 'README')).toBe('abc-123');
    });

    test('returns id for dotfile with no extension', () => {
        expect(buildStorageKey('abc-123', '.gitignore')).toBe('abc-123');
    });

    test('returns id for extension longer than 12 chars', () => {
        expect(buildStorageKey('abc-123', 'file.verylongextension')).toBe('abc-123');
    });

    test('handles multiple dots — uses last extension', () => {
        expect(buildStorageKey('abc-123', 'archive.tar.gz')).toBe('abc-123.gz');
    });

    test('handles empty name', () => {
        expect(buildStorageKey('abc-123', '')).toBe('abc-123');
    });
});

describe('downloadToTemp', () => {
    let mount: Mount;
    let rootId: string;

    beforeAll(async () => {
        const config = createTestMountConfig('test-download-to-temp', 'local-key');
        mount = await Mount.open(OWNER_ID, TEST_DIR, config, createGetLocalDatabase(TEST_DIR));
        await mount.init();
        rootId = (await mount.getRootFolder()).id;
    });

    test('copies a stored file to a temp path, then cleanupTemp removes it', async () => {
        const data = Buffer.from('snapshot-bytes');
        const fileId = await seedFile(mount, rootId, 'snap.db', 'application/octet-stream', data.length, data);
        const tempId = crypto.randomUUID();
        const tempPath = await mount.downloadToTemp(fileId, tempId);
        expect(readFileSync(tempPath).toString()).toBe('snapshot-bytes');
        await mount.cleanupTemp(tempId);
        expect(existsSync(tempPath)).toBe(false);
    });

    // handleApiError answers a raw error 500; a 503 would read as a storage outage.
    test('a local tmp/ failure is no storage outage, and leaves no side file behind', async () => {
        const data = Buffer.from('snapshot-bytes-local-failure');
        const fileId = await seedFile(mount, rootId, 'snap3.db', 'application/octet-stream', data.length, data);
        const tempId = crypto.randomUUID();
        // A non-empty directory at the temp path: the rename of the downloaded side file onto it fails.
        mkdirSync(join(mount.getTempPath(tempId), 'blocker'), { recursive: true });
        const before = readdirSync(mount.tmpDir);

        const error = await rejectionOf(mount.downloadToTemp(fileId, tempId));
        expect(error).toBeInstanceOf(Error);
        expect(error).not.toBeInstanceOf(ApiError);
        expect(readdirSync(mount.tmpDir)).toEqual(before);
        rmSync(mount.getTempPath(tempId), { recursive: true });
    });

    // A dev server's data root is relative, ./../../data, so its mounts' folders are too.
    test('a mount opened at a relative folder downloads to its temp path', async () => {
        const relativeDir = relative(process.cwd(), TEST_DIR);
        const config = createTestMountConfig('test-download-relative', 'local-key');
        const relativeMount = await Mount.open(OWNER_ID, relativeDir, config, createGetLocalDatabase(TEST_DIR));
        await relativeMount.init();
        const relativeRootId = (await relativeMount.getRootFolder()).id;
        const data = Buffer.from('relative-bytes');
        const fileId = await seedFile(
            relativeMount,
            relativeRootId,
            'rel.db',
            'application/octet-stream',
            data.length,
            data,
        );
        const tempPath = await relativeMount.downloadToTemp(fileId, crypto.randomUUID());
        expect(readFileSync(tempPath).toString()).toBe('relative-bytes');
    });
});

describe('snapshotContainerDataDb concurrency', () => {
    let mount: Mount;
    let rootId: string;

    beforeAll(async () => {
        const config = createTestMountConfig('test-snapshot-concurrency', 'local-key');
        mount = await Mount.open(OWNER_ID, TEST_DIR, config, createGetLocalDatabase(TEST_DIR));
        await mount.init();
        rootId = (await mount.getRootFolder()).id;
    });

    test('concurrent snapshots serialize: one versions folder, no clobbered files', async () => {
        const container = await mount.createFolder(rootId, 'snap-container');
        const data = Buffer.from('container-data-db-bytes');
        await seedFile(mount, container, 'data.db', 'application/octet-stream', data.length, data);

        // Without the container lock these race on creating the versions folder and the
        // timestamped copy, producing duplicate versions folders or a duplicate-name
        // insert. snapshotContainerDataDb self-locks, so they serialize cleanly.
        const results = await Promise.all(
            Array.from({ length: 5 }, () => snapshotContainerDataDb(mount, container, DEFAULT_RETENTION)),
        );

        const children = await mount.listFolder(container);
        expect(children.filter((c) => c.name === VERSIONS_FOLDER_NAME)).toHaveLength(1);

        const versions = await mount.getChildByName(container, VERSIONS_FOLDER_NAME);
        const snaps = versions ? await mount.listFolder(versions.id) : [];
        expect(snaps.length).toBeGreaterThanOrEqual(1);
        // Everything left in versions/ is a snapshot one of the calls returned, so no garbage.
        for (const s of snaps) expect(results.map((r) => r.id)).toContain(s.id);
        for (const r of results) expect(r.name).toMatch(SNAPSHOT_NAME_FORMAT);
    });

    test('a version copied from the stored object carries the size and hash of its bytes', async () => {
        const container = await mount.createFolder(rootId, 'snap-hash');
        const data = Buffer.from('stored-data-db-bytes');
        await seedFile(mount, container, 'data.db', 'application/octet-stream', data.length, data);

        const version = await snapshotContainerDataDb(mount, container, DEFAULT_RETENTION);

        expect(await (await mount.readFile(version.id))?.text()).toBe('stored-data-db-bytes');
        expect(version.size).toBe(data.length);
        expect(version.hash).toBe(sha256('stored-data-db-bytes'));
    });
});

describe('replaceContainerDataDb', () => {
    let mount: Mount;
    let rootId: string;

    beforeAll(async () => {
        const config = createTestMountConfig('test-replace-datadb', 'local-key');
        mount = await Mount.open(OWNER_ID, TEST_DIR, config, createGetLocalDatabase(TEST_DIR));
        await mount.init();
        rootId = (await mount.getRootFolder()).id;
    });

    test('replaces the bytes of data.db under the same row', async () => {
        const container = await mount.createFolder(rootId, 'replace-container');
        const dataDbId = await seedFile(mount, container, 'data.db', 'application/x-sqlite3', 3, Buffer.from('old'));
        const sourcePath = join(TEST_DIR, 'replace-source.db');
        await Bun.write(sourcePath, 'restored-bytes');

        await replaceContainerDataDb(mount, container, sourcePath);
        const dataDb = await mount.getChildByName(container, 'data.db');
        expect(dataDb?.id).toBe(dataDbId);
        expect(dataDb?.size).toBe('restored-bytes'.length);
        expect(await (await mount.readFile(dataDbId))?.text()).toBe('restored-bytes');
    });
});

describe('Mount (local-key storage)', () => {
    let mount: Mount;
    let rootId: string;
    // Passes every call through until a test parks its writes.
    let fault: FaultStorage;

    beforeAll(async () => {
        const config = createTestMountConfig('test-local-key', 'local-key');
        fault = new FaultStorage(new LocalStorage(join(TEST_DIR, 'mounts', config.id)));
        const db = await openMountMetadata(createGetLocalDatabase(TEST_DIR), config.id);
        mount = new Mount(OWNER_ID, TEST_DIR, config, db, fault);
        await mount.init();
        rootId = (await mount.getRootFolder()).id;
    });

    test('root folder is created on init', async () => {
        const root = await mount.getRootFolder();
        expect(root.id).toBe(rootId);
        expect(root.name).toBe('Drive');
        expect(root.type).toBe('folder');
        expect(root.parentId).toBeNull();
    });

    test('create and list folder', async () => {
        const folderId = await mount.createFolder(rootId, 'Documents');
        const folder = await mount.getPath(folderId);
        expect(folder?.parentId).toBe(rootId);
        expect(folder?.name).toBe('Documents');
        expect(folder?.type).toBe('folder');

        const children = await mount.listFolder(rootId);
        expect(children.some((c) => c.id === folderId)).toBe(true);
    });

    test('create file stores data', async () => {
        const data = Buffer.from('file content');
        const fileId = await seedFile(mount, rootId, 'test.txt', 'text/plain', data.length, data);
        const file = await mount.getPath(fileId);
        expect(file?.parentId).toBe(rootId);
        expect(file?.name).toBe('test.txt');
        expect(file?.type).toBe('file');
        expect(file?.size).toBe(12);

        const content = await mount.readFile(fileId);
        expect(content?.size).toBe(12);
        expect(await content?.text()).toBe('file content');
    });

    test('duplicate name throws 409', async () => {
        await mount.createFolder(rootId, 'UniqueFolder');
        expect(await statusOf(mount.createFolder(rootId, 'UniqueFolder'))).toBe(409);
    });

    test('case-insensitive duplicate name throws 409', async () => {
        await mount.createFolder(rootId, 'CaseSensitive');
        expect(await statusOf(mount.createFolder(rootId, 'casesensitive'))).toBe(409);
    });

    // Id-keyed backends keep SQLite's ASCII-only fold: non-ASCII case pairs are distinct
    // files (unique storage keys, no disk aliasing). Only path-based mounts fold stricter.
    test('non-ASCII case pair is allowed on id-keyed storage', async () => {
        const folderId = await mount.createFolder(rootId, 'UnicodePair');
        await seedFile(mount, folderId, 'É.txt', 'text/plain', 1, Buffer.from('a'));
        const secondId = await seedFile(mount, folderId, 'é.txt', 'text/plain', 1, Buffer.from('b'));
        expect((await mount.getPath(secondId))?.name).toBe('é.txt');
    });

    test('rename path', async () => {
        const folderId = await mount.createFolder(rootId, 'OldName');
        await mount.updatePath(folderId, { name: 'NewName' });
        const folder = await mount.getPath(folderId);
        expect(folder?.name).toBe('NewName');
    });

    test('updatePath returns the updated row', async () => {
        const srcId = await mount.createFolder(rootId, 'ReturnSrc');
        const dstId = await mount.createFolder(rootId, 'ReturnDst');
        const fileId = await seedFile(mount, srcId, 'moved.txt', 'text/plain', 1, Buffer.from('a'));
        const moved = await mount.updatePath(fileId, { name: 'renamed.txt', parentId: dstId });
        expect(moved.name).toBe('renamed.txt');
        expect(moved.parentId).toBe(dstId);
    });

    test('a sharing change leaves Modified and a hashless etag alone, and a details change moves them', async () => {
        const fileId = await seedFile(mount, rootId, 'shared.txt', 'text/plain', 1, Buffer.from('s'));
        mount.db.update(paths).set({ hash: null }).where(eq(paths.id, fileId)).run();
        const modified = new Date('2020-01-01T00:00:00Z');
        const before = await mount.updatePath(fileId, { updatedAt: modified });
        const shared = await mount.updatePath(fileId, {
            acl: [{ id: testRef('reader@other.example'), read: true, write: false }],
            visibility: 'link',
            visibilityExpiresAt: new Date('2099-01-01T00:00:00Z'),
            sharingRestricted: true,
        });
        expect(shared.updatedAt).toEqual(modified);
        expect(computeEtag(shared)).toBe(computeEtag(before));
        const edited = await mount.updatePath(fileId, { details: { width: 1 } });
        expect(edited.updatedAt.getTime()).toBeGreaterThan(modified.getTime());
        expect(computeEtag(edited)).not.toBe(computeEtag(before));
    });

    test('an update of a path deleted for good answers 404', async () => {
        const fileId = await seedFile(mount, rootId, 'gone.txt', 'text/plain', 1, Buffer.from('g'));
        await mount.deletePath(fileId);
        expect(await statusOf(mount.updatePath(fileId, { thumbnail: 'gone.webp' }))).toBe(404);
        expect(await statusOf(mount.updatePath(fileId, { name: 'renamed.txt' }))).toBe(404);
    });

    test('delete file', async () => {
        const data = Buffer.from('to delete');
        const fileId = await seedFile(mount, rootId, 'deleteme.txt', 'text/plain', data.length, data);
        await mount.deletePath(fileId);
        const file = await mount.getPath(fileId);
        expect(file).toBeNull();
    });

    test('delete folder deletes children', async () => {
        const folderId = await mount.createFolder(rootId, 'ParentToDelete');
        const childId = await mount.createFolder(folderId, 'ChildFolder');
        const data = Buffer.from('child file');
        const fileId = await seedFile(mount, childId, 'child.txt', 'text/plain', data.length, data);
        const objectPath = join(mount.dataDir, buildStorageKey(fileId, 'child.txt'));
        expect(existsSync(objectPath)).toBe(true);

        await mount.deletePath(folderId);
        expect(await mount.getPath(folderId)).toBeNull();
        expect(await mount.getPath(childId)).toBeNull();
        expect(await mount.getPath(fileId)).toBeNull();
        expect(existsSync(objectPath)).toBe(false);
    });

    test('a delete of a deep tree takes every row and the object of the file at every level', async () => {
        const top = await mount.createFolder(rootId, 'DeepToDelete');
        const folders = [top];
        const files: string[] = [];
        for (let level = 0; level < 5; level++) {
            const folder = folders[level];
            for (const name of ['a.txt', 'b.txt']) {
                files.push(await seedFile(mount, folder, name, 'text/plain', 1, Buffer.from(name)));
            }
            folders.push(await mount.createFolder(folder, `level-${level}`));
        }
        const objects = files.map((id, i) => join(mount.dataDir, buildStorageKey(id, i % 2 ? 'b.txt' : 'a.txt')));
        expect(objects.every((object) => existsSync(object))).toBe(true);
        const rootSize = (await mount.getRootFolder()).size;

        await mount.deletePath(top);

        for (const id of [...folders, ...files]) expect(await mount.getPath(id)).toBeNull();
        expect(objects.some((object) => existsSync(object))).toBe(false);
        expect((await mount.getRootFolder()).size).toBe(rootSize - files.length);
    });

    test('breadcrumb returns full path', async () => {
        const folderId = await mount.createFolder(rootId, 'BreadcrumbParent');
        const childId = await mount.createFolder(folderId, 'BreadcrumbChild');
        const crumbs = await mount.getBreadcrumb(childId);
        expect(crumbs.length).toBe(3);
        expect(crumbs[0].name).toBe('Drive');
        expect(crumbs[1].name).toBe('BreadcrumbParent');
        expect(crumbs[2].name).toBe('BreadcrumbChild');
    });

    test('breadcrumbs for many ids match one getBreadcrumb per id, in input order', async () => {
        const folderId = await mount.createFolder(rootId, 'CrumbsParent');
        const siblingA = await mount.createFolder(folderId, 'CrumbsA');
        const data = Buffer.from('b');
        const siblingB = await seedFile(mount, folderId, 'crumbs-b.txt', 'text/plain', data.length, data);
        const ids = [siblingB, rootId, 'missing-id', siblingA, folderId];

        const single = await Promise.all(ids.map((id) => mount.getBreadcrumb(id)));
        expect(await mount.getBreadcrumbs(ids)).toEqual(single);
        expect(single[2]).toEqual([]);
        expect(await mount.getBreadcrumbs([])).toEqual([]);
    });

    test('writeFileFromTemp updates size', async () => {
        const fileId = await mount.touchFile(rootId, 'sized.txt', 'text/plain');
        await overwriteFile(mount, fileId, Buffer.from('updated content'));
        const file = await mount.getPath(fileId);
        expect(file?.size).toBe(15);
    });

    // The row keeps updatedAt in whole seconds, so an answer built from the clock would differ from a later read.
    test('an overwrite answers the row it committed, the one a fresh read gives', async () => {
        const fileId = await mount.touchFile(rootId, 'committed.txt', 'text/plain');
        const committed = await overwriteFile(mount, fileId, Buffer.from('committed content'));
        expect(committed).toEqual(await mount.getActivePath(fileId));
    });

    // Two editors save from one version: the first lands, the second must not overwrite it unseen.
    test('of two overwrites from one version the second answers 412 and keeps the first one', async () => {
        const fileId = await seedFile(mount, rootId, 'two-editors.txt', 'text/plain', 4, Buffer.from('base'));
        const base = computeEtag(await mount.getActivePath(fileId));
        const first = await overwriteFile(mount, fileId, Buffer.from('first'), base);
        expect(first).toMatchObject({ size: 5, hash: sha256('first') });

        const stale = await rejectionOf(overwriteFile(mount, fileId, Buffer.from('second!'), base));
        expect(stale).toBeInstanceOf(StaleWriteError);
        expect(stale).toMatchObject({ status: 412, currentEtag: computeEtag(first) });
        expect(await (await mount.readFile(fileId))?.text()).toBe('first');
        expect(await mount.getPath(fileId)).toMatchObject({ size: 5, hash: sha256('first') });
    });

    test('writeFileFromTemp refuses a file trashed with its folder and keeps its bytes', async () => {
        const folderId = await mount.createFolder(rootId, 'TrashedWithFolder');
        const fileId = await seedFile(mount, folderId, 'inside.txt', 'text/plain', 3, Buffer.from('old'));
        await mount.trashPath(folderId);
        expect(await rejectionOf(overwriteFile(mount, fileId, Buffer.from('new')))).toMatchObject({
            status: 404,
            message: 'File is in trash',
        });
        expect(await (await mount.readFile(fileId))?.text()).toBe('old');
        expect(await mount.getPath(fileId)).toMatchObject({ size: 3, hash: sha256('old') });
    });

    test('a plain overwrite queued while its folder is trashed writes nothing', async () => {
        const folderId = await mount.createFolder(rootId, 'TrashedWhileQueued');
        const fileId = await seedFile(mount, folderId, 'inside.txt', 'text/plain', 3, Buffer.from('old'));
        const hold = Promise.withResolvers<void>();
        const held = mount.withPathLock(fileId, () => hold.promise);
        const write = overwriteFile(mount, fileId, Buffer.from('new'));
        await mount.trashPath(folderId);
        hold.resolve();
        await held;

        expect(await rejectionOf(write)).toMatchObject({ status: 404, message: 'File is in trash' });
        expect(await (await mount.readFile(fileId))?.text()).toBe('old');
        expect(await mount.getPath(fileId)).toMatchObject({ size: 3, hash: sha256('old') });
    });

    test('an overwrite whose folder is trashed mid-upload lands in the trashed file and answers its row', async () => {
        const folderId = await mount.createFolder(rootId, 'TrashedMidUpload');
        const fileId = await seedFile(mount, folderId, 'inside.txt', 'text/plain', 3, Buffer.from('old'));
        fault.parkWrites = true;
        try {
            const write = overwriteFile(mount, fileId, Buffer.from('newer'));
            await fault.waitForParked(() => true);
            // Held only now: waitForParked's deadline reads Date.now, which a held clock stops.
            const trashedAt = holdClockOnWholeSecond();
            await mount.trashPath(folderId);
            await fault.releaseOldestParked();
            const committed = await write;
            expect(committed).toMatchObject({ id: fileId, size: 5, hash: sha256('newer') });
            expect(committed.trashedAt).toEqual(trashedAt);
        } finally {
            fault.parkWrites = false;
        }
        expect(await (await mount.readFile(fileId))?.text()).toBe('newer');
        expect(await mount.getPath(fileId)).toMatchObject({ size: 5, hash: sha256('newer') });
    });

    test('getChildByName is case-insensitive', async () => {
        const folderId = await mount.createFolder(rootId, 'FindMe');
        const found = await mount.getChildByName(rootId, 'findme');
        expect(found?.name).toBe('FindMe');
        expect(found?.id).toBe(folderId);
    });

    test('touchFile creates empty file', async () => {
        const fileId = await mount.touchFile(rootId, 'empty.txt', 'text/plain');
        const file = await mount.getPath(fileId);
        expect(file?.name).toBe('empty.txt');
        expect(file?.size).toBe(0);
    });

    test('getFileTotals adds up the file sizes and counts the files', async () => {
        const before = await mount.getFileTotals();
        await seedFile(mount, rootId, 'totals.txt', 'text/plain', 6, Buffer.from('totals'));
        const after = await mount.getFileTotals();
        expect(after.totalSize - before.totalSize).toBe(6);
        expect(after.fileCount - before.fileCount).toBe(1);
    });
});

describe('Mount (local path-based storage)', () => {
    let mount: Mount;
    let rootId: string;

    beforeAll(async () => {
        const config = createTestMountConfig('test-local', 'local');
        mount = await Mount.open(OWNER_ID, TEST_DIR, config, createGetLocalDatabase(TEST_DIR));
        await mount.init();
        rootId = (await mount.getRootFolder()).id;
    });

    // A backup's own Mount of a disabled mount and the drive's Mount after an enable are two objects over one folder.
    test("a second Mount over the same folder waits on the first one's path and tree locks", async () => {
        const twin = await Mount.open(
            OWNER_ID,
            TEST_DIR,
            createTestMountConfig('test-local', 'local'),
            createGetLocalDatabase(TEST_DIR),
        );
        const order: string[] = [];
        const release = Promise.withResolvers<void>();
        const held = mount.withPathLock(rootId, () =>
            mount.withTreeShared(async () => {
                order.push('first');
                await release.promise;
                order.push('first done');
            }),
        );
        const tried = await twin.tryWithPathLock(rootId, async () => 'ran');
        const path = twin.withPathLock(rootId, async () => order.push('path'));
        const tree = twin.withTreeExclusive(async () => order.push('tree'));
        // A failed expect must still release: the locks are the folder's, shared with the rest of the file.
        try {
            await eventLoopTurn();
            expect(tried).toBeNull();
            expect(order).toEqual(['first']);
        } finally {
            release.resolve();
        }
        await Promise.all([held, path, tree]);
        expect(order.slice(0, 2)).toEqual(['first', 'first done']);
        expect(order.slice(2).sort()).toEqual(['path', 'tree']);
    });

    test('create folder creates physical directory', async () => {
        const folderId = await mount.createFolder(rootId, 'PhysicalFolder');
        expect(existsSync(join(mount.dataDir, 'PhysicalFolder'))).toBe(true);

        const folder = await mount.getPath(folderId);
        expect(folder?.name).toBe('PhysicalFolder');
    });

    test('create nested folder creates physical subdirectory', async () => {
        const parentId = await mount.createFolder(rootId, 'Level1');
        await mount.createFolder(parentId, 'Level2');
        expect(existsSync(join(mount.dataDir, 'Level1', 'Level2'))).toBe(true);
    });

    test('create file stores data at correct path', async () => {
        const folderId = await mount.createFolder(rootId, 'FileFolder');
        const data = Buffer.from('path-based content');
        const fileId = await seedFile(mount, folderId, 'doc.txt', 'text/plain', data.length, data);
        expect(existsSync(join(mount.dataDir, 'FileFolder', 'doc.txt'))).toBe(true);

        const content = await mount.readFile(fileId);
        expect(content?.size).toBe(data.length);
        expect(await content?.text()).toBe('path-based content');
    });

    test('rename folder renames physical directory', async () => {
        const folderId = await mount.createFolder(rootId, 'RenameMe');
        await seedFile(mount, folderId, 'inside.txt', 'text/plain', 5, Buffer.from('hello'));
        expect(existsSync(join(mount.dataDir, 'RenameMe'))).toBe(true);

        await mount.updatePath(folderId, { name: 'Renamed' });
        expect(existsSync(join(mount.dataDir, 'RenameMe'))).toBe(false);
        expect(existsSync(join(mount.dataDir, 'Renamed'))).toBe(true);
        expect(existsSync(join(mount.dataDir, 'Renamed', 'inside.txt'))).toBe(true);
    });

    test('move file between folders updates physical location', async () => {
        const srcFolder = await mount.createFolder(rootId, 'Source');
        const dstFolder = await mount.createFolder(rootId, 'Destination');
        const data = Buffer.from('movable');
        const fileId = await seedFile(mount, srcFolder, 'move.txt', 'text/plain', data.length, data);
        expect(existsSync(join(mount.dataDir, 'Source', 'move.txt'))).toBe(true);

        await mount.updatePath(fileId, { parentId: dstFolder });
        expect(existsSync(join(mount.dataDir, 'Source', 'move.txt'))).toBe(false);
        expect(existsSync(join(mount.dataDir, 'Destination', 'move.txt'))).toBe(true);
    });

    test('a rename the disk refuses leaves the row on the old name, so a trash moves the right bytes', async () => {
        const folderId = await mount.createFolder(rootId, 'RenameRefused');
        const fileId = await seedFile(mount, folderId, 'A.txt', 'text/plain', 5, Buffer.from('alpha'));
        const spy = spyOn(mount.storage, 'rename').mockImplementation(async () => {
            throw new Error('EIO');
        });
        try {
            expect((await rejectionOf(mount.updatePath(fileId, { name: 'B.txt' }))).message).toContain('EIO');
        } finally {
            spy.mockRestore();
        }

        expect((await mount.getPath(fileId))?.name).toBe('A.txt');
        expect(await (await mount.readFile(fileId))?.text()).toBe('alpha');
        await mount.trashPath(fileId);
        expect(readFileSync(join(mount.dataDir, '.trash', buildStorageKey(fileId, 'A.txt')), 'utf8')).toBe('alpha');
    });

    // A move shifts the folder sizes in the transaction of its row write, so a failing shift is a failed move.
    test('a move whose size shift fails moves neither the row nor the bytes', async () => {
        const fromId = await mount.createFolder(rootId, 'ShiftFailFrom');
        const toId = await mount.createFolder(rootId, 'ShiftFailTo');
        const fileId = await seedFile(mount, fromId, 'shifted.txt', 'text/plain', 5, Buffer.from('shift'));

        await withFailingWrite(mount, 'UPDATE OF size ON paths', async () => {
            expect(await rejectionOf(mount.updatePath(fileId, { parentId: toId }))).toMatchObject({
                cause: { message: 'disk I/O error' },
            });
        });

        expect((await mount.getPath(fileId))?.parentId).toBe(fromId);
        expect(existsSync(join(mount.dataDir, 'ShiftFailTo', 'shifted.txt'))).toBe(false);
        expect(await (await mount.readFile(fileId))?.text()).toBe('shift');
    });

    // A trash and a restore shift the folder sizes in the transaction of their row write, as a move does.
    test.each(['trash', 'restore'] as const)(
        'a %s whose size shift fails changes neither the row nor the bytes',
        async (op) => {
            const fromId = await mount.createFolder(rootId, `SizeFailFrom-${op}`);
            const fileId = await seedFile(mount, fromId, 'sized.txt', 'text/plain', 5, Buffer.from('sized'));
            if (op === 'restore') await mount.trashPath(fileId);
            const key = await mount.getStorageKey(fileId);

            await withFailingWrite(mount, 'UPDATE OF size ON paths', async () => {
                expect(
                    await rejectionOf(op === 'trash' ? mount.trashPath(fileId) : mount.restorePath(fileId)),
                ).toMatchObject({
                    cause: { message: 'disk I/O error' },
                });
            });

            const row = await mount.getPath(fileId);
            expect(row?.parentId).toBe(op === 'trash' ? fromId : rootId);
            expect(Boolean(row?.trashedAt)).toBe(op === 'restore');
            expect(await mount.getStorageKey(fileId)).toBe(key);
            expect(readFileSync(join(mount.dataDir, key), 'utf8')).toBe('sized');
        },
    );

    test('a move into its own subfolder answers 400 and moves nothing', async () => {
        const folderId = await mount.createFolder(rootId, 'MoveIntoSelf');
        const childId = await mount.createFolder(folderId, 'Child');

        expect(await statusOf(mount.updatePath(folderId, { parentId: childId }))).toBe(400);

        expect((await mount.getPath(folderId))?.parentId).toBe(rootId);
        expect(existsSync(join(mount.dataDir, 'MoveIntoSelf', 'Child'))).toBe(true);
    });

    test('delete folder removes physical directory', async () => {
        const folderId = await mount.createFolder(rootId, 'DeletePhysical');
        await seedFile(mount, folderId, 'file.txt', 'text/plain', 3, Buffer.from('abc'));
        expect(existsSync(join(mount.dataDir, 'DeletePhysical'))).toBe(true);

        await mount.deletePath(folderId);
        expect(existsSync(join(mount.dataDir, 'DeletePhysical'))).toBe(false);
        expect(await mount.getPath(folderId)).toBeNull();
    });

    test('delete folder removes descendant DB entries', async () => {
        const folderId = await mount.createFolder(rootId, 'DeepDelete');
        const subId = await mount.createFolder(folderId, 'Sub');
        const fileId = await seedFile(mount, subId, 'deep.txt', 'text/plain', 4, Buffer.from('deep'));

        await mount.deletePath(folderId);
        expect(await mount.getPath(subId)).toBeNull();
        expect(await mount.getPath(fileId)).toBeNull();
    });

    test('a create into a deleted folder answers 404 and leaves the root file of that name', async () => {
        const rootFileId = await seedFile(mount, rootId, 'notes.txt', 'text/plain', 9, Buffer.from('root-text'));
        const folderId = await mount.createFolder(rootId, 'DeletedParent');
        await mount.deletePath(folderId);

        expect(await statusOf(seedFile(mount, folderId, 'notes.txt', 'text/plain', 6, Buffer.from('orphan')))).toBe(
            404,
        );
        expect(await (await mount.readFile(rootFileId))?.text()).toBe('root-text');
    });

    test('duplicate name in same folder throws 409', async () => {
        await mount.createFolder(rootId, 'Unique');
        expect(await statusOf(mount.createFolder(rootId, 'Unique'))).toBe(409);
    });

    test('same name in different folders is allowed', async () => {
        const a = await mount.createFolder(rootId, 'FolderA');
        const b = await mount.createFolder(rootId, 'FolderB');
        await seedFile(mount, a, 'same.txt', 'text/plain', 1, Buffer.from('a'));
        await seedFile(mount, b, 'same.txt', 'text/plain', 1, Buffer.from('b'));

        const fileA = await mount.getChildByName(a, 'same.txt');
        const fileB = await mount.getChildByName(b, 'same.txt');
        expect(await (fileA && (await mount.readFile(fileA.id))?.text())).toBe('a');
        expect(await (fileB && (await mount.readFile(fileB.id))?.text())).toBe('b');
        expect(fileA?.id).not.toBe(fileB?.id);
    });

    // A lookup compares as the unique index does, which folds ASCII case only, so it reads one row in a big folder.
    test('getChildByName folds ASCII case only', async () => {
        const folderId = await mount.createFolder(rootId, 'UnicodeLookup');
        const fileId = await seedFile(mount, folderId, 'Übung.TXT', 'text/plain', 1, Buffer.from('u'));
        expect((await mount.getChildByName(folderId, 'Übung.txt'))?.id).toBe(fileId);
        expect(await mount.getChildByName(folderId, 'übung.txt')).toBeNull();
    });
});

describe('Upload queue gating', () => {
    // createMountConfig passes a settings s3Config through whatever the storage type is, and
    // TeamHome.updateMount accepts one on a local mount. A write-behind queue over a LocalStorage
    // backend would reroute every container write through staging, so the type is what decides.
    test('a local mount carrying an s3Config gets no upload queue', async () => {
        const config = {
            ...createTestMountConfig('test-local-stale-s3', 'local'),
            s3Config: {
                endpoint: 'http://127.0.0.1:1',
                bucket: 'stale',
                accessKeyId: 'x',
                secretAccessKey: 'y',
                region: 'us-east-1',
                prefix: '',
            },
        };
        const mount = await Mount.open(OWNER_ID, TEST_DIR, config, createGetLocalDatabase(TEST_DIR));
        await mount.init();
        expect(mount.isRemote).toBe(false);
        expect(mount.uploadQueue).toBeUndefined();
        expect(existsSync(join(TEST_DIR, 'mounts', config.id, 'staging'))).toBe(false);
    });
});

describe('Name validation', () => {
    let mount: Mount;
    let rootId: string;

    beforeAll(async () => {
        const config = createTestMountConfig('test-validate', 'local');
        mount = await Mount.open(OWNER_ID, TEST_DIR, config, createGetLocalDatabase(TEST_DIR));
        await mount.init();
        rootId = (await mount.getRootFolder()).id;
    });

    test('rejects .. as folder name', async () => {
        expect((await rejectionOf(mount.createFolder(rootId, '..'))).message).toContain('Invalid file or folder name');
    });

    test('rejects . as folder name', async () => {
        expect((await rejectionOf(mount.createFolder(rootId, '.'))).message).toContain('Invalid file or folder name');
    });

    test('rejects empty name', async () => {
        expect((await rejectionOf(mount.createFolder(rootId, ''))).message).toContain('Invalid file or folder name');
    });

    test('rejects name with slash', async () => {
        expect((await rejectionOf(mount.createFolder(rootId, 'a/b'))).message).toContain('Invalid file or folder name');
    });

    test('rejects name with backslash', async () => {
        expect((await rejectionOf(mount.createFolder(rootId, 'a\\b'))).message).toContain(
            'Invalid file or folder name',
        );
    });

    test('rejects name with control character', async () => {
        expect((await rejectionOf(mount.createFolder(rootId, 'a\x01b'))).message).toContain(
            'Invalid file or folder name',
        );
    });

    test('rejects .. as file name', async () => {
        expect((await rejectionOf(mount.touchFile(rootId, '..', 'text/plain'))).message).toContain(
            'Invalid file or folder name',
        );
    });

    test('rejects .. on rename', async () => {
        const id = await mount.createFolder(rootId, 'ValidName');
        expect((await rejectionOf(mount.updatePath(id, { name: '..' }))).message).toContain(
            'Invalid file or folder name',
        );
    });

    test('rejects .trash as folder name', async () => {
        expect((await rejectionOf(mount.createFolder(rootId, '.trash'))).message).toContain('reserved name');
    });

    test('rejects .trash case-insensitively', async () => {
        expect((await rejectionOf(mount.createFolder(rootId, '.TRASH'))).message).toContain('reserved name');
        expect((await rejectionOf(mount.createFolder(rootId, '.Trash'))).message).toContain('reserved name');
    });

    test('rejects .trash compatibility-character aliases', async () => {
        // U+017F LATIN SMALL LETTER LONG S: '.traſh' is the '.trash' dir under APFS case folding,
        // though toLowerCase keeps it apart. foldName folds it onto s.
        expect((await rejectionOf(mount.createFolder(rootId, '.traſh'))).message).toContain('reserved name');
    });

    test('rejects .trash as file name', async () => {
        expect((await rejectionOf(mount.touchFile(rootId, '.trash', 'text/plain'))).message).toContain('reserved name');
    });

    test('rejects .trash on rename', async () => {
        const id = await mount.createFolder(rootId, 'NotTrash');
        expect((await rejectionOf(mount.updatePath(id, { name: '.trash' }))).message).toContain('reserved name');
    });

    test('rejects name longer than 255 bytes', async () => {
        // Must be the 400 guard, not a raw fs ENAMETOOLONG 500.
        expect((await rejectionOf(mount.createFolder(rootId, 'a'.repeat(300)))).message).toContain(
            'File or folder name too long (max 255 bytes)',
        );
    });

    test('length cap counts bytes, not characters', async () => {
        // 130 chars but 260 UTF-8 bytes — over the ENAMETOOLONG byte limit.
        expect((await rejectionOf(mount.createFolder(rootId, 'ä'.repeat(130)))).message).toContain(
            'File or folder name too long (max 255 bytes)',
        );
    });

    test('allows a 255-byte name', async () => {
        const id = await mount.createFolder(rootId, 'b'.repeat(255));
        const folder = await mount.getPath(id);
        expect(folder?.name).toBe('b'.repeat(255));
    });

    test('allows dotfiles', async () => {
        const id = await mount.touchFile(rootId, '.gitignore', 'text/plain');
        const file = await mount.getPath(id);
        expect(file?.name).toBe('.gitignore');
    });

    test('allows names with dots', async () => {
        const id = await mount.touchFile(rootId, 'archive.tar.gz', 'application/gzip');
        const file = await mount.getPath(id);
        expect(file?.name).toBe('archive.tar.gz');
    });
});

describe('getUniqueFileName', () => {
    test('suffixes (2) when no numbered sibling exists', () => {
        const used = new Set(['other.txt']);
        expect(getUniqueFileName('photo.jpg', (name) => used.has(name))).toBe('photo (2).jpg');
    });

    test('increments number for simple collision', () => {
        const used = new Set(['photo.jpg', 'photo (2).jpg']);
        expect(getUniqueFileName('photo.jpg', (name) => used.has(name))).toBe('photo (3).jpg');
    });

    test('increments existing numbered file', () => {
        const used = new Set(['photo (3).jpg', 'photo (4).jpg']);
        expect(getUniqueFileName('photo (3).jpg', (name) => used.has(name))).toBe('photo (5).jpg');
    });

    test('handles file without extension', () => {
        const used = new Set(['readme', 'readme (2)']);
        expect(getUniqueFileName('readme', (name) => used.has(name))).toBe('readme (3)');
    });

    test('finds the number after a thousand taken ones in a few checks', () => {
        const used = new Set(Array.from({ length: 1_000 }, (_, i) => `file (${i + 2}).txt`));
        let checks = 0;
        const isTaken = (name: string) => {
            checks++;
            return used.has(name);
        };
        expect(getUniqueFileName('file.txt', isTaken)).toBe('file (1002).txt');
        expect(checks).toBeLessThanOrEqual(25);
    });

    test.each([
        ['a number past ten thousand', 'Scan (20240101).pdf', 'Scan (20240104).pdf'],
        ['a number too long to count with', 'Scan (20240101093000123456).pdf', 'Scan (20240101093000123456) (4).pdf'],
    ])('%s counts on past the names that are taken', (_, name, expected) => {
        const used = new Set([name]);
        for (let i = 0; i < 2; i++) used.add(getUniqueFileName(name, (candidate) => used.has(candidate)));
        expect(getUniqueFileName(name, (candidate) => used.has(candidate))).toBe(expected);
    });

    test('dotfile has no extension — suffix goes at the end', () => {
        const used = new Set(['.trash']);
        expect(getUniqueFileName('.trash', (name) => used.has(name))).toBe('.trash (2)');
    });

    test("trims the stem so the suffixed name still fits validateName's 255 bytes", () => {
        const long = `${'\u00e9'.repeat(125)}.txt`; // 250 + 4 = 254 bytes
        const used = new Set([long]);
        const result = getUniqueFileName(long, (name) => used.has(name));
        expect(result.endsWith(' (2).txt')).toBe(true);
        expect(Buffer.byteLength(result, 'utf8')).toBeLessThanOrEqual(255);
        expect(result.startsWith('\u00e9'.repeat(120))).toBe(true);
    });
});

describe('Trash query filtering', () => {
    let mount: Mount;
    let rootId: string;

    beforeAll(async () => {
        const config = createTestMountConfig('test-trash-filter', 'local-key');
        mount = await Mount.open(OWNER_ID, TEST_DIR, config, createGetLocalDatabase(TEST_DIR));
        await mount.init();
        rootId = (await mount.getRootFolder()).id;
    });

    test('listFolder excludes trashed items', async () => {
        const data = Buffer.from('trash-test');
        const fileId = await seedFile(mount, rootId, 'trashed-file.txt', 'text/plain', data.length, data);

        // Verify it appears before trashing
        let children = await mount.listFolder(rootId);
        expect(children.some((c) => c.id === fileId)).toBe(true);

        await mount.trashPath(fileId);

        // Should no longer appear in listFolder
        children = await mount.listFolder(rootId);
        expect(children.some((c) => c.id === fileId)).toBe(false);
    });

    test('getChildByName returns null for trashed items', async () => {
        const folderId = await mount.createFolder(rootId, 'TrashChildTest');

        // Verify it's findable before trashing
        let found = await mount.getChildByName(rootId, 'TrashChildTest');
        expect(found?.name).toBe('TrashChildTest');
        expect(found?.id).toBe(folderId);

        await mount.trashPath(folderId);

        // Should no longer be found
        found = await mount.getChildByName(rootId, 'TrashChildTest');
        expect(found).toBeNull();
    });

    test('getFileTotals still counts trashed items', async () => {
        const sizeBefore = (await mount.getFileTotals()).totalSize;

        const data = Buffer.from('counted-even-when-trashed');
        const fileId = await seedFile(mount, rootId, 'counted.txt', 'text/plain', data.length, data);

        const sizeAfterCreate = (await mount.getFileTotals()).totalSize;
        expect(sizeAfterCreate).toBe(sizeBefore + data.length);

        await mount.trashPath(fileId);

        // Size should still include trashed file
        const sizeAfterTrash = (await mount.getFileTotals()).totalSize;
        expect(sizeAfterTrash).toBe(sizeAfterCreate);
    });

    test('getActivePath throws 404 for trashed items', async () => {
        const data = Buffer.from('active-test');
        const fileId = await seedFile(mount, rootId, 'active-test.txt', 'text/plain', data.length, data);

        await mount.trashPath(fileId);

        expect((await rejectionOf(mount.getActivePath(fileId))).message).toContain('File is in trash');
    });

    test('getActivePath returns active items normally', async () => {
        const data = Buffer.from('active-ok');
        const fileId = await seedFile(mount, rootId, 'active-ok.txt', 'text/plain', data.length, data);

        const result = await mount.getActivePath(fileId);
        expect(result.name).toBe('active-ok.txt');
        expect(result.id).toBe(fileId);
        expect(result.trashedAt).toBeNull();
    });

    test('getActivePath throws 404 for non-existent path', async () => {
        expect((await rejectionOf(mount.getActivePath('nonexistent-id'))).message).toContain('Path not found');
    });

    test('deletePath throws 400 when trying to delete root folder', async () => {
        expect((await rejectionOf(mount.deletePath(rootId))).message).toContain('Cannot delete root folder');
    });

    test('getPathsWithACL under a folder returns the shared paths below it, at any depth, trashed ones included', async () => {
        const acl = [{ id: testRef('reader@other.example'), read: true, write: false }];
        const folderId = await mount.createFolder(rootId, 'SharedBelow');
        const innerId = await mount.createFolder(folderId, 'Inner');
        const data = Buffer.from('shared');
        const childId = await seedFile(mount, folderId, 'child.txt', 'text/plain', data.length, data);
        const deepId = await seedFile(mount, innerId, 'deep.txt', 'text/plain', data.length, data);
        const trashedId = await seedFile(mount, innerId, 'trashed.txt', 'text/plain', data.length, data);
        const emptyId = await seedFile(mount, innerId, 'empty-acl.txt', 'text/plain', data.length, data);
        const outsideId = await seedFile(mount, rootId, 'outside.txt', 'text/plain', data.length, data);
        for (const id of [folderId, childId, deepId, trashedId, outsideId]) await mount.updatePath(id, { acl });
        await mount.updatePath(emptyId, { acl: [] });
        await mount.db.update(paths).set({ trashedAt: new Date() }).where(eq(paths.id, trashedId));

        const ids = (await mount.getPathsWithACL(folderId)).map((path) => path.id);

        expect(ids.sort()).toEqual([childId, deepId, trashedId].sort());
        expect((await mount.getPathsWithACL()).map((path) => path.id)).toContain(outsideId);
    });

    test('getPathsWithACL under a folder leaves out a shared path trashed on its own from inside it', async () => {
        const acl = [{ id: testRef('reader@other.example'), read: true, write: false }];
        const folderId = await mount.createFolder(rootId, 'SharedThenTrashed');
        const data = Buffer.from('shared');
        const keptId = await seedFile(mount, folderId, 'kept.txt', 'text/plain', data.length, data);
        const trashedId = await seedFile(mount, folderId, 'trashed.txt', 'text/plain', data.length, data);
        for (const id of [keptId, trashedId]) await mount.updatePath(id, { acl });
        await mount.trashPath(trashedId);

        expect((await mount.getPathsWithACL(folderId)).map((path) => path.id)).toEqual([keptId]);
        expect((await mount.getPathsWithACL()).map((path) => path.id)).toContain(trashedId);
    });

    describe('idsAtOrUnder', () => {
        let folderId: string;
        let deepestId: string;
        let fileId: string;
        let ownTrashId: string;
        let otherMountId: string;

        beforeAll(async () => {
            folderId = await mount.createFolder(rootId, 'AtOrUnder');
            deepestId = folderId;
            for (let depth = 1; depth <= 40; depth++) deepestId = await mount.createFolder(deepestId, `D${depth}`);
            const data = Buffer.from('under');
            fileId = await seedFile(mount, deepestId, 'deep.txt', 'text/plain', data.length, data);
            ownTrashId = await mount.createFolder(folderId, 'TrashedOnItsOwn');
            await seedFile(mount, ownTrashId, 'inside.txt', 'text/plain', data.length, data);
            await mount.trashPath(ownTrashId);
            const other = await Mount.open(
                OWNER_ID,
                TEST_DIR,
                createTestMountConfig('test-at-or-under-other', 'local-key'),
                createGetLocalDatabase(TEST_DIR),
            );
            await other.init();
            otherMountId = await other.createFolder((await other.getRootFolder()).id, 'Elsewhere');
        });

        // The walk up must keep exactly what a walk down from the folder finds, the folder itself added.
        function expectedUnder(id: string, candidates: readonly string[]): string[] {
            const below = new Set([id, ...mount.db.all<{ id: string }>(descendantIds(id)).map((row) => row.id)]);
            return candidates.filter((candidate) => below.has(candidate)).sort();
        }

        function everyId(): string[] {
            return mount.db
                .select({ id: paths.id })
                .from(paths)
                .all()
                .map((row) => row.id);
        }

        test('keeps the folder itself and the ids at any depth below it, and nothing beside it', () => {
            const candidates = [...everyId(), otherMountId, crypto.randomUUID()];
            const kept = mount.idsAtOrUnder(folderId, candidates);
            expect(kept).toContain(folderId);
            expect(kept).toContain(deepestId);
            expect(kept).toContain(fileId);
            expect(kept).not.toContain(rootId);
            expect(kept.toSorted()).toEqual(expectedUnder(folderId, candidates));
        });

        test('leaves out an id of another mount, an id with no row and a path trashed on its own from inside', () => {
            const candidates = [otherMountId, crypto.randomUUID(), ownTrashId, fileId];
            expect(mount.idsAtOrUnder(folderId, candidates)).toEqual([fileId]);
        });

        test('keeps the paths a folder took to the trash with it', async () => {
            const trashedId = await mount.createFolder(rootId, 'TrashedWhole');
            const data = Buffer.from('inside');
            const insideId = await seedFile(mount, trashedId, 'inside.txt', 'text/plain', data.length, data);
            await mount.trashPath(trashedId);
            expect(mount.idsAtOrUnder(trashedId, [trashedId, insideId]).toSorted()).toEqual(
                [trashedId, insideId].toSorted(),
            );
            expect(mount.idsAtOrUnder(folderId, [insideId])).toEqual([]);
        });

        test('under the root keeps every path of this mount', () => {
            const candidates = [...everyId(), otherMountId];
            expect(mount.idsAtOrUnder(rootId, candidates).toSorted()).toEqual(expectedUnder(rootId, candidates));
            expect(mount.idsAtOrUnder(rootId, candidates)).not.toContain(otherMountId);
        });

        test('of no ids is none', () => {
            expect(mount.idsAtOrUnder(folderId, [])).toEqual([]);
        });
    });

    test('assertUniqueName allows creating file with same name as trashed file', async () => {
        const data = Buffer.from('original');
        const fileId = await seedFile(mount, rootId, 'reusable-name.txt', 'text/plain', data.length, data);

        await mount.trashPath(fileId);

        // Should be able to create a new file with the same name
        const newData = Buffer.from('replacement');
        const newFileId = await seedFile(mount, rootId, 'reusable-name.txt', 'text/plain', newData.length, newData);
        expect(newFileId).not.toBe(fileId);

        const newFile = await mount.getPath(newFileId);
        expect(await (await mount.readFile(newFileId))?.text()).toBe('replacement');
        expect(newFile?.name).toBe('reusable-name.txt');
        expect(newFile?.trashedAt).toBeNull();
    });
});

describe('trashPath (local-key storage)', () => {
    let mount: Mount;
    let rootId: string;

    beforeAll(async () => {
        const config = createTestMountConfig('test-trash-lk', 'local-key');
        mount = await Mount.open(OWNER_ID, TEST_DIR, config, createGetLocalDatabase(TEST_DIR));
        await mount.init();
        rootId = (await mount.getRootFolder()).id;
    });

    test('trash a file sets trashedAt, trashedFrom, and parentId=root', async () => {
        const folderId = await mount.createFolder(rootId, 'TrashFileParent');
        const data = Buffer.from('trash-me');
        const fileId = await seedFile(mount, folderId, 'trash-me.txt', 'text/plain', data.length, data);
        const trashedAt = holdClockOnWholeSecond();

        const result = await mount.trashPath(fileId);
        expect(result.trashedAt).toEqual(trashedAt);
        expect(result.parentId).toBe(rootId);

        const file = await mount.getPath(fileId);
        expect(file?.trashedAt).toEqual(trashedAt);
        expect(file?.parentId).toBe(rootId);

        // Key-based storage leaves the object where it was.
        const storageFile = await mount.readFile(fileId);
        expect(await mount.getStorageKey(fileId)).toBe(buildStorageKey(fileId, 'trash-me.txt'));
        expect(await storageFile?.text()).toBe('trash-me');
        expect(await mount.getTrashedFrom(fileId)).toBe(folderId);
    });

    test('trash a file preserves acl column', async () => {
        const data = Buffer.from('acl-test');
        const fileId = await seedFile(mount, rootId, 'acl-preserve.txt', 'text/plain', data.length, data);
        const testAcl = [{ id: testRef('reader@other.example'), read: true, write: false }];
        await mount.updatePath(fileId, { acl: testAcl });

        await mount.trashPath(fileId);

        const file = await mount.getPath(fileId);
        expect(file?.acl).toEqual(testAcl);
    });

    test('trash a folder sets trashedAt on folder and all descendants', async () => {
        const folderId = await mount.createFolder(rootId, 'TrashFolderDeep');
        const subId = await mount.createFolder(folderId, 'SubFolder');
        const fileId = await seedFile(mount, subId, 'deep.txt', 'text/plain', 4, Buffer.from('deep'));
        const trashedAt = holdClockOnWholeSecond();

        await mount.trashPath(folderId);

        const folder = await mount.getPath(folderId);
        const sub = await mount.getPath(subId);
        const file = await mount.getPath(fileId);
        expect(folder?.trashedAt).toEqual(trashedAt);
        expect(sub?.trashedAt).toEqual(trashedAt);
        expect(file?.trashedAt).toEqual(trashedAt);
    });

    test('trash a folder: descendants get trashedFrom=null', async () => {
        const folderId = await mount.createFolder(rootId, 'TrashFolderDescendants');
        const childId = await seedFile(mount, folderId, 'child.txt', 'text/plain', 5, Buffer.from('child'));

        await mount.trashPath(folderId);

        // Folder itself should have trashedFrom set (it's the top-level trashed item)
        const trashList = await mount.listTrash();
        expect(trashList.map((t) => t.id)).toContain(folderId);
        expect(await mount.getTrashedFrom(folderId)).toBe(rootId);

        // Child should NOT appear in trash list (trashedFrom is null)
        const childInTrash = trashList.find((t) => t.id === childId);
        expect(childInTrash).toBeUndefined();
    });

    test('trash a folder with already-trashed child: child keeps its own trashedFrom', async () => {
        const folderId = await mount.createFolder(rootId, 'TrashNestedPrior');
        const childId = await seedFile(mount, folderId, 'nested.txt', 'text/plain', 6, Buffer.from('nested'));

        // Trash the child first
        await mount.trashPath(childId);
        expect(await mount.getTrashedFrom(childId)).toBe(folderId);

        // Now trash the folder
        await mount.trashPath(folderId);

        // Child should still appear as independently trashed in listTrash
        const trashList = await mount.listTrash();
        expect(trashList.map((t) => t.id)).toContain(childId);
    });

    test('trash root folder throws 400', async () => {
        expect((await rejectionOf(mount.trashPath(rootId))).message).toContain('Cannot trash root folder');
    });

    test('trash non-existent path throws 404', async () => {
        expect((await rejectionOf(mount.trashPath('nonexistent-id'))).message).toContain('Path not found');
    });

    test('listTrash returns only trashedFrom IS NOT NULL items, ordered by trashedAt desc', async () => {
        const config2 = createTestMountConfig('test-trash-list-lk', 'local-key');
        const mount2 = await Mount.open(OWNER_ID, TEST_DIR, config2, createGetLocalDatabase(TEST_DIR));
        await mount2.init();
        const root2 = await mount2.getRootFolder();

        const f1 = await seedFile(mount2, root2.id, 'first.txt', 'text/plain', 5, Buffer.from('first'));
        const f2 = await seedFile(mount2, root2.id, 'second.txt', 'text/plain', 6, Buffer.from('second'));

        await mount2.trashPath(f1);
        // Backdate f1's trashedAt so f2 is newer (avoids a 1s+ sleep)
        await mount2.db
            .update(paths)
            .set({ trashedAt: new Date(Date.now() - 60_000) })
            .where(eq(paths.id, f1));
        await mount2.trashPath(f2);

        const trash = await mount2.listTrash();
        expect(trash.length).toBe(2);
        // Newest first
        expect(trash[0].id).toBe(f2);
        expect(trash[1].id).toBe(f1);
    });
});

describe('trashPath (local path-based storage)', () => {
    let mount: Mount;
    let rootId: string;

    beforeAll(async () => {
        const config = createTestMountConfig('test-trash-local', 'local');
        mount = await Mount.open(OWNER_ID, TEST_DIR, config, createGetLocalDatabase(TEST_DIR));
        await mount.init();
        rootId = (await mount.getRootFolder()).id;
    });

    test('.trash directory exists after init', () => {
        expect(existsSync(join(mount.dataDir, '.trash'))).toBe(true);
    });

    test('trash a file moves to .trash/{pathId}.ext on disk', async () => {
        const folderId = await mount.createFolder(rootId, 'TrashLocalFile');
        const data = Buffer.from('local-trash');
        const fileId = await seedFile(mount, folderId, 'report.pdf', 'application/pdf', data.length, data);

        expect(existsSync(join(mount.dataDir, 'TrashLocalFile', 'report.pdf'))).toBe(true);

        await mount.trashPath(fileId);

        const expectedTrashKey = buildStorageKey(fileId, 'report.pdf');
        expect(existsSync(join(mount.dataDir, '.trash', expectedTrashKey))).toBe(true);
        expect(existsSync(join(mount.dataDir, 'TrashLocalFile', 'report.pdf'))).toBe(false);
    });

    test('trash a file updates file column and content is still readable', async () => {
        const data = Buffer.from('file-col-test');
        const fileId = await seedFile(mount, rootId, 'filecol.txt', 'text/plain', data.length, data);

        await mount.trashPath(fileId);

        const file = await mount.getPath(fileId);
        expect(file?.name).toBe('filecol.txt');
        // Content should still be readable via the updated storage path
        const content = await mount.readFile(fileId);
        expect(await mount.getStorageKey(fileId)).toBe(trashStorageKey(fileId, 'filecol.txt'));
        expect(await content?.text()).toBe('file-col-test');
    });

    test('trash a folder moves to .trash/{pathId}/ on disk', async () => {
        const folderId = await mount.createFolder(rootId, 'TrashLocalFolder');
        await seedFile(mount, folderId, 'inside.txt', 'text/plain', 5, Buffer.from('inner'));

        expect(existsSync(join(mount.dataDir, 'TrashLocalFolder'))).toBe(true);

        await mount.trashPath(folderId);

        // Folder should be at .trash/{folderId} (no extension for folders)
        const expectedTrashKey = buildStorageKey(folderId, 'TrashLocalFolder');
        expect(existsSync(join(mount.dataDir, '.trash', expectedTrashKey))).toBe(true);
        expect(existsSync(join(mount.dataDir, 'TrashLocalFolder'))).toBe(false);
        // Content should still be inside
        expect(existsSync(join(mount.dataDir, '.trash', expectedTrashKey, 'inside.txt'))).toBe(true);
    });

    test('trash a folder: descendants file columns unchanged', async () => {
        const folderId = await mount.createFolder(rootId, 'TrashDescFile');
        const childId = await seedFile(mount, folderId, 'child.txt', 'text/plain', 5, Buffer.from('child'));

        await mount.trashPath(folderId);

        // Only the trash root's file column moves; the child's resolves through it.
        const fileColumn = mount.db.select({ file: paths.file }).from(paths).where(eq(paths.id, childId)).get()?.file;
        expect(fileColumn).toBe('child.txt');
        expect(await (await mount.readFile(childId))?.text()).toBe('child');
    });

    test('after trash, create new file with same name: no collision on disk', async () => {
        const folderId = await mount.createFolder(rootId, 'TrashCollision');
        const data1 = Buffer.from('original');
        const file1Id = await seedFile(mount, folderId, 'same.txt', 'text/plain', data1.length, data1);

        await mount.trashPath(file1Id);

        const data2 = Buffer.from('replacement');
        const file2Id = await seedFile(mount, folderId, 'same.txt', 'text/plain', data2.length, data2);

        // Both should be accessible
        const content1 = await mount.readFile(file1Id);
        const content2 = await mount.readFile(file2Id);
        expect(await mount.getStorageKey(file1Id)).toBe(trashStorageKey(file1Id, 'same.txt'));
        expect(await mount.getStorageKey(file2Id)).toBe('TrashCollision/same.txt');
        expect(await content1?.text()).toBe('original');
        expect(await content2?.text()).toBe('replacement');
    });

    test('trash a file: trashedAt, trashedFrom, parentId set correctly', async () => {
        const folderId = await mount.createFolder(rootId, 'TrashLocalMeta');
        const data = Buffer.from('meta-test');
        const fileId = await seedFile(mount, folderId, 'meta.txt', 'text/plain', data.length, data);
        const trashedAt = holdClockOnWholeSecond();

        const result = await mount.trashPath(fileId);
        expect(result.trashedAt).toEqual(trashedAt);
        expect(result.parentId).toBe(rootId);
        expect(await mount.getTrashedFrom(fileId)).toBe(folderId);
    });

    // The P1 trash-wipe alias: a user folder named .trash would resolve to the REAL trash dir
    // (data/.trash), so deleting it deleted every trashed file's bytes. Reserved in validateName.
    test('no user path can alias the real trash dir — trashed bytes survive', async () => {
        const data = Buffer.from('must-survive');
        const fileId = await seedFile(mount, rootId, 'survive.txt', 'text/plain', data.length, data);
        await mount.trashPath(fileId);
        const trashKey = buildStorageKey(fileId, 'survive.txt');
        expect(existsSync(join(mount.dataDir, '.trash', trashKey))).toBe(true);

        expect((await rejectionOf(mount.createFolder(rootId, '.trash'))).message).toContain('reserved name');
        expect((await rejectionOf(mount.createFolder(rootId, '.Trash'))).message).toContain('reserved name');

        expect(existsSync(join(mount.dataDir, '.trash', trashKey))).toBe(true);
        const restored = await mount.restorePath(fileId);
        expect(await (await mount.readFile(restored.id))?.text()).toBe('must-survive');
    });

    // A row write lost after the rename left a live row whose bytes sat in .trash/, and the next trash hit ENOTEMPTY.
    test('a trash whose row write fails puts the bytes back', async () => {
        const data = Buffer.from('stays-live');
        const fileId = await seedFile(mount, rootId, 'row-fails.txt', 'text/plain', data.length, data);

        await withFailingWrite(mount, 'UPDATE OF trashedAt ON paths', async () => {
            expect((await rejectionOf(mount.trashPath(fileId))).message).toContain('disk I/O error');
        });

        expect((await mount.getPath(fileId))?.trashedAt).toBeNull();
        expect(existsSync(join(mount.dataDir, 'row-fails.txt'))).toBe(true);
        expect(existsSync(join(mount.dataDir, '.trash', buildStorageKey(fileId, 'row-fails.txt')))).toBe(false);
    });

    // A folder's row and the rows inside it change together, or a kill between them would leave a folder back in Drive
    // whose files still count as trashed.
    test.each(['trash', 'restore'] as const)(
        'a %s that fails on a row inside the folder changes nothing',
        async (kind) => {
            const folderId = await mount.createFolder(rootId, `InsideFails-${kind}`);
            const fileId = await seedFile(mount, folderId, 'inside.txt', 'text/plain', 6, Buffer.from('inside'));
            if (kind === 'restore') await mount.trashPath(folderId);
            const before = [await mount.getPath(folderId), await mount.getPath(fileId)];

            await withFailingWrite(mount, `UPDATE OF trashedAt ON paths WHEN old.id = '${fileId}'`, async () => {
                const act = kind === 'trash' ? mount.trashPath(folderId) : mount.restorePath(folderId);
                expect(await rejectionOf(act)).toMatchObject({ cause: { message: 'disk I/O error' } });
            });

            expect([await mount.getPath(folderId), await mount.getPath(fileId)]).toEqual(before);
            expect(await (await mount.readFile(fileId))?.text()).toBe('inside');
        },
    );

    test('a trash over a stale folder at its trash key succeeds and keeps that folder aside', async () => {
        const folderId = await mount.createFolder(rootId, 'Stale.eigensheets');
        await seedFile(mount, folderId, 'data.db', 'application/octet-stream', 5, Buffer.from('newer'));
        const trashKey = buildStorageKey(folderId, 'Stale.eigensheets');
        const stale = join(mount.dataDir, '.trash', trashKey);
        mkdirSync(stale);
        writeFileSync(join(stale, 'data.db'), 'older');

        await mount.trashPath(folderId);

        expect(readFileSync(join(stale, 'data.db'), 'utf8')).toBe('newer');
        const aside = readdirSync(join(mount.dataDir, '.trash')).filter((name) => name.startsWith(`${trashKey}.`));
        expect(aside).toHaveLength(1);
        expect(readFileSync(join(mount.dataDir, '.trash', aside[0], 'data.db'), 'utf8')).toBe('older');

        const restored = await mount.restorePath(folderId);
        expect(readFileSync(join(mount.dataDir, restored.name, 'data.db'), 'utf8')).toBe('newer');
    });

    test('a trash over a stale file at its trash key keeps that file aside', async () => {
        const fileId = await seedFile(mount, rootId, 'stale.txt', 'text/plain', 5, Buffer.from('newer'));
        const trashKey = buildStorageKey(fileId, 'stale.txt');
        writeFileSync(join(mount.dataDir, '.trash', trashKey), 'older');

        await mount.trashPath(fileId);

        expect(await (await mount.readFile(fileId))?.text()).toBe('newer');
        const aside = readdirSync(join(mount.dataDir, '.trash')).filter((name) => name.startsWith(`${trashKey}.`));
        expect(aside).toHaveLength(1);
        expect(readFileSync(join(mount.dataDir, '.trash', aside[0]), 'utf8')).toBe('older');
    });

    test('a second trash of a trashed item is refused and keeps its original folder', async () => {
        const folderId = await mount.createFolder(rootId, 'TrashTwice');
        const fileId = await seedFile(mount, folderId, 'twice.txt', 'text/plain', 5, Buffer.from('twice'));

        await mount.trashPath(fileId);
        expect(await statusOf(mount.trashPath(fileId))).toBe(404);

        const restored = await mount.restorePath(fileId);
        expect(restored.parentId).toBe(folderId);
        expect(await (await mount.readFile(fileId))?.text()).toBe('twice');
    });

    // Such as after a metadata.db put back from before the trash.
    test('a trash whose bytes already sit at the trash key writes the row', async () => {
        const fileId = await seedFile(mount, rootId, 'crashed.txt', 'text/plain', 7, Buffer.from('crashed'));
        const trashKey = buildStorageKey(fileId, 'crashed.txt');
        renameSync(join(mount.dataDir, 'crashed.txt'), join(mount.dataDir, '.trash', trashKey));

        await mount.trashPath(fileId);

        expect(readdirSync(join(mount.dataDir, '.trash')).filter((name) => name.startsWith(`${trashKey}.`))).toEqual(
            [],
        );
        const restored = await mount.restorePath(fileId);
        expect(await (await mount.readFile(restored.id))?.text()).toBe('crashed');
    });

    test('a trash after a failed row write whose move-back failed too finishes that trash', async () => {
        const folderId = await mount.createFolder(rootId, 'MoveBackFails');
        const fileId = await seedFile(mount, folderId, 'stuck.txt', 'text/plain', 5, Buffer.from('stuck'));
        const rename = present(mount.storage.rename, 'the storage rename').bind(mount.storage);
        const spy = spyOn(mount.storage, 'rename').mockImplementation(async (from, to) => {
            if (from.startsWith('.trash/')) throw new Error('EIO');
            await rename(from, to);
        });
        try {
            await withFailingWrite(mount, 'UPDATE OF trashedAt ON paths', async () => {
                expect((await rejectionOf(mount.trashPath(fileId))).message).toContain('disk I/O error');
            });
        } finally {
            spy.mockRestore();
        }
        expect(existsSync(join(mount.dataDir, 'MoveBackFails', 'stuck.txt'))).toBe(false);

        await mount.trashPath(fileId);

        const restored = await mount.restorePath(fileId);
        expect(restored.parentId).toBe(folderId);
        expect(await (await mount.readFile(fileId))?.text()).toBe('stuck');
    });

    test('a move that lands while a trash waits for the lock is the folder the trash records', async () => {
        const fromId = await mount.createFolder(rootId, 'MoveFrom');
        const toId = await mount.createFolder(rootId, 'MoveTo');
        const fileId = await seedFile(mount, fromId, 'moving.txt', 'text/plain', 6, Buffer.from('moving'));

        const release = Promise.withResolvers<void>();
        const held = mount.withPathLock(fileId, () => release.promise);
        const moveQueued = queuedOnPathLock(mount, fileId);
        const move = mount.updatePath(fileId, { parentId: toId });
        await moveQueued;
        const trashQueued = queuedOnPathLock(mount, fileId);
        const trash = mount.trashPath(fileId);
        await trashQueued;
        release.resolve();
        await Promise.all([held, move, trash]);

        const restored = await mount.restorePath(fileId);
        expect(restored.parentId).toBe(toId);
        expect(await (await mount.readFile(fileId))?.text()).toBe('moving');
    });

    test('a move that waited while a trash committed is refused and leaves the bytes in trash', async () => {
        const fromId = await mount.createFolder(rootId, 'TrashFirstFrom');
        const toId = await mount.createFolder(rootId, 'TrashFirstTo');
        const fileId = await seedFile(mount, fromId, 'first.txt', 'text/plain', 5, Buffer.from('first'));

        const release = Promise.withResolvers<void>();
        const held = mount.withPathLock(fileId, () => release.promise);
        const trashQueued = queuedOnPathLock(mount, fileId);
        const trash = mount.trashPath(fileId);
        await trashQueued;
        const moveQueued = queuedOnPathLock(mount, fileId);
        const move = mount.updatePath(fileId, { parentId: toId });
        await moveQueued;
        release.resolve();
        await Promise.all([held, trash]);
        expect(await statusOf(move)).toBe(404);

        expect((await mount.getPath(fileId))?.parentId).toBe(rootId);
        const restored = await mount.restorePath(fileId);
        expect(restored.parentId).toBe(fromId);
        expect(await (await mount.readFile(fileId))?.text()).toBe('first');
    });
});

describe('restorePath (local-key storage)', () => {
    let mount: Mount;
    let rootId: string;

    beforeAll(async () => {
        const config = createTestMountConfig('test-restore-lk', 'local-key');
        mount = await Mount.open(OWNER_ID, TEST_DIR, config, createGetLocalDatabase(TEST_DIR));
        await mount.init();
        rootId = (await mount.getRootFolder()).id;
    });

    test('restore a file clears trashedAt, trashedFrom, restores parentId', async () => {
        const trashedAt = holdClockOnWholeSecond();
        const folderId = await mount.createFolder(rootId, 'RestoreFileParent');
        const data = Buffer.from('restore-me');
        const fileId = await seedFile(mount, folderId, 'restore.txt', 'text/plain', data.length, data);

        await mount.trashPath(fileId);
        const trashed = await mount.getPath(fileId);
        expect(trashed?.trashedAt).toEqual(trashedAt);
        expect(trashed?.parentId).toBe(rootId);

        const restored = await mount.restorePath(fileId);
        expect(restored.trashedAt).toBeNull();
        expect(restored.parentId).toBe(folderId);
    });

    // Off `local` no lock keeps a move away from a trash of the same item. The move starts at every microtask of the
    // trash, and a trigger records the folder the row was in when its trash wrote it, the one a restore goes back to.
    test('a restore after a trash raced a move lands in the folder the item was trashed from', async () => {
        mount.db.run(sql.raw('CREATE TABLE trashed_in (id TEXT PRIMARY KEY, parentId TEXT)'));
        mount.db.run(
            sql.raw(
                `CREATE TRIGGER log_trashed_in AFTER UPDATE ON paths WHEN OLD.trashedFrom IS NULL AND NEW.trashedFrom IS NOT NULL
                BEGIN INSERT INTO trashed_in VALUES (NEW.id, OLD.parentId); END`,
            ),
        );
        try {
            for (let ticks = 0; ticks < 60; ticks++) {
                const a = await mount.createFolder(rootId, `TrashRace-${ticks}-a`);
                const b = await mount.createFolder(rootId, `TrashRace-${ticks}-b`);
                const f = await seedFile(mount, a, 'f.bin', 'application/octet-stream', 5, Buffer.from('12345'));

                const trashing = mount.trashPath(f);
                for (let tick = 0; tick < ticks; tick++) await Promise.resolve();
                await Promise.allSettled([trashing, mount.updatePath(f, { parentId: b })]);
                const trashedIn = mount.db.all<{ parentId: string }>(
                    sql`SELECT parentId FROM trashed_in WHERE id = ${f}`,
                )[0]?.parentId;

                expect([ticks, (await mount.restorePath(f)).parentId]).toEqual([ticks, trashedIn]);
            }
        } finally {
            mount.db.run(sql.raw('DROP TRIGGER log_trashed_in'));
            mount.db.run(sql.raw('DROP TABLE trashed_in'));
        }
    });

    test('restore a folder clears flags on folder and non-independently-trashed descendants', async () => {
        const trashedAt = holdClockOnWholeSecond();
        const folderId = await mount.createFolder(rootId, 'RestoreFolderDeep');
        const subId = await mount.createFolder(folderId, 'Sub');
        const fileId = await seedFile(mount, subId, 'deep.txt', 'text/plain', 4, Buffer.from('deep'));

        await mount.trashPath(folderId);

        // All should be trashed
        expect((await mount.getPath(subId))?.trashedAt).toEqual(trashedAt);
        expect((await mount.getPath(fileId))?.trashedAt).toEqual(trashedAt);

        await mount.restorePath(folderId);

        const folder = await mount.getPath(folderId);
        const sub = await mount.getPath(subId);
        const file = await mount.getPath(fileId);
        expect(folder?.trashedAt).toBeNull();
        expect(sub?.trashedAt).toBeNull();
        expect(file?.trashedAt).toBeNull();
    });

    test('restore a folder: descendants with trashedFrom IS NOT NULL stay trashed', async () => {
        const trashedAt = holdClockOnWholeSecond();
        const folderId = await mount.createFolder(rootId, 'RestoreIndepTrash');
        const childId = await seedFile(mount, folderId, 'indep.txt', 'text/plain', 5, Buffer.from('indep'));

        // Trash child independently first
        await mount.trashPath(childId);

        // Then trash the folder
        await mount.trashPath(folderId);

        // Restore the folder
        await mount.restorePath(folderId);

        const folder = await mount.getPath(folderId);
        const child = await mount.getPath(childId);
        expect(folder?.trashedAt).toBeNull();
        // Child was independently trashed — should still be in trash
        expect(child?.trashedAt).toEqual(trashedAt);
    });

    test('a folder deleted for good leaves a file trashed from inside it in the trash, to restore at the root', async () => {
        const folderId = await mount.createFolder(rootId, 'RestoreDeletedParent');
        const data = Buffer.from('orphan');
        const fileId = await seedFile(mount, folderId, 'orphan.txt', 'text/plain', data.length, data);
        await mount.trashPath(fileId);

        await mount.deletePath(folderId);

        expect((await mount.getPath(fileId))?.trashedAt).toBeInstanceOf(Date);
        expect((await mount.restorePath(fileId)).parentId).toBe(rootId);
        expect(await (await mount.readFile(fileId))?.text()).toBe('orphan');
    });

    test('restore when original parent trashed restores to root', async () => {
        const folderId = await mount.createFolder(rootId, 'RestoreTrashedParent');
        const data = Buffer.from('nested-orphan');
        const fileId = await seedFile(mount, folderId, 'nested-orphan.txt', 'text/plain', data.length, data);

        // Trash the file first
        await mount.trashPath(fileId);
        // Then trash the parent
        await mount.trashPath(folderId);

        const restored = await mount.restorePath(fileId);
        expect(restored.parentId).toBe(rootId);
        expect(restored.trashedAt).toBeNull();
    });

    // A live folder inside a trashed one is a create that raced the trash off `local`.
    test('restore when an ancestor of the original parent is trashed restores to root', async () => {
        const outerId = await mount.createFolder(rootId, 'RestoreTrashedAncestor');
        const innerId = await mount.createFolder(outerId, 'Inner');
        const fileId = await seedFile(mount, innerId, 'deep-orphan.txt', 'text/plain', 1, Buffer.from('d'));
        await mount.trashPath(fileId);
        await mount.trashPath(outerId);
        await mount.db.update(paths).set({ trashedAt: null }).where(eq(paths.id, innerId));

        const restored = await mount.restorePath(fileId);
        expect(restored.parentId).toBe(rootId);
        expect(restored.trashedAt).toBeNull();
    });

    test('restore with name conflict auto-renames', async () => {
        const folderId = await mount.createFolder(rootId, 'RestoreConflict');
        const data1 = Buffer.from('original');
        const fileId = await seedFile(mount, folderId, 'conflict.txt', 'text/plain', data1.length, data1);

        await mount.trashPath(fileId);

        // Create a new file with the same name
        const data2 = Buffer.from('blocker');
        await seedFile(mount, folderId, 'conflict.txt', 'text/plain', data2.length, data2);

        const restored = await mount.restorePath(fileId);
        expect(restored.parentId).toBe(folderId);
        expect(restored.name).toBe('conflict (2).txt');
        expect(await (await mount.readFile(fileId))?.text()).toBe('original');
    });

    test('restore non-trashed item throws 400', async () => {
        const data = Buffer.from('not-trashed');
        const fileId = await seedFile(mount, rootId, 'not-trashed.txt', 'text/plain', data.length, data);

        expect((await rejectionOf(mount.restorePath(fileId))).message).toContain('Item is not in trash');
    });
});

describe('restorePath (local path-based storage)', () => {
    let mount: Mount;
    let rootId: string;

    beforeAll(async () => {
        const config = createTestMountConfig('test-restore-local', 'local');
        mount = await Mount.open(OWNER_ID, TEST_DIR, config, createGetLocalDatabase(TEST_DIR));
        await mount.init();
        rootId = (await mount.getRootFolder()).id;
    });

    test('restore file moves back from .trash/, file column = name', async () => {
        const folderId = await mount.createFolder(rootId, 'RestoreLocalFile');
        const data = Buffer.from('restore-local');
        const fileId = await seedFile(mount, folderId, 'back.txt', 'text/plain', data.length, data);

        await mount.trashPath(fileId);

        // Verify file is in .trash/
        const trashKey = buildStorageKey(fileId, 'back.txt');
        expect(existsSync(join(mount.dataDir, '.trash', trashKey))).toBe(true);
        expect(existsSync(join(mount.dataDir, 'RestoreLocalFile', 'back.txt'))).toBe(false);

        await mount.restorePath(fileId);

        // Verify file is back
        expect(existsSync(join(mount.dataDir, 'RestoreLocalFile', 'back.txt'))).toBe(true);
        expect(existsSync(join(mount.dataDir, '.trash', trashKey))).toBe(false);

        // Verify content
        const content = await mount.readFile(fileId);
        expect(await mount.getStorageKey(fileId)).toBe('RestoreLocalFile/back.txt');
        expect(await content?.text()).toBe('restore-local');
    });

    test('restore folder moves back from .trash/', async () => {
        const folderId = await mount.createFolder(rootId, 'RestoreLocalFolder');
        await seedFile(mount, folderId, 'inside.txt', 'text/plain', 6, Buffer.from('inside'));

        await mount.trashPath(folderId);

        const trashKey = buildStorageKey(folderId, 'RestoreLocalFolder');
        expect(existsSync(join(mount.dataDir, '.trash', trashKey))).toBe(true);

        await mount.restorePath(folderId);

        expect(existsSync(join(mount.dataDir, 'RestoreLocalFolder'))).toBe(true);
        expect(existsSync(join(mount.dataDir, 'RestoreLocalFolder', 'inside.txt'))).toBe(true);
    });

    test('restore with name conflict auto-renames on disk too', async () => {
        const folderId = await mount.createFolder(rootId, 'RestoreLocalConflict');
        const data1 = Buffer.from('first');
        const fileId = await seedFile(mount, folderId, 'dupe.txt', 'text/plain', data1.length, data1);

        await mount.trashPath(fileId);

        // Create blocker
        await seedFile(mount, folderId, 'dupe.txt', 'text/plain', 6, Buffer.from('blocker'));

        const restored = await mount.restorePath(fileId);
        expect(restored.name).toBe('dupe (2).txt');
        // The restored file should exist on disk with the new name
        expect(existsSync(join(mount.dataDir, 'RestoreLocalConflict', restored.name))).toBe(true);
    });

    test('a folder deleted for good leaves a file trashed from inside it, and its bytes, in the trash', async () => {
        const folderId = await mount.createFolder(rootId, 'RestoreLocalDelParent');
        const data = Buffer.from('orphan-local');
        const fileId = await seedFile(mount, folderId, 'orphan-local.txt', 'text/plain', data.length, data);
        await mount.trashPath(fileId);
        const trashKey = await mount.getStorageKey(fileId);

        await mount.deletePath(folderId);

        expect(existsSync(join(mount.dataDir, trashKey))).toBe(true);
        expect((await mount.restorePath(fileId)).parentId).toBe(rootId);
        expect(await (await mount.readFile(fileId))?.text()).toBe('orphan-local');
    });

    test('restore when an ancestor of the original parent is trashed restores to root', async () => {
        const outerId = await mount.createFolder(rootId, 'RestoreLocalTrashedAncestor');
        const innerId = await mount.createFolder(outerId, 'Inner');
        const fileId = await seedFile(mount, innerId, 'deep-orphan-local.txt', 'text/plain', 1, Buffer.from('d'));
        await mount.trashPath(fileId);
        await mount.trashPath(outerId);
        await mount.db.update(paths).set({ trashedAt: null }).where(eq(paths.id, innerId));

        const restored = await mount.restorePath(fileId);
        expect(restored.parentId).toBe(rootId);
        expect(await (await mount.readFile(fileId))?.text()).toBe('d');
    });

    test('a restore whose row write fails leaves the item in trash, bytes and all', async () => {
        const trashedAt = holdClockOnWholeSecond();
        const folderId = await mount.createFolder(rootId, 'RestoreRowFails');
        const fileId = await seedFile(mount, folderId, 'back.txt', 'text/plain', 4, Buffer.from('back'));
        await mount.trashPath(fileId);

        await withFailingWrite(mount, 'UPDATE OF trashedAt ON paths', async () => {
            expect((await rejectionOf(mount.restorePath(fileId))).message).toContain('disk I/O error');
        });

        expect((await mount.getPath(fileId))?.trashedAt).toEqual(trashedAt);
        expect(existsSync(join(mount.dataDir, 'RestoreRowFails', 'back.txt'))).toBe(false);
        const restored = await mount.restorePath(fileId);
        expect(restored.parentId).toBe(folderId);
        expect(await (await mount.readFile(fileId))?.text()).toBe('back');
    });

    test('a restore onto a leftover folder no row owns keeps the leftover aside in .trash/', async () => {
        const parentId = await mount.createFolder(rootId, 'LeftoverParent');
        const folderId = await mount.createFolder(parentId, 'Leftover');
        await seedFile(mount, folderId, 'inside.txt', 'text/plain', 7, Buffer.from('trashed'));
        await mount.trashPath(folderId);
        const leftover = join(mount.dataDir, 'LeftoverParent', 'Leftover');
        mkdirSync(leftover);
        writeFileSync(join(leftover, 'inside.txt'), 'leftover');

        const restored = await mount.restorePath(folderId);

        expect(restored.name).toBe('Leftover');
        expect(readFileSync(join(leftover, 'inside.txt'), 'utf8')).toBe('trashed');
        const trashKey = buildStorageKey(folderId, 'Leftover');
        const aside = readdirSync(join(mount.dataDir, '.trash')).filter((name) =>
            name.startsWith(`${trashKey}.stale-`),
        );
        expect(aside).toHaveLength(1);
        expect(readFileSync(join(mount.dataDir, '.trash', aside[0], 'inside.txt'), 'utf8')).toBe('leftover');
    });

    test('a restore whose bytes already sit at the target writes the row', async () => {
        const parentId = await mount.createFolder(rootId, 'AlreadyBack');
        const fileId = await seedFile(mount, parentId, 'back.txt', 'text/plain', 7, Buffer.from('already'));
        await mount.trashPath(fileId);
        renameSync(
            join(mount.dataDir, '.trash', buildStorageKey(fileId, 'back.txt')),
            join(mount.dataDir, 'AlreadyBack', 'back.txt'),
        );

        const restored = await mount.restorePath(fileId);

        expect(restored.parentId).toBe(parentId);
        expect(await (await mount.readFile(fileId))?.text()).toBe('already');
    });

    test('a restore refuses a target whose bytes a live row holds', async () => {
        const trashedAt = holdClockOnWholeSecond();
        const parentId = await mount.createFolder(rootId, 'HeldTarget');
        const trashedId = await seedFile(mount, parentId, 'held.txt', 'text/plain', 7, Buffer.from('trashed'));
        await mount.trashPath(trashedId);
        const liveId = await seedFile(mount, parentId, 'other.txt', 'text/plain', 4, Buffer.from('live'));
        // A live row whose bytes sit at another name, as a case-insensitive disk aliases two names.
        renameSync(join(mount.dataDir, 'HeldTarget', 'other.txt'), join(mount.dataDir, 'HeldTarget', 'held.txt'));
        await mount.db.update(paths).set({ file: 'held.txt' }).where(eq(paths.id, liveId));

        expect(await statusOf(mount.restorePath(trashedId))).toBe(409);

        expect(await (await mount.readFile(liveId))?.text()).toBe('live');
        expect((await mount.getPath(trashedId))?.trashedAt).toEqual(trashedAt);
        expect(await (await mount.readFile(trashedId))?.text()).toBe('trashed');
    });

    test('a restore that waited while its original folder was trashed goes to the root', async () => {
        const parentId = await mount.createFolder(rootId, 'TrashedWhileWaiting');
        const fileId = await seedFile(mount, parentId, 'waiting.txt', 'text/plain', 7, Buffer.from('waiting'));
        await mount.trashPath(fileId);

        const release = Promise.withResolvers<void>();
        const held = mount.withPathLock(fileId, () => release.promise);
        const restoreQueued = queuedOnPathLock(mount, fileId);
        const restore = mount.restorePath(fileId);
        await restoreQueued;
        await mount.trashPath(parentId);
        release.resolve();
        await held;

        expect((await restore).parentId).toBe(rootId);
        expect(await (await mount.readFile(fileId))?.text()).toBe('waiting');
    });
});

describe('permanentlyDeleteFromTrash and purgeTrash', () => {
    let mount: Mount;
    let rootId: string;

    beforeAll(async () => {
        const config = createTestMountConfig('test-perm-delete', 'local-key');
        mount = await Mount.open(OWNER_ID, TEST_DIR, config, createGetLocalDatabase(TEST_DIR));
        await mount.init();
        rootId = (await mount.getRootFolder()).id;
    });

    test('permanently delete a trashed file — DB row gone, storage file gone', async () => {
        const trashedAt = holdClockOnWholeSecond();
        const data = Buffer.from('perm-delete-file');
        const fileId = await seedFile(mount, rootId, 'perm-delete.txt', 'text/plain', data.length, data);

        await mount.trashPath(fileId);
        expect((await mount.getPath(fileId))?.trashedAt).toEqual(trashedAt);

        const key = await mount.getStorageKey(fileId);
        await mount.removeObjects((await mount.permanentlyDeleteFromTrash(fileId)) ?? []);
        expect(await mount.getPath(fileId)).toBeNull();
        expect(await mount.storage.exists(key)).toBe(false);
    });

    test('permanently delete a trashed folder — folder and all descendants gone', async () => {
        const folderId = await mount.createFolder(rootId, 'PermanentFolder');
        const subId = await mount.createFolder(folderId, 'Sub');
        const fileId = await seedFile(mount, subId, 'nested.txt', 'text/plain', 3, Buffer.from('abc'));

        await mount.trashPath(folderId);
        await mount.permanentlyDeleteFromTrash(folderId);

        expect(await mount.getPath(folderId)).toBeNull();
        expect(await mount.getPath(subId)).toBeNull();
        expect(await mount.getPath(fileId)).toBeNull();
    });

    test('permanently delete folder with an independently trashed child — the child stays in the trash', async () => {
        const trashedAt = holdClockOnWholeSecond();
        const folderId = await mount.createFolder(rootId, 'OrphanParent');
        const childId = await seedFile(mount, folderId, 'orphan-child.txt', 'text/plain', 5, Buffer.from('child'));
        await mount.trashPath(childId);
        await mount.trashPath(folderId);

        await mount.permanentlyDeleteFromTrash(folderId);

        expect(await mount.getPath(folderId)).toBeNull();
        expect((await mount.getPath(childId))?.trashedAt).toEqual(trashedAt);
    });

    test('a chain of separately trashed folders restores step by step, and as parts deletes as one', async () => {
        const outerId = await mount.createFolder(rootId, 'ChainOuter');
        const midId = await mount.createFolder(outerId, 'ChainMid');
        const midSubId = await mount.createFolder(midId, 'ChainMidSub');
        const fileId = await seedFile(mount, midSubId, 'chain.txt', 'text/plain', 5, Buffer.from('chain'));
        await mount.trashPath(fileId);
        await mount.trashPath(midId);

        // The move that once left a trash root's original folder inside the root itself.
        expect((await rejectionOf(mount.updatePath(outerId, { parentId: midSubId }))).message).toContain(
            'Folder not found',
        );

        await mount.trashPath(outerId);
        await mount.restorePath(outerId);
        await mount.restorePath(midId);
        await mount.restorePath(fileId);
        expect((await mount.getActivePath(fileId)).parentId).toBe(midSubId);
        expect((await mount.getActivePath(midId)).parentId).toBe(outerId);

        // Parts of a document go with it, and only parts.
        await mount.db
            .update(paths)
            .set({ inDocument: true })
            .where(inArray(paths.id, [midId, midSubId, fileId]));
        await mount.trashPath(fileId);
        await mount.trashPath(midId);
        await mount.trashPath(outerId);
        const inside = await mount.listTrashRootsInside(outerId);
        expect(inside.map((p) => p.id).sort()).toEqual([midId, fileId].sort());
        expect(await mount.permanentlyDeleteFromTrash(outerId)).not.toBeNull();
        for (const id of [outerId, midId, midSubId, fileId]) {
            expect(await mount.getPath(id)).toBeNull();
        }
    });

    test('purgeTrash(0) deletes every expired trashed item', async () => {
        const config2 = createTestMountConfig('test-purge-all', 'local-key');
        const mount2 = await Mount.open(OWNER_ID, TEST_DIR, config2, createGetLocalDatabase(TEST_DIR));
        await mount2.init();
        const root2 = await mount2.getRootFolder();

        const f1 = await seedFile(mount2, root2.id, 'purge1.txt', 'text/plain', 1, Buffer.from('a'));
        const f2 = await seedFile(mount2, root2.id, 'purge2.txt', 'text/plain', 1, Buffer.from('b'));
        await mount2.trashPath(f1);
        await mount2.trashPath(f2);

        const trashBefore = await mount2.listTrash();
        expect(trashBefore.length).toBe(2);

        // Backdate a minute: the cutoff is a strict `<` on second-granularity trashedAt.
        const trashedAt = new Date(Date.now() - 60 * 1000);
        await mount2.db
            .update(paths)
            .set({ trashedAt })
            .where(inArray(paths.id, [f1, f2]));

        await purgeTrash(mount2, 0);

        expect(await mount2.getPath(f1)).toBeNull();
        expect(await mount2.getPath(f2)).toBeNull();

        const trashAfter = await mount2.listTrash();
        expect(trashAfter.length).toBe(0);
    });

    test('purgeTrash(0) on empty trash — no error', async () => {
        const config3 = createTestMountConfig('test-purge-empty', 'local-key');
        const mount3 = await Mount.open(OWNER_ID, TEST_DIR, config3, createGetLocalDatabase(TEST_DIR));
        await mount3.init();

        await expect(purgeTrash(mount3, 0)).resolves.toBeUndefined();
    });

    test('purgeTrash(30) deletes old items, keeps recent ones', async () => {
        const config4 = createTestMountConfig('test-purge-age', 'local-key');
        const mount4 = await Mount.open(OWNER_ID, TEST_DIR, config4, createGetLocalDatabase(TEST_DIR));
        await mount4.init();
        const root4 = await mount4.getRootFolder();

        const oldId = await seedFile(mount4, root4.id, 'old-file.txt', 'text/plain', 3, Buffer.from('old'));
        const newId = await seedFile(mount4, root4.id, 'new-file.txt', 'text/plain', 3, Buffer.from('new'));

        await mount4.trashPath(oldId);
        await mount4.trashPath(newId);

        // Backdate the old item's trashedAt to 31 days ago
        const oldDate = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
        await mount4.db.update(paths).set({ trashedAt: oldDate }).where(eq(paths.id, oldId));

        await purgeTrash(mount4, 30);

        // The old item should be deleted
        expect(await mount4.getPath(oldId)).toBeNull();
        // The new item (trashed just now) should still exist
        expect((await mount4.getPath(newId))?.name).toBe('new-file.txt');
    });

    test('permanentlyDeleteFromTrash keeps an item that is not in trash', async () => {
        const fileId = await seedFile(mount, rootId, 'not-trashed2.txt', 'text/plain', 3, Buffer.from('nop'));
        expect(await mount.permanentlyDeleteFromTrash(fileId)).toBeNull();
        expect(await (await mount.readFile(fileId))?.text()).toBe('nop');
    });

    test('permanentlyDeleteFromTrash on non-existent item is a no-op', async () => {
        expect(await mount.permanentlyDeleteFromTrash('nonexistent-id-xyz')).toBeNull();
    });

    // The delete has read the row as trashed and sits in deleteRows when the restore arrives. The
    // restore must then wait, and find the item gone.
    test('a restore that races a permanent delete never reports a deleted item as restored', async () => {
        const fileId = await seedFile(mount, rootId, 'raced-restore.txt', 'text/plain', 2, Buffer.from('hi'));
        await mount.trashPath(fileId);

        let restored: Promise<string | number> | undefined;
        const deleteRows = mount.deleteRows.bind(mount);
        const spy = spyOn(mount, 'deleteRows').mockImplementation(async (id) => {
            const queued = queuedOnPathLock(mount, fileId);
            restored = mount.restorePath(fileId).then(
                () => 'restored',
                (e: ApiError) => e.status,
            );
            await queued;
            return deleteRows(id);
        });
        try {
            await mount.permanentlyDeleteFromTrash(fileId);
        } finally {
            spy.mockRestore();
        }

        expect(await restored).toBe(404);
        expect(await mount.getPath(fileId)).toBeNull();
    });

    // A separately trashed child is no part of the folder's delete, so a restore during it lands at the root.
    test('a child restored before its trashed folder is deleted stays restored', async () => {
        const folderId = await mount.createFolder(rootId, 'RacedChildParent');
        const childId = await seedFile(mount, folderId, 'raced-child.txt', 'text/plain', 1, Buffer.from('c'));
        await mount.trashPath(childId);
        await mount.trashPath(folderId);

        let restored: Promise<string | number> | undefined;
        const deleteRows = mount.deleteRows.bind(mount);
        const spy = spyOn(mount, 'deleteRows').mockImplementation(async (id) => {
            const queued = queuedOnPathLock(mount, childId);
            restored = mount.restorePath(childId).then(
                () => 'restored',
                (e: ApiError) => e.status,
            );
            await queued;
            return deleteRows(id);
        });
        try {
            await mount.permanentlyDeleteFromTrash(folderId);
        } finally {
            spy.mockRestore();
        }

        expect(await restored).toBe('restored');
        expect((await mount.getActivePath(childId)).parentId).toBe(rootId);
        expect(await mount.getPath(folderId)).toBeNull();
    });
});

describe('the trash purge at mount open', () => {
    // Each Mount gets its own handle on metadata.db, so the test can close it the way a Home does.
    function openMount(config: MountConfig, handles: ManagedDatabase<SchemaType>[]): Promise<Mount> {
        const getDb = createGetLocalDatabase(TEST_DIR);
        return Mount.open(OWNER_ID, TEST_DIR, config, async (dbConfig, relativePath) => {
            const handle = await getDb(dbConfig, relativePath);
            handles.push(handle);
            return handle;
        });
    }

    test('a mount close waits for the purge, which stops between items', async () => {
        const config = createTestMountConfig('test-purge-on-close', 'local-key');
        const handles: ManagedDatabase<SchemaType>[] = [];
        const first = await openMount(config, handles);
        await first.init();
        const rootId = (await first.getRootFolder()).id;
        for (let i = 0; i < 20; i++) {
            const id = await seedFile(
                first,
                rootId,
                `expired-${i}.bin`,
                'application/octet-stream',
                3,
                Buffer.from('abc'),
            );
            await first.trashPath(id);
        }
        first.db.run(sql`UPDATE paths SET trashedAt = 1 WHERE trashedAt IS NOT NULL`);
        await first.closeAllDatabases();
        await handles[0].close();

        const errors = spyOn(console, 'error');
        try {
            const second = await openMount(config, handles);
            await second.init();
            const deletes = spyOn(second, 'deleteRows');
            await second.closeAllDatabases();
            const deletesAtClose = deletes.mock.calls.length;
            await handles[1].close();
            await second.backgroundDone();

            expect(deletes.mock.calls.length).toBe(deletesAtClose);
            expect(errors).not.toHaveBeenCalled();
        } finally {
            errors.mockRestore();
        }

        // Whatever the purge left keeps its row, so the next open finishes it.
        const third = await openMount(config, handles);
        const left = (await third.listTrash()).length;
        expect(left).toBeGreaterThan(0);
        expect(left).toBe(readdirSync(third.dataDir).length);
        await handles[2].close();
    });
});

describe('a write under a folder deleted meanwhile (local-key storage)', () => {
    let mount: Mount;
    let rootId: string;

    beforeAll(async () => {
        const config = createTestMountConfig('test-create-deleted-parent', 'local-key');
        mount = await Mount.open(OWNER_ID, TEST_DIR, config, createGetLocalDatabase(TEST_DIR));
        await mount.init();
        rootId = (await mount.getRootFolder()).id;
    });

    // An id key takes no tree lock, so the folder's trash and permanent delete run while the bytes are in flight.
    test('a file answers 404 and leaves no object behind', async () => {
        const listObjects = () => (existsSync(mount.dataDir) ? readdirSync(mount.dataDir) : []);
        // The other tests of this describe share the mount and leave their own objects.
        const before = new Set(listObjects());
        const folderId = await mount.createFolder(rootId, 'GoneWhileWriting');
        const inWrite = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const write = mount.storage.write.bind(mount.storage);
        const spy = spyOn(mount.storage, 'write').mockImplementation(async (key, data) => {
            inWrite.resolve();
            await release.promise;
            return write(key, data);
        });
        try {
            const outcome = statusOf(
                seedFile(mount, folderId, 'late.bin', 'application/octet-stream', 5, Buffer.from('hello')),
            );
            await inWrite.promise;
            await mount.trashPath(folderId);
            await mount.permanentlyDeleteFromTrash(folderId);
            release.resolve();

            expect(await outcome).toBe(404);
        } finally {
            spy.mockRestore();
        }
        expect(listObjects().filter((name) => !before.has(name))).toEqual([]);
    });

    // Off `local` a folder delete locks none of its files, and the object at the key is this file's alone.
    test('an overwrite answers 404 and leaves no object behind', async () => {
        const folderId = await mount.createFolder(rootId, 'GoneWhileOverwriting');
        const fileId = await seedFile(mount, folderId, 'late.bin', 'application/octet-stream', 3, Buffer.from('old'));
        const key = await mount.getStorageKey(fileId);
        const inWrite = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const write = mount.storage.write.bind(mount.storage);
        const spy = spyOn(mount.storage, 'write').mockImplementationOnce(async (writeKey, data) => {
            inWrite.resolve();
            await release.promise;
            return write(writeKey, data);
        });
        try {
            const outcome = statusOf(overwriteFile(mount, fileId, Buffer.from('new')));
            await inWrite.promise;
            await mount.deletePath(folderId);
            release.resolve();

            expect(await outcome).toBe(404);
        } finally {
            spy.mockRestore();
        }
        expect(await mount.storage.exists(key)).toBe(false);
    });

    test('a folder answers 404', async () => {
        const err = await rejectionOf(mount.createFolder('no-such-folder', 'Child'));
        expect(err).toBeInstanceOf(ApiError);
        expect(err).toMatchObject({ status: 404 });
    });

    // Drive checked the folder before the move. It was trashed and deleted after that check.
    test('a move answers 404', async () => {
        const folderId = await mount.createFolder(rootId, 'GoneBeforeMove');
        const fileId = await seedFile(mount, rootId, 'moved.txt', 'text/plain', 1, Buffer.from('m'));
        await mount.trashPath(folderId);
        await mount.permanentlyDeleteFromTrash(folderId);

        const err = await rejectionOf(mount.updatePath(fileId, { parentId: folderId }));
        expect(err).toBeInstanceOf(ApiError);
        expect(err).toMatchObject({ status: 404 });
        expect((await mount.getPath(fileId))?.parentId).toBe(rootId);
    });

    // The restore picked the original folder, and the folder is deleted before the restore writes the row.
    // Nothing awaits between the restore's name check and its row write, so the delete is a row delete
    // inside that check.
    test('a restore answers 404', async () => {
        const trashedAt = holdClockOnWholeSecond();
        const folderId = await mount.createFolder(rootId, 'GoneBeforeRestore');
        const fileId = await seedFile(mount, folderId, 'restored.txt', 'text/plain', 1, Buffer.from('r'));
        await mount.trashPath(fileId);

        const hasLiveChild = mount.hasLiveChild.bind(mount);
        const spy = spyOn(mount, 'hasLiveChild').mockImplementation((parentId, name) => {
            if (parentId === folderId) mount.db.delete(paths).where(eq(paths.id, folderId)).run();
            return hasLiveChild(parentId, name);
        });
        let err: unknown;
        try {
            err = await rejectionOf(mount.restorePath(fileId));
        } finally {
            spy.mockRestore();
        }
        expect(err).toBeInstanceOf(ApiError);
        expect(err).toMatchObject({ status: 404 });
        expect((await mount.getPath(fileId))?.trashedAt).toEqual(trashedAt);
    });

    // Drive checked the folder before the move. It went to trash after that check, so its later
    // permanent delete would take the moved file with it.
    test('a move into a folder trashed meanwhile answers 404', async () => {
        const folderId = await mount.createFolder(rootId, 'TrashedBeforeMove');
        const subId = await mount.createFolder(folderId, 'Sub');
        const fileId = await seedFile(mount, rootId, 'kept-out.txt', 'text/plain', 1, Buffer.from('k'));
        await mount.trashPath(folderId);

        for (const target of [folderId, subId]) {
            const err = await rejectionOf(mount.updatePath(fileId, { parentId: target }));
            expect(err).toBeInstanceOf(ApiError);
            expect(err).toMatchObject({ status: 404 });
        }
        await mount.permanentlyDeleteFromTrash(folderId);
        expect((await mount.getPath(fileId))?.parentId).toBe(rootId);
    });

    // The restore picked the original folder, and the folder goes to trash before the restore writes the row.
    // As above, the trash is a row write inside the restore's name check.
    test('a restore into a folder trashed meanwhile answers 404', async () => {
        const folderId = await mount.createFolder(rootId, 'TrashedBeforeRestore');
        const fileId = await seedFile(mount, folderId, 'restored-later.txt', 'text/plain', 1, Buffer.from('r'));
        await mount.trashPath(fileId);

        const hasLiveChild = mount.hasLiveChild.bind(mount);
        const spy = spyOn(mount, 'hasLiveChild').mockImplementation((parentId, name) => {
            if (parentId === folderId) {
                mount.db.update(paths).set({ trashedAt: new Date() }).where(eq(paths.id, folderId)).run();
            }
            return hasLiveChild(parentId, name);
        });
        let err: unknown;
        try {
            err = await rejectionOf(mount.restorePath(fileId));
        } finally {
            spy.mockRestore();
        }
        expect(err).toBeInstanceOf(ApiError);
        expect(err).toMatchObject({ status: 404 });

        expect((await mount.restorePath(fileId)).parentId).toBe(rootId);
    });
});

describe('Folder sizes', () => {
    let mount: Mount;
    let rootId: string;

    beforeAll(async () => {
        const config = createTestMountConfig('test-folder-sizes', 'local-key');
        mount = await Mount.open(OWNER_ID, TEST_DIR, config, createGetLocalDatabase(TEST_DIR));
        await mount.init();
        rootId = (await mount.getRootFolder()).id;
    });

    test('empty folder reports size 0', async () => {
        const folderId = await mount.createFolder(rootId, 'EmptySize');
        const folder = await mount.getPath(folderId);
        expect(folder?.size).toBe(0);
    });

    test('folder size sums file children', async () => {
        const folderId = await mount.createFolder(rootId, 'SumChildren');
        await seedFile(mount, folderId, 'a.txt', 'text/plain', 5, Buffer.from('aaaaa'));
        await seedFile(mount, folderId, 'b.txt', 'text/plain', 7, Buffer.from('bbbbbbb'));

        const folder = await mount.getPath(folderId);
        expect(folder?.size).toBe(12);
    });

    test('folder size cascades through subfolders', async () => {
        const topId = await mount.createFolder(rootId, 'CascadeTop');
        const midId = await mount.createFolder(topId, 'CascadeMid');
        const leafId = await mount.createFolder(midId, 'CascadeLeaf');
        await seedFile(mount, leafId, 'deep.txt', 'text/plain', 10, Buffer.from('1234567890'));

        expect((await mount.getPath(leafId))?.size).toBe(10);
        expect((await mount.getPath(midId))?.size).toBe(10);
        expect((await mount.getPath(topId))?.size).toBe(10);
    });

    // A create knows its size, so the folders above it keep a cached size and the next listing reads a column.
    test('a new file grows the cached sizes above it', async () => {
        const folderId = await mount.createFolder(rootId, 'GrowOnCreate');
        await seedFile(mount, folderId, 'first.txt', 'text/plain', 3, Buffer.from('xxx'));
        expect((await mount.getPath(folderId))?.size).toBe(3);

        await seedFile(mount, folderId, 'second.txt', 'text/plain', 4, Buffer.from('yyyy'));
        const cached = mount.db.select({ size: paths.size }).from(paths).where(eq(paths.id, folderId)).get()?.size;
        expect(cached).toBe(7);
    });

    test('writeFileFromTemp propagates new size to ancestors', async () => {
        const folderId = await mount.createFolder(rootId, 'WriteFilePropagate');
        const fileId = await seedFile(mount, folderId, 'grow.txt', 'text/plain', 5, Buffer.from('small'));
        expect((await mount.getPath(folderId))?.size).toBe(5);

        await overwriteFile(mount, fileId, Buffer.from('much-bigger-content'));
        expect((await mount.getPath(folderId))?.size).toBe(19);
    });

    test('deletePath decreases ancestor sizes', async () => {
        const folderId = await mount.createFolder(rootId, 'DeletePropagate');
        const f1 = await seedFile(mount, folderId, '1.txt', 'text/plain', 4, Buffer.from('1234'));
        await seedFile(mount, folderId, '2.txt', 'text/plain', 6, Buffer.from('567890'));
        expect((await mount.getPath(folderId))?.size).toBe(10);

        await mount.deletePath(f1);
        expect((await mount.getPath(folderId))?.size).toBe(6);
    });

    test('move file between folders updates both ancestor chains', async () => {
        const aId = await mount.createFolder(rootId, 'MoveFromA');
        const bId = await mount.createFolder(rootId, 'MoveToB');
        const fileId = await seedFile(mount, aId, 'movable.txt', 'text/plain', 7, Buffer.from('payload'));

        expect((await mount.getPath(aId))?.size).toBe(7);
        expect((await mount.getPath(bId))?.size).toBe(0);

        await mount.updatePath(fileId, { parentId: bId });

        expect((await mount.getPath(aId))?.size).toBe(0);
        expect((await mount.getPath(bId))?.size).toBe(7);
    });

    test('copyPath grows destination ancestor sizes', async () => {
        const srcFolder = await mount.createFolder(rootId, 'CopySrc');
        const dstFolder = await mount.createFolder(rootId, 'CopyDst');
        const fileId = await seedFile(mount, srcFolder, 'orig.txt', 'text/plain', 7, Buffer.from('copy-me'));

        expect((await mount.getPath(srcFolder))?.size).toBe(7);
        expect((await mount.getPath(dstFolder))?.size).toBe(0);

        await mount.copyPath(
            mount,
            await mount.listCopy(await mount.getActivePath(fileId)),
            dstFolder,
            'copied.txt',
            (pathId) => mount.deletePath(pathId),
            TEST_ACTOR,
        );

        expect((await mount.getPath(srcFolder))?.size).toBe(7);
        expect((await mount.getPath(dstFolder))?.size).toBe(7);
    });

    test('trashed file at root does not inflate root size', async () => {
        const folderId = await mount.createFolder(rootId, 'TrashRootExclude');
        const fileId = await seedFile(mount, folderId, 'trashed.txt', 'text/plain', 5, Buffer.from('XXXXX'));
        const rootBefore = (await mount.getRootFolder()).size;

        await mount.trashPath(fileId);
        // Folder size dropped to 0; the file is now under root with trashedFrom set,
        // and the trash-boundary filter must exclude it from root's recomputed size.
        const rootAfter = (await mount.getRootFolder()).size;
        expect(rootAfter).toBe(rootBefore - 5);
    });

    test('restorePath adds size back to restored parent', async () => {
        const folderId = await mount.createFolder(rootId, 'RestoreGrow');
        const fileId = await seedFile(mount, folderId, 'restore.txt', 'text/plain', 4, Buffer.from('back'));
        expect((await mount.getPath(folderId))?.size).toBe(4);

        await mount.trashPath(fileId);
        expect((await mount.getPath(folderId))?.size).toBe(0);

        await mount.restorePath(fileId);
        expect((await mount.getPath(folderId))?.size).toBe(4);
    });

    test('peeking inside a trashed folder still shows its descendant sizes', async () => {
        const trashedAt = holdClockOnWholeSecond();
        const folderId = await mount.createFolder(rootId, 'TrashedFolderInternals');
        await seedFile(mount, folderId, 'inside.txt', 'text/plain', 6, Buffer.from('hidden'));
        expect((await mount.getPath(folderId))?.size).toBe(6);

        await mount.trashPath(folderId);

        // The trashed folder itself still reports its real content size — useful for
        // showing "what you'd recover / free" in a trash listing.
        const trashed = await mount.getPath(folderId);
        expect(trashed?.trashedAt).toEqual(trashedAt);
        expect(trashed?.size).toBe(6);
    });

    // Each write shifts by what it changes, so the folders above it keep a cached size and the next listing reads a column.
    test('a trash, a restore, an overwrite and a delete keep the sizes above them cached', async () => {
        const top = await mount.createFolder(rootId, 'KeepCachedTop');
        const folder = await mount.createFolder(top, 'KeepCached');
        const fileId = await seedFile(mount, folder, 'kept.txt', 'text/plain', 5, Buffer.from('bytes'));
        await mount.getBreadcrumb(folder);
        const rootSize = (await mount.getRootFolder()).size;
        const cached = (id: string) =>
            mount.db.select({ size: paths.size }).from(paths).where(eq(paths.id, id)).get()?.size;

        await mount.trashPath(fileId);
        expect([top, folder].map(cached)).toEqual([0, 0]);
        await mount.restorePath(fileId);
        expect([top, folder].map(cached)).toEqual([5, 5]);
        await overwriteFile(mount, fileId, Buffer.from('much-bigger-content'));
        expect([top, folder].map(cached)).toEqual([19, 19]);
        await mount.deletePath(fileId);
        expect([top, folder].map(cached)).toEqual([0, 0]);
        expect(cached(rootId)).toBe(rootSize - 5);
    });

    // A trash root counts in no folder, so a write inside one changes its size and no size above it.
    test('a delete inside a trashed folder shrinks that folder and not the root', async () => {
        const folder = await mount.createFolder(rootId, 'TrashedShrinks');
        const fileId = await seedFile(mount, folder, 'gone.txt', 'text/plain', 4, Buffer.from('gone'));
        await seedFile(mount, folder, 'stays.txt', 'text/plain', 6, Buffer.from('stays!'));
        await mount.trashPath(folder);
        const rootBefore = (await mount.getPath(rootId))?.size;

        await mount.deletePath(fileId);

        const cached = (id: string) =>
            mount.db.select({ size: paths.size }).from(paths).where(eq(paths.id, id)).get()?.size;
        expect([cached(folder), cached(rootId)]).toEqual([6, rootBefore]);
    });

    test('listFolder returns folders with computed sizes', async () => {
        const parentId = await mount.createFolder(rootId, 'ListSized');
        const child1 = await mount.createFolder(parentId, 'Child1');
        const child2 = await mount.createFolder(parentId, 'Child2');
        await seedFile(mount, child1, 'c1.txt', 'text/plain', 2, Buffer.from('aa'));
        await seedFile(mount, child2, 'c2.txt', 'text/plain', 4, Buffer.from('bbbb'));

        const children = await mount.listFolder(parentId);
        const c1 = children.find((c) => c.id === child1)!;
        const c2 = children.find((c) => c.id === child2)!;
        expect(c1.size).toBe(2);
        expect(c2.size).toBe(4);
    });

    test('path-based move updates both chains', async () => {
        const config = createTestMountConfig('test-folder-sizes-local', 'local');
        const m = await Mount.open(OWNER_ID, TEST_DIR, config, createGetLocalDatabase(TEST_DIR));
        await m.init();
        const root = await m.getRootFolder();

        const aId = await m.createFolder(root.id, 'PathMoveA');
        const bId = await m.createFolder(root.id, 'PathMoveB');
        const fileId = await seedFile(m, aId, 'movable.txt', 'text/plain', 7, Buffer.from('payload'));

        expect((await m.getPath(aId))?.size).toBe(7);
        expect((await m.getPath(bId))?.size).toBe(0);

        await m.updatePath(fileId, { parentId: bId });

        expect((await m.getPath(aId))?.size).toBe(0);
        expect((await m.getPath(bId))?.size).toBe(7);
    });

    // The second move starts first and waits in its first getPath, after any read of the old parent
    // it does before writing. The first move then lands and Y's size is cached.
    test('two racing moves of one file leave every folder size right', async () => {
        const x = await mount.createFolder(rootId, 'RaceMoveX');
        const y = await mount.createFolder(rootId, 'RaceMoveY');
        const z = await mount.createFolder(rootId, 'RaceMoveZ');
        const fileId = await seedFile(mount, x, 'raced.bin', 'application/octet-stream', 10, Buffer.alloc(10));

        let entered!: () => void;
        const waiting = new Promise<void>((r) => {
            entered = r;
        });
        let release!: () => void;
        const gate = new Promise<void>((r) => {
            release = r;
        });
        const getPath = mount.getPath.bind(mount);
        let gated = true;
        const spy = spyOn(mount, 'getPath').mockImplementation(async (id) => {
            if (gated && id === fileId) {
                gated = false;
                entered();
                await gate;
            }
            return getPath(id);
        });
        try {
            const second = mount.updatePath(fileId, { parentId: z });
            await waiting;
            await mount.updatePath(fileId, { parentId: y });
            expect((await mount.getPath(y))?.size).toBe(10);
            release();
            await second;
        } finally {
            spy.mockRestore();
        }

        expect((await mount.getPath(x))?.size).toBe(0);
        expect((await mount.getPath(y))?.size).toBe(0);
        expect((await mount.getPath(z))?.size).toBe(10);
    });

    // Off `local` no lock keeps a move away from a delete, a trash or an overwrite of the same item. The move starts at
    // every microtask of the other write, which uploads nothing, so no I/O hides the steps after it.
    test.each(['delete', 'trash', 'overwrite'] as const)(
        'a move racing the %s of its item leaves both folder sizes exact',
        async (op) => {
            const filesIn = (folderId: string): number | undefined =>
                mount.db.all<{ size: number }>(
                    sql`SELECT COALESCE(SUM(size), 0) AS size FROM paths WHERE parentId = ${folderId} AND trashedFrom IS NULL`,
                )[0]?.size;
            for (let ticks = 0; ticks < 60; ticks++) {
                const a = await mount.createFolder(rootId, `Race-${op}-${ticks}-a`);
                const b = await mount.createFolder(rootId, `Race-${op}-${ticks}-b`);
                const f = await seedFile(mount, a, 'f.bin', 'application/octet-stream', 5, Buffer.from('12345'));
                await mount.getPath(a);
                await mount.getPath(b);

                const upload = spyOn(tempFiles, 'uploadFromTemp').mockImplementation(async () => {});
                try {
                    const racing =
                        op === 'delete'
                            ? mount.deletePath(f)
                            : op === 'trash'
                              ? mount.trashPath(f)
                              : mount.writeFileFromTemp(f, crypto.randomUUID(), 9, sha256('123456789'));
                    for (let tick = 0; tick < ticks; tick++) await Promise.resolve();
                    await Promise.allSettled([racing, mount.updatePath(f, { parentId: b })]);
                } finally {
                    upload.mockRestore();
                }

                const read = async (id: string): Promise<number | undefined> => (await mount.getPath(id))?.size;
                expect([ticks, await read(a), await read(b)]).toEqual([ticks, filesIn(a), filesIn(b)]);
            }
        },
    );

    // A move knows its size, so the folders it leaves and enters keep a cached size and the next listing reads a column.
    test('a move keeps both folder chains cached', async () => {
        const top = await mount.createFolder(rootId, 'ShiftTop');
        const from = await mount.createFolder(top, 'ShiftFrom');
        const to = await mount.createFolder(rootId, 'ShiftTo');
        const fileId = await seedFile(mount, from, 'shifted.txt', 'text/plain', 7, Buffer.from('payload'));
        for (const id of [top, from, to]) await mount.getPath(id);
        const rootSize = (await mount.getRootFolder()).size;

        await mount.updatePath(fileId, { parentId: to });

        const cached = (id: string) =>
            mount.db.select({ size: paths.size }).from(paths).where(eq(paths.id, id)).get()?.size;
        expect([top, from, to].map(cached)).toEqual([0, 0, 7]);
        expect(cached(rootId)).toBe(rootSize);
    });

    // Computing an uncached folder's size would read its whole subtree inside the move's transaction. A write under the
    // folder that lands between the move's first read and its transaction leaves it and every folder above it uncached.
    test('a move of an uncached folder clears the new chain and leaves the old one exact', async () => {
        const top = await mount.createFolder(rootId, 'UncachedTop');
        const from = await mount.createFolder(top, 'UncachedFrom');
        const moved = await mount.createFolder(from, 'UncachedMoved');
        const to = await mount.createFolder(rootId, 'UncachedTo');
        await seedFile(mount, from, 'kept.txt', 'text/plain', 3, Buffer.from('abc'));
        await seedFile(mount, moved, 'carried.txt', 'text/plain', 5, Buffer.from('12345'));
        await mount.getPath(to);

        const transaction = mount.db.transaction.bind(mount.db);
        const spy = spyOn(mount.db, 'transaction').mockImplementation((run) => {
            mount.db
                .update(paths)
                .set({ size: null })
                .where(inArray(paths.id, [moved, from, top, rootId]))
                .run();
            return transaction(run);
        });
        try {
            await mount.updatePath(moved, { parentId: to });
        } finally {
            spy.mockRestore();
        }

        const cached = (id: string) =>
            mount.db.select({ size: paths.size }).from(paths).where(eq(paths.id, id)).get()?.size;
        expect([to, from, top].map(cached)).toEqual([null, null, null]);
        const read = async (id: string) => (await mount.getPath(id))?.size;
        expect(await Promise.all([moved, to, from, top].map(read))).toEqual([5, 5, 3, 3]);
    });

    // Every write shifts its size up the folder chains. Seeded random writes, half of them after a read of the chain
    // they change, so each lands on cached chains and on cleared ones alike. A cached size is exact, and a cleared one
    // is computed.
    test.each(['local', 'local-key'] as const)(
        'every folder size stays exact through mixed writes, %s',
        async (storageType) => {
            const m = await Mount.open(
                OWNER_ID,
                TEST_DIR,
                createTestMountConfig(`sizes-oracle-${storageType}`, storageType),
                createGetLocalDatabase(TEST_DIR),
            );
            await m.init();
            const root = present(await m.getRootFolder(), 'the root');

            let seed = 20261208;
            const random = (): number => {
                seed = (seed * 1103515245 + 12345) % 2147483648;
                return seed / 2147483648;
            };
            const pick = <T>(items: readonly T[]): T | undefined => items[Math.floor(random() * items.length)];
            let names = 0;
            const name = (): string => `n${names++}.bin`;
            const ids = (where: SQL): string[] =>
                m.db.all<{ id: string }>(sql`SELECT id FROM paths WHERE ${where} ORDER BY rowid`).map((r) => r.id);
            const liveFolders = (): string[] => ids(sql`type != 'file' AND trashedAt IS NULL`);
            const liveFiles = (): string[] => ids(sql`type = 'file' AND trashedAt IS NULL`);
            const liveItems = (): string[] => ids(sql`parentId IS NOT NULL AND trashedAt IS NULL`);
            const trashRoots = (): string[] => ids(sql`trashedFrom IS NOT NULL`);

            // The exact size of every folder, summed from its file rows. A trash root hangs under the mount root and
            // counts nowhere but in itself.
            const exact = (): Map<string, number> => {
                const rows = m.db.all<{ id: string; size: number }>(sql`
                WITH RECURSIVE sub(top, id) AS (
                    SELECT id, id FROM paths WHERE type != 'file'
                    UNION ALL
                    SELECT sub.top, p.id FROM paths p JOIN sub ON p.parentId = sub.id WHERE p.trashedFrom IS NULL
                )
                SELECT sub.top AS id, COALESCE(SUM(CASE WHEN p.type = 'file' THEN p.size END), 0) AS size
                FROM sub JOIN paths p ON p.id = sub.id GROUP BY sub.top
            `);
                return new Map(rows.map((row) => [row.id, row.size]));
            };
            const expectCachedExact = (): void => {
                const want = exact();
                const cached = m.db.all<{ id: string; size: number | null }>(
                    sql`SELECT id, size FROM paths WHERE type != 'file' AND size IS NOT NULL`,
                );
                for (const { id, size } of cached) expect({ id, size }).toEqual({ id, size: want.get(id) ?? -1 });
            };
            const expectReadExact = async (folderIds: readonly string[]): Promise<void> => {
                const want = exact();
                for (const id of folderIds)
                    expect({ id, size: (await m.getPath(id))?.size }).toEqual({ id, size: want.get(id) });
            };
            const bytes = (): Buffer => Buffer.alloc(1 + Math.floor(random() * 1000));
            const cacheChain = async (id: string | null): Promise<void> => {
                if (id && random() < 0.5) await m.getBreadcrumb(id);
            };
            const isInside = async (id: string, ancestorId: string): Promise<boolean> =>
                (await m.getBreadcrumb(id)).some((crumb) => crumb.id === ancestorId);

            const writes: (() => Promise<unknown>)[] = [
                async () => {
                    const data = bytes();
                    const parent = pick(liveFolders());
                    if (!parent) return;
                    await cacheChain(parent);
                    await seedFile(m, parent, name(), 'application/octet-stream', data.length, data);
                },
                async () => {
                    const parent = pick(liveFolders());
                    if (parent) await m.createFolder(parent, name());
                },
                async () => {
                    const [file, target] = [pick(liveFiles()), pick(liveFolders())];
                    if (file && target) await m.updatePath(file, { parentId: target });
                },
                async () => {
                    const [folder, target] = [pick(liveFolders()), pick(liveFolders())];
                    if (!folder || !target || folder === root.id || (await isInside(target, folder))) return;
                    await m.updatePath(folder, { parentId: target });
                },
                async () => {
                    const item = pick(liveItems());
                    if (!item) return;
                    await cacheChain(item);
                    await m.trashPath(item);
                },
                async () => {
                    const item = pick(trashRoots());
                    if (!item) return;
                    await cacheChain(await m.getTrashedFrom(item));
                    await m.restorePath(item);
                },
                async () => {
                    const item = random() < 0.5 ? pick(liveItems()) : pick(trashRoots());
                    if (!item) return;
                    await cacheChain(item);
                    await m.deletePath(item);
                },
                async () => {
                    const file = pick(liveFiles());
                    if (!file) return;
                    await cacheChain(file);
                    await overwriteFile(m, file, bytes());
                },
                async () => {
                    const [item, target] = [pick(liveItems()), pick(liveFolders())];
                    if (!item || !target || (await isInside(target, item))) return;
                    await cacheChain(target);
                    await m.copyPath(
                        m,
                        await m.listCopy(await m.getActivePath(item)),
                        target,
                        name(),
                        (id) => m.deletePath(id),
                        TEST_ACTOR,
                    );
                },
            ];

            for (let step = 0; step < 300; step++) {
                // A name a copy brought along can be taken in the target, and the refused write changes nothing.
                await pick(writes)?.()?.catch((e: unknown) => {
                    if (!(e instanceof ApiError) || e.status !== 409) throw e;
                });
                expectCachedExact();
                if (random() < 0.3) await expectReadExact([pick(liveFolders()) ?? root.id]);
            }

            await expectReadExact(liveFolders());
            m.db.run(sql`UPDATE paths SET size = NULL WHERE type != 'file'`);
            await expectReadExact(liveFolders());
            await m.closeAllDatabases();
        },
    );

    test('managed-db growth updates container size on sync', async () => {
        const testDocSchema = {
            items: sqliteTable('items', {
                id: integer('id').primaryKey(),
                data: text('data'),
            }),
        };
        const testDocConfig: DatabaseConfig<typeof testDocSchema> = {
            name: 'test-doc',
            currentVersion: 1,
            schema: testDocSchema,
            synchronous: 'NORMAL',
            migrations: [
                {
                    version: 1,
                    up: (db) => {
                        db.exec(`CREATE TABLE items (id INTEGER PRIMARY KEY, data TEXT)`);
                    },
                },
            ],
        };

        const containerId = await mount.createFolder(rootId, 'DocContainer', 'doc');
        const dataDbId = await mount.touchFile(containerId, 'data.db', 'application/x-sqlite3');

        const managed = await mount.createDatabase(testDocConfig, dataDbId);
        for (let i = 0; i < 50; i++) {
            managed.db
                .insert(testDocSchema.items)
                .values({ id: i, data: 'x'.repeat(200) })
                .run();
        }
        await managed.close();

        const dataRow = await mount.getPath(dataDbId);
        expect(dataRow?.size).toBe((await mount.storage.size(await mount.getStorageKey(dataDbId))) ?? -1);

        const container = await mount.getPath(containerId);
        // Container's only child is data.db, so the container's lazy-recomputed
        // size should match the data.db row's size.
        expect(container?.size).toBe(dataRow?.size);
    });
});

describe('Managed-db open vs create', () => {
    const minimalSchema = {
        items: sqliteTable('items', {
            id: integer('id').primaryKey(),
        }),
    };
    const minimalConfig: DatabaseConfig<typeof minimalSchema> = {
        name: 'open-create-test',
        currentVersion: 1,
        schema: minimalSchema,
        synchronous: 'NORMAL',
        migrations: [
            {
                version: 1,
                up: (db) => {
                    db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY)');
                },
            },
        ],
    };

    let mount: Mount;
    let rootId: string;

    beforeAll(async () => {
        const config = createTestMountConfig('test-open-create', 'local-key');
        mount = await Mount.open(OWNER_ID, TEST_DIR, config, createGetLocalDatabase(TEST_DIR));
        await mount.init();
        rootId = (await mount.getRootFolder()).id;
    });

    test('createDatabase provisions a real storage object', async () => {
        const containerId = await mount.createFolder(rootId, 'CreateProvisions', 'doc');
        const dataDbId = await mount.touchFile(containerId, 'data.db', 'application/x-sqlite3');

        // Pre-condition: touchFile creates the metadata row but no storage
        // object — an open must reject.
        expect((await rejectionOf(mount.withDatabase(minimalConfig, dataDbId, async () => {}))).message).toContain(
            'Stored data not found',
        );

        await mount.createDatabase(minimalConfig, dataDbId);
        await mount.closeDatabase(dataDbId);

        // The sync wrote the object's size into the row, so a non-zero size means a real SQLite file was stored.
        const dataRow = await mount.getPath(dataDbId);
        expect(dataRow?.size).toBe((await mount.storage.size(await mount.getStorageKey(dataDbId))) ?? -1);
    });

    test('createDatabase twice for the same path throws on the second call', async () => {
        const containerId = await mount.createFolder(rootId, 'DoubleCreate', 'doc');
        const dataDbId = await mount.touchFile(containerId, 'data.db', 'application/x-sqlite3');

        await mount.createDatabase(minimalConfig, dataDbId);
        expect((await rejectionOf(mount.createDatabase(minimalConfig, dataDbId))).message).toContain(
            'already in cache',
        );
        await mount.closeDatabase(dataDbId);
    });

    // A close whose final sync FAILED must not cleanupTemp: the temp is the only copy holding
    // the unsynced tail, and a surviving temp is the unclean-shutdown marker the next
    // open adopts + re-syncs. Deleting it would silently serve stale storage bytes on reopen.
    test('close() with a failing final sync rejects but leaves the crash-recovery temp', async () => {
        const config = createTestMountConfig('test-failed-close', 'local');
        const failMount = await Mount.open(OWNER_ID, TEST_DIR, config, createGetLocalDatabase(TEST_DIR));
        await failMount.init();
        const failRootId = (await failMount.getRootFolder()).id;
        const containerId = await failMount.createFolder(failRootId, 'FailedCloseDoc', 'doc');
        const dataDbId = await failMount.touchFile(containerId, 'data.db', 'application/x-sqlite3');

        const managed = await failMount.createDatabase(minimalConfig, dataDbId);
        managed.db.insert(minimalSchema.items).values({ id: 1 }).run();

        const storage = failMount.storage;
        const realWrite = storage.write.bind(storage);
        storage.write = async () => {
            throw new Error('injected write failure');
        };
        try {
            expect((await rejectionOf(failMount.closeDatabase(dataDbId))).message).toContain('injected write failure');
        } finally {
            storage.write = realWrite;
        }

        expect(existsSync(failMount.getTempPath(dataDbId))).toBe(true);
    });
});

describe('LocalStorage safety', () => {
    let storage: LocalStorage;

    beforeAll(() => {
        storage = new LocalStorage(join(TEST_DIR, 'safety-storage'));
    });

    test('rename throws when source does not exist', async () => {
        expect((await rejectionOf(storage.rename('nonexistent', 'target'))).message).toContain('source path not found');
    });
});

describe('content search (upsertPathContent / clearPathContent / searchPaths body)', () => {
    let mount: Mount;
    let rootId: string;

    beforeAll(async () => {
        const config = createTestMountConfig('test-content-search', 'local-key');
        mount = await Mount.open(OWNER_ID, TEST_DIR, config, createGetLocalDatabase(TEST_DIR));
        await mount.init();
        rootId = (await mount.getRootFolder()).id;
    });

    test('searchPaths finds a file by its body content and ranks name over body', async () => {
        // Two files: one whose NAME contains the term, one whose only BODY contains it.
        const bodyHit = await mount.touchFile(rootId, 'quarterly-notes.txt', 'text/plain');
        const nameHit = await mount.touchFile(rootId, 'z004term-in-name.txt', 'text/plain');
        upsertPathContent(mount, bodyHit, 'budget figures for z004term and more');

        const hits = mount.searchPaths({ q: 'z004term', limit: 20 });
        const ids = hits.map((h) => h.path.id);
        expect(ids).toContain(bodyHit);
        expect(ids).toContain(nameHit);
        // Name match outranks body-only match (structural boost).
        expect(ids.indexOf(nameHit)).toBeLessThan(ids.indexOf(bodyHit));
    });

    const OLD = new Date('2020-01-01T00:00:00Z');

    async function setRow(id: string, set: Partial<typeof paths.$inferInsert>): Promise<void> {
        await mount.db.update(paths).set(set).where(eq(paths.id, id));
    }

    test('an old exact name makes the cut, and then the newest of the other names', async () => {
        const exact = await mount.touchFile(rootId, 'Blorvex.txt', 'text/plain');
        await setRow(exact, { updatedAt: OLD });
        const others: string[] = [];
        for (const year of [2023, 2025, 2022, 2024]) {
            const id = await mount.createFolder(rootId, `blorvex${year}`);
            await setRow(id, { updatedAt: new Date(`${year}-01-01T00:00:00Z`) });
            others.push(id);
        }

        const hits = mount.searchPaths({ q: 'blorvex', limit: 3 });
        expect(hits.map((hit) => [hit.path.id, hit.match])).toEqual([
            [exact, 'exact-stem'],
            [others[1], 'name'],
            [others[3], 'name'],
        ]);
    });

    test.each([
        ['Résumé.pdf', 'resume candidate', 'resume'],
        ['Q4_Budget.xlsx', 'q4 budget draft', 'q4 budget'],
    ])('%s is exact before newer names, as the index reads it', async (name, newer, q) => {
        const exact = await mount.touchFile(rootId, name, 'application/octet-stream');
        await setRow(exact, { updatedAt: OLD });
        for (let i = 0; i < 8; i++) await mount.createFolder(rootId, `${newer} ${i}`);
        expect(mount.searchPaths({ q, limit: 6 })[0]).toMatchObject({ path: { id: exact }, match: 'exact-stem' });
    });

    test.each([
        ['budget.txt', 'budget.txt', 'budget.txt.bak'],
        ['zebra.txt', 'zebra.txt', 'zebra.txt.bak'],
        ['mango', 'mango', 'mango.txt'],
        ['quince', 'quince.eigendoc', 'quince.txt'],
    ])('%s finds %s before %s, whichever is newer', async (q, whole, longer) => {
        await setRow(await mount.touchFile(rootId, whole, 'application/octet-stream'), {
            updatedAt: new Date(2020, 0),
        });
        const other = await mount.touchFile(rootId, longer, 'application/octet-stream');
        for (const year of [2010, 2030]) {
            await setRow(other, { updatedAt: new Date(year, 0) });
            expect(mount.searchPaths({ q, limit: 2 }).map((hit) => hit.path.name)).toEqual([whole, longer]);
            expect(mount.searchPaths({ q, limit: 1 }).map((hit) => hit.path.name)).toEqual([whole]);
        }
    });

    test('an old text that is all about the word makes the cut before newer ones that mention it once', async () => {
        const about = await mount.touchFile(rootId, 'about.txt', 'text/plain');
        upsertPathContent(mount, about, 'grumtal grumtal grumtal');
        await setRow(about, { updatedAt: OLD });
        for (let i = 0; i < 3; i++) {
            const id = await mount.touchFile(rootId, `mention-${i}.txt`, 'text/plain');
            upsertPathContent(mount, id, 'a long note about the garden and the weather that says grumtal once');
        }
        expect(mount.searchPaths({ q: 'grumtal', limit: 2 }).map((hit) => hit.path.id)).toContain(about);
    });

    test.each(['NFC', 'NFD'])('a name with an accent, stored as %s, is exact in any case', async (form) => {
        const id = await mount.touchFile(await mount.createFolder(rootId, form), 'Überblick.txt', 'text/plain');
        await setRow(id, { name: 'Überblick.txt'.normalize(form) });
        const found = mount.searchPaths({ q: 'überblick', limit: 20 }).find((hit) => hit.path.id === id);
        expect(found?.match).toBe('exact-stem');
    });

    test('words typed in decomposed form find the name and the text that hold them', async () => {
        const byName = await mount.touchFile(rootId, 'Königsweg.txt', 'text/plain');
        const byBody = await mount.touchFile(rootId, 'route.txt', 'text/plain');
        upsertPathContent(mount, byBody, 'over de königsweg');
        const hits = mount.searchPaths({ q: 'königsweg'.normalize('NFD'), limit: 20 });
        expect(hits.map((hit) => hit.path.id)).toEqual([byName, byBody]);
    });

    test('clearPathContent and AFTER DELETE both remove the content row from search', async () => {
        const f = await mount.touchFile(rootId, 'plain.txt', 'text/plain');
        upsertPathContent(mount, f, 'zelphine appears here');
        expect(mount.searchPaths({ q: 'zelphine', limit: 20 }).some((h) => h.path.id === f)).toBe(true);

        clearPathContent(mount, f);
        expect(mount.searchPaths({ q: 'zelphine', limit: 20 }).some((h) => h.path.id === f)).toBe(false);

        // Re-add, then delete the PATH — the AFTER DELETE trigger must clear path_content.
        upsertPathContent(mount, f, 'zelphine appears here');
        await mount.deletePath(f);
        expect(mount.searchPaths({ q: 'zelphine', limit: 20 }).some((h) => h.path.id === f)).toBe(false);
    });
});

describe('content index dirty marks', () => {
    let mount: Mount;
    let rootId: string;

    beforeAll(async () => {
        const config = createTestMountConfig('test-content-dirty', 'local-key');
        mount = await Mount.open(OWNER_ID, TEST_DIR, config, createGetLocalDatabase(TEST_DIR));
        await mount.init();
        rootId = (await mount.getRootFolder()).id;
    });

    test('creating a plaintext file marks it contentDirty; a binary file does not', async () => {
        const txt = await mount.touchFile(rootId, 'marked.txt', 'text/plain');
        const png = await mount.touchFile(rootId, 'image.png', 'image/png');
        const dirtyIds = getContentDirtyPaths(mount, 0, 100).map((p) => p.id);
        expect(dirtyIds).toContain(txt);
        expect(dirtyIds).not.toContain(png);
    });

    test('getContentDirtyPaths honours the re-extract cap', async () => {
        const txt = await mount.touchFile(rootId, 'cap-test.txt', 'text/plain');
        expect(getContentDirtyPaths(mount, 0, 100).map((p) => p.id)).toContain(txt);
        markContentIndexed(mount, txt);
        expect(getContentDirtyPaths(mount, 120, 100).map((p) => p.id)).not.toContain(txt);
    });

    // Overwrites mirror a create's isSearchableTextFile gate — a binary PUT must not queue a re-extract.
    test('overwriting a plaintext file re-marks it contentDirty; a binary overwrite does not', async () => {
        const txt = await mount.touchFile(rootId, 'rewrite.txt', 'text/plain');
        const png = await mount.touchFile(rootId, 'rewrite.png', 'image/png');
        clearContentDirty(mount, txt);
        clearContentDirty(mount, png);

        await overwriteFile(mount, txt, Buffer.from('fresh text'));
        await overwriteFile(mount, png, Buffer.from([137, 80, 78, 71]));

        const dirtyIds = getContentDirtyPaths(mount, -1, 100).map((p) => p.id);
        expect(dirtyIds).toContain(txt);
        expect(dirtyIds).not.toContain(png);
    });

    test('overwriting from a temp file (streaming PUT) follows the same searchable gate', async () => {
        const txt = await mount.touchFile(rootId, 'stream.txt', 'text/plain');
        const png = await mount.touchFile(rootId, 'stream.png', 'image/png');
        clearContentDirty(mount, txt);
        clearContentDirty(mount, png);

        await Bun.write(mount.getTempPath('overwrite-txt'), 'streamed text');
        await mount.writeFileFromTemp(txt, 'overwrite-txt', 13, 'hash-a');
        await Bun.write(mount.getTempPath('overwrite-png'), Buffer.from([137, 80, 78, 71]));
        await mount.writeFileFromTemp(png, 'overwrite-png', 4, 'hash-b');

        const dirtyIds = getContentDirtyPaths(mount, -1, 100).map((p) => p.id);
        expect(dirtyIds).toContain(txt);
        expect(dirtyIds).not.toContain(png);
    });

    test('a write from a missing temp file fails, and an overwrite keeps the stored bytes and the row', async () => {
        const kept = await seedFile(mount, rootId, 'kept.txt', 'text/plain', 4, Buffer.from('good'));

        const overwrite = await rejectionOf(mount.writeFileFromTemp(kept, 'never-written', 0, 'hash-c'));
        expect(isEnoent(overwrite)).toBe(true);
        expect(await (await mount.readFile(kept))?.text()).toBe('good');
        expect((await mount.getPath(kept))?.size).toBe(4);

        const create = await rejectionOf(
            mount.createFileFromTemp(rootId, 'never.txt', 'text/plain', 0, 'hash-d', 'never-written'),
        );
        expect(isEnoent(create)).toBe(true);
        expect(await mount.getChildByName(rootId, 'never.txt')).toBeNull();
    });
});

describe('trash/restore content reindex', () => {
    // A container trashed while contentDirty=1 is skipped by the drain (trashedAt filter), so restore
    // must re-kick the reindexer — otherwise its body search stays stale until the next unrelated write.
    test('restoring a trashed dirty container re-kicks the reindexer', async () => {
        const docConfig: DatabaseConfig<typeof docSchema> = {
            name: 'restore-reindex-test',
            currentVersion: 1,
            schema: docSchema,
            synchronous: 'NORMAL',
            migrations: [{ version: 1, up: (db) => db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, data TEXT)') }],
        };
        let body = 'grendelone';
        let onExtract: (() => void) | undefined;
        const extract: ContentExtractor = async () => {
            onExtract?.();
            return body;
        };
        const config = createTestMountConfig('test-restore-reindex', 'local-key');
        const mount = await Mount.open(OWNER_ID, TEST_DIR, config, createGetLocalDatabase(TEST_DIR), extract);
        await mount.init();
        const rootId = (await mount.getRootFolder()).id;

        const containerId = await mount.createFolder(rootId, 'RestoreDoc', 'doc');
        const dataDbId = await mount.touchFile(containerId, 'data.db', 'application/x-sqlite3');
        const managed = await mount.createDatabase(docConfig, dataDbId);

        // First index: a synced write marks the container dirty; the drain extracts body v1.
        managed.db.insert(docSchema.items).values({ id: 1, data: 'a' }).run();
        await managed.flush();
        await mount.reindexQueue?.drain();
        expect(mount.searchPaths({ q: 'grendelone', limit: 20 }).some((h) => h.path.id === containerId)).toBe(true);

        // Dirty it again, then trash and close it as Drive's trash does (the close syncs it, re-marking the
        // container; the 2-min cap defers that drain). Age the index stamp so a restore-time drain is due now.
        body = 'grendeltwo';
        managed.db.insert(docSchema.items).values({ id: 2, data: 'b' }).run();
        await mount.trashPath(containerId);
        await mount.closeDatabase(dataDbId, { skipFinalSnapshot: true });
        mount.db.run(sql`UPDATE paths SET contentIndexedAt = 0 WHERE id = ${containerId}`);

        let kicked = false;
        onExtract = () => {
            kicked = true;
        };
        await mount.restorePath(containerId);
        // Without the kick nothing drives the queue again, and the extract never runs.
        const ran = await eventually(() => kicked, 'the reindex kick').then(
            () => true,
            () => false,
        );
        await mount.closeAllDatabases(); // settles the in-flight drain + cancels timers before asserting
        expect(ran).toBe(true);
        expect(mount.searchPaths({ q: 'grendeltwo', limit: 20 }).some((h) => h.path.id === containerId)).toBe(true);
    });
});

describe('the content reindex queue', () => {
    let mount: Mount;
    let rootId: string;

    // A path one test leaves dirty would be drained by the next test's queue, so each test has its own mount.
    beforeEach(async () => {
        const config = createTestMountConfig(`test-reindex-${crypto.randomUUID()}`, 'local-key');
        mount = await Mount.open(OWNER_ID, TEST_DIR, config, createGetLocalDatabase(TEST_DIR));
        await mount.init();
        rootId = (await mount.getRootFolder()).id;
    });

    // Clearing the dirty bit would drop the file from body search until its next write. The failure only stamps
    // contentIndexedAt, so the retry waits for the cap.
    test('a failed extract keeps the path dirty; a later success indexes it and clears the bit', async () => {
        const txt = await mount.touchFile(rootId, 'reindex-retry.txt', 'text/plain');

        let shouldThrow = true;
        const queue = new ContentReindexQueue({
            mount,
            label: 'retry-test',
            extract: async () => {
                if (shouldThrow) throw new Error('transient extract failure');
                return 'flibberretry body text';
            },
        });

        // Transient failure: the bit must survive (negative cap bypasses the window → returned iff dirty).
        await queue.drain();
        expect(getContentDirtyPaths(mount, -1, 100).map((p) => p.id)).toContain(txt);
        // The failed attempt stamped contentIndexedAt, so within the cap window the row is deferred —
        // still owed (dirty), but not due: no hot-spin on a persistently failing extract.
        expect(getContentDirtyPaths(mount, CONTENT_REINDEX_CAP_SECONDS, 100).map((p) => p.id)).not.toContain(txt);
        expect(mount.searchPaths({ q: 'flibberretry', limit: 20 }).some((h) => h.path.id === txt)).toBe(false);

        // Production retries once the 2-min cap elapses; age the attempt stamp so the drain sees the row
        // as due without a real wall-clock wait.
        mount.db.run(sql`UPDATE paths SET contentIndexedAt = 0 WHERE id = ${txt}`);

        // Retry succeeds: the body indexes and the bit is finally cleared.
        shouldThrow = false;
        await queue.drain();
        await queue.close();
        expect(mount.searchPaths({ q: 'flibberretry', limit: 20 }).some((h) => h.path.id === txt)).toBe(true);
        expect(getContentDirtyPaths(mount, -1, 100).map((p) => p.id)).not.toContain(txt);
    });

    // The drain of the first kick is over within these ticks, and the second kick must not join it.
    test.each([0, 1])('a path changed %i ticks into a drain with nothing to do is still extracted', async (ticks) => {
        const id = await mount.touchFile(rootId, `reindex-at-drain-end-${ticks}.txt`, 'text/plain');
        const extracted: string[] = [];
        const queue = new ContentReindexQueue({
            mount,
            label: 'drain-end-test',
            extract: async (_mount, path) => {
                extracted.push(path.id);
                return 'body text';
            },
        });
        await queue.drain();
        expect(extracted).toEqual([id]);

        queue.kick();
        for (let tick = 0; tick < ticks; tick++) await null;
        mount.db.run(sql`UPDATE paths SET contentDirty = 1, contentIndexedAt = NULL WHERE id = ${id}`);
        queue.kick();

        await eventually(() => extracted.length === 2, 'the extract of the change');
        await queue.close();
    });

    // The timer fires in the second a row comes due, so a drain that finds nothing then would set it again at once.
    test('a drain extracts a changed path in the very second the cap ends', async () => {
        const id = await mount.touchFile(rootId, 'reindex-due.txt', 'text/plain');
        const extracted: string[] = [];
        const queue = new ContentReindexQueue({
            mount,
            label: 'due-test',
            extract: async (_mount, path) => {
                extracted.push(path.id);
                return 'body text';
            },
        });

        mount.db.run(sql`
            UPDATE paths SET contentIndexedAt = unixepoch() - ${CONTENT_REINDEX_CAP_SECONDS} WHERE id = ${id}
        `);
        await queue.drain();
        await queue.close();

        expect(extracted).toEqual([id]);
    });

    test('keeps the event loop turning between the paths it extracts', async () => {
        for (let i = 0; i < 20; i++) await mount.touchFile(rootId, `reindex-turn-${i}.txt`, 'text/plain');
        const queue = new ContentReindexQueue({ mount, label: 'turn-test', extract: async () => 'body text' });

        const turns = countLoopTurns();
        await queue.drain().finally(turns.stop);
        await queue.close();

        expect(getContentDirtyPaths(mount, -1, 100)).toEqual([]);
        expect(turns.read()).toBeGreaterThanOrEqual(20);
    });

    test('a busy refusal ends the pass, and the retry extracts the paths after it', async () => {
        const first = await mount.touchFile(rootId, 'reindex-busy-1.txt', 'text/plain');
        const second = await mount.touchFile(rootId, 'reindex-busy-2.txt', 'text/plain');
        const third = await mount.touchFile(rootId, 'reindex-busy-3.txt', 'text/plain');
        const extracted: string[] = [];
        const queue = new ContentReindexQueue({
            mount,
            label: 'busy-test',
            extract: async (_m, path) => {
                extracted.push(path.id);
                if (extracted.length === 1) throw new ApiError(503, BUSY_MESSAGE);
                return 'zibbleretry body text';
            },
        });
        const errors = spyOn(console, 'error');
        const timers = spyOn(globalThis, 'setTimeout');
        try {
            await queue.drain();
            expect(extracted).toHaveLength(1);
            expect(errors.mock.calls).toEqual([]);
            expect(timers.mock.calls.map((call) => call[1])).toContain(CONTENT_REINDEX_CAP_SECONDS * 1000);
            // What the retry timer runs: the refused path waits for the cap, the paths after it are due now.
            await queue.drain();
            await queue.close();
        } finally {
            errors.mockRestore();
            timers.mockRestore();
        }
        const refused = extracted[0];
        expect(new Set(extracted)).toEqual(new Set([first, second, third]));
        expect(extracted.slice(1)).not.toContain(refused);
        expect(getContentDirtyPaths(mount, -1, 100).map((p) => p.id)).toContain(refused);
        const hits = mount.searchPaths({ q: 'zibbleretry', limit: 20 }).map((h) => h.path.id);
        expect(hits.sort()).toEqual(extracted.slice(1).sort());
    });

    test('an extract that fails on storage logs the error with its cause', async () => {
        const txt = await mount.touchFile(rootId, 'reindex-outage.txt', 'text/plain');
        const failure = storageUnavailable(new Error('disk unplugged'));
        const queue = new ContentReindexQueue({
            mount,
            label: 'outage-test',
            extract: async () => {
                throw failure;
            },
        });
        const errors = spyOn(console, 'error');
        const warnings = spyOn(console, 'warn');
        try {
            await queue.drain();
            await queue.close();
            expect(warnings.mock.calls).toEqual([]);
            expect(errors.mock.calls).toEqual([[`[content-reindex] extract failed for ${txt}:`, failure]]);
        } finally {
            errors.mockRestore();
            warnings.mockRestore();
        }
    });

    // A gone data.db answers 410 on every open, so retrying it every cap window never ends. It indexes as
    // empty instead; a version restore re-marks it.
    test('a 410 extract clears the body from search and leaves the path indexed', async () => {
        const txt = await mount.touchFile(rootId, 'reindex-gone.txt', 'text/plain');
        upsertPathContent(mount, txt, 'quorblegone body text');
        const queue = new ContentReindexQueue({
            mount,
            label: 'gone-test',
            extract: async () => {
                throw storageGone();
            },
        });

        await queue.drain();
        await queue.close();
        expect(getContentDirtyPaths(mount, -1, 100).map((p) => p.id)).not.toContain(txt);
        expect(mount.searchPaths({ q: 'quorblegone', limit: 20 }).some((h) => h.path.id === txt)).toBe(false);
    });

    // A document trashed after the batch read has no live data.db by its capture. That is no failure to
    // log, and the row stays dirty for the drain its restore kicks.
    test('a container trashed between the batch read and its capture logs nothing and stays dirty', async () => {
        const containerId = await mount.createFolder(rootId, 'reindex-trashed', 'doc');
        await mount.touchFile(containerId, 'data.db', 'application/x-sqlite3');
        mount.markContentDirty(containerId);
        const queue = new ContentReindexQueue({
            mount,
            label: 'trashed-test',
            extract: async (m, path) => {
                await m.trashPath(path.id);
                await captureCollabSource(m, path);
                return '';
            },
        });
        const errors = spyOn(console, 'error');
        try {
            await queue.drain();
            await queue.close();
            expect(errors.mock.calls).toEqual([]);
        } finally {
            errors.mockRestore();
        }
        await mount.restorePath(containerId);
        expect(getContentDirtyPaths(mount, -1, 100).map((p) => p.id)).toContain(containerId);
    });

    test('a folder deleted for good while its files are extracted logs nothing', async () => {
        const folderId = await mount.createFolder(rootId, 'reindex-deleted');
        for (let i = 0; i < 3; i++) await mount.touchFile(folderId, `${i}.txt`, 'text/plain');
        let extracts = 0;
        const queue = new ContentReindexQueue({
            mount,
            label: 'deleted-test',
            extract: async (m, { id }) => {
                if (extracts++ === 0) await m.deletePath(folderId);
                await m.getActivePath(id);
                return 'body text';
            },
        });
        const errors = spyOn(console, 'error');
        try {
            await queue.drain();
            await queue.close();
            expect(extracts).toBe(3);
            expect(errors.mock.calls).toEqual([]);
        } finally {
            errors.mockRestore();
        }
    });
});

describe('the root cannot be renamed or moved', () => {
    for (const storageType of ['local', 'local-key'] as const) {
        test(`a rename of the root is refused, not reported as done, on ${storageType}`, async () => {
            const config = createTestMountConfig(`root-rename-${storageType}`, storageType);
            const mount = await Mount.open(OWNER_ID, TEST_DIR, config, createGetLocalDatabase(TEST_DIR));
            await mount.init();
            const root = await mount.getRootFolder();

            const error = await rejectionOf(mount.updatePath(root.id, { name: 'renamed' }));

            expect(error).toBeInstanceOf(ApiError);
            expect((await mount.getRootFolder()).name).toBe(root.name);
        });
    }
});
