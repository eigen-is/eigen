import { afterAll, beforeAll, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import type { Dirent, ObjectEncodingOptions, PathLike } from 'node:fs';
import * as fs from 'node:fs';
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    statSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import * as nodeFsPromises from 'node:fs/promises';
import { join } from 'node:path';
import type { BackupArtifact, BackupJob, BackupSafetyCopy } from '@workspace/lib/types/backup';
import type { DrivePath } from '@workspace/lib/types/drive';
import { teamOwnerId } from '@workspace/lib/types/owner';
import { SSEventType } from '@workspace/lib/types/sse';
import { BACKUP_ARTIFACT_EXTENSION, FAILED_RESTORE_SUFFIX, PRE_RESTORE_SUFFIX } from '@workspace/lib/validation';
import { and, eq } from 'drizzle-orm';
import { member as memberSchema, user as userScheme } from '../../../auth-schema';
import { auth, getAuthDrizzleDb } from '../../lib/auth/auth';
import { packFolder } from '../../lib/backup/archive';
import { landUpload } from '../../lib/backup/artifacts';
import { withHomeSlot } from '../../lib/backup/jobs';
import { buildHomeFolderName, buildRestoreStagingDir, freeArtifactName, getBackupsDir } from '../../lib/backup/paths';
import { snapshotHome } from '../../lib/backup/snapshot-home';
import * as verifyModule from '../../lib/backup/verify';
import { getServerConfig } from '../../lib/config/server-config';
import { atHome, getHome } from '../../lib/home/get-home';
import type { TestContext } from '../setup';
import {
    assertJson,
    authedRequest,
    collectSSE,
    createTeam,
    driveGetList,
    driveUpload,
    eventually,
    extractSessionToken,
    findOrFail,
    getTestContext,
    rejectionOf,
    TEST_DATA_DIR,
    TEST_PNG_BYTES,
} from '../setup';

type TestUser = { id: string; email: string; sessionToken: string };
type ArtifactList = { artifacts: BackupArtifact[]; safetyCopies: BackupSafetyCopy[] };
// node:fs/promises seen through the one readdir shape a safety copy's walk calls, so a spy on it needs no cast.
// Other callers pass other options, which the spy hands on to the real readdir as they came.
type WalkedFs = {
    readdir: (path: PathLike, options: ObjectEncodingOptions & { withFileTypes: true }) => Promise<Dirent[]>;
};

const PASSWORD = 'testpassword123';
// The home every job in this file works on: its own user, because a restore replaces the folder
// wholesale and the shared context users are still in use by the rest of the suite.
const TARGET_EMAIL = `backup-routes-target-${crypto.randomUUID()}@test.eigen.is`;
const GUEST_EMAIL = `backup-routes-guest-${crypto.randomUUID()}@test.eigen.is`;

let ctx: TestContext;
let target: TestUser;
let guestId: string;
let mountId: string;
let rootId: string;
let artifactName: string;
let finishedJobId: string;

async function createUser(email: string, name: string): Promise<TestUser> {
    const signUp = await auth.api.signUpEmail({ body: { email, password: PASSWORD, name } });
    const signIn = await auth.api.signInEmail({ returnHeaders: true, body: { email, password: PASSWORD } });
    return { id: signUp.user.id, email, sessionToken: extractSessionToken(signIn.headers) };
}

function adminRequest(path: string, options?: RequestInit): Promise<Response> {
    return authedRequest(ctx.alice.user.sessionToken, path, options);
}

function adminJson(path: string, body: Record<string, unknown>): Promise<Response> {
    return adminRequest(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
}

function waitForJob(jobId: string): Promise<BackupJob> {
    return eventually(
        async () => {
            const job = await assertJson<BackupJob>(await adminRequest(`/admin/backup/jobs/${jobId}`));
            return job.state === 'running' ? undefined : job;
        },
        `job ${jobId} to finish`,
        25_000,
    );
}

async function startAndFinish(path: string, body?: Record<string, unknown>): Promise<BackupJob> {
    const res = body ? await adminJson(path, body) : await adminRequest(path, { method: 'POST' });
    const { jobId } = await assertJson<{ jobId: string }>(res);
    return waitForJob(jobId);
}

function listArtifacts(ownerId: string): Promise<ArtifactList> {
    return adminRequest(`/admin/backup/artifacts?ownerId=${ownerId}`).then((res) => assertJson<ArtifactList>(res));
}

function rootNames(): Promise<string[]> {
    return driveGetList(target.sessionToken, target.id, mountId, `folder/${rootId}`).then((items) =>
        items.map((item) => item.name).sort(),
    );
}

// An artifact built outside the backups folder, the way an admin's scp source is: uploads are the
// only route that puts bytes there without a job.
async function packTargetHome(name: string): Promise<string> {
    const staging = mkdtempSync(join(TEST_DATA_DIR, 'routes-pack-'));
    const home = await getHome(target.id);
    await snapshotHome(home, staging);
    const artifactPath = join(staging, name);
    await packFolder(join(staging, buildHomeFolderName(target.id)), artifactPath);
    return artifactPath;
}

// The name rides in the query string, not in a header: a custom request header would make the
// upload a preflighted request, which a split-origin deployment refuses.
function uploadPath(name: string): string {
    return `/admin/backup/artifacts?name=${encodeURIComponent(name)}`;
}

function uploadRequest(name: string, bytes: Uint8Array<ArrayBuffer>, contentLength?: number): Promise<Response> {
    return adminRequest(uploadPath(name), {
        method: 'POST',
        headers: {
            'Content-Type': 'application/zstd',
            'Content-Length': String(contentLength ?? bytes.byteLength),
        },
        body: new Blob([bytes]),
    });
}

describe('Backup routes', () => {
    beforeAll(async () => {
        ctx = await getTestContext();
        target = await createUser(TARGET_EMAIL, 'Backup Target');
        const guest = await createUser(GUEST_EMAIL, 'Backup Guest');
        guestId = guest.id;
        getAuthDrizzleDb().update(userScheme).set({ role: 'guest' }).where(eq(userScheme.id, guest.id)).run();

        const mounts = await assertJson<{ id: string }[]>(
            await authedRequest(target.sessionToken, `/drive/${target.id}/mounts`),
        );
        mountId = mounts[0].id;
        rootId = (
            await assertJson<DrivePath>(await authedRequest(target.sessionToken, `/drive/${target.id}/${mountId}/root`))
        ).id;
        await driveUpload(
            target.sessionToken,
            target.id,
            mountId,
            rootId,
            new File([TEST_PNG_BYTES], 'seeded.png', { type: 'image/png' }),
        );
    });

    test('every route refuses a non-admin', async () => {
        const name = freeArtifactName(target.id, new Date());
        const calls: [string, RequestInit][] = [
            [`/admin/backup/home/${target.id}`, { method: 'POST' }],
            ['/admin/backup/jobs', {}],
            ['/admin/backup/jobs/some-id', {}],
            [`/admin/backup/artifacts?ownerId=${target.id}`, {}],
            [
                uploadPath(name),
                {
                    method: 'POST',
                    headers: { 'Content-Length': '3' },
                    body: new Blob([Uint8Array.from([1, 2, 3])]),
                },
            ],
            [`/admin/backup/artifacts/${name}`, {}],
            [`/admin/backup/artifacts/${name}`, { method: 'DELETE' }],
            [`/admin/backup/artifacts/${name}/verify`, { method: 'POST' }],
            [
                `/admin/backup/artifacts/${name}/restore`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ ownerId: target.id }),
                },
            ],
            [
                `/admin/backup/safety/${target.id}/${target.id}${PRE_RESTORE_SUFFIX}20260101-000000`,
                { method: 'DELETE' },
            ],
            [
                `/admin/backup/safety/${target.id}/${target.id}${PRE_RESTORE_SUFFIX}20260101-000000/restore`,
                { method: 'POST' },
            ],
        ];
        for (const [path, options] of calls) {
            const res = await authedRequest(ctx.bob.user.sessionToken, path, options);
            expect([path, res.status]).toEqual([path, 403]);
        }
    });

    test('a backup job runs to done, pokes the admin over SSE and lists a verified artifact', async () => {
        const sse = await collectSSE(ctx.alice.user.id); // opens the admin's home, which the pokes wait for
        const job = await startAndFinish(`/admin/backup/home/${target.id}`);

        expect(job.state).toBe('done');
        expect(job.kind).toBe('backup');
        expect(job.ownerId).toBe(target.id);
        expect(job.startedBy).toBe(ctx.alice.user.id);
        if (!job.artifact) throw new Error('the backup job produced no artifact');
        expect(job.finishedAt).toBeInstanceOf(Date);
        // The end poke is sent once the job has settled, a moment after it reads done.
        const pokes = await eventually(async () => {
            const heard = sse.events.flatMap((event) =>
                event.type === SSEventType.BACKUP_JOB_UPDATED ? [{ jobId: event.jobId, ownerId: event.ownerId }] : [],
            );
            return heard.length === 2 ? heard : undefined;
        }, 'the start and end pokes');
        sse.stop();
        expect(pokes).toEqual([
            { jobId: job.id, ownerId: target.id },
            { jobId: job.id, ownerId: target.id },
        ]);

        artifactName = job.artifact;
        finishedJobId = job.id;
        const { artifacts } = await listArtifacts(target.id);
        const artifact = findOrFail(artifacts, (entry) => entry.name === artifactName, 'the artifact');
        expect(artifact.verify.status).toBe('verified');
        expect(artifact.verify.failures).toEqual([]);
        expect(artifact.manifest?.ownerId).toBe(target.id);
        expect(artifact.manifest?.email).toBe(TARGET_EMAIL);
        expect(artifact.bytes).toBe(statSync(join(getBackupsDir(), artifactName)).size);

        const jobs = await assertJson<BackupJob[]>(await adminRequest(`/admin/backup/jobs?ownerId=${target.id}`));
        expect(jobs.map((entry) => entry.id)).toContain(job.id);
    });

    test('refuses a second job while one runs for the same home', async () => {
        const [first, second] = await Promise.all([
            adminRequest(`/admin/backup/home/${target.id}`, { method: 'POST' }),
            adminRequest(`/admin/backup/home/${target.id}`, { method: 'POST' }),
        ]);
        const statuses = [first.status, second.status].sort();
        expect(statuses).toEqual([200, 409]);
        const started = first.status === 200 ? first : second;
        const { jobId } = await assertJson<{ jobId: string }>(started);
        expect((await waitForJob(jobId)).state).toBe('done');
    });

    test('refuses an artifact name that leaves the backups folder', async () => {
        const traversal = encodeURIComponent('../../secrets.tar.zst');
        expect((await adminRequest(`/admin/backup/artifacts/${traversal}`)).status).toBe(400);
        expect((await adminRequest(`/admin/backup/artifacts/${traversal}`, { method: 'DELETE' })).status).toBe(400);
        expect((await adminRequest(`/admin/backup/artifacts/${traversal}/verify`, { method: 'POST' })).status).toBe(
            400,
        );
        expect((await adminJson(`/admin/backup/artifacts/${traversal}/restore`, { ownerId: target.id })).status).toBe(
            400,
        );
    });

    test('downloads the artifact byte for byte', async () => {
        const res = await adminRequest(`/admin/backup/artifacts/${artifactName}`);
        expect(res.status).toBe(200);
        expect(res.headers.get('content-disposition')).toContain(artifactName);
        const served = Buffer.from(await res.arrayBuffer());
        const onDisk = readFileSync(join(getBackupsDir(), artifactName));
        expect(served.byteLength).toBe(onDisk.byteLength);
        expect(Buffer.compare(served, onDisk)).toBe(0);
    });

    test('an uploaded artifact lists unverified and a verify job flips it to verified', async () => {
        const name = freeArtifactName(target.id, new Date('2020-01-02T03:04:05Z'));
        const packed = await packTargetHome(name);
        const bytes = Uint8Array.from(readFileSync(packed));
        const res = await uploadRequest(name, bytes);
        expect(await assertJson<{ name: string }>(res)).toEqual({ name });
        expect(statSync(join(getBackupsDir(), name)).mode & 0o777).toBe(0o600);

        const uploaded = (await listArtifacts(target.id)).artifacts.find((entry) => entry.name === name);
        expect(uploaded?.verify.status).toBe('unverified');
        expect(uploaded?.manifest?.ownerId).toBe(target.id);
        expect(uploaded?.createdAt.toISOString()).toBe('2020-01-02T03:04:05.000Z');

        const job = await startAndFinish(`/admin/backup/artifacts/${name}/verify`);
        expect(job.state).toBe('done');
        expect(job.kind).toBe('verify');
        const verified = (await listArtifacts(target.id)).artifacts.find((entry) => entry.name === name);
        expect(verified?.verify.status).toBe('verified');

        expect((await adminRequest(`/admin/backup/artifacts/${name}`, { method: 'DELETE' })).status).toBe(200);
        expect(existsSync(join(getBackupsDir(), name))).toBe(false);
        expect(existsSync(join(getBackupsDir(), `${name}.manifest.json`))).toBe(false);
        expect((await listArtifacts(target.id)).artifacts.some((entry) => entry.name === name)).toBe(false);
    });

    test('refuses to delete an archive while a verify of its home runs', async () => {
        const name = freeArtifactName(target.id, new Date('2020-01-03T03:04:05Z'));
        expect((await uploadRequest(name, Uint8Array.from(readFileSync(await packTargetHome(name))))).status).toBe(200);

        // A verify that ran on past a delete would write a sidecar for an archive that is gone.
        const { jobId } = await assertJson<{ jobId: string }>(
            await adminRequest(`/admin/backup/artifacts/${name}/verify`, { method: 'POST' }),
        );
        expect((await adminRequest(`/admin/backup/artifacts/${name}`, { method: 'DELETE' })).status).toBe(409);
        expect((await waitForJob(jobId)).state).toBe('done');

        expect((await adminRequest(`/admin/backup/artifacts/${name}`, { method: 'DELETE' })).status).toBe(200);
        expect(existsSync(join(getBackupsDir(), `${name}.manifest.json`))).toBe(false);
    });

    test('refuses an upload whose name is not an artifact name, and reads no body', async () => {
        const bad = ['my-backup.tar.zst', `home-${target.id}-20200101-000000.tar.gz`, '', '../evil.tar.zst'];
        for (const name of bad) {
            const res = await adminRequest(uploadPath(name), {
                method: 'POST',
                headers: { 'Content-Length': '3' },
                body: new Blob([Uint8Array.from([1, 2, 3])]),
            });
            expect(res.status).toBe(400);
        }
        // The name is judged before the Content-Length is: an absurd length on a bad name is still 400.
        const res = await adminRequest(uploadPath('nonsense'), {
            method: 'POST',
            headers: { 'Content-Length': String(2 * 1024 * 1024 * 1024) },
            body: new Blob([Uint8Array.from([1, 2, 3])]),
        });
        expect(res.status).toBe(400);
    });

    test('refuses an upload over the size limit', async () => {
        const name = freeArtifactName(target.id, new Date('2020-02-02T03:04:05Z'));
        const res = await uploadRequest(name, Uint8Array.from([1, 2, 3]), 2 * 1024 * 1024 * 1024);
        expect(res.status).toBe(413);
        expect(existsSync(join(getBackupsDir(), name))).toBe(false);
    });

    test('an upload is staged 0600 from its first byte, so no other user reads one that is refused', async () => {
        const name = freeArtifactName(target.id, new Date('2020-02-03T03:04:05Z'));
        const bytes = Uint8Array.from([1, 2, 3]);
        const modes: number[] = [];
        const rm = fs.rmSync;
        const spy = spyOn(fs, 'rmSync').mockImplementation((path, options) => {
            if (String(path).endsWith(BACKUP_ARTIFACT_EXTENSION)) modes.push(statSync(path).mode & 0o777);
            rm(path, options);
        });
        try {
            // One byte more than the body: refused once the body is in, before anything lands.
            const refused = await rejectionOf(landUpload(new Blob([bytes]).stream(), name, bytes.byteLength + 1));
            expect(refused.message).toBe('Upload does not match its Content-Length');
        } finally {
            spy.mockRestore();
        }
        expect(modes).toEqual([0o600]);
        expect(existsSync(join(getBackupsDir(), name))).toBe(false);
    });

    test('refuses an upload whose archive carries no manifest, and keeps no file', async () => {
        const staging = mkdtempSync(join(TEST_DATA_DIR, 'routes-bogus-'));
        const folder = join(staging, buildHomeFolderName(target.id));
        await Bun.write(join(folder, 'manifest.json'), '{"formatVersion":99}');
        const name = freeArtifactName(target.id, new Date('2020-03-03T03:04:05Z'));
        const artifactPath = join(staging, name);
        await packFolder(folder, artifactPath);

        const res = await uploadRequest(name, Uint8Array.from(readFileSync(artifactPath)));
        expect(res.status).toBe(400);
        expect(existsSync(join(getBackupsDir(), name))).toBe(false);
        expect(existsSync(join(getBackupsDir(), `${name}.manifest.json`))).toBe(false);
    });

    test('refuses a guest home and a restore whose ownerId does not match the artifact', async () => {
        expect((await adminRequest(`/admin/backup/home/${guestId}`, { method: 'POST' })).status).toBe(400);
        expect((await adminRequest('/admin/backup/home/not-an-owner-id', { method: 'POST' })).status).toBe(400);
        expect(
            (await adminJson(`/admin/backup/artifacts/${artifactName}/restore`, { ownerId: ctx.charlie.user.id }))
                .status,
        ).toBe(400);

        // A restore of a guest home is refused by the route, not by the job: park an artifact under
        // the guest's name so the guard is reached rather than the missing-artifact 404.
        const guestArtifact = freeArtifactName(guestId, new Date('2020-04-04T03:04:05Z'));
        writeFileSync(join(getBackupsDir(), guestArtifact), '');
        const res = await adminJson(`/admin/backup/artifacts/${guestArtifact}/restore`, { ownerId: guestId });
        rmSync(join(getBackupsDir(), guestArtifact));
        expect(res.status).toBe(400);
    });

    test('restores the home from its artifact and lists then deletes the safety copy', async () => {
        await driveUpload(
            target.sessionToken,
            target.id,
            mountId,
            rootId,
            new File([TEST_PNG_BYTES], 'after-backup.png', { type: 'image/png' }),
        );
        expect(await rootNames()).toContain('after-backup.png');

        const job = await startAndFinish(`/admin/backup/artifacts/${artifactName}/restore`, { ownerId: target.id });
        expect(job.state).toBe('done');
        expect(job.kind).toBe('restore');

        // The restore evicted the home; the route opens it again as its last act, so a remote
        // mount's re-upload queue starts draining now instead of waiting for whoever visits next
        // (Mount.init stands the queue up and reconciles the pending_uploads rows the restore
        // wrote). Asserted before any other request in this test touches the home.
        expect(atHome(target.id)).toBe(true);

        const names = await rootNames();
        expect(names).toContain('seeded.png');
        expect(names).not.toContain('after-backup.png');

        // The note the restore left before it moved the home aside is gone with the folder the job staged.
        expect(existsSync(buildRestoreStagingDir(join(TEST_DATA_DIR, 'home', target.id), job.id))).toBe(false);

        const { safetyCopies } = await listArtifacts(target.id);
        const copy = findOrFail(safetyCopies, (entry) => entry.kind === 'pre-restore', 'the pre-restore copy');
        expect(copy.name.startsWith(`${target.id}${PRE_RESTORE_SUFFIX}`)).toBe(true);
        expect(copy.bytes).toBeGreaterThan(0);
        expect(copy.createdAt.getTime()).toBeGreaterThan(0);

        expect(
            (
                await adminRequest(`/admin/backup/safety/${target.id}/${encodeURIComponent('../evil')}`, {
                    method: 'DELETE',
                })
            ).status,
        ).toBe(400);
        expect(
            (await adminRequest(`/admin/backup/safety/${target.id}/${target.id}`, { method: 'DELETE' })).status,
        ).toBe(400);

        const del = await adminRequest(`/admin/backup/safety/${target.id}/${copy.name}`, { method: 'DELETE' });
        expect(del.status).toBe(200);
        expect((await listArtifacts(target.id)).safetyCopies.some((entry) => entry.name === copy.name)).toBe(false);
    });

    // An admin may act on this home and not on the other: a copy's name must be this home's own.
    test("a safety copy of another home is refused under this home's name, and stays", async () => {
        const otherCopy = `${ctx.bob.user.id}${PRE_RESTORE_SUFFIX}20200909-090909`;
        const otherDir = join(TEST_DATA_DIR, 'home', otherCopy);
        mkdirSync(otherDir, { recursive: true });
        try {
            const res = await adminRequest(`/admin/backup/safety/${target.id}/${otherCopy}`, { method: 'DELETE' });
            expect([res.status, await res.text()]).toEqual([400, 'Not a safety copy of this home']);
            expect(existsSync(otherDir)).toBe(true);
        } finally {
            rmSync(otherDir, { recursive: true, force: true });
        }
    });

    test('restores a pre-restore safety copy, and refuses one while another job runs', async () => {
        await driveUpload(
            target.sessionToken,
            target.id,
            mountId,
            rootId,
            new File([TEST_PNG_BYTES], 'undo-me.png', { type: 'image/png' }),
        );
        expect(
            (await startAndFinish(`/admin/backup/artifacts/${artifactName}/restore`, { ownerId: target.id })).state,
        ).toBe('done');
        expect(await rootNames()).not.toContain('undo-me.png');
        const copy = findOrFail(
            (await listArtifacts(target.id)).safetyCopies,
            (entry) => entry.kind === 'pre-restore',
            'the pre-restore copy',
        );

        // A `.failed-restore-` folder is the half-written home of a restore that did not finish, not
        // a home to put back — judged before the folder is even looked for.
        const failedName = `${target.id}${FAILED_RESTORE_SUFFIX}20260101-000000`;
        expect(
            (await adminRequest(`/admin/backup/safety/${target.id}/${failedName}/restore`, { method: 'POST' })).status,
        ).toBe(400);
        const absent = `${target.id}${PRE_RESTORE_SUFFIX}20260101-000000`;
        expect(
            (await adminRequest(`/admin/backup/safety/${target.id}/${absent}/restore`, { method: 'POST' })).status,
        ).toBe(404);

        // One job per home: a backup of this home is running, so the restore never starts.
        const { jobId } = await assertJson<{ jobId: string }>(
            await adminRequest(`/admin/backup/home/${target.id}`, { method: 'POST' }),
        );
        const busy = await adminRequest(`/admin/backup/safety/${target.id}/${copy.name}/restore`, { method: 'POST' });
        expect(busy.status).toBe(409);
        const running = await waitForJob(jobId);
        expect(running.state).toBe('done');
        expect((await adminRequest(`/admin/backup/artifacts/${running.artifact}`, { method: 'DELETE' })).status).toBe(
            200,
        );

        const job = await startAndFinish(`/admin/backup/safety/${target.id}/${copy.name}/restore`);
        expect(job.state).toBe('done');
        expect(job.kind).toBe('restore');
        expect(job.artifact).toBe(copy.name);
        // Same as the artifact restore: the route warms the home it just replaced.
        expect(atHome(target.id)).toBe(true);
        expect(await rootNames()).toContain('undo-me.png');

        // The copy took the home's place, and the home as the artifact restore left it took its own.
        const copies = (await listArtifacts(target.id)).safetyCopies;
        expect(copies.map((entry) => entry.name)).not.toContain(copy.name);
        expect(copies.filter((entry) => entry.kind === 'pre-restore').length).toBe(1);
    });

    test('a safety-copy delete and a job never overlap on one home', async () => {
        expect(
            (await startAndFinish(`/admin/backup/artifacts/${artifactName}/restore`, { ownerId: target.id })).state,
        ).toBe('done');
        const copyName =
            (await listArtifacts(target.id)).safetyCopies.find((entry) => entry.kind === 'pre-restore')?.name ?? '';
        expect(copyName).not.toBe('');

        // The delete reads the live home's storage keys to decide what is garbage, so a restore
        // swapping that folder underneath it would make it delete what the home now points at.
        const { jobId } = await assertJson<{ jobId: string }>(
            await adminJson(`/admin/backup/artifacts/${artifactName}/restore`, { ownerId: target.id }),
        );
        const refused = await adminRequest(`/admin/backup/safety/${target.id}/${copyName}`, { method: 'DELETE' });
        expect(refused.status).toBe(409);
        expect((await waitForJob(jobId)).state).toBe('done');
        expect((await listArtifacts(target.id)).safetyCopies.map((entry) => entry.name)).toContain(copyName);

        // And the other way round: a delete holds the same one-per-home slot while it runs.
        await withHomeSlot(target.id, async () => {
            expect((await adminRequest(`/admin/backup/home/${target.id}`, { method: 'POST' })).status).toBe(409);
            expect(
                (await adminJson(`/admin/backup/artifacts/${artifactName}/restore`, { ownerId: target.id })).status,
            ).toBe(409);
        });
    });

    test('refuses a second upload of a name already in the folder and keeps the first', async () => {
        const name = freeArtifactName(target.id, new Date('2020-05-05T03:04:05Z'));
        const packed = await packTargetHome(name);
        const first = await uploadRequest(name, Uint8Array.from(readFileSync(packed)));
        expect(first.status).toBe(200);
        const landed = readFileSync(join(getBackupsDir(), name));

        const second = await uploadRequest(name, Uint8Array.from([1, 2, 3, 4]));
        expect(second.status).toBe(409);
        expect(Buffer.compare(readFileSync(join(getBackupsDir(), name)), landed)).toBe(0);
        expect(existsSync(join(getBackupsDir(), `${name}.manifest.json`))).toBe(true);
        const listed = (await listArtifacts(target.id)).artifacts.find((entry) => entry.name === name);
        expect(listed?.manifest?.ownerId).toBe(target.id);

        expect((await adminRequest(`/admin/backup/artifacts/${name}`, { method: 'DELETE' })).status).toBe(200);
    });

    // The pre-flight existsSync only sees a name that was already there when the request arrived.
    // An artifact that appears while a body streams — another admin's upload, or a job's own pack —
    // must not be overwritten when this one lands.
    test('an artifact that appears while the body streams is not overwritten', async () => {
        const name = freeArtifactName(target.id, new Date('2020-05-05T04:04:05Z'));
        const packed = readFileSync(await packTargetHome(name));
        const half = Math.floor(packed.byteLength / 2);
        const gate = Promise.withResolvers<void>();
        // The route asks for the second half only once its pre-flight check is behind it.
        const secondHalf = Promise.withResolvers<void>();
        let pulls = 0;
        const body = new ReadableStream<Uint8Array>({
            async pull(controller) {
                if (pulls++ === 0) {
                    controller.enqueue(Uint8Array.from(packed.subarray(0, half)));
                    return;
                }
                secondHalf.resolve();
                await gate.promise;
                controller.enqueue(Uint8Array.from(packed.subarray(half)));
                controller.close();
            },
        });

        const upload = adminRequest(uploadPath(name), {
            method: 'POST',
            headers: { 'Content-Length': String(packed.byteLength) },
            body,
        });
        await secondHalf.promise;
        writeFileSync(join(getBackupsDir(), name), 'someone else was here');
        gate.resolve();

        expect((await upload).status).toBe(409);
        expect(readFileSync(join(getBackupsDir(), name), 'utf8')).toBe('someone else was here');
        rmSync(join(getBackupsDir(), name));
    });

    // Not every filesystem has hard links: a ./backups bind mount from CIFS/SMB rejects link with
    // EPERM, and an upload there must still land.
    test('an upload lands on a filesystem without hard links', async () => {
        const name = freeArtifactName(target.id, new Date('2020-05-06T03:04:05Z'));
        const bytes = Uint8Array.from(readFileSync(await packTargetHome(name)));
        const spy = spyOn(fs, 'linkSync').mockImplementation(() => {
            throw Object.assign(new Error('link not supported'), { code: 'EPERM' });
        });
        try {
            expect((await uploadRequest(name, bytes)).status).toBe(200);
            expect(Buffer.compare(readFileSync(join(getBackupsDir(), name)), Buffer.from(bytes))).toBe(0);
            // The name is taken now, and without links the fallback is what has to notice.
            expect((await uploadRequest(name, bytes)).status).toBe(409);
        } finally {
            spy.mockRestore();
        }
        expect((await adminRequest(`/admin/backup/artifacts/${name}`, { method: 'DELETE' })).status).toBe(200);
    });

    test('lists an artifact with a missing or unreadable sidecar as unverified', async () => {
        const name = freeArtifactName(target.id, new Date('2020-06-06T03:04:05Z'));
        const packed = await packTargetHome(name);
        expect((await uploadRequest(name, Uint8Array.from(readFileSync(packed)))).status).toBe(200);
        const sidecar = join(getBackupsDir(), `${name}.manifest.json`);

        rmSync(sidecar);
        const withoutSidecar = (await listArtifacts(target.id)).artifacts.find((entry) => entry.name === name);
        expect(withoutSidecar?.verify.status).toBe('unverified');
        expect(withoutSidecar?.manifest).toBeNull();

        writeFileSync(sidecar, 'not json at all');
        const withGarbage = (await listArtifacts(target.id)).artifacts.find((entry) => entry.name === name);
        expect(withGarbage?.verify.status).toBe('unverified');
        expect(withGarbage?.manifest).toBeNull();

        expect((await adminRequest(`/admin/backup/artifacts/${name}`, { method: 'DELETE' })).status).toBe(200);
        expect((await adminRequest(`/admin/backup/artifacts/${name}`, { method: 'DELETE' })).status).toBe(404);
    });

    test('refuses a backup of a home that does not exist', async () => {
        expect((await adminRequest(`/admin/backup/home/${'a'.repeat(32)}`, { method: 'POST' })).status).toBe(404);
        expect((await adminRequest(`/admin/backup/home/team_${'b'.repeat(32)}`, { method: 'POST' })).status).toBe(404);
    });

    // A team has no auth rows to bring it back, so its home would answer 404 for good. Its archives stay the admin's
    // to list and delete.
    test("refuses to restore a deleted team's archive, which still lists and deletes", async () => {
        const organizationId = getServerConfig()?.orgId ?? '';
        await adminJson('/auth/organization/set-active', { organizationId });
        const teamId = await createTeam(ctx, organizationId, `Backup Routes Gone ${Date.now()}`);
        const ownerId = teamOwnerId(teamId);
        await getHome(ownerId);
        const backup = await startAndFinish(`/admin/backup/home/${ownerId}`);
        expect(backup.state).toBe('done');
        const name = backup.artifact ?? '';
        expect((await adminJson('/auth/organization/remove-team', { teamId, organizationId })).status).toBe(200);

        const job = await startAndFinish(`/admin/backup/artifacts/${name}/restore`, { ownerId });

        expect(job.state).toBe('failed');
        expect(job.error).toBe(`${ownerId} no longer exists`);
        expect(existsSync(join(TEST_DATA_DIR, 'team', teamId))).toBe(false);
        const listed = await listArtifacts(ownerId);
        expect(listed.safetyCopies).toEqual([]);
        expect(listed.artifacts.map((artifact) => artifact.name)).toEqual([name]);
        expect((await adminRequest(`/admin/backup/artifacts/${name}`, { method: 'DELETE' })).status).toBe(200);
    });

    test('measures a safety copy once and forgets it when it is deleted', async () => {
        const homeDir = join(TEST_DATA_DIR, 'home', target.id);
        const copyName = `${target.id}${PRE_RESTORE_SUFFIX}20200707-030405`;
        const copyDir = join(homeDir, '..', copyName);
        mkdirSync(copyDir, { recursive: true });
        writeFileSync(join(copyDir, 'a.bin'), Buffer.alloc(2048));

        const sized = (await listArtifacts(target.id)).safetyCopies.find((entry) => entry.name === copyName);
        expect(sized?.bytes).toBe(2048);
        // A copy small enough to walk in full: the number is the size, not a floor.
        expect(sized?.truncated).toBe(false);

        // Measured once per process: a safety copy never changes after the restore that made it, and
        // the list is refetched on every job poke.
        writeFileSync(join(copyDir, 'b.bin'), Buffer.alloc(4096));
        const again = (await listArtifacts(target.id)).safetyCopies.find((entry) => entry.name === copyName);
        expect(again?.bytes).toBe(2048);

        expect((await adminRequest(`/admin/backup/safety/${target.id}/${copyName}`, { method: 'DELETE' })).status).toBe(
            200,
        );
        expect(existsSync(copyDir)).toBe(false);

        // The memo went with it: the same name measured again is the new folder's size.
        mkdirSync(copyDir, { recursive: true });
        writeFileSync(join(copyDir, 'c.bin'), Buffer.alloc(1024));
        const remeasured = (await listArtifacts(target.id)).safetyCopies.find((entry) => entry.name === copyName);
        expect(remeasured?.bytes).toBe(1024);
        rmSync(copyDir, { recursive: true, force: true });
    });

    // The walk gives up after a cap so a huge home is not re-walked on every poke, and what it reports is then a floor.
    // Saying so is the difference between "52.79 MB" and "at least 52.79 MB" for a 284 MB copy: the first is a number an
    // admin would act on.
    test('a folder too big to walk reports its size as a floor', async () => {
        const copyName = `${target.id}${PRE_RESTORE_SUFFIX}20200808-030405`;
        const copyDir = join(TEST_DATA_DIR, 'home', copyName);
        mkdirSync(copyDir, { recursive: true });
        symlinkSync('nowhere', join(copyDir, 'only.bin'));
        // One real symlink entry, handed out 50,001 times: one past the cap the walk counts to, and nothing it sizes.
        const walkedFs: WalkedFs = nodeFsPromises;
        const readdir = walkedFs.readdir;
        const [link] = await readdir(copyDir, { withFileTypes: true });
        const spy = spyOn(walkedFs, 'readdir').mockImplementation((dir, options) =>
            dir === copyDir ? Promise.resolve(Array.from({ length: 50_001 }, () => link)) : readdir(dir, options),
        );
        try {
            const listed = findOrFail(
                (await listArtifacts(target.id)).safetyCopies,
                (entry) => entry.name === copyName,
                'the copy',
            );
            expect([listed.truncated, listed.bytes]).toEqual([true, 0]);
        } finally {
            spy.mockRestore();
            rmSync(copyDir, { recursive: true, force: true });
        }
    });

    test('a failed verify fails the backup job, keeps the artifact and tells the admin', async () => {
        const spy = spyOn(verifyModule, 'verifyFolder').mockResolvedValue({
            status: 'failed',
            checkedAt: new Date(),
            failures: ['seeded: home/mounts/x/metadata.db is missing from the folder'],
        });
        try {
            const job = await startAndFinish(`/admin/backup/home/${target.id}`);
            expect(job.state).toBe('failed');
            expect(job.error).toContain('did not verify');

            const failed = (await listArtifacts(target.id)).artifacts.find((entry) => entry.verify.status === 'failed');
            expect(failed?.verify.failures[0]).toContain('seeded:');
            expect(failed?.manifest?.ownerId).toBe(target.id);

            // The notification is fire-and-forget, so it lands just after the job ends.
            const home = await getHome(ctx.alice.user.id);
            const alert = await eventually(
                async () => home.notifications.list().find((entry) => entry.type === 'admin-alert'),
                'the admin alert',
            );
            expect(alert.title).toContain('did not verify');
            expect(alert.body).toContain('seeded:');

            if (failed) {
                expect(
                    (await adminRequest(`/admin/backup/artifacts/${failed.name}`, { method: 'DELETE' })).status,
                ).toBe(200);
            }
        } finally {
            spy.mockRestore();
        }
    });

    test('drops a finished job an hour after it finished', async () => {
        expect((await adminRequest(`/admin/backup/jobs/${finishedJobId}`)).status).toBe(200);
        setSystemTime(new Date(Date.now() + 61 * 60 * 1000));
        try {
            expect((await adminRequest(`/admin/backup/jobs/${finishedJobId}`)).status).toBe(404);
            const jobs = await assertJson<BackupJob[]>(await adminRequest('/admin/backup/jobs'));
            expect(jobs.map((job) => job.id)).not.toContain(finishedJobId);
        } finally {
            setSystemTime();
        }
    });

    // The owner's home is the owner's alone, as their password is: its archive holds their password hash and mount
    // keys, and a restore or a safety-copy delete replaces or destroys their data. An admin keeps every other home,
    // but for a team's backup and download.
    describe("the owner's home", () => {
        let admin: TestUser;

        function membership(userId: string) {
            const orgId = getServerConfig()?.orgId ?? '';
            return and(eq(memberSchema.userId, userId), eq(memberSchema.organizationId, orgId));
        }

        async function startAndFinishAs(caller: TestUser, path: string, body?: Record<string, unknown>) {
            const res = await authedRequest(caller.sessionToken, path, {
                method: 'POST',
                ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
            });
            const { jobId } = await assertJson<{ jobId: string }>(res);
            return waitForJob(jobId);
        }

        async function preRestoreCopy(ownerId: string): Promise<string> {
            const copy = (await listArtifacts(ownerId)).safetyCopies.find((entry) => entry.kind === 'pre-restore');
            if (!copy) throw new Error(`no pre-restore copy of ${ownerId}`);
            return copy.name;
        }

        beforeAll(async () => {
            admin = await createUser(`backup-routes-admin-${crypto.randomUUID()}@test.eigen.is`, 'Backup Admin');
            await getAuthDrizzleDb().update(memberSchema).set({ role: 'admin' }).where(membership(admin.id));
            await getHome(ctx.alice.user.id);
        });

        // The auth database is the whole file's.
        afterAll(async () => {
            await getAuthDrizzleDb().update(memberSchema).set({ role: 'member' }).where(membership(admin.id));
        });

        test('an admin who is not the owner is refused its backup, download, restore and safety-copy delete', async () => {
            const owner = ctx.alice.user;
            const backup = `/admin/backup/home/${owner.id}`;
            expect((await authedRequest(admin.sessionToken, backup, { method: 'POST' })).status).toBe(403);
            const job = await startAndFinishAs(owner, backup);
            expect(job.state).toBe('done');
            if (!job.artifact) throw new Error("the backup of the owner's home produced no artifact");
            const artifact = `/admin/backup/artifacts/${job.artifact}`;
            expect((await authedRequest(admin.sessionToken, artifact)).status).toBe(403);
            expect((await authedRequest(owner.sessionToken, artifact)).status).toBe(200);

            const restore = {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ownerId: owner.id }),
            };
            expect((await authedRequest(admin.sessionToken, `${artifact}/restore`, restore)).status).toBe(403);
            expect((await startAndFinishAs(owner, `${artifact}/restore`, { ownerId: owner.id })).state).toBe('done');

            const copy = `/admin/backup/safety/${owner.id}/${await preRestoreCopy(owner.id)}`;
            expect((await authedRequest(admin.sessionToken, `${copy}/restore`, { method: 'POST' })).status).toBe(403);
            expect((await authedRequest(admin.sessionToken, copy, { method: 'DELETE' })).status).toBe(403);
            expect((await startAndFinishAs(owner, `${copy}/restore`)).state).toBe('done');
            const putBack = `/admin/backup/safety/${owner.id}/${await preRestoreCopy(owner.id)}`;
            expect((await authedRequest(admin.sessionToken, putBack, { method: 'DELETE' })).status).toBe(403);
            expect((await authedRequest(owner.sessionToken, putBack, { method: 'DELETE' })).status).toBe(200);
            expect((await listArtifacts(owner.id)).safetyCopies).toEqual([]);
        });

        test('that admin is refused its archive list, upload, verify, archive delete and jobs', async () => {
            const owner = ctx.alice.user;
            const job = await startAndFinishAs(owner, `/admin/backup/home/${owner.id}`);
            const name = job.artifact;
            if (!name) throw new Error("the backup of the owner's home produced no artifact");
            const list = `/admin/backup/artifacts?ownerId=${owner.id}`;
            expect((await authedRequest(admin.sessionToken, list)).status).toBe(403);
            expect((await authedRequest(owner.sessionToken, list)).status).toBe(200);

            const jobs = `/admin/backup/jobs?ownerId=${owner.id}`;
            expect((await authedRequest(admin.sessionToken, jobs)).status).toBe(403);
            expect((await authedRequest(owner.sessionToken, jobs)).status).toBe(200);
            expect((await authedRequest(admin.sessionToken, `/admin/backup/jobs/${job.id}`)).status).toBe(403);
            expect((await authedRequest(owner.sessionToken, `/admin/backup/jobs/${job.id}`)).status).toBe(200);
            const everyJob = (caller: TestUser) =>
                authedRequest(caller.sessionToken, '/admin/backup/jobs').then((res) => assertJson<BackupJob[]>(res));
            expect((await everyJob(admin)).map((entry) => entry.ownerId)).not.toContain(owner.id);
            expect((await everyJob(owner)).map((entry) => entry.id)).toContain(job.id);

            const artifact = `/admin/backup/artifacts/${name}`;
            const verify = { method: 'POST' };
            expect((await authedRequest(admin.sessionToken, `${artifact}/verify`, verify)).status).toBe(403);
            expect((await startAndFinishAs(owner, `${artifact}/verify`)).state).toBe('done');

            const bytes = new Uint8Array(await (await authedRequest(owner.sessionToken, artifact)).arrayBuffer());
            expect((await authedRequest(admin.sessionToken, artifact, { method: 'DELETE' })).status).toBe(403);
            expect((await authedRequest(owner.sessionToken, artifact, { method: 'DELETE' })).status).toBe(200);
            const upload = (caller: TestUser) =>
                authedRequest(caller.sessionToken, uploadPath(name), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/zstd', 'Content-Length': String(bytes.byteLength) },
                    body: new Blob([bytes]),
                });
            expect((await upload(admin)).status).toBe(403);
            expect((await upload(owner)).status).toBe(200);
        });

        test('only the owner uploads an archive, of any home', async () => {
            const name = freeArtifactName(target.id, new Date('2020-07-07T03:04:05Z'));
            const bytes = Uint8Array.from(readFileSync(await packTargetHome(name)));
            const upload = (caller: TestUser) =>
                authedRequest(caller.sessionToken, uploadPath(name), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/zstd', 'Content-Length': String(bytes.byteLength) },
                    body: new Blob([bytes]),
                });
            expect((await upload(admin)).status).toBe(403);
            expect((await listArtifacts(target.id)).artifacts.map((artifact) => artifact.name)).not.toContain(name);
            expect((await upload(ctx.alice.user)).status).toBe(200);
        });

        // A team's settings hold its mounts' S3 secrets, which no route hands an admin, so its archive is the owner's.
        test("that admin is refused a team's backup and archive download, and still lists and verifies them", async () => {
            const owner = ctx.alice.user;
            const organizationId = getServerConfig()?.orgId ?? '';
            await adminJson('/auth/organization/set-active', { organizationId });
            const teamOwner = teamOwnerId(await createTeam(ctx, organizationId, `Backup Routes Team ${Date.now()}`));
            await getHome(teamOwner);
            const backup = `/admin/backup/home/${teamOwner}`;
            expect((await authedRequest(admin.sessionToken, backup, { method: 'POST' })).status).toBe(403);
            const job = await startAndFinishAs(owner, backup);
            expect(job.state).toBe('done');
            const artifact = `/admin/backup/artifacts/${job.artifact}`;
            expect((await authedRequest(admin.sessionToken, artifact)).status).toBe(403);
            expect((await authedRequest(owner.sessionToken, artifact)).status).toBe(200);
            expect(
                (await authedRequest(admin.sessionToken, `/admin/backup/artifacts?ownerId=${teamOwner}`)).status,
            ).toBe(200);
            expect((await startAndFinishAs(admin, `${artifact}/verify`)).state).toBe('done');
        });

        test('that admin still backs up, lists, verifies, downloads and restores any other home', async () => {
            const job = await startAndFinishAs(admin, `/admin/backup/home/${target.id}`);
            expect(job.state).toBe('done');
            for (const path of [
                `/admin/backup/artifacts?ownerId=${target.id}`,
                `/admin/backup/jobs?ownerId=${target.id}`,
                `/admin/backup/jobs/${job.id}`,
            ]) {
                expect((await authedRequest(admin.sessionToken, path)).status).toBe(200);
            }
            const artifact = `/admin/backup/artifacts/${job.artifact}`;
            expect((await startAndFinishAs(admin, `${artifact}/verify`)).state).toBe('done');
            expect((await authedRequest(admin.sessionToken, artifact)).status).toBe(200);
            expect((await startAndFinishAs(admin, `${artifact}/restore`, { ownerId: target.id })).state).toBe('done');
            const copy = `/admin/backup/safety/${target.id}/${await preRestoreCopy(target.id)}`;
            expect((await startAndFinishAs(admin, `${copy}/restore`)).state).toBe('done');
            const putBack = `/admin/backup/safety/${target.id}/${await preRestoreCopy(target.id)}`;
            expect((await authedRequest(admin.sessionToken, putBack, { method: 'DELETE' })).status).toBe(200);
        });
    });
});
