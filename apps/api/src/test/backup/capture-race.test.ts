import { Database } from 'bun:sqlite';
import { describe, expect, spyOn, test } from 'bun:test';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { join } from 'node:path';
import type { DrivePath } from '@workspace/lib/types/drive';
import { eq } from 'drizzle-orm';
import * as captureModule from '../../lib/backup/capture';
import { runHomeBackup, startBackupJob } from '../../lib/backup/jobs';
import { restoreHome } from '../../lib/backup/restore';
import { verifyFolder } from '../../lib/backup/verify';
import { getHome } from '../../lib/home/get-home';
import { Mount } from '../../lib/mount/mount';
import { paths } from '../../lib/mount/schema';
import { clearContentDirty } from '../../lib/mount/search-index';
import { overwriteFile } from '../mount-test-helpers';
import type { TestUser } from '../setup';
import {
    assertJson,
    authedRequest,
    chatPost,
    createTestUserOnStorage,
    driveDeleteForever,
    driveGetList,
    driveMove,
    drivePost,
    drivePut,
    driveTrash,
    driveUpload,
} from '../setup';
import { countLoopTurns, findOrFail, present } from '../wait-test-helpers';
import { snapshotInto, waitForJob } from './backup-test-helpers';

const M = 'default';
const REPORTS = [0, 1, 2, 3, 4];

const raceUser = (storageType: 'local-fullnames' | 'local-id') => createTestUserOnStorage(storageType, 'Race');

async function seed(user: TestUser) {
    const t = user.sessionToken;
    const root = await assertJson<DrivePath>(await authedRequest(t, `/drive/${user.id}/${M}/root`));
    const projects = await drivePost(t, user.id, M, `folder/${root.id}`, { folderName: 'Projects' });
    for (const i of REPORTS)
        await driveUpload(t, user.id, M, projects.id, new File([`report ${i}`], `report-${i}.txt`));
    const single = await driveUpload(t, user.id, M, root.id, new File(['single'], 'zz-single.txt'));
    const archive = await drivePost(t, user.id, M, `folder/${root.id}`, { folderName: 'Archive' });
    return { root, projects, single, archive };
}

// A document with one saved version, created after seed's files so the capture reaches it after its first plain read.
async function seedDocument(user: TestUser, parentId: string) {
    const t = user.sessionToken;
    const doc = await drivePost(t, user.id, M, `folder/${parentId}/create/doc`, { fileName: 'Plan' });
    const saved = await authedRequest(t, `/drive/${user.id}/${M}/file/${doc.id}/versions/save`, { method: 'POST' });
    expect(saved.status).toBe(200);
    const [version] = await assertJson<DrivePath[]>(
        await authedRequest(t, `/drive/${user.id}/${M}/file/${doc.id}/versions`),
    );
    return { doc, version };
}

async function defaultMount(user: TestUser): Promise<Mount> {
    return findOrFail((await getHome(user.id)).drive.getMounts(), (mount) => mount.id === M);
}

// The user's action starts right before the capture reads its first plain file and runs to its end, or until it
// waits for the tree lock the capture holds: awaiting it there would wait on the capture itself.
function duringCapture(action: () => Promise<unknown>) {
    const readKey = Mount.prototype.readKey;
    const withTreeExclusive = Mount.prototype.withTreeExclusive;
    const queued = Promise.withResolvers<void>();
    let done: Promise<unknown> = Promise.resolve();
    let fired = false;
    const exclusive = spyOn(Mount.prototype, 'withTreeExclusive').mockImplementation(function <T>(
        this: Mount,
        fn: () => Promise<T>,
    ) {
        queued.resolve();
        return withTreeExclusive.bind(this)(fn);
    });
    const read = spyOn(Mount.prototype, 'readKey').mockImplementation(async function (this: Mount, key: string) {
        if (!fired) {
            fired = true;
            done = action();
            await Promise.race([done, queued.promise]);
        }
        return readKey.call(this, key);
    });
    return {
        settled: () => done,
        restore: () => {
            read.mockRestore();
            exclusive.mockRestore();
        },
    };
}

async function captureDuring(user: TestUser, action: () => Promise<unknown>) {
    const race = duringCapture(action);
    try {
        const result = await snapshotInto(await getHome(user.id), 'full');
        await race.settled();
        return result;
    } finally {
        race.restore();
    }
}

function backupJob(user: TestUser) {
    return waitForJob(startBackupJob('backup', user.id, undefined, (s, p) => runHomeBackup(user.id, s, p)).id);
}

async function backupDuring(user: TestUser, action: () => Promise<unknown>) {
    const race = duringCapture(action);
    try {
        const job = await backupJob(user);
        await race.settled();
        return job;
    } finally {
        race.restore();
    }
}

// The archived rows' own paths: the archive holds a file's bytes where its archived row says it is.
function archivedReports(folder: string): string[] {
    const data = join(folder, 'home/mounts', M, 'data');
    return REPORTS.map((i) => readFileSync(join(data, 'Projects', `report-${i}.txt`), 'utf8'));
}

function archivedRow(folder: string, id: string) {
    const db = new Database(join(folder, 'home/mounts', M, 'metadata.db'), { readonly: true });
    try {
        return db
            .query<{ name: string; size: number | null; hash: string | null; contentDirty: number }, [string]>(
                'SELECT name, size, hash, contentDirty FROM paths WHERE id = ?',
            )
            .get(id);
    } finally {
        db.close();
    }
}

const reportBodies = REPORTS.map((i) => `report ${i}`);

describe('a capture on a by-name mount takes a file the user moves meanwhile', () => {
    test('a folder renamed during the capture', async () => {
        const user = await raceUser('local-fullnames');
        const { projects } = await seed(user);
        const { folder } = await captureDuring(user, () =>
            drivePut(user.sessionToken, user.id, M, `path/${projects.id}/rename`, { newName: 'Projects 2026' }),
        );
        expect(archivedRow(folder, projects.id)?.name).toBe('Projects');
        expect(archivedReports(folder)).toEqual(reportBodies);
        expect((await verifyFolder(folder)).status).toBe('verified');
    });

    test('a folder moved during the capture', async () => {
        const user = await raceUser('local-fullnames');
        const { projects, archive } = await seed(user);
        const { folder } = await captureDuring(user, () =>
            driveMove(user.sessionToken, user.id, M, [projects.id], archive.id),
        );
        expect(archivedReports(folder)).toEqual(reportBodies);
        expect((await verifyFolder(folder)).status).toBe('verified');
    });

    test('a file overwritten after the database copy is archived with a row that describes its new bytes', async () => {
        const user = await raceUser('local-fullnames');
        const { single } = await seed(user);
        const mount = await defaultMount(user);
        // Indexed with its old bytes when the database is copied.
        clearContentDirty(mount, single.id);
        const overwritten = Buffer.from('single, overwritten');
        const { folder } = await captureDuring(user, () => overwriteFile(mount, single.id, overwritten));
        expect(readFileSync(join(folder, 'home/mounts', M, 'data/zz-single.txt'))).toEqual(overwritten);
        expect(archivedRow(folder, single.id)).toMatchObject({
            size: overwritten.byteLength,
            hash: new Bun.CryptoHasher('sha256').update(overwritten).digest('hex'),
            contentDirty: 1,
        });
        expect((await verifyFolder(folder)).status).toBe('verified');
    });

    test('an archive whose file row does not describe its bytes fails verify', async () => {
        const user = await raceUser('local-fullnames');
        const { single } = await seed(user);
        const { manifest, folder } = await snapshotInto(await getHome(user.id), 'full');
        const metadataPath = join(folder, 'home/mounts', M, 'metadata.db');
        const db = new Database(metadataPath);
        try {
            db.run('UPDATE paths SET size = 1 WHERE id = ?', [single.id]);
        } finally {
            db.close();
        }
        // Restated, so the transport stage passes and the row is all verify has to judge.
        const metadata = readFileSync(metadataPath);
        const entry = findOrFail(manifest.entries, (candidate) => candidate.path === `home/mounts/${M}/metadata.db`);
        entry.bytes = metadata.byteLength;
        entry.sha256 = new Bun.CryptoHasher('sha256').update(metadata).digest('hex');
        writeFileSync(join(folder, 'manifest.json'), JSON.stringify(manifest, null, 2));
        expect(await verifyFolder(folder)).toMatchObject({
            status: 'failed',
            failures: [`home/mounts/${M}/data/zz-single.txt: 6 bytes, its row says 1`],
        });
    });

    test('a file row with no hash on record and its folder sizes are archived as they are', async () => {
        const user = await raceUser('local-fullnames');
        const { projects } = await seed(user);
        const mount = await defaultMount(user);
        const [listed] = await driveGetList(user.sessionToken, user.id, M, `folder/${projects.id}`);
        const first = present(listed, 'a report');
        await mount.db.update(paths).set({ hash: null }).where(eq(paths.id, first.id));
        clearContentDirty(mount, first.id);
        // Reading the folder caches its size, which the archived metadata.db copy then carries.
        const { size } = present(await mount.getPath(projects.id), 'the Projects row');
        const { folder } = await snapshotInto(await getHome(user.id), 'full');
        expect(archivedRow(folder, first.id)).toMatchObject({ hash: null, contentDirty: 0 });
        expect(archivedRow(folder, projects.id)?.size).toBe(size);
    });

    test('a file trashed during the capture', async () => {
        const user = await raceUser('local-fullnames');
        const { single } = await seed(user);
        const { folder } = await captureDuring(user, () => driveTrash(user.sessionToken, user.id, M, [single.id]));
        expect(readFileSync(join(folder, 'home/mounts', M, 'data/zz-single.txt'), 'utf8')).toBe('single');
        expect((await verifyFolder(folder)).status).toBe('verified');
    });

    test('a file deleted for good during the capture is left out, row and bytes, and the restored home backs up', async () => {
        const user = await raceUser('local-fullnames');
        const { single } = await seed(user);
        const t = user.sessionToken;
        await driveTrash(t, user.id, M, [single.id]);
        const job = await backupDuring(user, () => driveDeleteForever(t, user.id, M, [single.id]));
        expect(job.state).toBe('done');
        await restoreHome(present(job.artifact, 'the artifact'), user.id, `race-${crypto.randomUUID()}`);
        expect(await driveGetList(t, user.id, M, 'trash')).toEqual([]);
        expect((await backupJob(user)).state).toBe('done');
    });

    test('a trashed document deleted for good during the capture is left out, row and bytes', async () => {
        const user = await raceUser('local-fullnames');
        const { root } = await seed(user);
        const { doc } = await seedDocument(user, root.id);
        await driveTrash(user.sessionToken, user.id, M, [doc.id]);
        const { manifest, folder } = await captureDuring(user, () =>
            driveDeleteForever(user.sessionToken, user.id, M, [doc.id]),
        );
        expect(archivedRow(folder, doc.id)).toBeNull();
        expect(manifest.entries.some((entry) => entry.path.includes(doc.id))).toBe(false);
        expect(archivedReports(folder)).toEqual(reportBodies);
        expect((await verifyFolder(folder)).status).toBe('verified');
    });

    test('a version pruned during the capture is left out, and the document size above it is stale', async () => {
        const user = await raceUser('local-fullnames');
        const { root } = await seed(user);
        const { doc, version } = await seedDocument(user, root.id);
        const mount = await defaultMount(user);
        // Reading the document caches its size, which the archived metadata.db copy then carries.
        await mount.getPath(doc.id);
        const { manifest, folder } = await captureDuring(user, () => mount.deletePath(version.id));
        expect(archivedRow(folder, version.id)).toBeNull();
        expect(archivedRow(folder, doc.id)?.size).toBeNull();
        expect(manifest.entries.some((entry) => entry.path.endsWith(`versions/${version.name}`))).toBe(false);
        expect(manifest.entries.some((entry) => entry.path.endsWith('Plan.eigendoc/data.db'))).toBe(true);
        expect((await verifyFolder(folder)).status).toBe('verified');
    });

    test('a closed document whose folder is renamed between its key and its read is captured', async () => {
        const user = await raceUser('local-fullnames');
        const { projects } = await seed(user);
        const { doc } = await seedDocument(user, projects.id);
        const mount = await defaultMount(user);
        const dataDb = findOrFail(await mount.listFolder(doc.id), (child) => child.name === 'data.db');
        await mount.closeDatabase(dataDb.id);
        // The rename runs to its end right after the capture resolved the key, unless the tree lock is held: a granted
        // exclusive starts its body before withTreeExclusive returns, a queued one does not.
        const getStorageKey = Mount.prototype.getStorageKey;
        const withTreeExclusive = Mount.prototype.withTreeExclusive;
        const blocked = Promise.withResolvers<void>();
        let renamed: ReturnType<typeof drivePut> | undefined;
        const exclusive = spyOn(Mount.prototype, 'withTreeExclusive').mockImplementation(function <T>(
            this: Mount,
            fn: () => Promise<T>,
        ) {
            let granted = false;
            const result = withTreeExclusive.bind(this)(() => {
                granted = true;
                return fn();
            });
            if (!granted) blocked.resolve();
            return result;
        });
        const keyOf = spyOn(Mount.prototype, 'getStorageKey').mockImplementation(async function (
            this: Mount,
            pathId: string,
        ) {
            const key = await getStorageKey.call(this, pathId);
            if (pathId === dataDb.id && !renamed) {
                renamed = drivePut(user.sessionToken, user.id, M, `path/${projects.id}/rename`, {
                    newName: 'Projects 2026',
                });
                await Promise.race([renamed, blocked.promise]);
            }
            return key;
        });
        let folder: string;
        let renameAnswer: Awaited<ReturnType<typeof drivePut>> | undefined;
        try {
            ({ folder } = await snapshotInto(await getHome(user.id), 'full'));
            renameAnswer = await renamed;
        } finally {
            keyOf.mockRestore();
            exclusive.mockRestore();
        }
        expect(renameAnswer).toEqual({ success: true });
        expect(existsSync(join(folder, 'home/mounts', M, 'data/Projects/Plan.eigendoc/data.db'))).toBe(true);
        expect((await verifyFolder(folder)).status).toBe('verified');
    });

    test('a rename during the copy of a large file runs to its end before the copy does', async () => {
        const user = await raceUser('local-fullnames');
        const { projects, root } = await seed(user);
        const size = 8 * 1024 * 1024;
        const big = await driveUpload(
            user.sessionToken,
            user.id,
            M,
            root.id,
            new File([new Uint8Array(size).fill(1)], 'big.bin'),
        );
        const bigKey = await (await defaultMount(user)).getStorageKey(big.id);
        // The copy hands over its first chunk, then waits for the rename it started, unless the rename queues on the
        // tree lock: a granted exclusive starts its body before withTreeExclusive returns, a queued one does not.
        let renamed: Promise<unknown> | undefined;
        let renamedMidCopy = false;
        const queued = Promise.withResolvers<false>();
        const withTreeExclusive = Mount.prototype.withTreeExclusive;
        const exclusive = spyOn(Mount.prototype, 'withTreeExclusive').mockImplementation(function <T>(
            this: Mount,
            fn: () => Promise<T>,
        ) {
            let granted = false;
            const result = withTreeExclusive.bind(this)(() => {
                granted = true;
                return fn();
            });
            if (!granted) queued.resolve(false);
            return result;
        });
        const readKey = Mount.prototype.readKey;
        const read = spyOn(Mount.prototype, 'readKey').mockImplementation(async function (this: Mount, key: string) {
            const file = await readKey.call(this, key);
            if (key !== bigKey || !file) return file;
            const stream = file.stream.bind(file);
            file.stream = () => {
                const reader = stream().getReader();
                let chunks = 0;
                renamed = drivePut(user.sessionToken, user.id, M, `path/${projects.id}/rename`, {
                    newName: 'Projects 2026',
                });
                const done = renamed.then(() => true);
                return new ReadableStream<Uint8Array<ArrayBuffer>>({
                    async pull(controller) {
                        if (chunks++ === 1) renamedMidCopy = await Promise.race([done, queued.promise]);
                        const { done: end, value } = await reader.read();
                        if (end) controller.close();
                        else controller.enqueue(value);
                    },
                });
            };
            return file;
        });
        let result: Awaited<ReturnType<typeof snapshotInto>>;
        try {
            result = await snapshotInto(await getHome(user.id), 'full');
            await renamed;
        } finally {
            read.mockRestore();
            exclusive.mockRestore();
        }
        expect(renamedMidCopy).toBe(true);
        expect(archivedRow(result.folder, projects.id)?.name).toBe('Projects');
        expect(archivedReports(result.folder)).toEqual(reportBodies);
        const archived = readFileSync(join(result.folder, 'home/mounts', M, 'data/big.bin'));
        expect(archived.equals(Buffer.alloc(size, 1))).toBe(true);
        expect((await verifyFolder(result.folder)).status).toBe('verified');
    });

    test('a file whose bytes leave its key the moment the tree lock releases is copied whole', async () => {
        const user = await raceUser('local-fullnames');
        await seed(user);
        const mount = await defaultMount(user);
        // The earliest a rename could move the bytes, and before any await: the copy must have opened the file by then.
        const readKey = Mount.prototype.readKey;
        const withTreeShared = Mount.prototype.withTreeShared;
        let opened: string | undefined;
        let moved: string | undefined;
        const read = spyOn(Mount.prototype, 'readKey').mockImplementation(async function (this: Mount, key: string) {
            const file = await readKey.call(this, key);
            if (key.startsWith('Projects/')) opened = file?.name;
            return file;
        });
        const shared = spyOn(Mount.prototype, 'withTreeShared').mockImplementation(async function <T>(
            this: Mount,
            fn: () => Promise<T>,
        ) {
            const result = await withTreeShared.bind(this)(fn);
            if (opened && !moved) {
                moved = opened;
                renameSync(moved, `${moved}.moved`);
            }
            return result;
        });
        let folder: string;
        try {
            ({ folder } = await snapshotInto(await getHome(user.id), 'full'));
        } finally {
            read.mockRestore();
            shared.mockRestore();
            // Back at its key: a later server backup in this process must not find the row without its bytes.
            if (moved) renameSync(`${moved}.moved`, moved);
        }
        expect(moved).toBe(join(mount.dataDir, 'Projects/report-0.txt'));
        expect(archivedReports(folder)).toEqual(reportBodies);
        expect((await verifyFolder(folder)).status).toBe('verified');
    });

    test('a large file overwritten during its copy is archived whole', async () => {
        const user = await raceUser('local-fullnames');
        const { root } = await seed(user);
        const size = 8 * 1024 * 1024;
        const big = await driveUpload(
            user.sessionToken,
            user.id,
            M,
            root.id,
            new File([new Uint8Array(size)], 'big.bin'),
        );
        const mount = await defaultMount(user);
        const bigKey = await mount.getStorageKey(big.id);
        // The overwrite starts on the next turn of the event loop, so it lands only if the copy gives the loop up.
        const readKey = Mount.prototype.readKey;
        let overwritten: Promise<unknown> | undefined;
        const read = spyOn(Mount.prototype, 'readKey').mockImplementation(async function (this: Mount, key: string) {
            if (key === bigKey && !overwritten) {
                const { promise, resolve } = Promise.withResolvers<unknown>();
                overwritten = promise;
                setImmediate(() => resolve(overwriteFile(mount, big.id, Buffer.alloc(size, 1))));
            }
            return readKey.call(this, key);
        });
        let result: Awaited<ReturnType<typeof snapshotInto>>;
        try {
            result = await snapshotInto(await getHome(user.id), 'full');
            await overwritten;
        } finally {
            read.mockRestore();
        }
        const archived = readFileSync(join(result.folder, 'home/mounts', M, 'data/big.bin'));
        expect(archived.byteLength).toBe(size);
        expect(new Set(archived).size).toBe(1);
        const entry = findOrFail(result.manifest.entries, (e) => e.path.endsWith('/data/big.bin'));
        expect(entry.bytes).toBe(archived.byteLength);
    });

    test('a flat-key mount, whose keys a rename does not change, is captured as before', async () => {
        const user = await raceUser('local-id');
        const { projects } = await seed(user);
        const { folder } = await captureDuring(user, () =>
            drivePut(user.sessionToken, user.id, M, `path/${projects.id}/rename`, { newName: 'Projects 2026' }),
        );
        expect(archivedReports(folder)).toEqual(reportBodies);
    });

    test('an empty folder moved out of a folder deleted for good during the capture keeps its rows', async () => {
        const user = await raceUser('local-id');
        const { root } = await seed(user);
        const t = user.sessionToken;
        const old = await drivePost(t, user.id, M, `folder/${root.id}`, { folderName: 'Old' });
        const gone = await driveUpload(t, user.id, M, old.id, new File(['gone'], 'gone.txt'));
        const keep = await drivePost(t, user.id, M, `folder/${old.id}`, { folderName: 'Keep' });
        const inner = await drivePost(t, user.id, M, `folder/${keep.id}`, { folderName: 'Inner' });
        // Run whole before the first read: a flat-key mount has no tree lock that could wait on the capture.
        let moved: Promise<unknown> | undefined;
        const readKey = Mount.prototype.readKey;
        const read = spyOn(Mount.prototype, 'readKey').mockImplementation(async function (this: Mount, key: string) {
            moved ??= (async () => {
                await driveMove(t, user.id, M, [keep.id], root.id);
                await driveTrash(t, user.id, M, [old.id]);
                await driveDeleteForever(t, user.id, M, [old.id]);
            })();
            await moved;
            return readKey.call(this, key);
        });
        let folder: string;
        try {
            ({ folder } = await snapshotInto(await getHome(user.id), 'full'));
        } finally {
            read.mockRestore();
        }
        expect(archivedRow(folder, gone.id)).toBeNull();
        expect(archivedRow(folder, keep.id)?.name).toBe('Keep');
        expect(archivedRow(folder, inner.id)?.name).toBe('Inner');
        expect((await verifyFolder(folder)).status).toBe('verified');
    });

    test('a folder moved during a backup job reads back after the restore', async () => {
        const user = await raceUser('local-fullnames');
        const { projects, archive } = await seed(user);
        const job = await backupDuring(user, () => driveMove(user.sessionToken, user.id, M, [projects.id], archive.id));
        expect(job.state).toBe('done');
        await restoreHome(present(job.artifact, 'the artifact'), user.id, `race-${crypto.randomUUID()}`);
        const t = user.sessionToken;
        const reports = await driveGetList(t, user.id, M, `folder/${projects.id}`);
        expect(reports.map((report) => report.name).sort()).toEqual(REPORTS.map((i) => `report-${i}.txt`));
        for (const report of reports) {
            const res = await authedRequest(t, `/drive/${user.id}/${M}/file/${report.id}/download`);
            expect(res.status).toBe(200);
        }
    });
});

describe('a file whose stream overwrite is in flight when the capture reaches it', () => {
    for (const storageType of ['local-fullnames', 'local-id'] as const) {
        test(`is archived whole as it was, without waiting for the overwrite, on ${storageType}`, async () => {
            const user = await raceUser(storageType);
            const { root } = await seed(user);
            const size = 8 * 1024 * 1024;
            const big = await driveUpload(
                user.sessionToken,
                user.id,
                M,
                root.id,
                new File([new Uint8Array(size)], 'big.bin'),
            );
            const home = await getHome(user.id);
            const mount = await defaultMount(user);
            const bigPath = join(mount.dataDir, await mount.getStorageKey(big.id));
            const frozen = Promise.withResolvers<void>();
            const release = Promise.withResolvers<void>();
            // Frozen with every new byte written and the rename over the key still to come.
            const rename = fsPromises.rename;
            const renameSpy = spyOn(fsPromises, 'rename').mockImplementation(async (from, to) => {
                if (to === bigPath) {
                    frozen.resolve();
                    await release.promise;
                }
                return rename(from, to);
            });
            const overwrite = home.drive.writeFileContent(
                M,
                big.id,
                new Blob([new Uint8Array(size / 2).fill(1)]).stream(),
                {
                    user: home.user,
                },
            );
            await frozen.promise;
            let result: Awaited<ReturnType<typeof snapshotInto>>;
            try {
                result = await snapshotInto(home, 'full');
            } finally {
                release.resolve();
                await overwrite;
                renameSpy.mockRestore();
            }
            const archived = readFileSync(join(result.folder, 'home/mounts', M, 'data/big.bin'));
            expect(archived.equals(Buffer.alloc(size))).toBe(true);
            const entry = findOrFail(result.manifest.entries, (e) => e.path.endsWith('/data/big.bin'));
            expect(entry.bytes).toBe(size);
            expect((await verifyFolder(result.folder)).status).toBe('verified');
            expect(readFileSync(bigPath).equals(Buffer.alloc(size / 2, 1))).toBe(true);
        });
    }
});

describe('a capture of a local mount shares the event loop', () => {
    test('the event loop turns during the copy of a large file and between files', async () => {
        const user = await raceUser('local-fullnames');
        const { root } = await seed(user);
        await driveUpload(
            user.sessionToken,
            user.id,
            M,
            root.id,
            new File([new Uint8Array(16 * 1024 * 1024)], 'big.bin'),
        );
        const turns = countLoopTurns();
        let turnsDuringBig = 0;
        const captureFile = captureModule.captureFile;
        const capture = spyOn(captureModule, 'captureFile').mockImplementation(async (bytes, destPath, relPath) => {
            const before = turns.read();
            try {
                return await captureFile(bytes, destPath, relPath);
            } finally {
                if (relPath.endsWith('/big.bin')) turnsDuringBig = turns.read() - before;
            }
        });
        const samples: number[] = [];
        const readKey = Mount.prototype.readKey;
        const read = spyOn(Mount.prototype, 'readKey').mockImplementation(function (this: Mount, key: string) {
            samples.push(turns.read());
            return readKey.call(this, key);
        });
        try {
            await snapshotInto(await getHome(user.id), 'full');
        } finally {
            turns.stop();
            read.mockRestore();
            capture.mockRestore();
        }
        expect(turnsDuringBig).toBeGreaterThanOrEqual(7);
        expect(samples.length).toBe(REPORTS.length + 2);
        expect(samples.slice(1).every((sample, i) => sample > samples[i])).toBe(true);
    });
});

describe('a chat whose version is restored during the backup', () => {
    // A chat with v1 in its saved version and v2 after it, the version, and the call that restores it.
    async function seedChat(user: TestUser) {
        const t = user.sessionToken;
        const { root } = await seed(user);
        const chat = await drivePost(t, user.id, M, `folder/${root.id}/create/chat`, { fileName: 'Talk' });
        await chatPost(t, user.id, M, `${chat.id}/messages`, { content: 'v1' });
        const saved = await assertJson<DrivePath>(
            await authedRequest(t, `/drive/${user.id}/${M}/file/${chat.id}/versions/save`, { method: 'POST' }),
        );
        await chatPost(t, user.id, M, `${chat.id}/messages`, { content: 'v2' });
        const restoreVersion = () =>
            authedRequest(t, `/drive/${user.id}/${M}/file/${chat.id}/versions/${saved.name}/restore`, {
                method: 'POST',
            });
        return { chat, saved, restoreVersion };
    }

    for (const storageType of ['local-fullnames', 'local-id'] as const) {
        test(`reopens with its messages after a restore, on ${storageType}`, async () => {
            const user = await raceUser(storageType);
            const t = user.sessionToken;
            const { chat, restoreVersion } = await seedChat(user);
            const job = await backupDuring(user, restoreVersion);
            expect(job.state).toBe('done');
            await restoreHome(present(job.artifact, 'the artifact'), user.id, `race-${crypto.randomUUID()}`);
            const res = await authedRequest(t, `/chat/${user.id}/${M}/${chat.id}/messages`);
            expect(res.status).toBe(200);
            const messages = await assertJson<{ content: string }[]>(res);
            expect(messages.map((message) => message.content)).toContain('v1');
        });

        test(`reopens with its messages when its restore straddles the metadata.db copy, on ${storageType}`, async () => {
            const user = await raceUser(storageType);
            const t = user.sessionToken;
            const { chat, saved, restoreVersion } = await seedChat(user);
            const mount = await defaultMount(user);
            const version = Buffer.from(present(await mount.readBytes(saved.id), 'the saved version'));
            // The backup starts as the restore writes the version's bytes as data.db, which waits for the capture's
            // first plain read: metadata.db is staged by then.
            const firstRead = Promise.withResolvers<void>();
            let job: ReturnType<typeof backupJob> | undefined;
            const readKey = Mount.prototype.readKey;
            // The restore's own read of the version comes before the job, and is not the capture's.
            const read = spyOn(Mount.prototype, 'readKey').mockImplementation(function (this: Mount, key: string) {
                if (job) firstRead.resolve();
                return readKey.call(this, key);
            });
            const write = mount.storage.write.bind(mount.storage);
            const writeSpy = spyOn(mount.storage, 'write').mockImplementation(async (key, data) => {
                if (!job && data instanceof Blob && version.equals(Buffer.from(await data.arrayBuffer()))) {
                    job = backupJob(user);
                    await firstRead.promise;
                }
                return write(key, data);
            });
            try {
                expect((await restoreVersion()).status).toBe(200);
            } finally {
                writeSpy.mockRestore();
                read.mockRestore();
            }
            const done = await present(job, 'the backup started during the restore');
            expect(done.state).toBe('done');
            await restoreHome(present(done.artifact, 'the artifact'), user.id, `race-${crypto.randomUUID()}`);
            const res = await authedRequest(t, `/chat/${user.id}/${M}/${chat.id}/messages`);
            expect(res.status).toBe(200);
            const messages = await assertJson<{ content: string }[]>(res);
            expect(messages.map((message) => message.content)).toContain('v1');
        });
    }
});
