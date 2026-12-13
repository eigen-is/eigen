import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BackupArtifact, BackupJob, BackupSafetyCopy } from '@workspace/lib/types/backup';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { MountInfo } from '@workspace/lib/types/mount';
import { FAILED_RESTORE_SUFFIX, PRE_RESTORE_SUFFIX } from '@workspace/lib/validation';
import { buildRestoreStagingDir } from '../../lib/backup/paths';
import type { Admin, ApiProcess } from '../api-process-helpers';
import { apiFetch, completeSetup, json, killSpawnedApis, signIn, startApi, stopApi } from '../api-process-helpers';
import { eventually, TEST_DATA_DIR } from '../setup';

// The restore has to still be running when the SIGTERM lands. 48 MB of incompressible bytes puts
// seconds of extract, hash and copy between the job's start and its end, so the poll below sees it
// working with room to spare — the test asserts the drain happened, never how long it took.
const SEED_FILES = 12;
const SEED_FILE_BYTES = 4 * 1024 * 1024;
// Under CI's 30 s test ceiling, so a stuck job fails with the child's log.
const JOB_TIMEOUT_MS = 25_000;
// eventually reads every 20 ms and the API takes 1000 requests a minute, so the job is asked on every eighth read.
const ASK_EVERY = 8;
// A 48 MB backup and restore in a spawned API, two restarts and a kill: about 5 s here and several times that on a CI
// runner, so it runs on CI and on request.
const runSlow = Boolean(process.env['CI'] || process.env['EIGEN_SLOW_TESTS']);

// Incompressible bytes, so the archive is as big as the home and the restore has real work to do.
// crypto.getRandomValues fills at most 64 KiB per call.
function incompressibleBytes(size: number): Uint8Array<ArrayBuffer> {
    const data = new Uint8Array(size);
    for (let offset = 0; offset < size; offset += 65536) {
        crypto.getRandomValues(data.subarray(offset, Math.min(offset + 65536, size)));
    }
    return data;
}

async function upload(
    api: ApiProcess,
    admin: Admin,
    mountId: string,
    into: string,
    name: string,
    bytes: Uint8Array<ArrayBuffer>,
): Promise<void> {
    const form = new FormData();
    form.append('file', new File([bytes], name, { type: 'application/octet-stream' }));
    const res = await apiFetch(api, `/drive/${admin.id}/${mountId}/file/${into}`, admin.token, {
        method: 'POST',
        body: form,
    });
    await json<DrivePath[]>(res);
}

async function rootNames(api: ApiProcess, admin: Admin, mountId: string, rootId: string): Promise<string[]> {
    const items = await json<DrivePath[]>(
        await apiFetch(api, `/drive/${admin.id}/${mountId}/folder/${rootId}`, admin.token),
    );
    return items.map((item) => item.name).sort();
}

async function startJob(api: ApiProcess, admin: Admin, path: string, body?: Record<string, unknown>): Promise<string> {
    const res = await apiFetch(api, path, admin.token, {
        method: 'POST',
        ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    return (await json<{ jobId: string }>(res)).jobId;
}

function waitForJob(
    api: ApiProcess,
    admin: Admin,
    jobId: string,
    until: (job: BackupJob) => boolean,
    what: string,
): Promise<BackupJob> {
    let reads = 0;
    return eventually(
        async () => {
            if (reads++ % ASK_EVERY) return undefined;
            const job = await json<BackupJob>(await apiFetch(api, `/admin/backup/jobs/${jobId}`, admin.token));
            if (until(job)) return job;
            if (job.state !== 'running') {
                throw new Error(`job ${jobId} ended ${job.state} before it ${what}: ${job.error}`);
            }
            return undefined;
        },
        `job ${jobId} to have ${what}`,
        JOB_TIMEOUT_MS,
        api.log,
    );
}

// Past 'starting' the job is inside the work, not merely registered — which is what makes the signal
// below land on a job that is running rather than on one that has not begun.
const working = (job: BackupJob) => job.progress.step !== 'starting';
const settled = (job: BackupJob) => job.state !== 'running';

afterAll(killSpawnedApis);

describe.skipIf(!runSlow)('Backup across signals', () => {
    const runDir = mkdtempSync(join(TEST_DATA_DIR, 'process-signals-'));
    const dataRoot = join(runDir, 'data');
    const backupsDir = join(runDir, 'backups');
    let admin: Admin;
    let mountId: string;
    let rootId: string;
    let artifact: string;
    // The process the SIGTERM test leaves behind, which the SIGKILL test then works on: one seeded
    // home carries both, the way routes.test.ts carries one artifact through its tests.
    let live: ApiProcess;

    test('a SIGTERM during a restore is drained, not interrupted', async () => {
        const first = await startApi(dataRoot, backupsDir, 'restore-drain');
        await completeSetup(first);
        admin = await signIn(first);

        const mounts = await json<MountInfo[]>(await apiFetch(first, `/drive/${admin.id}/mounts`, admin.token));
        mountId = mounts[0].id;
        rootId = (await json<DrivePath>(await apiFetch(first, `/drive/${admin.id}/${mountId}/root`, admin.token))).id;
        for (let index = 0; index < SEED_FILES; index++) {
            await upload(first, admin, mountId, rootId, `seed-${index}.bin`, incompressibleBytes(SEED_FILE_BYTES));
        }

        const backup = await waitForJob(
            first,
            admin,
            await startJob(first, admin, `/admin/backup/home/${admin.id}`),
            settled,
            'finished',
        );
        expect(backup.state).toBe('done');
        artifact = backup.artifact ?? '';
        expect(artifact).toEndWith('.tar.zst');

        // What the restore has to undo, and the proof it ran to the end: a file the archive
        // knows nothing about.
        await upload(first, admin, mountId, rootId, 'after-backup.bin', incompressibleBytes(1024));
        expect(await rootNames(first, admin, mountId, rootId)).toContain('after-backup.bin');

        const restore = await startJob(first, admin, `/admin/backup/artifacts/${artifact}/restore`, {
            ownerId: admin.id,
        });
        await waitForJob(first, admin, restore, working, 'started working');
        await stopApi(first, 'SIGTERM');

        // The shutdown waited the restore out: exit 0, the drain line for the job that was in
        // flight, and the last line of gracefulShutdown.
        expect(first.proc.exitCode).toBe(0);
        expect(first.log()).toContain('[backup] waiting for 1 running job(s) before shutdown');
        expect(first.log()).toContain('All homes shut down, exiting.');

        live = await startApi(dataRoot, backupsDir, 'restore-drain-restart');
        // Nothing for the boot recovery to do — the restore was complete before the process left.
        expect(live.log()).not.toContain('did not finish');
        const homes = readdirSync(join(dataRoot, 'home'));
        expect(homes.filter((name) => name.startsWith(`${admin.id}${PRE_RESTORE_SUFFIX}`)).length).toBe(1);
        expect(homes.filter((name) => name.startsWith(`${admin.id}${FAILED_RESTORE_SUFFIX}`))).toEqual([]);
        expect(existsSync(join(backupsDir, '.staging'))).toBe(false);

        const names = await rootNames(live, await signIn(live), mountId, rootId);
        expect(names).toContain('seed-0.bin');
        expect(names).not.toContain('after-backup.bin');
    });

    test('a SIGKILL during a backup leaves no half-written artifact behind', async () => {
        const killed = await signIn(live);
        const job = await startJob(live, killed, `/admin/backup/home/${killed.id}`);
        await waitForJob(live, killed, job, working, 'started working');
        await stopApi(live, 'SIGKILL');
        expect(live.proc.signalCode).toBe('SIGKILL');

        const next = await startApi(dataRoot, backupsDir, 'backup-kill-restart');
        // The half-written archive was in the staging folder (packFolder renames it into place
        // as its last act), and the boot wipe took it with it.
        expect(existsSync(join(backupsDir, '.staging'))).toBe(false);
        for (const name of readdirSync(backupsDir)) {
            expect(name.endsWith('.tar.zst') || name.endsWith('.tar.zst.manifest.json')).toBe(true);
        }

        const owner = await signIn(next);
        const list = await json<{ artifacts: BackupArtifact[]; safetyCopies: BackupSafetyCopy[] }>(
            await apiFetch(next, `/admin/backup/artifacts?ownerId=${owner.id}`, owner.token),
        );
        // Only the artifact the finished backup wrote, and it still has its sidecar.
        expect(list.artifacts.map((entry) => entry.name)).toEqual([artifact]);
        expect(list.artifacts[0].manifest?.ownerId).toBe(owner.id);
        expect(list.artifacts[0].verify.status).toBe('verified');
    });
});

// Both shapes a dead restore leaves behind, judged by the boot of a real process rather than by
// calling recoverRestoresAfterRestart: the API is answering requests only after the recovery and the
// staging wipe have run, so what the tests below read is what a user's first request would meet.
describe('Boot recovery in a real boot', () => {
    const runDir = mkdtempSync(join(TEST_DATA_DIR, 'process-recovery-'));
    const dataRoot = join(runDir, 'data');
    const backupsDir = join(runDir, 'backups');
    const homeRoot = join(dataRoot, 'home');
    // Owner ids of 32 characters, as real ones are: the boot acts only on the notes of a user's or a team's home.
    const interrupted = 'proclifecycleAAAAAAAAAAAAAAAAAAA';
    const finished = 'proclifecycleBBBBBBBBBBBBBBBBBBB';
    // A restore of a deleted user: nothing was moved aside, so the marker names no copy.
    const deleted = 'proclifecycleCCCCCCCCCCCCCCCCCCC';
    const interruptedAside = `${interrupted}${PRE_RESTORE_SUFFIX}20260101-000000`;
    const finishedAside = `${finished}${PRE_RESTORE_SUFFIX}20260202-000000`;
    // The folder a restore killed mid-unpack was writing beside the home it would have replaced.
    const unpacking = buildRestoreStagingDir(join(homeRoot, finished), 'job-killed');
    let api: ApiProcess;

    function seedFolder(name: string, content: string): void {
        mkdirSync(join(homeRoot, name), { recursive: true });
        writeFileSync(join(homeRoot, name, 'marker'), content);
    }

    // What replaceHomeFolder writes before it moves a home aside, in the folder its job staged beside the home.
    function seedMarker(jobId: string, homeName: string, preRestoreName: string | null): void {
        const dir = buildRestoreStagingDir(join(homeRoot, homeName), jobId);
        mkdirSync(dir, { recursive: true });
        writeFileSync(
            join(dir, 'restoring.json'),
            JSON.stringify({
                ownerId: homeName,
                preRestoreName,
                parkName: `${homeName}${FAILED_RESTORE_SUFFIX}20261231-235959`,
            }),
        );
    }

    beforeAll(async () => {
        mkdirSync(homeRoot, { recursive: true });
        seedFolder(interrupted, 'half-written');
        seedFolder(interruptedAside, 'the home as it was');
        seedMarker('job-interrupted', interrupted, interruptedAside);
        seedFolder(finished, 'the restored home');
        seedFolder(finishedAside, 'the home as it was');
        seedFolder(deleted, 'half-written, no copy');
        seedMarker('job-deleted', deleted, null);
        mkdirSync(join(unpacking, `home-${finished}`, 'home'), { recursive: true });
        api = await startApi(dataRoot, backupsDir, 'boot-recovery');
    });

    test('the API answers only once the recovery and the staging wipe have run', async () => {
        expect(await (await fetch(`${api.base}/health`)).text()).toBe('OK');
        expect(existsSync(join(backupsDir, '.staging'))).toBe(false);
        expect(existsSync(unpacking)).toBe(false);
        expect(readdirSync(homeRoot).filter((name) => name.startsWith('.'))).toEqual([]);
    });

    test('a restore that died mid-install is put back', () => {
        expect(readFileSync(join(homeRoot, interrupted, 'marker'), 'utf8')).toBe('the home as it was');
        expect(existsSync(join(homeRoot, interruptedAside))).toBe(false);
        // Nothing is deleted: the half-written folder keeps a name of its own.
        const parked = readdirSync(homeRoot).filter((name) =>
            name.startsWith(`${interrupted}${FAILED_RESTORE_SUFFIX}`),
        );
        expect(parked.length).toBe(1);
        expect(readFileSync(join(homeRoot, parked[0], 'marker'), 'utf8')).toBe('half-written');
        expect(api.log()).toContain(`a restore of ${interrupted} did not finish`);
    });

    test('a restore of a deleted user that died mid-install leaves no half-written home', () => {
        expect(existsSync(join(homeRoot, deleted))).toBe(false);
        const parked = readdirSync(homeRoot).filter((name) => name.startsWith(`${deleted}${FAILED_RESTORE_SUFFIX}`));
        expect(parked.length).toBe(1);
        expect(readFileSync(join(homeRoot, parked[0], 'marker'), 'utf8')).toBe('half-written, no copy');
        expect(api.log()).toContain(`a restore of ${deleted} did not finish`);
    });

    test('a restore that finished is left alone', () => {
        expect(readFileSync(join(homeRoot, finished, 'marker'), 'utf8')).toBe('the restored home');
        expect(readFileSync(join(homeRoot, finishedAside, 'marker'), 'utf8')).toBe('the home as it was');
        expect(readdirSync(homeRoot).filter((name) => name.startsWith(`${finished}${FAILED_RESTORE_SUFFIX}`))).toEqual(
            [],
        );
        expect(api.log()).not.toContain(`a restore of ${finished} did not finish`);
    });
});
