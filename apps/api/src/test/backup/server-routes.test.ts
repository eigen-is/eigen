import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { treaty } from '@elysiajs/eden';
import { parseServerArchiveName } from '@workspace/lib/validation';
import { and, eq } from 'drizzle-orm';
import { member as memberSchema } from '../../../auth-schema';
import type { App } from '../../app';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import { getBackupJob } from '../../lib/backup/jobs';
import { buildServerArchiveName, freeArtifactName, getBackupsDir, serverSidecarPath } from '../../lib/backup/paths';
import { getDataRoot, USER_HOMES_DIR } from '../../lib/config/paths';
import { getServerConfig } from '../../lib/config/server-config';
import { getHome } from '../../lib/home/get-home';
import * as homeRelay from '../../lib/home/home-relay';
import type { TestContext, TestUser } from '../setup';
import { authedRequest, createTestUser, eventually, getTestContext, present, TEST_DATA_DIR } from '../setup';
import { holdCaptures, removeServerRecords, serverRecords, waitForJob, writeServerRecord } from './backup-test-helpers';

describe('Server backup routes', () => {
    // Its own backups folder, so the exact lists below see no archive another file left behind.
    const backupsDir = join(TEST_DATA_DIR, 'backups-server-routes');
    let ctx: TestContext;
    let previousBackupsDir: string | undefined;
    let admin: TestUser;
    let adminApi: ReturnType<typeof treaty<App>>;
    let send: ReturnType<typeof spyOn<typeof homeRelay, 'pushToHomes'>>;

    function membership(userId: string) {
        const orgId = getServerConfig()?.orgId ?? '';
        return and(eq(memberSchema.userId, userId), eq(memberSchema.organizationId, orgId));
    }

    beforeAll(async () => {
        ctx = await getTestContext();
        previousBackupsDir = process.env['EIGEN_BACKUPS_DIR'];
        process.env['EIGEN_BACKUPS_DIR'] = backupsDir;
        // A user who never signed in has no home folder, and the job skips a row without one.
        await getHome(ctx.alice.user.id);
        admin = await createTestUser(
            `ada-server-backup-${crypto.randomUUID()}@test.eigen.is`,
            'testpassword123',
            'Ada Admin',
        );
        await getAuthDrizzleDb().update(memberSchema).set({ role: 'admin' }).where(membership(admin.id));
        adminApi = treaty<App>(ctx.app, { headers: { cookie: `better-auth.session_token=${admin.sessionToken}` } });
        send = spyOn(homeRelay, 'pushToHomes').mockResolvedValue(undefined);
    });

    afterEach(() => {
        removeServerRecords();
    });

    afterAll(async () => {
        send.mockRestore();
        await getAuthDrizzleDb().update(memberSchema).set({ role: 'member' }).where(membership(admin.id));
        if (previousBackupsDir === undefined) delete process.env['EIGEN_BACKUPS_DIR'];
        else process.env['EIGEN_BACKUPS_DIR'] = previousBackupsDir;
        rmSync(backupsDir, { recursive: true, force: true });
    });

    test('an admin who is not the owner, and a member, are refused every one of them', async () => {
        const name = buildServerArchiveName('manual', 'full', new Date('2026-09-01T02:00:00Z'));
        writeServerRecord(name, { state: 'done', startedAt: '2026-09-01T02:00:00.000Z' }, 'archive bytes');
        for (const api of [adminApi, ctx.bob.api]) {
            expect((await api.admin['server-backup'].post({ level: 'full' })).status).toBe(403);
            expect((await api.admin['server-backup'].archives.get()).status).toBe(403);
            expect((await api.admin['server-backup'].archives({ name }).delete()).status).toBe(403);
            expect((await api.admin['server-backup'].archives({ name }).upload.post()).status).toBe(403);
            const destination = {
                endpoint: 'https://s3.test',
                bucket: 'eigen-backups',
                accessKeyId: 'k',
                secretAccessKey: 's',
            };
            expect((await api.admin['server-backup'].destination.check.post(destination)).status).toBe(403);
        }
        expect(serverRecords().sort()).toEqual([name, `${name}.json`]);
    });

    test('the owner starts a backup, and the list shows it with its record', async () => {
        const { data, error } = await ctx.alice.api.admin['server-backup'].post({ level: 'full' });
        expect(error).toBeNull();
        const job = await waitForJob(present(data, 'the start answer').jobId);
        expect(job.error).toBeUndefined();
        expect(job.state).toBe('done');
        expect(job.startedBy).toBe(ctx.alice.user.id);
        const name = present(job.artifact, 'the archive name');
        const { reason, level, at } = present(parseServerArchiveName(name), 'a server archive name');
        expect([reason, level]).toEqual(['manual', 'full']);

        const list = await ctx.alice.api.admin['server-backup'].archives.get();
        expect(list.error).toBeNull();
        const { archives, hasS3Mounts } = present(list.data, 'the archive list');
        expect(hasS3Mounts).toBe(false);
        const [archive] = archives;
        expect(archive.name).toBe(name);
        expect(archive.level).toBe('full');
        expect(archive.reason).toBe('manual');
        expect(archive.createdAt).toEqual(at);
        expect(archive.bytes).toBe(statSync(join(backupsDir, name)).size);
        expect(archive.record?.state).toBe('done');
        expect(archive.record?.verify?.status).toBe('verified');
        expect(archive.record?.manifest?.homes.map((home) => home.ownerId)).toContain(ctx.alice.user.id);
        // The list carries the manifest's homes alone: the archive's members and its date stay in the record on disk.
        expect(Object.keys(archive.record?.manifest ?? {})).toEqual(['homes']);
    });

    test('a level Eigen does not know is refused', async () => {
        const res = await authedRequest(ctx.alice.user.sessionToken, '/admin/server-backup', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ level: 'light' }),
        });
        expect(res.status).toBe(422);
        expect(serverRecords()).toEqual([]);
    });

    test('a second start while one runs is refused, naming the archive being written', async () => {
        const held = holdCaptures();
        try {
            const first = await ctx.alice.api.admin['server-backup'].post({ level: 'full' });
            const running = present(getBackupJob(present(first.data, 'the start answer').jobId), 'the job');
            const second = await ctx.alice.api.admin['server-backup'].post({ level: 'full' });
            expect(second.status).toBe(409);
            expect(String(second.error?.value)).toContain(present(running.artifact, 'the archive name'));
            held.release();
            expect((await waitForJob(running.id)).state).toBe('done');
        } finally {
            held.restore();
        }
    });

    test('an admin neither sees nor hears of a server backup, and the owner does', async () => {
        const held = holdCaptures();
        const pokes = spyOn(homeRelay, 'broadcastToHomes');
        pokes.mockClear();
        try {
            const { data } = await ctx.alice.api.admin['server-backup'].post({ level: 'full' });
            const id = present(data, 'the start answer').jobId;
            const ids = async (api: typeof adminApi) =>
                ((await api.admin.backup.jobs.get({ query: {} })).data ?? []).map((job) => job.id);
            expect(await ids(adminApi)).not.toContain(id);
            expect(await ids(ctx.alice.api)).toContain(id);
            expect((await adminApi.admin.backup.jobs({ id }).get()).status).toBe(404);
            expect((await ctx.alice.api.admin.backup.jobs({ id }).get()).data?.id).toBe(id);
            held.release();
            await waitForJob(id);
            // The end poke is sent once the job has settled, a moment after it reads done.
            const poked = await eventually(async () => {
                const calls = pokes.mock.calls.flatMap(([ownerIds]) => [...ownerIds]);
                return calls.length === 2 ? calls : undefined;
            }, 'the start and end pokes');
            expect(poked).toEqual([ctx.alice.user.id, ctx.alice.user.id]);
        } finally {
            pokes.mockRestore();
            held.restore();
        }
    });

    test('a refused attempt lists without bytes, and an archive whose record does not read lists without one', async () => {
        const refused = buildServerArchiveName('scheduled', 'full', new Date('2026-09-02T02:00:00Z'));
        writeServerRecord(refused, {
            state: 'failed',
            startedAt: '2026-09-02T02:00:00.000Z',
            finishedAt: '2026-09-02T02:00:01.000Z',
            error: 'no room',
        });
        const unread = buildServerArchiveName('manual', 'full-s3', new Date('2026-09-03T02:00:00Z'));
        writeFileSync(join(getBackupsDir(), unread), 'archive bytes');
        writeFileSync(serverSidecarPath(join(getBackupsDir(), unread)), '{ not json');
        writeFileSync(join(getBackupsDir(), 'server-notes.txt'), 'not an archive');
        try {
            const { data } = await ctx.alice.api.admin['server-backup'].archives.get();
            const { archives } = present(data, 'the archive list');
            expect(archives.map((archive) => archive.name)).toEqual([unread, refused]);
            const [unreadArchive, refusedArchive] = archives;
            expect(unreadArchive).toMatchObject({ reason: 'manual', level: 'full-s3', bytes: 13, record: null });
            expect(refusedArchive.bytes).toBeNull();
            expect(refusedArchive.record).toMatchObject({ state: 'failed', error: 'no room' });
            expect(refusedArchive.record?.finishedAt).toBeInstanceOf(Date);
        } finally {
            rmSync(join(getBackupsDir(), 'server-notes.txt'), { force: true });
        }
    });

    test('delete takes an archive and its record together, and a refused attempt its record', async () => {
        const at = new Date('2026-09-04T02:00:00Z');
        const archive = buildServerArchiveName('manual', 'full', at);
        writeServerRecord(archive, { state: 'done', startedAt: at.toISOString() }, 'archive bytes');
        const refused = buildServerArchiveName('scheduled', 'full', at);
        writeServerRecord(refused, { state: 'failed', startedAt: at.toISOString(), error: 'no room' });

        for (const name of [archive, refused]) {
            const { data, error } = await ctx.alice.api.admin['server-backup'].archives({ name }).delete();
            expect(error).toBeNull();
            expect(data).toEqual({ success: true });
        }
        expect(serverRecords()).toEqual([]);
    });

    test('delete refuses a name outside the grammar and one that is not there', async () => {
        const at = new Date('2026-09-05T02:00:00Z');
        for (const name of [freeArtifactName(ctx.alice.user.id, at), 'server-manual-full-..tar', 'x']) {
            const res = await ctx.alice.api.admin['server-backup'].archives({ name }).delete();
            expect(res.status).toBe(400);
        }
        const missing = buildServerArchiveName('manual', 'full', at);
        expect((await ctx.alice.api.admin['server-backup'].archives({ name: missing }).delete()).status).toBe(404);
    });

    test('delete takes a record left running by a job whose final write failed', async () => {
        const at = new Date('2026-09-05T02:00:00Z');
        const stuck = buildServerArchiveName('scheduled', 'full', at);
        writeServerRecord(stuck, { state: 'running', startedAt: at.toISOString() }, 'half an archive');
        const { error } = await ctx.alice.api.admin['server-backup'].archives({ name: stuck }).delete();
        expect(error).toBeNull();
        expect(serverRecords()).toEqual([]);
    });

    test('delete refuses the archive of a job that runs, whatever its record says', async () => {
        const held = holdCaptures();
        try {
            const { data } = await ctx.alice.api.admin['server-backup'].post({ level: 'full' });
            const jobId = present(data, 'the start answer').jobId;
            const name = present(getBackupJob(jobId)?.artifact, 'the archive name');
            writeFileSync(serverSidecarPath(join(getBackupsDir(), name)), '{ not json');
            const res = await ctx.alice.api.admin['server-backup'].archives({ name }).delete();
            expect(res.status).toBe(409);
            expect(serverRecords()).toContain(`${name}.json`);
            held.release();
            await waitForJob(jobId);
        } finally {
            held.restore();
        }
    });

    test('no route hands out a whole-server archive', async () => {
        const name = buildServerArchiveName('manual', 'full', new Date('2026-09-06T02:00:00Z'));
        writeServerRecord(name, { state: 'done', startedAt: '2026-09-06T02:00:00.000Z' }, 'archive bytes');
        // No such route, and a server archive's name is no artifact name.
        for (const [path, status] of [
            [`/admin/server-backup/archives/${name}`, 404],
            [`/admin/backup/artifacts/${name}`, 400],
        ] as const) {
            const res = await authedRequest(ctx.alice.user.sessionToken, path);
            expect([path, res.status]).toEqual([path, status]);
            expect(await res.text()).not.toContain('archive bytes');
        }
    });

    test('says whether any home keeps a drive in a bucket', async () => {
        const home = join(getDataRoot(), USER_HOMES_DIR, 'server-routes-s3-home');
        mkdirSync(home, { recursive: true });
        writeFileSync(
            join(home, 'settings.json'),
            JSON.stringify({ mounts: { photos: { storageType: 's3', enabled: true } } }),
        );
        try {
            expect(
                present((await ctx.alice.api.admin['server-backup'].archives.get()).data, 'the archive list')
                    .hasS3Mounts,
            ).toBe(true);
        } finally {
            rmSync(home, { recursive: true, force: true });
        }
        expect(existsSync(home)).toBe(false);
        expect(
            present((await ctx.alice.api.admin['server-backup'].archives.get()).data, 'the archive list').hasS3Mounts,
        ).toBe(false);
    });
});
