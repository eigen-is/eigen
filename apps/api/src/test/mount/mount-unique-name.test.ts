import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ApiError } from '../../lib/core';
import { MOUNT_DB_CONFIG } from '../../lib/mount/db-config';
import { FolderLocks } from '../../lib/mount/locks';
import { Mount } from '../../lib/mount/mount';
import { writeTempWithHash } from '../../lib/storage';
import { createGetLocalDatabase } from '../fault-storage-helpers';
import { createTestMountConfig, seedFile } from '../mount-test-helpers';
import { rejectionOf, statusOf } from '../rejection-test-helpers';

// APFS folds ſ to s and ß to ss, which no name check in the table matches; a case-sensitive disk keeps them apart.
const PROBE_DIR = join(import.meta.dir, `../../../../../data-test/test-fold-probe-${crypto.randomUUID()}`);
mkdirSync(PROBE_DIR, { recursive: true });
writeFileSync(join(PROBE_DIR, 'fold-probe-s'), '');
const foldsBeyondLowerCase = existsSync(join(PROBE_DIR, 'fold-probe-ſ'));
rmSync(PROBE_DIR, { recursive: true, force: true });

const UNIQUE_INDEX = 'idx_paths_unique_active_name';
const INDEX_DDL = `CREATE UNIQUE INDEX IF NOT EXISTS ${UNIQUE_INDEX} ON paths(parentId, LOWER(name)) WHERE trashedAt IS NULL;`;

// Fresh in-memory db migrated to v6 — the on-disk shape a LIVE mount presents before this task's v7.
function seedV6Db(): Database {
    const db = new Database(':memory:');
    for (const m of MOUNT_DB_CONFIG.migrations.filter((m) => m.version <= 6)) m.up(db);
    return db;
}

type SeedRow = {
    id: string;
    name: string;
    parentId: string | null;
    type?: string;
    // id-based mounts store file = `${id}.${ext}`, keyed by the immutable row id and independent of
    // name; seeding distinct file values proves the dedup leaves both storage objects intact.
    file?: string;
    createdAt: number;
    trashedAt?: number | null;
    trashedFrom?: string | null;
};

function insertRow(db: Database, r: SeedRow): void {
    db.prepare(
        `INSERT INTO paths (id, file, name, type, parentId, ownerId, mimeType, createdAt, updatedAt, trashedAt, trashedFrom)
         VALUES (?, ?, ?, ?, ?, 'owner', 'application/octet-stream', ?, ?, ?, ?)`,
    ).run(
        r.id,
        r.file ?? r.name,
        r.name,
        r.type ?? 'file',
        r.parentId,
        r.createdAt,
        r.createdAt,
        r.trashedAt ?? null,
        r.trashedFrom ?? null,
    );
}

function v7(): { up: (db: Database) => void } {
    const m = MOUNT_DB_CONFIG.migrations.find((mm) => mm.version === 7);
    if (!m) throw new Error('v7 migration not found');
    return m;
}

function nameOf(db: Database, id: string): string | undefined {
    return db.query<{ name: string }, [string]>(`SELECT name FROM paths WHERE id = ?`).get(id)?.name;
}

function fileOf(db: Database, id: string): string | undefined {
    return db.query<{ file: string }, [string]>(`SELECT file FROM paths WHERE id = ?`).get(id)?.file;
}

function hasUniqueIndex(db: Database): boolean {
    return !!db.query(`SELECT name FROM sqlite_master WHERE type='index' AND name = ?`).get(UNIQUE_INDEX);
}

describe('v7 unique-active-name migration', () => {
    // Load-bearing RED proof: on a live db that already contains a (parentId, LOWER(name)) collision,
    // the bare CREATE UNIQUE INDEX FAILS — which is exactly why the migration needs a dedup pre-step.
    test('bare CREATE UNIQUE INDEX throws on pre-existing dupes (why the dedup exists)', () => {
        const db = seedV6Db();
        insertRow(db, { id: 'a', name: 'Foo.txt', parentId: 'p', file: 'a.txt', createdAt: 1000 });
        insertRow(db, { id: 'b', name: 'foo.txt', parentId: 'p', file: 'b.txt', createdAt: 2000 });
        expect(() => db.exec(INDEX_DDL)).toThrow(/UNIQUE constraint failed/);
        db.close();
    });

    test('heals pre-existing dupes: oldest keeps name, others renamed, files untouched, index created', () => {
        const db = seedV6Db();
        // Two file dupes + a folder pair in the same parent; the OLDER createdAt is the canonical.
        insertRow(db, { id: 'a', name: 'Foo.txt', parentId: 'p', file: 'a.txt', createdAt: 1000 });
        insertRow(db, { id: 'b', name: 'foo.txt', parentId: 'p', file: 'b.txt', createdAt: 2000 });
        insertRow(db, { id: 'c', name: 'Docs', parentId: 'p', type: 'folder', file: 'Docs', createdAt: 1000 });
        insertRow(db, { id: 'd', name: 'docs', parentId: 'p', type: 'folder', file: 'docs', createdAt: 2000 });
        // An INDEPENDENTLY-trashed dupe (trashedFrom SET) must NOT be renamed — it restores one at a
        // time through restorePath's conflict rename, and may legitimately duplicate a live name.
        insertRow(db, {
            id: 'e',
            name: 'foo.txt',
            parentId: 'p',
            file: 'e.txt',
            createdAt: 3000,
            trashedAt: 500,
            trashedFrom: 'p',
        });
        // A FOLDER-DESCENDANT-trashed dupe (trashedAt set, trashedFrom NULL) IS renamed —
        // restoreDescendants bulk-restores that cohort with no conflict handling.
        insertRow(db, { id: 'g', name: 'foo.txt', parentId: 'p', file: 'g.txt', createdAt: 4000, trashedAt: 500 });
        // Same names in a DIFFERENT parent must not be touched (scoped per parent).
        insertRow(db, { id: 'f', name: 'foo.txt', parentId: 'q', file: 'f.txt', createdAt: 1000 });

        expect(() => v7().up(db)).not.toThrow();

        expect(hasUniqueIndex(db)).toBe(true);
        // Oldest kept verbatim; the newer collider renamed, extension preserved.
        expect(nameOf(db, 'a')).toBe('Foo.txt');
        expect(nameOf(db, 'b')).toBe('foo (2).txt');
        expect(nameOf(db, 'c')).toBe('Docs');
        expect(nameOf(db, 'd')).toBe('docs (2)');
        // Independently-trashed + other-parent rows untouched; the descendant-trashed dupe renamed
        // into the same per-parent suffix sequence as the live colliders.
        expect(nameOf(db, 'e')).toBe('foo.txt');
        expect(nameOf(db, 'f')).toBe('foo.txt');
        expect(nameOf(db, 'g')).toBe('foo (3).txt');
        // file column NEVER rewritten → id-based getStorageKey (returns row.file) still points at the
        // original distinct object for every row: lossless.
        expect(fileOf(db, 'a')).toBe('a.txt');
        expect(fileOf(db, 'b')).toBe('b.txt');
        expect(fileOf(db, 'd')).toBe('docs');
        expect(fileOf(db, 'g')).toBe('g.txt');

        // The index now enforces uniqueness: another live 'FOO.TXT' in parent p is rejected.
        expect(() =>
            insertRow(db, { id: 'z', name: 'FOO.TXT', parentId: 'p', file: 'z.txt', createdAt: 9000 }),
        ).toThrow(/UNIQUE constraint failed/);
        db.close();
    });

    test('is idempotent: re-running up() is a clean no-op', () => {
        const db = seedV6Db();
        insertRow(db, { id: 'a', name: 'Foo.txt', parentId: 'p', file: 'a.txt', createdAt: 1000 });
        insertRow(db, { id: 'b', name: 'foo.txt', parentId: 'p', file: 'b.txt', createdAt: 2000 });
        v7().up(db);
        const after = nameOf(db, 'b');
        // Second run: no collisions remain, index already present → nothing changes, no throw.
        expect(() => v7().up(db)).not.toThrow();
        expect(nameOf(db, 'b')).toBe(after);
        expect(nameOf(db, 'a')).toBe('Foo.txt');
        db.close();
    });

    test('several collisions in one parent get sequential suffixes', () => {
        const db = seedV6Db();
        insertRow(db, { id: 'a', name: 'note', parentId: 'p', file: 'a', createdAt: 1000 });
        insertRow(db, { id: 'b', name: 'Note', parentId: 'p', file: 'b', createdAt: 2000 });
        insertRow(db, { id: 'c', name: 'NOTE', parentId: 'p', file: 'c', createdAt: 3000 });
        v7().up(db);
        expect(nameOf(db, 'a')).toBe('note');
        expect(nameOf(db, 'b')).toBe('Note (2)');
        expect(nameOf(db, 'c')).toBe('NOTE (3)');
        db.close();
    });
});

describe('concurrent same-name create → exactly one 409', () => {
    const TEST_DIR = join(import.meta.dir, `../../../../../data-test/test-unique-name-${crypto.randomUUID()}`);

    beforeAll(() => mkdirSync(TEST_DIR, { recursive: true }));
    afterAll(() => rmSync(TEST_DIR, { recursive: true, force: true }));

    async function raceOnBackend(storageType: 'local' | 'local-key'): Promise<void> {
        const config = createTestMountConfig(`race-${storageType}`, storageType);
        const mount = await Mount.open('owner', TEST_DIR, config, createGetLocalDatabase(TEST_DIR));
        await mount.init();
        const rootId = (await mount.getRootFolder()).id;

        // Both requests pass assertUniqueName's SELECT (neither has inserted yet), then both INSERT;
        // the DB serializes the inserts and the loser trips the v7 index → 409, not a clobber.
        const results = await Promise.allSettled([
            seedFile(mount, rootId, 'race.txt', 'text/plain', 5, Buffer.from('hello')),
            seedFile(mount, rootId, 'race.txt', 'text/plain', 5, Buffer.from('world')),
        ]);
        const fulfilled = results.filter((r) => r.status === 'fulfilled');
        const rejected = results.filter((r) => r.status === 'rejected');

        expect(fulfilled.length).toBe(1);
        expect(rejected.length).toBe(1);
        expect(rejected[0]?.reason).toBeInstanceOf(ApiError);
        expect(rejected[0]?.reason?.status).toBe(409);

        const children = await mount.listFolder(rootId);
        expect(children.filter((c) => c.name === 'race.txt').length).toBe(1);
        // Off `local` each create has its own key, so the loser's object goes with its row.
        if (storageType === 'local-key') expect(readdirSync(mount.dataDir).length).toBe(1);

        await mount.closeAllDatabases();
    }

    test.each(['local', 'local-key'] as const)(
        'two creates of one name on %s: one lands, the other answers 409',
        (storageType) => raceOnBackend(storageType),
    );

    // On `local` both creates share one name path, so a second write that got past its name check would replace the
    // winner's bytes. The first write is held until the second create has met the create lock (or, without one, its own
    // write), and a later write waits for the first create to end. APFS treats ß as ss and ſ as s, and a case-sensitive
    // disk keeps those apart, so only there do they make two files.
    test.each([
        ['same.txt', 'same.txt'],
        ...(foldsBeyondLowerCase
            ? [
                  ['strasse.txt', 'straße.txt'],
                  ['s.txt', 'ſ.txt'],
                  ['office.txt', 'oﬃce.txt'],
              ]
            : []),
    ])("creates of %s and %s keep the winner's bytes, path-based (local)", async (first, second) => {
        const config = createTestMountConfig(`race-bytes-local-${crypto.randomUUID()}`, 'local');
        const mount = await Mount.open('owner', TEST_DIR, config, createGetLocalDatabase(TEST_DIR));
        await mount.init();
        const rootId = (await mount.getRootFolder()).id;

        const firstWriting = Promise.withResolvers<void>();
        const secondArrived = Promise.withResolvers<void>();
        let firstCreate: Promise<string> | undefined;
        const write = mount.storage.write.bind(mount.storage);
        const writes = spyOn(mount.storage, 'write').mockImplementation(async (key, data) => {
            if (writes.mock.calls.length === 1) {
                firstWriting.resolve();
                await secondArrived.promise;
            } else {
                secondArrived.resolve();
                await Promise.allSettled([firstCreate]);
            }
            return write(key, data);
        });
        const withCreate = FolderLocks.prototype.withCreate;
        const locks = spyOn(FolderLocks.prototype, 'withCreate').mockImplementation(function <T>(
            this: FolderLocks,
            parentId: string,
            name: string,
            fn: () => Promise<T>,
        ): Promise<T> {
            if (name === second) secondArrived.resolve();
            return withCreate.call<FolderLocks, [string, string, () => Promise<T>], Promise<T>>(
                this,
                parentId,
                name,
                fn,
            );
        });
        let results: PromiseSettledResult<string>[];
        try {
            firstCreate = seedFile(mount, rootId, first, 'text/plain', 5, Buffer.from('AAAAA'));
            await firstWriting.promise;
            const secondCreate = seedFile(mount, rootId, second, 'text/plain', 5, Buffer.from('BBBBB'));
            results = await Promise.allSettled([firstCreate, secondCreate]);
        } finally {
            writes.mockRestore();
            locks.mockRestore();
        }

        const [winner, loser] = results;
        expect(winner.status).toBe('fulfilled');
        expect(
            loser.status === 'rejected' && loser.reason instanceof ApiError ? loser.reason.status : loser.status,
        ).toBe(409);
        const bytes = readFileSync(join(mount.dataDir, first));
        expect(bytes.toString()).toBe('AAAAA');
        const row = winner.status === 'fulfilled' ? await mount.getPath(winner.value) : null;
        expect(row?.hash).toBe(new Bun.CryptoHasher('sha256').update(bytes).digest('hex'));

        await mount.closeAllDatabases();
    });

    // The index also constrains UPDATEs: a raced rename/move that would collide must surface as the
    // same 409 the create path raises, not a raw UNIQUE-constraint 500.
    async function renameRaceOnBackend(storageType: 'local' | 'local-key'): Promise<void> {
        const config = createTestMountConfig(`rename-race-${storageType}`, storageType);
        const mount = await Mount.open('owner', TEST_DIR, config, createGetLocalDatabase(TEST_DIR));
        await mount.init();
        const rootId = (await mount.getRootFolder()).id;
        const one = await seedFile(mount, rootId, 'one.txt', 'text/plain', 1, Buffer.from('1'));
        const two = await seedFile(mount, rootId, 'two.txt', 'text/plain', 1, Buffer.from('2'));

        // Both racers pass assertUniqueName's SELECT (no 'same.txt' yet); the loser's UPDATE trips
        // the index → translated to 409.
        const results = await Promise.allSettled([
            mount.updatePath(one, { name: 'same.txt' }),
            mount.updatePath(two, { name: 'same.txt' }),
        ]);
        const fulfilled = results.filter((r) => r.status === 'fulfilled');
        const rejected = results.filter((r) => r.status === 'rejected');

        expect(fulfilled.length).toBe(1);
        expect(rejected.length).toBe(1);
        expect(rejected[0]?.reason).toBeInstanceOf(ApiError);
        expect(rejected[0]?.reason?.status).toBe(409);

        const children = await mount.listFolder(rootId);
        expect(children.filter((c) => c.name === 'same.txt').length).toBe(1);
        // On `local` the loser's disk rename must not replace the winner's bytes.
        expect(await (await mount.readFile(one))?.text()).toBe('1');
        expect(await (await mount.readFile(two))?.text()).toBe('2');

        await mount.closeAllDatabases();
    }

    test.each(['local', 'local-key'] as const)(
        'two renames to one name on %s: one lands, the other answers 409',
        (storageType) => renameRaceOnBackend(storageType),
    );

    // The upload's bytes wait in a temp file, as a real upload's do. It passes its name check and holds the tree lock
    // through its row write; the rename waits on it.
    // `Y.txt` lands on `y.txt` on a case-insensitive disk (APFS, NTFS).
    test.each([
        ['y.txt', 'exact'],
        ['Y.txt', 'folded'],
    ])('a rename to %s raced by an upload of y.txt keeps the upload, path-based (local)', async (target, mountId) => {
        const config = createTestMountConfig(`rename-upload-race-${mountId}`, 'local');
        const mount = await Mount.open('owner', TEST_DIR, config, createGetLocalDatabase(TEST_DIR));
        await mount.init();
        const rootId = (await mount.getRootFolder()).id;
        const renamed = await seedFile(mount, rootId, 'x.txt', 'text/plain', 1, Buffer.from('x'));

        const tempId = crypto.randomUUID();
        const { size, hash } = await writeTempWithHash(mount.getTempPath(tempId), Buffer.from('upload'));

        // The upload takes its locks as it is called, so it is called first.
        const [upload, rename] = await Promise.allSettled([
            mount.createFileFromTemp(rootId, 'y.txt', 'text/plain', size, hash, tempId),
            mount.updatePath(renamed, { name: target }),
        ]);

        expect(rename.status).toBe('rejected');
        expect(rename.status === 'rejected' ? rename.reason?.status : rename.status).toBe(409);
        expect(upload.status).toBe('fulfilled');
        const uploaded = upload.status === 'fulfilled' ? upload.value : '';
        expect(await (await mount.readFile(uploaded))?.text()).toBe('upload');
        expect(await (await mount.readFile(renamed))?.text()).toBe('x');

        await mount.closeAllDatabases();
    });

    // A disk rename of a folder replaces an empty one at its target.
    test('a folder rename raced by an empty folder of the target name keeps that folder, path-based (local)', async () => {
        const config = createTestMountConfig('rename-folder-race', 'local');
        const mount = await Mount.open('owner', TEST_DIR, config, createGetLocalDatabase(TEST_DIR));
        await mount.init();
        const rootId = (await mount.getRootFolder()).id;
        const renamed = await mount.createFolder(rootId, 'Old');
        await seedFile(mount, renamed, 'inside.txt', 'text/plain', 6, Buffer.from('inside'));

        const [create, rename] = await Promise.allSettled([
            mount.createFolder(rootId, 'New'),
            mount.updatePath(renamed, { name: 'New' }),
        ]);

        expect(rename.status).toBe('rejected');
        expect(create.status).toBe('fulfilled');
        expect(existsSync(join(mount.dataDir, 'New'))).toBe(true);
        expect(existsSync(join(mount.dataDir, 'Old', 'inside.txt'))).toBe(true);

        await mount.closeAllDatabases();
    });

    // Pins the translation's precision: rethrowPathWriteError must map ONLY the
    // idx_paths_unique_active_name violation to 409. A duplicate paths.id (PRIMARY KEY) through the
    // same insert seam is a real bug, not a name race — it must re-throw raw, not become a 409.
    test('a duplicate paths.id violation re-throws raw instead of mapping to 409', async () => {
        const config = createTestMountConfig('pk-precision', 'local-key');
        const mount = await Mount.open('owner', TEST_DIR, config, createGetLocalDatabase(TEST_DIR));
        await mount.init();
        const rootId = (await mount.getRootFolder()).id;
        const existingId = await seedFile(mount, rootId, 'pk-one.txt', 'text/plain', 1, Buffer.from('1'));

        // A DIFFERENT name (no active-name collision) with the SAME id → pure PK violation.
        const { insertPathRow } = mount as unknown as {
            insertPathRow: (values: Record<string, unknown>) => Promise<void>;
        };
        const err = await rejectionOf(
            insertPathRow
                .call(mount, {
                    id: existingId,
                    name: 'pk-two.txt',
                    type: 'file',
                    parentId: rootId,
                    ownerId: 'owner',
                    mimeType: 'text/plain',
                })
                .then(() => null),
        );

        expect(err instanceof ApiError).toBe(false);
        expect(err instanceof Error ? err.message : err).toMatch(/UNIQUE constraint failed: paths\.id/);
        expect((await mount.getPath(existingId))?.name).toBe('pk-one.txt');

        await mount.closeAllDatabases();
    });
});

type CreateKind = 'folder' | 'file' | 'temp file';
const CREATE_KINDS: CreateKind[] = ['folder', 'file', 'temp file'];

describe('a local rename or create onto bytes already on disk', () => {
    const TEST_DIR = join(import.meta.dir, `../../../../../data-test/test-rename-on-disk-${crypto.randomUUID()}`);
    mkdirSync(TEST_DIR, { recursive: true });

    afterAll(() => rmSync(TEST_DIR, { recursive: true, force: true }));

    async function localMount(id: string) {
        const mount = await Mount.open(
            'owner',
            TEST_DIR,
            createTestMountConfig(id, 'local'),
            createGetLocalDatabase(TEST_DIR),
        );
        await mount.init();
        return { mount, rootId: (await mount.getRootFolder()).id };
    }

    function movedAside(mount: Mount): string[] {
        const trashDir = join(mount.dataDir, '.trash');
        return existsSync(trashDir) ? readdirSync(trashDir).filter((f) => f.includes('.stale-')) : [];
    }

    test('a leftover no row owns moves aside into .trash/ and the rename goes on', async () => {
        const { mount, rootId } = await localMount('rename-onto-leftover');
        const renamed = await seedFile(mount, rootId, 'x.txt', 'text/plain', 1, Buffer.from('x'));
        writeFileSync(join(mount.dataDir, 'y.txt'), 'leftover');

        await mount.updatePath(renamed, { name: 'y.txt' });

        expect(await (await mount.readFile(renamed))?.text()).toBe('x');
        const aside = movedAside(mount);
        expect(aside).toHaveLength(1);
        expect(aside[0].startsWith(`${renamed}.txt.stale-`)).toBe(true);
        expect(readFileSync(join(mount.dataDir, '.trash', aside[0]), 'utf8')).toBe('leftover');

        await mount.closeAllDatabases();
    });

    test('a case-only rename moves the bytes to the new case and sets nothing aside', async () => {
        const { mount, rootId } = await localMount('rename-case-only');
        const renamed = await seedFile(mount, rootId, 'x.txt', 'text/plain', 1, Buffer.from('x'));

        await mount.updatePath(renamed, { name: 'X.txt' });

        expect(await mount.getStorageKey(renamed)).toBe('X.txt');
        expect(await (await mount.readFile(renamed))?.text()).toBe('x');
        expect(movedAside(mount)).toEqual([]);

        await mount.closeAllDatabases();
    });

    test.skipIf(!foldsBeyondLowerCase).each([
        ['ſ.txt', 's.txt', 'long-s'],
        ['straße.txt', 'strasse.txt', 'sharp-s'],
    ])('a rename to %s beside %s answers 409 and keeps both files', async (target, sibling, mountId) => {
        const { mount, rootId } = await localMount(`rename-fold-${mountId}`);
        const renamed = await seedFile(mount, rootId, 'x.txt', 'text/plain', 1, Buffer.from('x'));
        const other = await seedFile(mount, rootId, sibling, 'text/plain', 5, Buffer.from('other'));

        expect(await statusOf(mount.updatePath(renamed, { name: target }))).toBe(409);

        expect(await (await mount.readFile(renamed))?.text()).toBe('x');
        expect(await (await mount.readFile(other))?.text()).toBe('other');
        expect((await mount.getPath(renamed))?.name).toBe('x.txt');

        await mount.closeAllDatabases();
    });

    async function create(mount: Mount, kind: CreateKind, parentId: string, name: string): Promise<string> {
        if (kind === 'folder') return mount.createFolder(parentId, name);
        if (kind === 'file') return seedFile(mount, parentId, name, 'text/plain', 3, Buffer.from('new'));
        const tempId = crypto.randomUUID();
        const { size, hash } = await writeTempWithHash(mount.getTempPath(tempId), Buffer.from('new'));
        try {
            return await mount.createFileFromTemp(parentId, name, 'text/plain', size, hash, tempId);
        } finally {
            await mount.cleanupTemp(tempId);
        }
    }

    test.each(CREATE_KINDS)('a %s create onto a leftover no row owns moves it aside into .trash/', async (kind) => {
        const { mount, rootId } = await localMount(`create-onto-leftover-${kind}`);
        const name = kind === 'folder' ? 'docs' : 'y.txt';
        const leftover = kind === 'folder' ? join(name, 'old.txt') : name;
        if (kind === 'folder') mkdirSync(join(mount.dataDir, name));
        writeFileSync(join(mount.dataDir, leftover), 'leftover');

        const created = await create(mount, kind, rootId, name);

        const aside = movedAside(mount);
        expect(aside).toHaveLength(1);
        expect(aside[0].startsWith(kind === 'folder' ? `${created}.stale-` : `${created}.txt.stale-`)).toBe(true);
        const asideLeftover = join(mount.dataDir, '.trash', aside[0], kind === 'folder' ? 'old.txt' : '');
        expect(readFileSync(asideLeftover, 'utf8')).toBe('leftover');
        if (kind === 'folder') expect(readdirSync(join(mount.dataDir, name))).toEqual([]);
        else expect(await (await mount.readFile(created))?.text()).toBe('new');

        await mount.closeAllDatabases();
    });

    test.skipIf(!foldsBeyondLowerCase).each(CREATE_KINDS)(
        'a %s create of ſ beside s answers 409 and keeps the sibling',
        async (kind) => {
            const { mount, rootId } = await localMount(`create-fold-${kind}`);
            const name = kind === 'folder' ? 'ſ' : 'ſ.txt';
            const siblingName = kind === 'folder' ? 's' : 's.txt';
            const sibling =
                kind === 'folder'
                    ? await mount.createFolder(rootId, siblingName)
                    : await seedFile(mount, rootId, siblingName, 'text/plain', 5, Buffer.from('other'));

            expect(await statusOf(create(mount, kind, rootId, name))).toBe(409);

            expect((await mount.listFolder(rootId)).map((c) => c.name)).toEqual([siblingName]);
            if (kind !== 'folder') expect(await (await mount.readFile(sibling))?.text()).toBe('other');

            await mount.closeAllDatabases();
        },
    );
});

describe('v7 dedup covers the folder restore-from-trash cohort', () => {
    const TEST_DIR = join(import.meta.dir, `../../../../../data-test/test-unique-name-restore-${crypto.randomUUID()}`);

    beforeAll(() => mkdirSync(TEST_DIR, { recursive: true }));
    afterAll(() => rmSync(TEST_DIR, { recursive: true, force: true }));

    // A pre-v7 duplicate pair inside a folder that was trashed BEFORE the v7 deploy has trashedAt SET
    // and trashedFrom NULL — outside a live-only dedup, but bulk-restored by restoreDescendants' single
    // recursive UPDATE with no conflict handling. If the dedup skipped it, restoring the folder would
    // trip the unique index and throw a raw SQLiteError (500), permanently bricking the restore.
    test('restoring a folder whose subtree held pre-v7 dupes succeeds after v7', async () => {
        const mountId = 'restore-dupes';
        // Pre-seed the on-disk metadata.db at v6 — the exact shape a live mount presents at deploy.
        const dbDir = join(TEST_DIR, 'mounts', mountId);
        mkdirSync(dbDir, { recursive: true });
        const raw = new Database(join(dbDir, 'metadata.db'));
        for (const m of MOUNT_DB_CONFIG.migrations.filter((mm) => mm.version <= 6)) m.up(raw);
        raw.exec(`
            CREATE TABLE __schema_version (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL DEFAULT 0);
            INSERT INTO __schema_version (id, version) VALUES (1, 6);
        `);
        // Recent epochs so init's trash-retention purge can't touch the seeded rows.
        const now = Math.floor(Date.now() / 1000);
        insertRow(raw, { id: 'root', name: 'Drive', parentId: null, type: 'folder', file: '', createdAt: now - 400 });
        insertRow(raw, {
            id: 'folder',
            name: 'Project',
            parentId: 'root',
            type: 'folder',
            file: '',
            createdAt: now - 300,
            trashedAt: now - 60,
            trashedFrom: 'root',
        });
        insertRow(raw, {
            id: 'a',
            name: 'Dup.txt',
            parentId: 'folder',
            file: 'a.txt',
            createdAt: now - 200,
            trashedAt: now - 60,
        });
        insertRow(raw, {
            id: 'b',
            name: 'dup.txt',
            parentId: 'folder',
            file: 'b.txt',
            createdAt: now - 100,
            trashedAt: now - 60,
        });
        raw.close();

        // Mount.init opens via ManagedDatabase → runs v7 on the seeded v6 db.
        const mount = await Mount.open(
            'owner',
            TEST_DIR,
            createTestMountConfig(mountId, 'local-key'),
            createGetLocalDatabase(TEST_DIR),
        );
        await mount.init();

        // The dedup healed the trashedFrom-NULL cohort: distinct names, file column untouched.
        expect((await mount.getPath('a'))?.name).toBe('Dup.txt');
        expect((await mount.getPath('b'))?.name).toBe('dup (2).txt');

        // Pre-fix RED: restoreDescendants' bulk UPDATE trips idx_paths_unique_active_name and throws.
        const restored = await mount.restorePath('folder');
        expect(restored.trashedAt).toBeNull();
        const children = await mount.listFolder('folder'); // live rows only
        expect(children.map((c) => c.id).sort()).toEqual(['a', 'b']);
        expect(new Set(children.map((c) => c.name.toLowerCase())).size).toBe(2);

        await mount.closeAllDatabases();
    });
});

describe('NFC filename normalization on write', () => {
    const TEST_DIR = join(import.meta.dir, `../../../../../data-test/test-nfc-write-${crypto.randomUUID()}`);

    beforeAll(() => mkdirSync(TEST_DIR, { recursive: true }));
    afterAll(() => rmSync(TEST_DIR, { recursive: true, force: true }));

    // macOS clients emit NFD-decomposed names; writes normalize to NFC, so a later NFC create of the
    // same name collides on the unique index instead of forking a look-alike twin. On a path-based mount
    // it also keeps the stored name and the on-disk key in agreement — both derive from the same string.
    async function nfcDedupOnBackend(storageType: 'local' | 'local-key'): Promise<void> {
        const config = createTestMountConfig(`nfc-dedup-${storageType}`, storageType);
        const mount = await Mount.open('owner', TEST_DIR, config, createGetLocalDatabase(TEST_DIR));
        await mount.init();
        const rootId = (await mount.getRootFolder()).id;

        const nfd = 'cafe\u0301.txt'; // "cafe.txt" decomposed: e + U+0301
        const nfc = 'caf\u00e9.txt'; // "cafe.txt" composed: U+00E9
        await seedFile(mount, rootId, nfd, 'text/plain', 1, Buffer.from('1'));
        expect((await rejectionOf(seedFile(mount, rootId, nfc, 'text/plain', 1, Buffer.from('2')))).message).toMatch(
            /already exists/,
        );

        const cafes = (await mount.listFolder(rootId)).filter((c) => c.name.normalize('NFC') === nfc);
        expect(cafes.length).toBe(1);
        expect(cafes[0].name).toBe(nfc); // stored NFC, not the raw NFD input

        await mount.closeAllDatabases();
    }

    test.each(['local', 'local-key'] as const)(
        'the NFD and NFC forms of a name collide as one, stored NFC, on %s',
        (storageType) => nfcDedupOnBackend(storageType),
    );
});
