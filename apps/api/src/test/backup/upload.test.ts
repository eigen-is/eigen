import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { BackupJob, BackupReason } from '@workspace/lib/types/backup';
import type { S3Config } from '@workspace/lib/types/mount';
import { drainBackupJobs, getBackupJob, listBackupJobs } from '../../lib/backup/jobs';
import {
    BUCKET_PARTIAL_SUFFIX,
    buildServerArchiveName,
    getBackupsDir,
    serverSidecarPath,
} from '../../lib/backup/paths';
import { readServerSidecar } from '../../lib/backup/server-archives';
import { startServerBackup } from '../../lib/backup/server-job';
import * as upload from '../../lib/backup/upload';
import { backupKey, checkBackupDestination, uploadServerArchive } from '../../lib/backup/upload';
import * as uploadJob from '../../lib/backup/upload-job';
import * as verifyServerArchive from '../../lib/backup/verify-server-archive';
import { getDataRoot, PATHS, USER_HOMES_DIR } from '../../lib/config/paths';
import { getDomain } from '../../lib/config/server-config';
import { updateServerSettings } from '../../lib/config/server-settings';
import { getServerStatus } from '../../lib/config/server-status';
import { getHome } from '../../lib/home/get-home';
import * as homeJobs from '../../lib/home/home-jobs';
import * as homeRelay from '../../lib/home/home-relay';
import { LocalStorage } from '../../lib/storage/local-storage';
import { S3Storage } from '../../lib/storage/s3-storage';
import { restoreEnvAfterEach } from '../env-test-helpers';
import { FakeS3Server } from '../fake-s3-server';
import { CLEARED_S3, DUMMY_S3 } from '../fault-storage-helpers';
import { rejectionOf } from '../rejection-test-helpers';
import type { TestContext } from '../setup';
import { getTestContext } from '../setup';
import { TEST_DATA_DIR } from '../test-env';
import { eventually, findOrFail, present } from '../wait-test-helpers';
import {
    alertTitlesTo,
    holdCaptures,
    removeServerRecords,
    serverManifestOf,
    waitForJob,
    writeServerRecord,
} from './backup-test-helpers';

// Over Bun's 5 MiB part, so the upload goes multipart.
const MULTIPART_BYTES = 12 * 1024 * 1024;
// A key of its own: a test mount left behind with DUMMY_S3's key would make any bucket a reused key.
const BACKUP_KEY_ID = 'backup-key-id';
// Nothing listens there; the secret is one no message may carry.
const UNREACHABLE = { ...DUMMY_S3, accessKeyId: BACKUP_KEY_ID, secretAccessKey: 'backup-secret-never-shown' };
// An upload nothing stops.
const UNABORTED = new AbortController().signal;
// A rule that aborts what a cut-off upload left, for the whole bucket.
const ABORT_RULE =
    '<LifecycleConfiguration><Rule><ID>abort-parts</ID><Filter></Filter><Status>Enabled</Status>' +
    '<AbortIncompleteMultipartUpload><DaysAfterInitiation>1</DaysAfterInitiation></AbortIncompleteMultipartUpload>' +
    '</Rule></LifecycleConfiguration>';

// A finished archive the way a job leaves one, without running it: any bytes, and a record that says it verified.
// A `failed` one is what a home that failed leaves: its manifest says which.
function writeArchive(
    reason: BackupReason,
    at: string,
    bytes: Uint8Array | string = 'archive bytes',
    outcome: 'complete' | 'failed' | 'warned' = 'complete',
): string {
    const archivePath = join(getBackupsDir(), buildServerArchiveName(reason, 'full', new Date(at)));
    const verify = { status: 'verified', checkedAt: at, failures: [] };
    const state = outcome === 'failed' ? 'failed' : 'done';
    const record = { state, startedAt: at, finishedAt: at, verify, manifest: serverManifestOf(reason, at, outcome) };
    return writeServerRecord(basename(archivePath), record, bytes);
}

describe('Upload of server archives', () => {
    let ctx: TestContext;
    let fake: FakeS3Server;
    let bucket: S3Config;
    let backing: LocalStorage;
    let send: ReturnType<typeof spyOn<typeof homeRelay, 'pushToHomes'>>;
    // This server's own folder under the prefix, as another server sharing the bucket never sees it.
    const own = (name: string) => `nightly/${getDomain()}/${name}`;

    beforeAll(async () => {
        ctx = await getTestContext();
        // A user who never signed in has no home folder, and the job skips a row without one.
        await getHome(ctx.alice.user.id);
        send = spyOn(homeRelay, 'pushToHomes').mockResolvedValue(undefined);
    });

    beforeEach(async () => {
        backing = new LocalStorage(mkdtempSync(join(TEST_DATA_DIR, 'backup-bucket-')));
        fake = new FakeS3Server(backing);
        fake.lifecycle = ABORT_RULE;
        bucket = { ...(await fake.start()), bucket: 'eigen-backups', prefix: 'nightly', accessKeyId: BACKUP_KEY_ID };
    });

    afterEach(async () => {
        send.mockClear();
        await fake.stop();
        removeServerRecords();
        await updateServerSettings({
            backups: { upload: { enabled: false, s3: CLEARED_S3, keep: 30 } },
        });
    });

    afterAll(() => {
        send.mockRestore();
    });

    test("an archive streams to its name in this server's folder under the prefix, and the bucket holds its bytes", async () => {
        const archivePath = writeArchive('manual', '2026-09-01T02:00:00.000Z', 'the whole server');
        await uploadServerArchive(archivePath, bucket, { keep: 30 }, UNABORTED);
        const key = own(buildServerArchiveName('manual', 'full', new Date('2026-09-01T02:00:00Z')));
        expect(await backing.read(key).text()).toBe('the whole server');
    });

    describe("the server's folder", () => {
        restoreEnvAfterEach(['DOMAIN']);

        test('is its domain, made safe for one path segment', () => {
            process.env['DOMAIN'] = 'Eigen.Example.com:8443';
            expect(backupKey(bucket, 'server.tar')).toBe('nightly/eigen.example.com-8443/server.tar');
            expect(backupKey({ ...bucket, prefix: '' }, 'server.tar')).toBe('eigen.example.com-8443/server.tar');
        });
    });

    test('a multipart upload that fails is aborted, leaves nothing under the name, and prunes nothing', async () => {
        const old = buildServerArchiveName('scheduled', 'full', new Date('2026-08-01T02:00:00Z'));
        await backing.write(own(old), new TextEncoder().encode('an older night'));
        const archivePath = writeArchive('scheduled', '2026-09-01T02:00:00.000Z', new Uint8Array(MULTIPART_BYTES));
        const key = own(basename(archivePath));
        fake.faults.set(key, 'fail-put');

        const failed = await rejectionOf(uploadServerArchive(archivePath, bucket, { keep: 1 }, UNABORTED));
        expect(failed.message).toContain('InternalError');
        // Bun sends the abort just after the write rejects.
        await eventually(() => fake.abortedUploads > 0, 'the abort of the failed upload', 10_000);
        expect(fake.openUploads.size).toBe(0);
        expect(await backing.exists(key)).toBe(false);
        expect(await backing.exists(own(old))).toBe(true);
    });

    test('an abort while the bucket holds a part up fails the upload at once, and aborts it once the part settles', async () => {
        const archivePath = writeArchive('manual', '2026-09-01T02:00:00.000Z', new Uint8Array(4 * MULTIPART_BYTES));
        fake.faults.set(own(basename(archivePath)), 'hold-put');
        const abort = new AbortController();
        let outcome: unknown;
        uploadServerArchive(archivePath, bucket, { keep: 30 }, abort.signal).then(
            () => {
                outcome = 'uploaded';
            },
            (error: unknown) => {
                outcome = error;
            },
        );
        await eventually(() => fake.heldCount > 0, 'the part to be held', 10_000);

        abort.abort(new Error('Eigen is stopping'));
        // While the bucket still holds the part: the upload does not wait for it to settle.
        expect(
            await eventually(
                async () => (outcome === undefined ? undefined : { outcome }),
                'the upload to fail while its part is held',
            ),
        ).toEqual({ outcome: new Error('Eigen is stopping') });
        fake.heal();
        await eventually(() => fake.abortedUploads > 0, 'the abort of the held upload', 10_000);
        expect(fake.openUploads.size).toBe(0);
    });

    test('a multipart upload that succeeds is one object of the archive size', async () => {
        const archivePath = writeArchive('manual', '2026-09-01T02:00:00.000Z', new Uint8Array(MULTIPART_BYTES).fill(7));
        await uploadServerArchive(archivePath, bucket, { keep: 30 }, UNABORTED);
        expect(await backing.size(own(basename(archivePath)))).toBe(MULTIPART_BYTES);
        expect(fake.openUploads.size).toBe(0);
    });

    test('a bucket that holds fewer bytes than the archive loses the object', async () => {
        const archivePath = writeArchive('manual', '2026-09-01T02:00:00.000Z', 'the whole server');
        const key = own(basename(archivePath));
        fake.faults.set(key, 'short-head');
        const short = await rejectionOf(uploadServerArchive(archivePath, bucket, { keep: 30 }, UNABORTED));
        expect(short.message).toBe(`The bucket holds 15 bytes of ${basename(archivePath)}, not 16`);
        expect(await backing.exists(key)).toBe(false);
    });

    test('a HEAD that fails keeps the object: it may be whole', async () => {
        const archivePath = writeArchive('manual', '2026-09-01T02:00:00.000Z', 'the whole server');
        const key = own(basename(archivePath));
        fake.faults.set(key, 'fail');
        const failed = await rejectionOf(uploadServerArchive(archivePath, bucket, { keep: 30 }, UNABORTED));
        expect(failed.message).toBe('Storage unavailable');
        expect(await backing.exists(key)).toBe(true);
    });

    test("remote retention deletes this server's scheduled archives beyond keep, by name, and nothing else", async () => {
        const mine = new S3Storage({ ...bucket, prefix: `nightly/${getDomain()}` });
        const neighbour = new S3Storage({ ...bucket, prefix: 'nightly/other-server.example' });
        const outside = new S3Storage({ ...bucket, prefix: '' });
        const night = (day: string) =>
            buildServerArchiveName('scheduled', 'full', new Date(`2026-08-${day}T02:00:00Z`));
        const untouched = [
            buildServerArchiveName('manual', 'full', new Date('2026-01-01T02:00:00Z')),
            buildServerArchiveName('pre-update', 'full', new Date('2026-01-02T02:00:00Z')),
            buildServerArchiveName('pre-update', 'full', new Date('2026-01-03T02:00:00Z')),
            buildServerArchiveName('pre-update', 'full', new Date('2026-01-04T02:00:00Z')),
            'server-scheduled-full-garbage.tar',
            `${night('01')}.json`,
            'notes.txt',
            `nested/${night('02')}`,
        ];
        for (const name of [night('03'), night('04'), night('05'), ...untouched]) {
            await mine.write(name, new TextEncoder().encode(name));
        }
        for (const name of [night('03'), night('04')]) await neighbour.write(name, new TextEncoder().encode(name));
        await outside.write(night('01'), new TextEncoder().encode('another tenant'));

        await uploadServerArchive(
            writeArchive('scheduled', '2026-09-01T02:00:00.000Z'),
            bucket,
            { keep: 2 },
            UNABORTED,
        );

        const kept = (await mine.list()).sort();
        const newest = buildServerArchiveName('scheduled', 'full', new Date('2026-09-01T02:00:00Z'));
        expect(kept).toEqual([night('05'), newest, ...untouched].sort());
        expect((await neighbour.list()).sort()).toEqual([night('03'), night('04')]);
        expect(await outside.exists(night('01'))).toBe(true);
    });

    test('an old archive uploaded late is not pruned the moment it lands, and prunes nothing', async () => {
        const mine = new S3Storage({ ...bucket, prefix: `nightly/${getDomain()}` });
        const night = (day: string) =>
            buildServerArchiveName('scheduled', 'full', new Date(`2026-08-${day}T02:00:00Z`));
        for (const name of [night('03'), night('04'), night('05')]) {
            await mine.write(name, new TextEncoder().encode(name));
        }
        await uploadServerArchive(
            writeArchive('scheduled', '2026-08-01T02:00:00.000Z'),
            bucket,
            { keep: 2 },
            UNABORTED,
        );
        expect((await mine.list()).sort()).toEqual([night('01'), night('03'), night('04'), night('05')]);
    });

    test('remote retention counts a partial archive toward keep, but never pushes out the newest complete one', async () => {
        const mine = new S3Storage({ ...bucket, prefix: `nightly/${getDomain()}` });
        const night = (day: string) =>
            buildServerArchiveName('scheduled', 'full', new Date(`2026-08-${day}T02:00:00Z`));
        for (const name of [night('02'), night('03'), night('04'), night('05')]) {
            await mine.write(name, new TextEncoder().encode(name));
        }
        // The bucket's own markers say which are partial: this box may have pruned their records long ago.
        for (const name of [night('04'), night('05')])
            await mine.write(`${name}${BUCKET_PARTIAL_SUFFIX}`, new Uint8Array());
        const newest = basename(writeArchive('scheduled', '2026-09-01T02:00:00.000Z', 'most homes', 'failed'));
        await uploadServerArchive(join(getBackupsDir(), newest), bucket, { keep: 2, partial: true }, UNABORTED);
        const marked = [night('05'), newest].map((name) => `${name}${BUCKET_PARTIAL_SUFFIX}`);
        expect((await mine.list()).sort()).toEqual([night('03'), night('05'), newest, ...marked].sort());
    });

    describe('the destination check', () => {
        afterEach(async () => {
            await updateServerSettings({ defaults: { mount: { s3Config: undefined } } });
        });

        test('passes a private bucket of its own, and leaves no probe behind', async () => {
            const result = await checkBackupDestination(bucket);
            expect(result.message).toBe('Connection successful');
            expect(result.ok).toBe(true);
            expect(result.warning).toBeUndefined();
            expect(await new S3Storage({ ...bucket, prefix: '' }).list()).toEqual([]);
        });

        test('warns, and passes, when no rule aborts a cut-off upload', async () => {
            fake.lifecycle = null;
            const result = await checkBackupDestination(bucket);
            expect(result.ok).toBe(true);
            expect(result.warning).toContain('AbortIncompleteMultipartUpload');
        });

        test('refuses the default mount bucket under any prefix, before it writes a byte', async () => {
            await updateServerSettings({
                defaults: { mount: { s3Config: { ...bucket, prefix: 'drives', accessKeyId: 'data-key' } } },
            });
            const result = await checkBackupDestination({ ...bucket, endpoint: `${bucket.endpoint}/` });
            expect(result.ok).toBe(false);
            expect(result.message).toContain('holds Eigen data');
            expect(fake.gets.size).toBe(0);
            expect(await new S3Storage({ ...bucket, prefix: '' }).list()).toEqual([]);
        });

        test('refuses a data bucket reached by another name, and a data key, before it writes a byte', async () => {
            const alias = { ...bucket, endpoint: 'https://s3.alias.example', bucket: 'EIGEN-Backups' };
            await updateServerSettings({ defaults: { mount: { s3Config: { ...alias, accessKeyId: 'data-key' } } } });
            const byName = await checkBackupDestination(bucket);
            expect(byName.ok).toBe(false);
            expect(byName.message).toContain('holds Eigen data');

            const other = { ...bucket, endpoint: 'https://s3.other.example', bucket: 'eigen-data' };
            await updateServerSettings({ defaults: { mount: { s3Config: other } } });
            const byKey = await checkBackupDestination(bucket);
            expect(byKey.ok).toBe(false);
            expect(byKey.message).toContain('key');
            expect(await new S3Storage({ ...bucket, prefix: '' }).list()).toEqual([]);
        });

        test("refuses the bucket of any home's s3 mount", async () => {
            const home = join(getDataRoot(), USER_HOMES_DIR, `bucket-owner-${crypto.randomUUID()}`);
            mkdirSync(home, { recursive: true });
            writeFileSync(
                join(home, PATHS.SETTINGS),
                JSON.stringify({
                    mounts: { m1: { storageType: 's3', s3Config: { ...bucket, prefix: '', accessKeyId: 'data-key' } } },
                }),
            );
            try {
                const result = await checkBackupDestination(bucket);
                expect(result.ok).toBe(false);
                expect(result.message).toContain('holds Eigen data');
            } finally {
                rmSync(home, { recursive: true, force: true });
            }
        });

        test("refuses any bucket while a home's settings do not read, naming the home", async () => {
            const folder = `unreadable-${crypto.randomUUID()}`;
            const home = join(getDataRoot(), USER_HOMES_DIR, folder);
            mkdirSync(home, { recursive: true });
            writeFileSync(join(home, PATHS.SETTINGS), '{ not json');
            try {
                const result = await checkBackupDestination(bucket);
                expect(result.ok).toBe(false);
                expect(result.message).toContain(folder);
                expect(await new S3Storage({ ...bucket, prefix: '' }).list()).toEqual([]);
            } finally {
                rmSync(home, { recursive: true, force: true });
            }
        });

        test('refuses a bucket name S3 does not allow', async () => {
            for (const name of ['Eigen_Backups', 'ab', 'eigen/backups', `${'a'.repeat(64)}`]) {
                const result = await checkBackupDestination({ ...bucket, bucket: name });
                expect(result.ok).toBe(false);
                expect(result.message).toContain('bucket name');
            }
        });

        test('refuses a bucket anyone can read, and leaves no probe behind', async () => {
            fake.publicRead = true;
            const result = await checkBackupDestination(bucket);
            expect(result.ok).toBe(false);
            expect(result.message).toContain('Anyone can read');
            expect(await new S3Storage({ ...bucket, prefix: '' }).list()).toEqual([]);
        });

        test('refuses a data bucket before an upload, and uploads nothing', async () => {
            await updateServerSettings({ defaults: { mount: { s3Config: bucket } } });
            const archivePath = writeArchive('manual', '2026-09-01T02:00:00.000Z');
            const refused = await rejectionOf(uploadServerArchive(archivePath, bucket, { keep: 30 }, UNABORTED));
            expect(refused.message).toBe(
                'The backup bucket was refused: A bucket of this name holds Eigen data. Backups need a bucket of their own, so one lost bucket or key cannot take both.',
            );
            expect(await new S3Storage({ ...bucket, prefix: '' }).list()).toEqual([]);
        });
    });

    describe('in the server job', () => {
        // The server job ends before its archive's upload, which runs as a job of its own.
        async function uploadOf(job: BackupJob): Promise<BackupJob> {
            const uploaded = await waitForJob(present(job.uploadJobId, 'the upload job of the server job'));
            expect(uploaded.kind).toBe('upload');
            expect(uploaded.artifact).toBe(job.artifact);
            return uploaded;
        }

        test('a verified archive is uploaded, and its record says where', async () => {
            await updateServerSettings({ backups: { upload: { enabled: true, s3: bucket, keep: 30 } } });
            const started = await startServerBackup({ level: 'full', reason: 'manual' });
            const job = await waitForJob(started.id);
            expect(job.error).toBeUndefined();
            expect(job.state).toBe('done');
            const uploaded = await uploadOf(job);
            expect(uploaded.error).toBeUndefined();
            expect(uploaded.state).toBe('done');

            const archivePath = join(getBackupsDir(), present(job.artifact, 'the archive name'));
            const record = await readServerSidecar(archivePath);
            expect(record?.state).toBe('done');
            expect(record?.upload).toMatchObject({
                state: 'done',
                key: own(present(job.artifact, 'the archive name')),
            });
            expect(record?.upload?.at).toBeInstanceOf(Date);
            const stored = new Uint8Array(
                await backing.read(own(present(job.artifact, 'the archive name'))).arrayBuffer(),
            );
            expect(stored).toEqual(new Uint8Array(await Bun.file(archivePath).arrayBuffer()));
        });

        // ./eigen stop waits while the status names a server backup or an upload that runs.
        test('the status names the server backup that runs, then its upload, and nothing once both ended', async () => {
            await updateServerSettings({ backups: { upload: { enabled: true, s3: bucket, keep: 30 } } });
            const running = async () => (await getServerStatus()).backup.running;
            const captures = holdCaptures();
            const gate = Promise.withResolvers<void>();
            const real = upload.uploadServerArchive;
            let calls = 0;
            const held = spyOn(upload, 'uploadServerArchive').mockImplementation(async (...args) => {
                calls++;
                await gate.promise;
                return real(...args);
            });
            try {
                expect(await running()).toEqual([]);
                const started = await startServerBackup({ level: 'full', reason: 'manual' });
                const archive = started.artifact;
                if (!archive) throw new Error('the backup names no archive');
                expect(await running()).toEqual([{ kind: 'server-backup', archive }]);
                captures.release();
                const job = await waitForJob(started.id);
                await eventually(() => calls === 1, 'the upload to start', 10_000);
                expect(await running()).toEqual([{ kind: 'upload', archive }]);
                gate.resolve();
                expect((await uploadOf(job)).state).toBe('done');
                expect(await running()).toEqual([]);
            } finally {
                gate.resolve();
                captures.restore();
                held.mockRestore();
            }
        });

        test('the upload starts while its backup still runs, so the status never names neither', async () => {
            await updateServerSettings({ backups: { upload: { enabled: true, s3: bucket, keep: 30 } } });
            const real = uploadJob.startUploadJob;
            const backupStates: BackupJob['state'][] = [];
            const starts = spyOn(uploadJob, 'startUploadJob').mockImplementation((archivePath, startedBy) => {
                const uploading = real(archivePath, startedBy);
                const name = basename(archivePath);
                const backup = findOrFail(
                    listBackupJobs(),
                    (job) => job.kind === 'server-backup' && job.artifact === name,
                );
                backupStates.push(backup.state);
                return uploading;
            });
            try {
                const job = await waitForJob((await startServerBackup({ level: 'full', reason: 'manual' })).id);
                expect((await uploadOf(job)).state).toBe('done');
            } finally {
                starts.mockRestore();
            }
            expect(backupStates).toEqual(['running']);
        });

        test('an archive with a home that failed still goes, since it verified', async () => {
            await updateServerSettings({ backups: { upload: { enabled: true, s3: bucket, keep: 30 } } });
            const pull = homeJobs.snapshotHomeHeld;
            const broken = spyOn(homeJobs, 'snapshotHomeHeld').mockImplementation(async (ownerId, dir, options) => {
                if (ownerId === ctx.alice.user.id) throw new Error('bucket unreachable');
                return pull(ownerId, dir, options);
            });
            try {
                const started = await startServerBackup({ level: 'full', reason: 'manual' });
                const job = await waitForJob(started.id);
                expect(job.state).toBe('failed');
                expect((await uploadOf(job)).state).toBe('done');
                expect(await backing.exists(own(present(job.artifact, 'the archive name')))).toBe(true);
            } finally {
                broken.mockRestore();
            }
        });

        test('a pre-update archive stays on this box', async () => {
            await updateServerSettings({ backups: { upload: { enabled: true, s3: bucket, keep: 30 } } });
            const started = await startServerBackup({ level: 'full', reason: 'pre-update' });
            const job = await waitForJob(started.id);
            expect(job.state).toBe('done');
            expect(job.uploadJobId).toBeUndefined();
            expect(
                (await readServerSidecar(join(getBackupsDir(), present(job.artifact, 'the archive name'))))?.upload,
            ).toBeUndefined();
            expect(await new S3Storage({ ...bucket, prefix: '' }).list()).toEqual([]);
        });

        test('a failed upload keeps the archive good, marks its record and tells the owner once', async () => {
            await updateServerSettings({ backups: { upload: { enabled: true, s3: UNREACHABLE, keep: 30 } } });
            const started = await startServerBackup({ level: 'full', reason: 'manual' });
            const job = await waitForJob(started.id);
            expect(job.state).toBe('done');
            const uploaded = await uploadOf(job);
            expect(uploaded.state).toBe('failed');
            expect(uploaded.error).toBeString();

            const archivePath = join(getBackupsDir(), present(job.artifact, 'the archive name'));
            expect(existsSync(archivePath)).toBe(true);
            const record = await readServerSidecar(archivePath);
            expect(record?.state).toBe('done');
            expect(record?.verify?.status).toBe('verified');
            expect(record?.upload).toMatchObject({ state: 'failed', key: `${getDomain()}/${job.artifact}` });
            expect(record?.upload?.error).toBe(uploaded.error);
            // The alert is sent beside the record, not awaited by the job.
            const alerts = await eventually(async () => {
                const titles = alertTitlesTo(send, ctx.alice.user.id);
                return titles.length > 0 ? titles : undefined;
            }, 'the alert');
            expect(alerts).toEqual(['Server backup not uploaded']);
            expect(JSON.stringify(send.mock.calls)).not.toContain(UNREACHABLE.secretAccessKey);
        });

        test('a long upload holds up no backup, keeps its archive from retention, and only another upload waits for it', async () => {
            await updateServerSettings({ backups: { upload: { enabled: true, s3: bucket, keep: 30 } } });
            const gate = Promise.withResolvers<void>();
            const order: string[] = [];
            const real = upload.uploadServerArchive;
            const held = spyOn(upload, 'uploadServerArchive').mockImplementation(async (...args) => {
                order.push(basename(args[0]));
                if (order.length === 1) await gate.promise;
                return real(...args);
            });
            try {
                const first = basename(writeArchive('scheduled', '2026-09-01T02:00:00.000Z', 'first'));
                const second = basename(writeArchive('manual', '2026-09-02T02:00:00.000Z', 'second'));
                const archives = ctx.alice.api.admin['server-backup'].archives;
                const a = await archives({ name: first }).upload.post();
                expect(a.error).toBeNull();
                await eventually(() => order.length === 1, 'the first upload to start', 10_000);

                // Its retention would drop the one being uploaded, which a newer good one pushes out.
                writeArchive('scheduled', '2026-09-03T02:00:00.000Z', 'newer');
                await updateServerSettings({ backups: { schedule: { keep: 1 } } });
                const preUpdate = await startServerBackup({ level: 'full', reason: 'pre-update' });
                expect((await waitForJob(preUpdate.id)).state).toBe('done');
                await updateServerSettings({ backups: { schedule: { keep: 7 } } });
                expect(existsSync(join(getBackupsDir(), first))).toBe(true);
                const b = await archives({ name: second }).upload.post();
                expect(b.error).toBeNull();
                // Queued: a second upload that did not wait would have stepped to 'upload' before its route answered.
                const queued = present(getBackupJob(present(b.data, 'the second upload').jobId), 'the second job');
                expect(queued.progress.step).toBe('starting');
                expect(order).toEqual([first]);
                expect(queued.state).toBe('running');

                gate.resolve();
                expect((await waitForJob(present(a.data, 'the first upload').jobId)).state).toBe('done');
                expect((await waitForJob(present(b.data, 'the second upload').jobId)).state).toBe('done');
                expect(order).toEqual([first, second]);
            } finally {
                gate.resolve();
                held.mockRestore();
            }
        });

        test('an Upload while the automatic one runs is refused, and the record says it runs', async () => {
            await updateServerSettings({ backups: { upload: { enabled: true, s3: bucket, keep: 30 } } });
            const gate = Promise.withResolvers<void>();
            const real = upload.uploadServerArchive;
            let calls = 0;
            const held = spyOn(upload, 'uploadServerArchive').mockImplementation(async (...args) => {
                calls++;
                await gate.promise;
                return real(...args);
            });
            try {
                const started = await startServerBackup({ level: 'full', reason: 'manual' });
                const job = await waitForJob(started.id);
                await eventually(() => calls === 1, 'the upload to start', 10_000);
                const archivePath = join(getBackupsDir(), present(job.artifact, 'the archive name'));
                expect((await readServerSidecar(archivePath))?.upload?.state).toBe('running');

                const name = present(job.artifact, 'the archive name');
                const refused = await ctx.alice.api.admin['server-backup'].archives({ name }).upload.post();
                expect(refused.status).toBe(409);
                gate.resolve();
                expect((await uploadOf(job)).state).toBe('done');
                expect(calls).toBe(1);
            } finally {
                gate.resolve();
                held.mockRestore();
            }
        });

        test('./eigen status counts a verified scheduled archive with no upload as not uploaded, unless its upload runs', async () => {
            const archivePath = writeArchive('scheduled', '2026-09-01T02:00:00.000Z');
            const name = basename(archivePath);
            const notUploaded = async () => (await getServerStatus()).backup.scheduledNotUploaded;
            expect(await notUploaded()).toBeNull();

            await updateServerSettings({ backups: { upload: { enabled: true, s3: bucket, keep: 30 } } });
            expect(await notUploaded()).toEqual({
                name,
                createdAt: new Date('2026-09-01T02:00:00.000Z'),
                error: null,
            });

            const gate = Promise.withResolvers<void>();
            const real = upload.uploadServerArchive;
            const held = spyOn(upload, 'uploadServerArchive').mockImplementation(async (...args) => {
                await gate.promise;
                return real(...args);
            });
            try {
                const { data } = await ctx.alice.api.admin['server-backup'].archives({ name }).upload.post();
                expect(await notUploaded()).toBeNull();
                gate.resolve();
                expect((await waitForJob(present(data, 'the upload').jobId)).state).toBe('done');
                expect(await notUploaded()).toBeNull();
            } finally {
                gate.resolve();
                held.mockRestore();
            }
        });

        test('an upload marks a partial archive in the bucket, which keeps the newest complete one past it', async () => {
            await updateServerSettings({ backups: { upload: { enabled: true, s3: bucket, keep: 1 } } });
            const mine = new S3Storage({ ...bucket, prefix: `nightly/${getDomain()}` });
            // Uploaded before, and pruned here since: only the bucket knows which of them is partial.
            const complete = buildServerArchiveName('scheduled', 'full', new Date('2026-08-03T02:00:00Z'));
            const partial = buildServerArchiveName('scheduled', 'full', new Date('2026-08-04T02:00:00Z'));
            for (const name of [complete, partial, `${partial}${BUCKET_PARTIAL_SUFFIX}`]) {
                await mine.write(name, new TextEncoder().encode(name));
            }
            const newest = basename(writeArchive('scheduled', '2026-08-05T02:00:00.000Z', 'most homes', 'failed'));

            const { data } = await ctx.alice.api.admin['server-backup'].archives({ name: newest }).upload.post();
            expect((await waitForJob(present(data, 'the upload').jobId)).state).toBe('done');
            expect((await mine.list()).sort()).toEqual([complete, newest, `${newest}${BUCKET_PARTIAL_SUFFIX}`].sort());
        });

        test('an archive with warnings is partial too: warned nights never push out the newest complete one', async () => {
            await updateServerSettings({ backups: { upload: { enabled: true, s3: bucket, keep: 1 } } });
            const mine = new S3Storage({ ...bucket, prefix: `nightly/${getDomain()}` });
            const complete = buildServerArchiveName('scheduled', 'full', new Date('2026-08-13T02:00:00Z'));
            const warned = buildServerArchiveName('scheduled', 'full', new Date('2026-08-14T02:00:00Z'));
            for (const name of [complete, warned, `${warned}${BUCKET_PARTIAL_SUFFIX}`]) {
                await mine.write(name, new TextEncoder().encode(name));
            }
            const newest = basename(writeArchive('scheduled', '2026-08-15T02:00:00.000Z', 'most of it', 'warned'));

            const { data } = await ctx.alice.api.admin['server-backup'].archives({ name: newest }).upload.post();
            expect((await waitForJob(present(data, 'the upload').jobId)).state).toBe('done');
            expect((await mine.list()).sort()).toEqual([complete, newest, `${newest}${BUCKET_PARTIAL_SUFFIX}`].sort());
        });

        test('shutdown aborts an upload under way, and leaves no parts in the bucket', async () => {
            await updateServerSettings({ backups: { upload: { enabled: true, s3: bucket, keep: 30 } } });
            const archivePath = writeArchive('manual', '2026-09-01T02:00:00.000Z', new Uint8Array(4 * MULTIPART_BYTES));
            const name = basename(archivePath);
            fake.faults.set(own(name), 'slow-put');
            const { data } = await ctx.alice.api.admin['server-backup'].archives({ name }).upload.post();
            await eventually(() => fake.openUploads.size > 0, 'the slow PUT to open', 10_000);

            await drainBackupJobs();
            expect(getBackupJob(present(data, 'the upload').jobId)?.state).toBe('failed');
            // Bun sends the abort just after the write rejects, while the shutdown closes the homes.
            await eventually(() => fake.abortedUploads > 0, 'the abort of the slow upload', 10_000);
            expect(fake.openUploads.size).toBe(0);
            expect(await backing.exists(own(name))).toBe(false);
            expect((await readServerSidecar(archivePath))?.upload).toMatchObject({
                state: 'failed',
                error: 'Eigen stopped before the upload finished',
            });
        });
    });

    describe('the routes', () => {
        test('the owner uploads an archive on demand, and its record says so', async () => {
            await updateServerSettings({ backups: { upload: { enabled: true, s3: bucket, keep: 30 } } });
            const archivePath = writeArchive('manual', '2026-09-01T02:00:00.000Z', 'a night the bucket missed');
            const name = basename(archivePath);
            const { data, error } = await ctx.alice.api.admin['server-backup'].archives({ name }).upload.post();
            expect(error).toBeNull();
            const job = await waitForJob(present(data, 'the upload').jobId);
            expect(job.error).toBeUndefined();
            expect(job.kind).toBe('upload');
            expect(job.state).toBe('done');
            expect((await readServerSidecar(archivePath))?.upload).toMatchObject({ state: 'done' });
            expect(await backing.read(own(name)).text()).toBe('a night the bucket missed');
        });

        test('the owner uploads an archive with a home that failed, since it verified', async () => {
            await updateServerSettings({ backups: { upload: { enabled: true, s3: bucket, keep: 30 } } });
            const archivePath = writeArchive('manual', '2026-09-01T02:00:00.000Z', 'most homes', 'failed');
            const name = basename(archivePath);
            const { data, error } = await ctx.alice.api.admin['server-backup'].archives({ name }).upload.post();
            expect(error).toBeNull();
            expect((await waitForJob(present(data, 'the upload').jobId)).state).toBe('done');
            expect(await backing.read(own(name)).text()).toBe('most homes');
        });

        test('an upload the bucket refuses ends the job failed, and the record says so', async () => {
            await updateServerSettings({ backups: { upload: { enabled: true, s3: bucket, keep: 30 } } });
            fake.publicRead = true;
            const archivePath = writeArchive('manual', '2026-09-01T02:00:00.000Z');
            const name = basename(archivePath);
            const { data } = await ctx.alice.api.admin['server-backup'].archives({ name }).upload.post();
            const job = await waitForJob(present(data, 'the upload').jobId);
            expect(job.state).toBe('failed');
            expect(job.error).toContain('Anyone can read');
            expect((await readServerSidecar(archivePath))?.upload).toMatchObject({ state: 'failed' });
        });

        test('upload refuses a pre-update archive, one that did not verify, a bad name and no destination', async () => {
            const preUpdate = writeArchive('pre-update', '2026-09-01T02:00:00.000Z');
            const unverified = join(
                getBackupsDir(),
                buildServerArchiveName('manual', 'full', new Date('2026-09-02T02:00:00Z')),
            );
            writeFileSync(unverified, 'bytes');
            writeFileSync(
                serverSidecarPath(unverified),
                JSON.stringify({ state: 'failed', startedAt: '2026-09-02T02:00:00Z' }),
            );
            const good = writeArchive('manual', '2026-09-03T02:00:00.000Z');
            const post = (name: string) => ctx.alice.api.admin['server-backup'].archives({ name }).upload.post();

            expect((await post(basename(good))).status).toBe(400);
            await updateServerSettings({ backups: { upload: { enabled: true, s3: bucket, keep: 30 } } });
            expect((await post(basename(preUpdate))).status).toBe(400);
            expect((await post(basename(unverified))).status).toBe(409);
            expect((await post('server-manual-full-..tar')).status).toBe(400);
            expect(
                (await post(buildServerArchiveName('manual', 'full', new Date('2026-09-09T02:00:00Z')))).status,
            ).toBe(404);
            expect(await new S3Storage({ ...bucket, prefix: '' }).list()).toEqual([]);
        });

        test('upload refuses an archive its backup still writes, one already going up and one with no record, saying which', async () => {
            await updateServerSettings({ backups: { upload: { enabled: true, s3: bucket, keep: 30 } } });
            const post = (name: string) => ctx.alice.api.admin['server-backup'].archives({ name }).upload.post();
            const refusal = async (name: string) => {
                const res = await post(name);
                return [res.status, String(res.error?.value)];
            };

            // The archive is in its place, and its job still verifies it.
            const verifying = Promise.withResolvers<void>();
            const verified = Promise.withResolvers<void>();
            const read = verifyServerArchive.readServerArchive;
            const verify = spyOn(verifyServerArchive, 'readServerArchive').mockImplementation(async (...args) => {
                verifying.resolve();
                await verified.promise;
                return read(...args);
            });
            const gate = Promise.withResolvers<void>();
            const real = upload.uploadServerArchive;
            const held = spyOn(upload, 'uploadServerArchive').mockImplementation(async (...args) => {
                await gate.promise;
                return real(...args);
            });
            try {
                const started = await startServerBackup({ level: 'full', reason: 'manual' });
                const writing = present(started.artifact, 'the archive name');
                await verifying.promise;
                expect(await refusal(writing)).toEqual([409, `${writing} is still being written`]);
                verified.resolve();
                const job = await waitForJob(started.id);

                const going = basename(writeArchive('manual', '2026-09-02T02:00:00.000Z'));
                const goingUp = await post(going);
                expect(goingUp.status).toBe(200);
                expect(await refusal(going)).toEqual([409, `${going} is already being uploaded`]);

                const unrecorded = buildServerArchiveName('manual', 'full', new Date('2026-09-03T02:00:00Z'));
                writeFileSync(join(getBackupsDir(), unrecorded), 'bytes');
                expect(await refusal(unrecorded)).toEqual([
                    409,
                    `${unrecorded} has no readable record, so it is not uploaded`,
                ]);
                gate.resolve();
                expect((await waitForJob(present(job.uploadJobId, 'the upload job'))).state).toBe('done');
                expect((await waitForJob(present(goingUp.data, 'the upload').jobId)).state).toBe('done');
            } finally {
                verified.resolve();
                gate.resolve();
                verify.mockRestore();
                held.mockRestore();
            }
        });

        test('the owner tests a destination, a blank secret standing for the saved one only on the same bucket, prefix and key', async () => {
            await updateServerSettings({ backups: { upload: { enabled: false, s3: bucket, keep: 30 } } });
            const check = ctx.alice.api.admin['server-backup'].destination.check;
            const saved = await check.post({ ...bucket, region: 'eu-west-1', secretAccessKey: '' });
            expect(saved.error).toBeNull();
            expect(saved.data).toMatchObject({ ok: true });
            for (const changed of [
                { accessKeyId: 'another-key' },
                { endpoint: 'https://s3.elsewhere.example' },
                { bucket: 'another-bucket' },
                { prefix: 'weekly' },
            ]) {
                expect((await check.post({ ...bucket, ...changed, secretAccessKey: '' })).status).toBe(400);
            }
        });

        test('a member is refused both', async () => {
            const name = basename(writeArchive('manual', '2026-09-01T02:00:00.000Z'));
            expect((await ctx.bob.api.admin['server-backup'].archives({ name }).upload.post()).status).toBe(403);
            expect((await ctx.bob.api.admin['server-backup'].destination.check.post(bucket)).status).toBe(403);
        });
    });
});
