import { constants, Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { teamOwnerId } from '@workspace/lib/types';
import { eq } from 'drizzle-orm';
import { user as userScheme } from '../../../auth-schema';
import { getAuthDrizzleDb, stageAuthDbCopy } from '../../lib/auth/auth';
import { enumerateHomes, readHomeMounts } from '../../lib/backup/enumerate-homes';
import { buildRestoreStagingDir, buildSafetyCopyName, buildServerFolderName } from '../../lib/backup/paths';
import { snapshotServer } from '../../lib/backup/snapshot-server';
import {
    getDataRoot,
    getServerDataPath,
    getTeamHomePath,
    getUserHomePath,
    PATHS,
    SERVER_DATABASES,
} from '../../lib/config/paths';
import { getPublicConfig } from '../../lib/config/server-config';
import { evictHome, getHome } from '../../lib/home/get-home';
import { createTeam, createTestUser, getTestContext } from '../setup';
import { TEST_DATA_DIR } from '../test-env';
import { testUnlessRoot, whileUnreadable } from '../unreadable-test-helpers';
import { newDataRoot, onDataRoot } from '../update-pass-test-helpers';

describe('Backup enumerateHomes', () => {
    const stamp = Date.now();
    const at = new Date('2026-09-30T02:03:04Z');
    let ownerId: string;
    let teamId: string;
    let guestId: string;
    let unbootedId: string;
    const orphan = `orphan${stamp}`;
    let foldersBesideHomes: string[];
    let target: string;
    let result: ReturnType<typeof enumerateHomes>;

    beforeAll(async () => {
        const ctx = await getTestContext();
        ownerId = (await createTestUser(`enumerate-${stamp}@test.eigen.is`, 'testpassword123', 'Enumerate Owner')).id;
        await getHome(ownerId);
        teamId = await createTeam(ctx, getPublicConfig().orgId, `Enumerate Team ${stamp}`);
        await getHome(teamOwnerId(teamId));

        guestId = (await createTestUser(`enumerate-guest-${stamp}@test.eigen.is`, 'testpassword123', 'Guest')).id;
        // Booted as a user first, so a folder under home/ is there for the guest filter to skip.
        await getHome(guestId);
        await evictHome(guestId);
        getAuthDrizzleDb().update(userScheme).set({ role: 'guest' }).where(eq(userScheme.id, guestId)).run();

        // A row whose folder is gone: listing it would make the server job boot it into an empty home.
        unbootedId = (await createTestUser(`enumerate-gone-${stamp}@test.eigen.is`, 'testpassword123', 'Gone')).id;
        await evictHome(unbootedId);
        rmSync(getUserHomePath(unbootedId), { recursive: true, force: true });

        mkdirSync(join(getDataRoot(), 'home', orphan), { recursive: true });
        foldersBesideHomes = [
            buildSafetyCopyName(getUserHomePath(ownerId), 'pre-restore', '20260930-020304'),
            buildSafetyCopyName(getTeamHomePath(teamId), 'failed-restore', '20260930-020304'),
            buildRestoreStagingDir(getUserHomePath(ownerId), `enumerate-${stamp}`),
        ];
        for (const dir of foldersBesideHomes) mkdirSync(dir, { recursive: true });

        target = mkdtempSync(join(TEST_DATA_DIR, 'enumerate-'));
        await snapshotServer(target, at);
        result = enumerateHomes(join(target, buildServerFolderName(at), 'server', SERVER_DATABASES.users));
    });

    afterAll(() => {
        rmSync(join(getDataRoot(), 'home', orphan), { recursive: true, force: true });
        for (const dir of foldersBesideHomes) rmSync(dir, { recursive: true, force: true });
    });

    test('lists a user and a team from the captured users3.db', () => {
        expect(result.homes).toContainEqual({ ownerId, kind: 'user', name: 'Enumerate Owner' });
        expect(result.homes).toContainEqual({
            ownerId: teamOwnerId(teamId),
            kind: 'team',
            name: `Enumerate Team ${stamp}`,
        });
    });

    test('leaves a guest out, and does not call its folder an orphan', () => {
        expect(existsSync(getUserHomePath(guestId))).toBe(true);
        expect(result.homes.some((home) => home.ownerId === guestId)).toBe(false);
        expect(result.orphans.some((orphanPath) => orphanPath.endsWith(guestId))).toBe(false);
    });

    test('skips a row whose folder is missing', () => {
        expect(existsSync(getUserHomePath(unbootedId))).toBe(false);
        expect(result.homes.some((home) => home.ownerId === unbootedId)).toBe(false);
    });

    // Its capture then fails and is reported, where a skipped home would be missing from the archive with no word.
    testUnlessRoot('lists a home whose folder it cannot read', async () => {
        const { id } = await createTestUser(`enumerate-locked-${stamp}@test.eigen.is`, 'testpassword123', 'Locked');
        await evictHome(id);
        mkdirSync(getUserHomePath(id), { recursive: true });

        await whileUnreadable(getUserHomePath(id), 'folder', async () => {
            const { homes } = enumerateHomes(getServerDataPath(SERVER_DATABASES.users));
            expect(homes).toContainEqual({ ownerId: id, kind: 'user', name: 'Locked' });
        });
    });

    testUnlessRoot('tells mount settings it cannot read from a home without any', async () => {
        const folder = mkdtempSync(join(TEST_DATA_DIR, 'enumerate-mounts-'));
        expect(readHomeMounts(folder)).toEqual({});
        writeFileSync(join(folder, PATHS.SETTINGS), '{}');

        await whileUnreadable(join(folder, PATHS.SETTINGS), 'folder', async () => {
            expect(readHomeMounts(folder)).toBeNull();
        });
    });

    testUnlessRoot('a homes folder it cannot read is an error, not a server without orphans', async () => {
        const root = newDataRoot('enumerate-unreadable');
        mkdirSync(join(root, 'home'));
        const users = getServerDataPath(SERVER_DATABASES.users);
        await whileUnreadable(join(root, 'home'), 'folder', async () => {
            await onDataRoot(root, () => expect(() => enumerateHomes(users)).toThrow('EACCES'));
        });
    });

    test('lists a folder with no row as an orphan and leaves safety copies and restores out', () => {
        expect(result.orphans).toContain(`home/${orphan}`);
        expect(result.orphans.some((orphanPath) => basename(orphanPath).startsWith('.'))).toBe(false);
        expect(result.orphans.some((orphanPath) => orphanPath.includes('-restore-'))).toBe(false);
        expect(result.homes.some((home) => home.ownerId.includes('-restore-'))).toBe(false);
    });

    test('reads a WAL users3.db that no connection holds', () => {
        const usersDbPath = join(target, `wal-${SERVER_DATABASES.users}`);
        stageAuthDbCopy(usersDbPath);
        const db = new Database(usersDbPath);
        db.fileControl(constants.SQLITE_FCNTL_PERSIST_WAL, 0);
        db.run('PRAGMA journal_mode = WAL;');
        db.close();
        expect(existsSync(`${usersDbPath}-shm`)).toBe(false);

        expect(enumerateHomes(usersDbPath).homes).toContainEqual({ ownerId, kind: 'user', name: 'Enumerate Owner' });
    });
});
