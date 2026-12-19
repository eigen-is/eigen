import { afterAll, describe, expect, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { MountConfig } from '@workspace/lib/types/mount';
import { PATHS } from '../../lib/config/paths';
import type { DatabaseConfig, SchemaType } from '../../lib/core';
import { ManagedDatabase } from '../../lib/core';
import { Mount } from '../../lib/mount/mount';
import { LocalStorage } from '../../lib/storage/local-storage';
import { VERSIONS_FOLDER_NAME } from '../../lib/versioning/versions-folder';
import { readRows, schemaVersionAt } from '../db-test-helpers';
import {
    createS3MountConfig,
    holdUploadRetries,
    openMountMetadata,
    SETTLE_BOUND_MS,
    STALL_BOUND_MS,
    settlesWithin,
} from '../fault-storage-helpers';
import { createTestMountConfig, seedFile } from '../mount-test-helpers';
import { TEST_DATA_DIR } from '../test-env';
import { ageMountToV9 } from '../update-pass-test-helpers';

const DIR = join(TEST_DATA_DIR, 'mount-old-sheets');
const OWNER_ID = 'old-sheets-owner';
mkdirSync(DIR, { recursive: true });

afterAll(() => rmSync(DIR, { recursive: true, force: true }));

type OpenMount = { mount: Mount; close: () => Promise<void> };

// A mount whose metadata.db the test can close, so the file can be put back to how 0.4.x left it.
async function openMount(baseDir: string, config: MountConfig, storage?: Mount['storage']): Promise<OpenMount> {
    const opened: ManagedDatabase<SchemaType>[] = [];
    const getLocalDatabase = async <S extends SchemaType>(dbConfig: DatabaseConfig<S>, relativePath: string) => {
        const db = new ManagedDatabase(dbConfig, join(baseDir, relativePath));
        await db.open(0);
        opened.push(db);
        return db;
    };
    const mount = storage
        ? new Mount(OWNER_ID, baseDir, config, await openMountMetadata(getLocalDatabase, config.id), storage)
        : await Mount.open(OWNER_ID, baseDir, config, getLocalDatabase);
    await mount.init();
    return {
        mount,
        close: async () => {
            await mount.closeAllDatabases();
            for (const db of opened) await db.close();
        },
    };
}

const metadataPath = (baseDir: string, config: MountConfig) => join(baseDir, 'mounts', config.id, 'metadata.db');

type Seeded = { gone: string[]; kept: string[]; goneKeys: string[]; keptKeys: string[] };

// A sheet with a stored version, a sheet in the trash, a sheet inside a trashed folder, and a document and a file
// that are no sheet.
async function seedDrive(mount: Mount): Promise<Seeded> {
    const root = (await mount.getRootFolder()).id;
    const bytes = Buffer.from('bytes');
    const sheet = async (parentId: string, name: string): Promise<string[]> => {
        const id = await mount.createFolder(parentId, name, 'sheets');
        const data = await seedFile(mount, id, 'data.db', 'application/x-sqlite3', bytes.length, bytes);
        const versions = await mount.createFolder(id, VERSIONS_FOLDER_NAME);
        const version = await seedFile(mount, versions, '20260101-000000.db', 'application/x-sqlite3', 5, bytes);
        return [id, data, versions, version];
    };
    const live = await sheet(root, 'Budget');
    const trashed = await sheet(root, 'Old budget');
    const folder = await mount.createFolder(root, 'Archive');
    const inFolder = await sheet(folder, 'Forecast');
    const doc = await mount.createFolder(root, 'Notes', 'doc');
    const docData = await seedFile(mount, doc, 'data.db', 'application/x-sqlite3', bytes.length, bytes);
    const file = await seedFile(mount, root, 'readme.txt', 'text/plain', bytes.length, bytes);
    await mount.uploadQueue?.drain({ flushNow: true });

    const fileIds = [live[1], live[3], trashed[1], trashed[3], inFolder[1], inFolder[3]];
    await mount.trashPath(trashed[0]);
    await mount.trashPath(folder);
    const keysOf = (ids: string[]) => Promise.all(ids.map((id) => mount.getStorageKey(id)));
    return {
        gone: [...live, ...trashed, ...inFolder],
        kept: [root, folder, doc, docData, file],
        goneKeys: await keysOf(fileIds),
        keptKeys: await keysOf([docData, file]),
    };
}

async function pathIds(mount: Mount): Promise<string[]> {
    return (await mount.db.query.paths.findMany({ columns: { id: true } })).map((row) => row.id);
}

const cases: { name: string; config: () => MountConfig; bucket: boolean }[] = [
    { name: 'local', config: () => createTestMountConfig('sheets-local', 'local'), bucket: false },
    { name: 'local-key', config: () => createTestMountConfig('sheets-local-key', 'local-key'), bucket: false },
    { name: 's3', config: () => createS3MountConfig('sheets-s3'), bucket: true },
];

describe('the sheets from before 0.5.0', () => {
    for (const { name, config, bucket } of cases) {
        test(`on ${name}, a mount that opens to serve deletes every listed sheet with its stored versions`, async () => {
            holdUploadRetries();
            const baseDir = join(DIR, name);
            const storage = bucket ? new LocalStorage(join(baseDir, 'bucket')) : undefined;
            const first = await openMount(baseDir, config(), storage);
            const seeded = await seedDrive(first.mount);
            for (const key of seeded.goneKeys) expect(await first.mount.storage.exists(key)).toBe(true);
            await first.close();
            ageMountToV9(metadataPath(baseDir, config()));
            const logged = spyOn(console, 'log').mockImplementation(() => {});

            try {
                const second = await openMount(baseDir, config(), storage);
                await second.mount.backgroundDone();

                expect(schemaVersionAt(metadataPath(baseDir, config()))).toBe(15);
                expect((await pathIds(second.mount)).sort()).toEqual([...seeded.kept].sort());
                for (const key of seeded.goneKeys) expect(await second.mount.storage.exists(key)).toBe(false);
                for (const key of seeded.keptKeys) expect(await second.mount.storage.exists(key)).toBe(true);
                expect(readRows(metadataPath(baseDir, config()), 'SELECT pathId FROM old_sheets')).toEqual([]);
                // The drive's total counts only the files that are left, the kept document and the readme.
                expect(second.mount.totalSize).toBe(10);
                // Each deleted sheet is named once, with its home.
                const lines = logged.mock.calls.map((call) => String(call[0]));
                for (const sheet of ['Budget', 'Old budget', 'Forecast']) {
                    expect(lines.filter((line) => line.includes(`"${sheet}"`) && line.includes(OWNER_ID)).length).toBe(
                        1,
                    );
                }

                // A sheet made since is never on the list, so a later open deletes nothing more.
                const root = (await second.mount.getRootFolder()).id;
                const fresh = await second.mount.createFolder(root, 'Budget', 'sheets');
                await second.close();
                const third = await openMount(baseDir, config(), storage);
                await third.mount.backgroundDone();
                expect((await pathIds(third.mount)).sort()).toEqual([...seeded.kept, fresh].sort());
                await third.close();
            } finally {
                logged.mockRestore();
            }
        });
    }

    test('an open with no init, such as a backup of a mount that is switched off, deletes nothing and keeps the list', async () => {
        const baseDir = join(DIR, 'passive');
        const config = createTestMountConfig('sheets-passive', 'local-key');
        const first = await openMount(baseDir, config);
        const seeded = await seedDrive(first.mount);
        await first.close();
        ageMountToV9(metadataPath(baseDir, config));

        const passive = await Mount.open(OWNER_ID, baseDir, config, async (dbConfig, relativePath) => {
            const db = new ManagedDatabase(dbConfig, join(baseDir, relativePath));
            await db.open(0);
            return db;
        });

        expect((await pathIds(passive)).sort()).toEqual([...seeded.kept, ...seeded.gone].sort());
        expect(readRows(metadataPath(baseDir, config), 'SELECT pathId FROM old_sheets').length).toBe(3);
    });

    // On `local` a sheet's folder is its name path, so a new sheet of the same name writes where the removal deletes.
    test('on local, a sheet made under the name of one whose folder is being removed keeps its own folder', async () => {
        const baseDir = join(DIR, 'same-name');
        const config = createTestMountConfig('sheets-same-name', 'local');
        const storageDir = join(baseDir, 'store');
        const storage = new LocalStorage(storageDir);
        const first = await openMount(baseDir, config, storage);
        await first.mount.createFolder((await first.mount.getRootFolder()).id, 'Budget', 'sheets');
        await first.close();
        ageMountToV9(metadataPath(baseDir, config));
        const { promise: removing, resolve: remove } = Promise.withResolvers<void>();
        const deleteDir = storage.deleteDir.bind(storage);
        const deletes = spyOn(storage, 'deleteDir').mockImplementation(async (key) => {
            await removing;
            return deleteDir(key);
        });
        const logged = spyOn(console, 'log').mockImplementation(() => {});

        try {
            const second = await openMount(baseDir, config, storage);
            const root = (await second.mount.getRootFolder()).id;
            const creating = second.mount.createFolder(root, 'Budget', 'sheets');
            // The create waits for the removal, so the bound runs out; with no lock it is done well within it.
            await settlesWithin([creating], STALL_BOUND_MS);
            remove();
            const fresh = await creating;
            await second.mount.backgroundDone();

            expect(deletes.mock.calls.length).toBe(1);
            const folder = join(storageDir, PATHS.DRIVE.DATA_DIR, await second.mount.getStorageKey(fresh));
            expect(existsSync(folder)).toBe(true);
            await second.close();
        } finally {
            remove();
            deletes.mockRestore();
            logged.mockRestore();
        }
    });

    test('on s3 with a bucket that never answers, the open returns with the rows gone and the deletes still running', async () => {
        holdUploadRetries();
        const baseDir = join(DIR, 'dead-bucket');
        const config = createS3MountConfig('sheets-dead-bucket');
        const storage = new LocalStorage(join(baseDir, 'bucket'));
        const first = await openMount(baseDir, config, storage);
        const seeded = await seedDrive(first.mount);
        await first.close();
        ageMountToV9(metadataPath(baseDir, config));
        const { promise: answered, resolve: answer } = Promise.withResolvers<void>();
        const deletes = spyOn(storage, 'deleteMany').mockImplementation(async (keys) => {
            await answered;
            return [...keys];
        });
        const warned = spyOn(console, 'warn').mockImplementation(() => {});
        const logged = spyOn(console, 'log').mockImplementation(() => {});

        try {
            const opening = openMount(baseDir, config, storage);
            expect(await settlesWithin([opening], SETTLE_BOUND_MS)).toBe(true);
            const second = await opening;

            expect((await pathIds(second.mount)).sort()).toEqual([...seeded.kept].sort());
            expect(await settlesWithin([second.mount.backgroundDone()], 50)).toBe(false);

            answer();
            await second.mount.backgroundDone();
            expect(deletes.mock.calls.flatMap(([keys]) => keys).sort()).toEqual([...seeded.goneKeys].sort());
            await second.close();
        } finally {
            answer();
            deletes.mockRestore();
            warned.mockRestore();
            logged.mockRestore();
        }
    });
});
