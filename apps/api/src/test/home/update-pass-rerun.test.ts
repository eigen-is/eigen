import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { teamOwnerId } from '@workspace/lib/types';
import { getServerConfig } from '../../lib/config/server-config';
import { evictHome, getHome } from '../../lib/home/get-home';
import { runUpdatePass } from '../../lib/home/update-pass';
import { NotConvertedError } from '../../lib/user/update-accounts';
import { readRows, schemaVersionAt } from '../db-test-helpers';
import type { TestContext } from '../setup';
import { createTeam, createTestUser, drivePut, getTestContext, TEST_DATA_DIR } from '../setup';
import {
    addOldHistoryRow,
    ageMountToV9,
    ageMountToV11,
    mountDbPath,
    notificationsDbPath,
    registryPath,
    registryRows,
    share,
    sharesIn,
    writeOldNotifications,
} from '../update-pass-test-helpers';

// The update pass and the homes of a running install: a pass that runs again on converted data, and a drive from
// before 0.5.0 that arrives after the pass.

const stateOf = (filePath: string) => `${Bun.hash(readFileSync(filePath))} ${statSync(filePath).mtimeMs}`;

// The metadata.db of every drive of every user's home under the worker's data root.
function metadataFiles(): string[] {
    return readdirSync(join(TEST_DATA_DIR, 'home')).flatMap((folder) =>
        readdirSync(join(TEST_DATA_DIR, 'home', folder, 'mounts'), { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => mountDbPath(TEST_DATA_DIR, 'home', folder, entry.name)),
    );
}

describe('the update pass on an install that is converted already', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    test('with eigen.db removed, it deletes no sheet, changes no drive and builds the registry again', async () => {
        const alice = ctx.alice.user;
        const home = await getHome(alice.id);
        const [mount] = home.drive.getMounts();
        const root = await home.drive.getRootFolder(mount.id);
        const sheet = await home.drive.create(mount.id, root?.id ?? '', 'Budget', 'sheets', home.user);
        await drivePut(alice.sessionToken, alice.id, mount.id, `path/${sheet.id}/acl`, {
            add: [share('jan@other.test')],
            visibility: 'private',
        });
        const orgId = getServerConfig()?.orgId ?? '';
        const team = teamOwnerId(await createTeam(ctx, orgId, `Rerun ${crypto.randomUUID()}`));
        const calendar = await home.calendar.createCalendar({ name: 'Team plans', color: '#aabbcc' });
        await home.calendar.updateCalendar(calendar.id, { shares: [{ targetId: team, permission: 'read' }] });
        const rows = [`${alice.id} → jan@other.test`, `${alice.id} → ${team}`];
        expect(registryRows(TEST_DATA_DIR)).toEqual(expect.arrayContaining(rows));

        // The pass runs on closed homes, as it does at startup.
        for (const owner of [alice.id, ctx.bob.user.id, ctx.charlie.user.id, team]) await evictHome(owner);
        const metadata = mountDbPath(TEST_DATA_DIR, 'home', alice.id, mount.id);
        const before = metadataFiles().map(stateOf);
        for (const suffix of ['', '-wal', '-shm']) rmSync(`${registryPath(TEST_DATA_DIR)}${suffix}`, { force: true });
        const logged = spyOn(console, 'log').mockImplementation(() => {});

        try {
            await runUpdatePass();
        } finally {
            logged.mockRestore();
        }

        expect(schemaVersionAt(registryPath(TEST_DATA_DIR))).toBe(2);
        expect(registryRows(TEST_DATA_DIR)).toEqual(expect.arrayContaining(rows));
        expect(metadataFiles().map(stateOf)).toEqual(before);
        expect(readRows(metadata, 'SELECT pathId FROM old_sheets')).toEqual([]);
        const reopened = await getHome(alice.id);
        expect((await reopened.drive.getPath(mount.id, sheet.id))?.name).toBe(sheet.name);
    });
});

describe('a drive from before 0.5.0 that the update pass never saw', () => {
    beforeAll(async () => {
        await getTestContext();
    });

    async function homeWithOldDrive(name: string, shares?: Parameters<typeof ageMountToV9>[1]) {
        const user = await createTestUser(`${name}@test.eigen.is`, 'testpassword123', name);
        const [mount] = (await getHome(user.id)).drive.getMounts();
        await evictHome(user.id);
        const metadata = mountDbPath(TEST_DATA_DIR, 'home', user.id, mount.id);
        ageMountToV9(metadata, shares);
        return { user, metadata };
    }

    test('with an address in a share entry, the home opens without that drive at every open and the entry stays', async () => {
        const { user, metadata } = await homeWithOldDrive('copied-in', [share('alice@test.eigen.is')]);
        const errors = spyOn(console, 'error').mockImplementation(() => {});

        try {
            for (const _open of [1, 2]) {
                const home = await getHome(user.id);
                expect(home.drive.getMounts()).toEqual([]);
                expect(sharesIn(metadata)).toEqual({ 'shared-file': ['alice@test.eigen.is'] });
                await evictHome(user.id);
            }
            const lines = errors.mock.calls.map((call) => call.join(' '));
            expect(lines.filter((line) => line.includes('was not converted at the update')).length).toBe(2);
        } finally {
            errors.mockRestore();
        }
    });

    test('with no address in it, it opens and migrates', async () => {
        const { user, metadata } = await homeWithOldDrive('copied-in-plain');

        const home = await getHome(user.id);

        expect(home.drive.getMounts().length).toBe(1);
        expect(schemaVersionAt(metadata)).toBe(14);
    });

    test('at v11 with a history row, the home opens without that drive and the row stays', async () => {
        const user = await createTestUser('copied-in-history@test.eigen.is', 'testpassword123', 'History');
        const [mount] = (await getHome(user.id)).drive.getMounts();
        await evictHome(user.id);
        const metadata = mountDbPath(TEST_DATA_DIR, 'home', user.id, mount.id);
        ageMountToV11(metadata);
        const [root] = readRows<{ id: string }>(metadata, 'SELECT id FROM paths WHERE parentId IS NULL');
        addOldHistoryRow(metadata, { id: 'old', pathId: root.id, actorUserId: user.id, actorEmail: user.email });
        const errors = spyOn(console, 'error').mockImplementation(() => {});

        try {
            const home = await getHome(user.id);
            expect(home.drive.getMounts()).toEqual([]);
            expect(schemaVersionAt(metadata)).toBe(11);
            expect(readRows(metadata, 'SELECT actorEmail FROM file_events')).toEqual([{ actorEmail: user.email }]);
        } finally {
            errors.mockRestore();
            await evictHome(user.id);
        }
    });
});

describe('notifications from before 0.5.0 that the update pass never saw', () => {
    beforeAll(async () => {
        await getTestContext();
    });

    test("with an actor's address in them, the home is refused at every open and the row stays", async () => {
        const user = await createTestUser('copied-in-notices@test.eigen.is', 'testpassword123', 'Notices');
        await getHome(user.id);
        await evictHome(user.id);
        const notifications = notificationsDbPath(TEST_DATA_DIR, 'home', user.id);
        for (const suffix of ['', '-wal', '-shm']) rmSync(`${notifications}${suffix}`, { force: true });
        writeOldNotifications(notifications, [{ id: 'old', type: 'share', actorEmail: 'alice@test.eigen.is' }]);

        for (const _open of [1, 2]) {
            const refusal = await getHome(user.id).catch((error: unknown) => error);
            expect(refusal).toBeInstanceOf(NotConvertedError);
            expect(schemaVersionAt(notifications)).toBe(2);
        }
        expect(readRows(notifications, 'SELECT actorEmail FROM notifications')).toEqual([
            { actorEmail: 'alice@test.eigen.is' },
        ]);
    });
});
