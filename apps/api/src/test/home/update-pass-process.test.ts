import { Database } from 'bun:sqlite';
import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { MountInfo } from '@workspace/lib/types/mount';
import type { Notification } from '@workspace/lib/types/notification';
import { FAILED_RESTORE_SUFFIX, PRE_RESTORE_SUFFIX } from '@workspace/lib/validation';
import { buildRestoreStagingDir, buildServerArchiveName, serverSidecarPath } from '../../lib/backup/paths';
import { MOUNT_DB_CONFIG } from '../../lib/mount/db-config';
import {
    ADMIN_EMAIL,
    apiFetch,
    completeSetup,
    json,
    killSpawnedApis,
    PROCESS_TEST_TIMEOUT_MS,
    signIn,
    spawnApi,
    startApi,
    stopApi,
    waitForExit,
} from '../api-process-helpers';
import { runOn, schemaVersionAt } from '../db-test-helpers';
import { eventually, TEST_DATA_DIR } from '../setup';
import {
    ageMountToV9,
    mountDbPath,
    registryPath,
    registryRows,
    share,
    sharesIn,
    writeAccounts,
    writeOldMount,
} from '../update-pass-test-helpers';

// What only the server's own start can show of the update pass: where it sits in the boot, that a start it refuses
// exits 1 without listening, and that a kill halfway loses nothing. Each test spawns `bun src/index.ts` on a data
// root of its own.

const RUN_DIR = join(TEST_DATA_DIR, 'update-pass-process');
const API_SRC = join(import.meta.dir, '../..');
const LISTENING = 'Elysia is running';
const id = (name: string, fill: string) => name.padEnd(32, fill);
const ANNA = { id: id('anna', 'A'), email: 'anna@test.eigen.is' };
const BEN = { id: id('ben', 'B'), email: 'ben@test.eigen.is' };

mkdirSync(RUN_DIR, { recursive: true });

// A data root from before 0.5.0 in a folder of its own, with the accounts and no registry yet.
function oldDataRoot(name: string): { root: string; backups: string } {
    const root = join(RUN_DIR, name, 'data');
    mkdirSync(join(root, 'server'), { recursive: true });
    writeAccounts(root, [ANNA, BEN]);
    return { root, backups: join(RUN_DIR, name, 'backups') };
}

const stateOf = (filePath: string) => `${Bun.hash(readFileSync(filePath))} ${statSync(filePath).mtimeMs}`;

afterAll(killSpawnedApis);

describe('the update pass in a real start', () => {
    test(
        'a new install on an empty data root listens, prints its setup link and is marked as converted',
        async () => {
            const root = join(RUN_DIR, 'new-install', 'data');
            const api = await startApi(root, join(RUN_DIR, 'new-install', 'backups'), 'new-install');

            expect(api.log()).toMatch(/#setup=[\w-]+/);
            expect(schemaVersionAt(registryPath(root))).toBe(2);
            await stopApi(api, 'SIGTERM');
        },
        PROCESS_TEST_TIMEOUT_MS,
    );

    test(
        'when one database cannot be converted, the start exits 1 without listening, and the next start converts only it',
        async () => {
            const { root, backups } = oldDataRoot('one-fails');
            const good = mountDbPath(root, 'home', ANNA.id);
            const damaged = mountDbPath(root, 'home', ANNA.id, 'switched-off');
            writeOldMount(good, { 'to-member': [share(BEN.email)] });
            mkdirSync(dirname(damaged), { recursive: true });
            writeFileSync(damaged, 'these bytes are no database');

            const refused = spawnApi(root, backups, 'one-fails');
            await waitForExit(refused, 'of a start the update pass refused');

            expect(refused.proc.exitCode).toBe(1);
            expect(refused.log()).not.toContain(LISTENING);
            expect(refused.log()).toContain(`[update] ${damaged} could not be converted to Eigen 0.5.0`);
            expect(sharesIn(good)).toEqual({ 'to-member': [BEN.id] });
            expect(schemaVersionAt(registryPath(root))).toBe(1);

            rmSync(damaged);
            writeOldMount(damaged, { 'to-member': [share(ANNA.email)] });
            const before = stateOf(good);
            const api = await startApi(root, backups, 'one-fails-repaired');

            expect(sharesIn(damaged)).toEqual({ 'to-member': [ANNA.id] });
            expect(stateOf(good)).toBe(before);
            expect(schemaVersionAt(registryPath(root))).toBe(2);
            await stopApi(api, 'SIGTERM');
        },
        2 * PROCESS_TEST_TIMEOUT_MS,
    );

    // The test holds the write lock of the second home's database, so the pass waits there for SQLite's busy timeout
    // of five seconds, and the kill lands while it does.
    test(
        'a kill after the first home leaves eigen.db at 1, and the next start converts the rest with the accounts',
        async () => {
            const { root, backups } = oldDataRoot('killed');
            const first = mountDbPath(root, 'home', id('0first', 'C'));
            const second = mountDbPath(root, 'home', id('zlast', 'D'));
            writeOldMount(first, { 'to-member': [share(BEN.email)] });
            writeOldMount(second, { 'to-member': [share(ANNA.email)] });
            const lock = new Database(second);
            lock.run('BEGIN IMMEDIATE');

            const killed = spawnApi(root, backups, 'killed');
            try {
                await eventually(
                    async () => {
                        if (killed.proc.exitCode !== null) {
                            throw new Error(`the API exited before the first home converted:\n${killed.log()}`);
                        }
                        return schemaVersionAt(first) === MOUNT_DB_CONFIG.currentVersion ? true : undefined;
                    },
                    'the first home to be converted',
                    20_000,
                    killed.log,
                );
                await stopApi(killed, 'SIGKILL');
            } finally {
                lock.run('ROLLBACK');
                lock.close();
            }

            // Only the signal ended it: the pass had neither given up on the second home nor exited.
            if (killed.proc.signalCode !== 'SIGKILL') {
                throw new Error(`the pass ended (${killed.proc.exitCode}) before the kill:\n${killed.log()}`);
            }
            expect(killed.log()).not.toContain('could not be converted');
            expect(killed.log()).not.toContain(LISTENING);
            expect(sharesIn(first)).toEqual({ 'to-member': [BEN.id] });
            expect(sharesIn(second)).toEqual({ 'to-member': [ANNA.email] });
            expect(schemaVersionAt(registryPath(root))).toBe(1);

            const before = stateOf(first);
            const api = await startApi(root, backups, 'killed-restarted');

            expect(sharesIn(second)).toEqual({ 'to-member': [ANNA.id] });
            expect(stateOf(first)).toBe(before);
            expect(schemaVersionAt(registryPath(root))).toBe(2);
            await stopApi(api, 'SIGTERM');
        },
        2 * PROCESS_TEST_TIMEOUT_MS,
    );

    test(
        'a restore cut off across the update is put right first, so the registry holds the rows of the home that stays',
        async () => {
            const { root, backups } = oldDataRoot('recovery-first');
            const owner = id('restored', 'E');
            const aside = `${owner}${PRE_RESTORE_SUFFIX}20260101-000000`;
            writeOldMount(mountDbPath(root, 'home', owner), { 'half-installed': [share('piet@other.test')] });
            writeOldMount(mountDbPath(root, 'home', aside), { 'as-it-was': [share('jan@other.test')] });
            const staging = buildRestoreStagingDir(join(root, 'home', owner), 'job-cut-off');
            mkdirSync(staging, { recursive: true });
            writeFileSync(
                join(staging, 'restoring.json'),
                JSON.stringify({
                    ownerId: owner,
                    preRestoreName: aside,
                    parkName: `${owner}${FAILED_RESTORE_SUFFIX}20260101-000000`,
                }),
            );

            const api = await startApi(root, backups, 'recovery-first');

            expect(readdirSync(join(root, 'home')).sort()).toEqual(
                [owner, `${owner}${FAILED_RESTORE_SUFFIX}20260101-000000`].sort(),
            );
            expect(sharesIn(mountDbPath(root, 'home', owner))).toEqual({ 'as-it-was': ['jan@other.test'] });
            expect(registryRows(root)).toEqual([`${owner} → jan@other.test`]);
            await stopApi(api, 'SIGTERM');
        },
        PROCESS_TEST_TIMEOUT_MS,
    );

    // The alert of a server backup left running opens the owner's home, so it is sent after the pass: an open before
    // it would meet the drive from before 0.5.0 with no accounts, and the home would serve without that drive.
    test(
        'the alert of a server backup a restart cut off reaches the owner after the pass converted their home',
        async () => {
            const root = join(RUN_DIR, 'alert', 'data');
            const backups = join(RUN_DIR, 'alert', 'backups');
            const setup = await startApi(root, backups, 'alert-setup');
            await completeSetup(setup);
            const admin = await signIn(setup);
            const mounts = await json<MountInfo[]>(await apiFetch(setup, `/drive/${admin.id}/mounts`, admin.token));
            await stopApi(setup, 'SIGTERM');

            // The owner's drive as 0.4.x left it: no list of sheets, the old stamp, and a share by address.
            const metadata = mountDbPath(root, 'home', admin.id, mounts[0].id);
            ageMountToV9(metadata, [share(ADMIN_EMAIL)]);
            runOn(registryPath(root), 'UPDATE __schema_version SET version = 1');
            mkdirSync(backups, { recursive: true });
            const archive = join(backups, buildServerArchiveName('scheduled', 'full', new Date(Date.UTC(2026, 0, 1))));
            writeFileSync(serverSidecarPath(archive), JSON.stringify({ state: 'running', startedAt: new Date() }));

            const api = await startApi(root, backups, 'alert');
            const owner = await signIn(api);

            const titles = await eventually(
                async () => {
                    const listed = await json<Notification[]>(
                        await apiFetch(api, `/notifications/${owner.id}`, owner.token),
                    );
                    return listed.some((notification) => notification.title === 'Server backup failed')
                        ? listed.map((notification) => notification.title)
                        : undefined;
                },
                "the alert in the owner's home",
                10_000,
            );
            expect(titles).toContain('Server backup failed');
            const served = await json<MountInfo[]>(await apiFetch(api, `/drive/${owner.id}/mounts`, owner.token));
            expect(served.map((mount) => mount.id)).toEqual(mounts.map((mount) => mount.id));
            expect(sharesIn(metadata)).toEqual({ 'shared-file': [owner.id] });
            expect(api.log()).not.toContain('Failed to init mount');
            await stopApi(api, 'SIGTERM');
        },
        3 * PROCESS_TEST_TIMEOUT_MS,
    );
});

// ./eigen restore loads these configs beside a live server, whose files it must not touch.
describe('the configs the restore command loads', () => {
    test('loading the mount and registry configs on an empty data root creates no file in data/server', async () => {
        const root = join(RUN_DIR, 'light', 'data');
        mkdirSync(root, { recursive: true });
        const script = [
            `await import(${JSON.stringify(join(API_SRC, 'lib/mount/db-config.ts'))});`,
            `await import(${JSON.stringify(join(API_SRC, 'lib/share/db-config.ts'))});`,
        ].join('\n');

        const child = Bun.spawn([process.execPath, '-e', script], {
            cwd: join(API_SRC, '..'),
            env: { ...process.env, EIGEN_DATA_ROOT: root },
            stdout: 'inherit',
            stderr: 'inherit',
        });

        expect(await child.exited).toBe(0);
        const server = join(root, 'server');
        expect(existsSync(server) ? readdirSync(server) : []).toEqual([]);
    });
});
