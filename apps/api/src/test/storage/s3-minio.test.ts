import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { S3_LIFECYCLE_RULE_ID } from '@workspace/lib/constants/s3';
import type { MountConfig, S3Config } from '@workspace/lib/types';
import type { DrivePath } from '@workspace/lib/types/drive';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { DatabaseConfig, SchemaType } from '../../lib/core';
import { ManagedDatabase } from '../../lib/core';
import { Mount } from '../../lib/mount/mount';
import { pendingUploads } from '../../lib/mount/schema';
import { setFileSize } from '../../lib/mount/sizes';
import { LocalStorage } from '../../lib/storage/local-storage';
import {
    abortsIncompleteUploads,
    checkS3Connection,
    hardenS3Bucket,
    S3Storage,
    signedS3Request,
} from '../../lib/storage/s3-storage';
import { FakeS3Server } from '../fake-s3-server';
import { pendingUploadCount } from '../fault-storage-helpers';
import { overwriteFile, seedFile, TEST_ACTOR } from '../mount-test-helpers';

// Live-S3 suite (audit test-gap 1): pins the network-touching S3Storage surface and the S3-mount
// trash lifecycle against a real S3 — the scripts/s3-local MinIO harness. Opt-in: set
// S3_TEST_ENDPOINT (e.g. http://localhost:9000); unset or unreachable, every test skips.
// The `..`/empty-segment key guards are pinned network-free in storage.test.ts — not repeated here.
const endpoint = process.env['S3_TEST_ENDPOINT'];

const s3Config: S3Config = {
    endpoint: endpoint ?? '',
    bucket: process.env['S3_TEST_BUCKET'] ?? 'eigen',
    accessKeyId: process.env['S3_TEST_ACCESS_KEY'] ?? 'minioadmin',
    secretAccessKey: process.env['S3_TEST_SECRET_KEY'] ?? 'minioadmin',
    region: 'eu-west-1',
    // Unique per run so concurrent/aborted runs never collide; afterAll deletes what we created.
    prefix: `test-${crypto.randomUUID()}`,
};

// skipIf is evaluated at registration, so the reachability probe runs at module load, not in
// beforeAll. Any HTTP response (MinIO answers 403 on /) proves the endpoint is up.
let live = false;
if (!endpoint) {
    console.info('[s3-minio] S3_TEST_ENDPOINT not set — skipping live S3 tests (see scripts/s3-local)');
} else {
    try {
        await fetch(endpoint, { signal: AbortSignal.timeout(2000) });
        live = true;
    } catch {
        console.warn(`[s3-minio] S3_TEST_ENDPOINT=${endpoint} unreachable — skipping live S3 tests`);
    }
}

const TEST_DIR = join(import.meta.dir, `../../../../../data-test/test-s3-minio-${Date.now()}`);
const OWNER_ID = 'test-owner-id';

function createGetLocalDatabase(baseDir: string) {
    return async <S extends SchemaType>(
        config: DatabaseConfig<S>,
        relativePath: string,
    ): Promise<ManagedDatabase<S>> => {
        const db = new ManagedDatabase(config, join(baseDir, relativePath));
        await db.open(0);
        return db;
    };
}

const docSchema = {
    items: sqliteTable('items', { id: integer('id').primaryKey(), data: text('data') }),
};
const docConfig: DatabaseConfig<typeof docSchema> = {
    name: 's3-minio-test-doc',
    currentVersion: 1,
    schema: docSchema,
    synchronous: 'NORMAL',
    migrations: [{ version: 1, up: (db) => db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, data TEXT)') }],
};

// Every object key this run writes (relative to the run prefix), deleted best-effort in afterAll.
const createdKeys: string[] = [];

beforeAll(() => {
    if (live) mkdirSync(TEST_DIR, { recursive: true });
});

afterAll(async () => {
    if (!live) return;
    const cleanup = new S3Storage(s3Config);
    for (const key of createdKeys) {
        await cleanup.delete(key); // best-effort — delete() catches and returns false
    }
    try {
        rmSync(TEST_DIR, { recursive: true, force: true });
    } catch {}
});

describe.skipIf(!live)('S3Storage (MinIO)', () => {
    let storage: S3Storage;

    beforeAll(() => {
        storage = new S3Storage(s3Config);
    });

    test('write and read round-trip byte-identically', async () => {
        const data = Uint8Array.from({ length: 256 }, (_, i) => i);
        createdKeys.push('direct/round-trip.bin');
        const written = await storage.write('direct/round-trip.bin', data);
        expect(written).toBe(256);
        const echoed = new Uint8Array(await storage.read('direct/round-trip.bin').arrayBuffer());
        expect(echoed).toEqual(data);
    });

    test('exists is true for a written key, false for a missing one or a missing bucket', async () => {
        createdKeys.push('direct/exists.txt');
        await storage.write('direct/exists.txt', Buffer.from('here'));
        expect(await storage.exists('direct/exists.txt')).toBe(true);
        expect(await storage.exists('direct/never-written.txt')).toBe(false);
        expect(
            await new S3Storage({ ...s3Config, bucket: `missing-${crypto.randomUUID()}` }).exists('direct/exists.txt'),
        ).toBe(false);
    });

    test('a sliced read returns the exact end-exclusive range', async () => {
        createdKeys.push('direct/range.txt');
        await storage.write('direct/range.txt', Buffer.from('0123456789'));
        expect(await storage.read('direct/range.txt').slice(2, 6).text()).toBe('2345');
    });

    // S3 answers a DELETE of a missing key with success, so false only ever means a failed call.
    test('delete returns true, then exists false, and a second delete or one against a missing bucket still returns true', async () => {
        createdKeys.push('direct/delete.txt');
        await storage.write('direct/delete.txt', Buffer.from('bye'));
        expect(await storage.delete('direct/delete.txt')).toBe(true);
        expect(await storage.exists('direct/delete.txt')).toBe(false);
        expect(await storage.delete('direct/delete.txt')).toBe(true);
        expect(await new S3Storage({ ...s3Config, bucket: `missing-${crypto.randomUUID()}` }).delete('direct/x')).toBe(
            true,
        );
    });

    // Past one request's thousand keys, with a missing key and one that needs escaping, against a missing bucket too.
    test('deleteMany removes every key in DeleteObjects requests and keeps none', async () => {
        const keys = [...Array.from({ length: 1004 }, (_, i) => `batch/${i}.txt`), 'batch/a & b.txt'];
        await Promise.all(keys.map((key) => storage.write(key, Buffer.from('x'))));
        expect(await storage.deleteMany([...keys, 'batch/never-written.txt'], new AbortController().signal)).toEqual(
            [],
        );
        for (const key of [keys[0], keys[1003], 'batch/a & b.txt']) expect(await storage.exists(key)).toBe(false);
        const missingBucket = new S3Storage({ ...s3Config, bucket: `missing-${crypto.randomUUID()}` });
        expect(await missingBucket.deleteMany(['batch/x'], new AbortController().signal)).toEqual([]);
    });

    // Pins the audit item-7 fix: size() goes through stat() — S3File.size is a synchronous NaN.
    test('size returns the byte length', async () => {
        createdKeys.push('direct/sized.txt');
        await storage.write('direct/sized.txt', Buffer.from('12345'));
        expect(await storage.size('direct/sized.txt')).toBe(5);
    });

    test('size returns null for a missing key', async () => {
        expect(await storage.size('direct/no-such-key')).toBeNull();
    });
});

// Bucket versioning and the lifecycle configuration are bucket-wide, so hardening tests never touch
// the shared test bucket's config — each gets its own throwaway bucket, deleted in afterAll.
const createdBuckets: S3Config[] = [];

async function createThrowawayBucket(prefix = ''): Promise<S3Config> {
    const config: S3Config = { ...s3Config, bucket: `eigen-harden-${crypto.randomUUID().slice(0, 8)}`, prefix };
    const res = await signedS3Request(config, { method: 'PUT' });
    if (!res.ok) throw new Error(`CreateBucket ${config.bucket} failed (${res.status}): ${await res.text()}`);
    createdBuckets.push(config);
    return config;
}

function readLifecycleXml(config: S3Config): Promise<string> {
    return signedS3Request(config, { method: 'GET', query: 'lifecycle' }).then((res) => res.text());
}

describe.skipIf(!live)('hardenS3Bucket (MinIO)', () => {
    afterAll(async () => {
        // These buckets hold no objects, and bucket config doesn't block DeleteBucket.
        for (const config of createdBuckets) {
            await signedS3Request(config, { method: 'DELETE' });
        }
    });

    test('a fresh bucket gets versioning plus our cleanup rule, confirmed by the re-read', async () => {
        const config = await createThrowawayBucket();
        const result = await hardenS3Bucket(config, 30);

        expect(result.ok).toBe(true);
        expect(result.applied).toEqual({ versioning: true, lifecycle: true });
        expect(result.versioning).toBe('enabled');
        expect(result.lifecycle).toEqual({ noncurrentDays: 30 });
        expect(await readLifecycleXml(config)).toContain(S3_LIFECYCLE_RULE_ID);
    });

    test('hardening again with the same retention applies nothing', async () => {
        const config = await createThrowawayBucket();
        await hardenS3Bucket(config, 30);

        const result = await hardenS3Bucket(config, 30);
        expect(result.ok).toBe(true);
        expect(result.applied).toEqual({ versioning: false, lifecycle: false });
        expect(result.lifecycle).toEqual({ noncurrentDays: 30 });
    });

    test('hardening again under a prefix holding & and an apostrophe applies nothing', async () => {
        const config = await createThrowawayBucket("R&D's");
        await hardenS3Bucket(config, 30);

        const result = await hardenS3Bucket(config, 30);
        expect(result.applied).toEqual({ versioning: false, lifecycle: false });
        expect(result.lifecycle).toEqual({ noncurrentDays: 30 });
    });

    test('changing the retention re-PUTs our rule and leaves exactly one', async () => {
        const config = await createThrowawayBucket();
        await hardenS3Bucket(config, 30);

        const result = await hardenS3Bucket(config, 7);
        expect(result.applied).toEqual({ versioning: false, lifecycle: true });
        expect(result.lifecycle).toEqual({ noncurrentDays: 7 });
        expect((await readLifecycleXml(config)).match(/<Rule>/g)).toHaveLength(1);
    });

    test('the rule is scoped to the mount prefix when the config has one', async () => {
        const config = await createThrowawayBucket('team-data');
        await hardenS3Bucket(config, 30);

        expect(await readLifecycleXml(config)).toContain('<Prefix>team-data/</Prefix>');
    });

    test('a rule scoped to a different prefix reads as none and is re-PUT', async () => {
        const config = await createThrowawayBucket('team-data');
        await hardenS3Bucket(config, 30);

        const moved = { ...config, prefix: 'other-team' };
        const result = await hardenS3Bucket(moved, 30);
        expect(result.ok).toBe(true);
        expect(result.applied.lifecycle).toBe(true);
        expect(result.lifecycle).toEqual({ noncurrentDays: 30 });
        expect(await readLifecycleXml(moved)).toContain('<Prefix>other-team/</Prefix>');
    });

    test('our own rule is repaired when someone disabled it', async () => {
        const config = await createThrowawayBucket();
        const disabled =
            `<LifecycleConfiguration><Rule><ID>${S3_LIFECYCLE_RULE_ID}</ID><Filter></Filter>` +
            '<Status>Disabled</Status><NoncurrentVersionExpiration><NoncurrentDays>99</NoncurrentDays>' +
            '</NoncurrentVersionExpiration></Rule></LifecycleConfiguration>';
        expect((await signedS3Request(config, { method: 'PUT', query: 'lifecycle', body: disabled })).ok).toBe(true);

        const result = await hardenS3Bucket(config, 30);
        expect(result.ok).toBe(true);
        expect(result.applied.lifecycle).toBe(true);
        expect(result.lifecycle).toEqual({ noncurrentDays: 30 });
        expect((await readLifecycleXml(config)).match(/<Rule>/g)).toHaveLength(1);
    });

    test('a foreign lifecycle configuration is reported and left untouched', async () => {
        const config = await createThrowawayBucket();
        const foreign =
            '<LifecycleConfiguration><Rule><ID>ops-archive</ID><Filter></Filter><Status>Enabled</Status>' +
            '<Expiration><Days>400</Days></Expiration></Rule></LifecycleConfiguration>';
        const seeded = await signedS3Request(config, { method: 'PUT', query: 'lifecycle', body: foreign });
        expect(seeded.ok).toBe(true);

        const result = await hardenS3Bucket(config, 30);
        expect(result.reason).toBe('foreign-lifecycle');
        expect(result.applied).toEqual({ versioning: true, lifecycle: false });
        expect(result.versioning).toBe('enabled');
        expect(result.lifecycle).toBe('foreign');

        const xml = await readLifecycleXml(config);
        expect(xml).toContain('ops-archive');
        expect(xml).not.toContain(S3_LIFECYCLE_RULE_ID);
    });
});

// Network-free: a loopback stub S3 answering the bucket-config PUTs, to pin the reason mapping that
// a live MinIO can only reach with a restricted user.
function stubS3Endpoint(status: number, code: string, message = '') {
    return Bun.serve({
        port: 0,
        fetch(req) {
            if (req.method === 'GET') {
                if (new URL(req.url).search === '?lifecycle') return new Response(null, { status: 404 });
                return new Response('<VersioningConfiguration></VersioningConfiguration>');
            }
            return new Response(`<Error><Code>${code}</Code><Message>${message}</Message></Error>`, { status });
        },
    });
}

describe('hardenS3Bucket reason mapping', () => {
    test('a refused bucket-config PUT maps to access-denied and applies nothing', async () => {
        const server = stubS3Endpoint(403, 'AccessDenied');
        try {
            const result = await hardenS3Bucket(
                { ...s3Config, endpoint: `http://localhost:${server.port}`, bucket: 'stub', prefix: '' },
                30,
            );
            expect(result.ok).toBe(false);
            expect(result.reason).toBe('access-denied');
            expect(result.applied).toEqual({ versioning: false, lifecycle: false });
        } finally {
            server.stop(true);
        }
    });

    test('a backend without the bucket-config APIs maps to not-supported', async () => {
        const server = stubS3Endpoint(501, 'NotImplemented');
        try {
            const result = await hardenS3Bucket(
                { ...s3Config, endpoint: `http://localhost:${server.port}`, bucket: 'stub', prefix: '' },
                30,
            );
            expect(result.ok).toBe(false);
            expect(result.reason).toBe('not-supported');
        } finally {
            server.stop(true);
        }
    });

    test('under another status the reason is the error code, not a word in the message', async () => {
        for (const [code, message, reason] of [
            ['AccessDenied', '', 'access-denied'],
            ['NotImplemented', '', 'not-supported'],
            ['InvalidRequest', 'AccessDenied NotImplemented', 'error'],
        ] as const) {
            const server = stubS3Endpoint(400, code, message);
            try {
                const result = await hardenS3Bucket(
                    { ...s3Config, endpoint: `http://localhost:${server.port}`, bucket: 'stub', prefix: '' },
                    30,
                );
                expect(result.reason).toBe(reason);
            } finally {
                server.stop(true);
            }
        }
    });
});

// Network-free: the bucket-config reads against the fake S3, in the shapes providers answer them. AWS answers in the
// S3 namespace, others in none or their own (GCS), and Go's encoder (MinIO) writes an apostrophe as `&#39;`.
const S3_XMLNS = 'http://s3.amazonaws.com/doc/2006-03-01/';
const GCS_XMLNS = 'http://doc.s3.amazonaws.com/2006-03-01';
const BUCKET_CONFIG_DIR = join(import.meta.dir, `../../../../../data-test/test-s3-bucket-config-${Date.now()}`);

function ourRule(prefix: string, days = 30): string {
    return (
        `<Rule><ID>${S3_LIFECYCLE_RULE_ID}</ID><Filter><Prefix>${prefix}</Prefix></Filter><Status>Enabled</Status>` +
        `<NoncurrentVersionExpiration><NoncurrentDays>${days}</NoncurrentDays></NoncurrentVersionExpiration></Rule>`
    );
}

describe('bucket configuration reads (fake S3)', () => {
    let fake: FakeS3Server;
    let bucket: S3Config;

    beforeEach(async () => {
        mkdirSync(BUCKET_CONFIG_DIR, { recursive: true });
        fake = new FakeS3Server(new LocalStorage(mkdtempSync(join(BUCKET_CONFIG_DIR, 'bucket-'))));
        bucket = { ...(await fake.start()), prefix: 'team-data' };
    });

    afterEach(() => fake.stop());

    afterAll(() => rmSync(BUCKET_CONFIG_DIR, { recursive: true, force: true }));

    test('a configuration in the S3 namespace reads as ours, prefixed or as the default', async () => {
        fake.versioning =
            `<s3:VersioningConfiguration xmlns:s3="${S3_XMLNS}">` +
            '<s3:Status>Enabled</s3:Status></s3:VersioningConfiguration>';
        fake.lifecycle =
            `<s3:LifecycleConfiguration xmlns:s3="${S3_XMLNS}"><s3:Rule><s3:ID>${S3_LIFECYCLE_RULE_ID}</s3:ID>` +
            '<s3:Filter><s3:Prefix>team-data/</s3:Prefix></s3:Filter><s3:Status>Enabled</s3:Status>' +
            '<s3:NoncurrentVersionExpiration><s3:NoncurrentDays>30</s3:NoncurrentDays></s3:NoncurrentVersionExpiration>' +
            '</s3:Rule></s3:LifecycleConfiguration>';
        expect(await checkS3Connection(bucket)).toMatchObject({
            ok: true,
            versioning: 'enabled',
            lifecycle: { noncurrentDays: 30 },
        });

        fake.lifecycle = `<LifecycleConfiguration xmlns="${S3_XMLNS}">${ourRule('team-data/', 14)}</LifecycleConfiguration>`;
        expect((await checkS3Connection(bucket)).lifecycle).toEqual({ noncurrentDays: 14 });
    });

    test('a configuration in no namespace reads the same', async () => {
        fake.versioning = '<VersioningConfiguration><Status>Suspended</Status></VersioningConfiguration>';
        fake.lifecycle = `<LifecycleConfiguration>${ourRule('team-data/')}</LifecycleConfiguration>`;
        expect(await checkS3Connection(bucket)).toMatchObject({
            versioning: 'suspended',
            lifecycle: { noncurrentDays: 30 },
        });
    });

    test('a prefix is compared as S3 decodes it, whichever references the provider wrote', async () => {
        const config = { ...bucket, prefix: "R&D's" };
        for (const written of ['R&amp;D&apos;s/', 'R&amp;D&#39;s/', "R&#38;D's/"]) {
            fake.lifecycle = `<LifecycleConfiguration>${ourRule(written)}</LifecycleConfiguration>`;
            expect((await checkS3Connection(config)).lifecycle).toEqual({ noncurrentDays: 30 });
        }
        fake.lifecycle = `<LifecycleConfiguration>${ourRule('R&amp;D/')}</LifecycleConfiguration>`;
        expect((await checkS3Connection(config)).lifecycle).toBe('none');
    });

    test('hardening twice under a prefix holding & writes the rule once', async () => {
        const config = { ...bucket, prefix: 'R&D' };
        const first = await hardenS3Bucket(config, 30);
        expect(first).toMatchObject({
            ok: true,
            versioning: 'enabled',
            lifecycle: { noncurrentDays: 30 },
            applied: { versioning: true, lifecycle: true },
        });

        const second = await hardenS3Bucket(config, 30);
        expect(second).toMatchObject({ ok: true, applied: { versioning: false, lifecycle: false } });
        expect(fake.lifecyclePuts).toBe(1);
    });

    test('a configuration that does not parse is unknown, so harden writes neither half', async () => {
        fake.versioning = '<VersioningConfiguration><Status>Enabled</Status>';
        fake.lifecycle = `<LifecycleConfiguration>${ourRule('team-data/')}`;
        const result = await hardenS3Bucket(bucket, 30);
        expect(result).toMatchObject({
            ok: false,
            versioning: 'unknown',
            lifecycle: 'unknown',
            applied: { versioning: false, lifecycle: false },
        });
        expect(fake.lifecyclePuts).toBe(0);
    });

    test('a prefix holding a character XML cannot carry gets no rule, which would scope another prefix', async () => {
        const result = await hardenS3Bucket({ ...bucket, prefix: 'team￿data' }, 30);
        expect(result.ok).toBe(false);
        expect(result.message).toContain("The prefix holds a character a lifecycle rule can't carry");
        expect(result.applied.lifecycle).toBe(false);
        expect(fake.lifecyclePuts).toBe(0);
    });

    test("a configuration in another provider's namespace is read in it", async () => {
        fake.versioning = `<VersioningConfiguration xmlns="${GCS_XMLNS}"><Status>Enabled</Status></VersioningConfiguration>`;
        fake.lifecycle =
            `<LifecycleConfiguration xmlns="${GCS_XMLNS}"><Rule><ID>${S3_LIFECYCLE_RULE_ID}</ID>` +
            '<Filter><Prefix>team-data/</Prefix></Filter><Status>Enabled</Status>' +
            '<NoncurrentVersionExpiration><NoncurrentDays>30</NoncurrentDays></NoncurrentVersionExpiration>' +
            '</Rule></LifecycleConfiguration>';
        expect(await checkS3Connection(bucket)).toMatchObject({
            versioning: 'enabled',
            lifecycle: { noncurrentDays: 30 },
        });
    });

    test("a rule outside the root's namespace, or not a Rule, is foreign even with our ID", async () => {
        const ours = `<ID>${S3_LIFECYCLE_RULE_ID}</ID><Status>Enabled</Status>`;
        for (const child of [`<Rule xmlns="">${ours}</Rule>`, `<Foo>${ours}</Foo>`]) {
            fake.lifecycle = `<LifecycleConfiguration xmlns="${S3_XMLNS}">${child}</LifecycleConfiguration>`;
            const result = await hardenS3Bucket(bucket, 30);
            expect(result).toMatchObject({ lifecycle: 'foreign', applied: { lifecycle: false } });
            expect(fake.lifecyclePuts).toBe(0);
        }
    });

    test('a 200 answering with an error or another document is unknown', async () => {
        for (const body of ['<Error><Code>InternalError</Code></Error>', '<ListBucketResult/>']) {
            fake.versioning = body;
            fake.lifecycle = body;
            expect(await checkS3Connection(bucket)).toMatchObject({ versioning: 'unknown', lifecycle: 'unknown' });
        }
    });

    test('an empty 200 is unversioned, but an unknown lifecycle that harden does not overwrite', async () => {
        fake.versioning = '';
        fake.lifecycle = '';
        const result = await hardenS3Bucket(bucket, 30);
        expect(result).toMatchObject({
            versioning: 'enabled',
            lifecycle: 'unknown',
            applied: { versioning: true, lifecycle: false },
        });
        expect(fake.lifecyclePuts).toBe(0);
    });

    test('our rule scoped to another prefix is re-PUT once', async () => {
        fake.lifecycle = `<LifecycleConfiguration>${ourRule('other/')}</LifecycleConfiguration>`;
        expect((await hardenS3Bucket(bucket, 30)).applied.lifecycle).toBe(true);
        expect((await hardenS3Bucket(bucket, 30)).applied.lifecycle).toBe(false);
        expect(fake.lifecyclePuts).toBe(1);
    });

    test('a prefix inside a filter And is read', async () => {
        fake.lifecycle =
            `<LifecycleConfiguration><Rule><ID>${S3_LIFECYCLE_RULE_ID}</ID>` +
            '<Filter><And><Prefix>team-data/</Prefix><Tag><Key>k</Key><Value>v</Value></Tag></And></Filter>' +
            '<Status>Enabled</Status>' +
            '<NoncurrentVersionExpiration><NoncurrentDays>21</NoncurrentDays></NoncurrentVersionExpiration>' +
            '</Rule></LifecycleConfiguration>';
        expect((await checkS3Connection(bucket)).lifecycle).toEqual({ noncurrentDays: 21 });
    });

    test('an abort rule is found in the S3 namespace, its prefix compared decoded', async () => {
        fake.lifecycle =
            `<s3:LifecycleConfiguration xmlns:s3="${S3_XMLNS}"><s3:Rule><s3:ID>abort-parts</s3:ID>` +
            '<s3:Filter><s3:Prefix>R&amp;D/</s3:Prefix></s3:Filter><s3:Status>Enabled</s3:Status>' +
            '<s3:AbortIncompleteMultipartUpload><s3:DaysAfterInitiation>1</s3:DaysAfterInitiation>' +
            '</s3:AbortIncompleteMultipartUpload></s3:Rule></s3:LifecycleConfiguration>';
        expect(await abortsIncompleteUploads(bucket, 'R&D/nightly/')).toBe(true);
        expect(await abortsIncompleteUploads(bucket, 'R/nightly/')).toBe(false);
    });
});

describe.skipIf(!live)('Mount (s3 storage, MinIO)', () => {
    let mount: Mount;
    let rootId: string;

    beforeAll(async () => {
        const config: MountConfig = {
            id: 'test-s3-minio',
            name: 'test-s3-minio',
            storageType: 's3',
            isDefault: false,
            s3Config,
        };
        mount = await Mount.open(OWNER_ID, TEST_DIR, config, createGetLocalDatabase(TEST_DIR));
        await mount.init(); // metadata.db stays local — only file bytes hit MinIO
        rootId = (await mount.getRootFolder()).id;
    });
    const discard = (pathId: string): Promise<void> => mount.deletePath(pathId);
    const sha256 = (bytes: Uint8Array): string => new Bun.CryptoHasher('sha256').update(bytes).digest('hex');

    afterAll(async () => {
        // Stops the upload queue's self-scheduled retry timers.
        await mount?.closeAllDatabases();
    });

    test('a new file puts its bytes in S3; readFile returns them', async () => {
        const data = Buffer.from('s3-mount-bytes');
        const fileId = await seedFile(mount, rootId, 'round-trip.txt', 'text/plain', data.length, data);
        const storageKey = await mount.getStorageKey(fileId);
        createdKeys.push(storageKey);

        expect(await mount.storage.exists(storageKey)).toBe(true);
        const file = await mount.readFile(fileId);
        expect(new TextDecoder().decode(await file!.arrayBuffer())).toBe('s3-mount-bytes');
    });

    test('trash then restore: content survives', async () => {
        const data = Buffer.from('survives-the-trash');
        const fileId = await seedFile(mount, rootId, 'restore-me.txt', 'text/plain', data.length, data);
        createdKeys.push(await mount.getStorageKey(fileId));

        await mount.trashPath(fileId);
        const restored = await mount.restorePath(fileId);
        expect(restored.trashedAt).toBeNull();

        const file = await mount.readFile(fileId);
        expect(new TextDecoder().decode(await file!.arrayBuffer())).toBe('survives-the-trash');
    });

    test('trash then permanent delete: DB row gone and S3 object gone', async () => {
        const data = Buffer.from('gone-for-good');
        const fileId = await seedFile(mount, rootId, 'perm-delete.txt', 'text/plain', data.length, data);
        const storageKey = await mount.getStorageKey(fileId); // capture before the row disappears

        await mount.trashPath(fileId);
        await mount.removeObjects((await mount.permanentlyDeleteFromTrash(fileId)) ?? []);

        expect(await mount.getPath(fileId)).toBeNull();
        expect(await mount.storage.exists(storageKey)).toBe(false);
    });

    // A copy inside the mount's bucket is made by the bucket, signed for a key that needs encoding, and never read here,
    // so nothing hashes its bytes: the copy keeps the source row's size and holds no hash.
    test('a copy of a file is made by the bucket and holds its size but no hash', async () => {
        const data = Buffer.from('copied-in-s3');
        const fileId = await seedFile(mount, rootId, "odd.é+ (1)!'", 'text/plain', data.length, data);
        createdKeys.push(await mount.getStorageKey(fileId));
        const tree = await mount.listCopy(await mount.getActivePath(fileId));
        const read = spyOn(mount.storage, 'read');
        let copied: DrivePath;
        try {
            ({ path: copied } = await mount.copyPath(mount, tree, rootId, 'odd copy.é+ (1)!', discard, TEST_ACTOR));
            expect(read).not.toHaveBeenCalled();
        } finally {
            read.mockRestore();
        }
        createdKeys.push(await mount.getStorageKey(copied.id));
        const bytes = new Uint8Array((await mount.readBytes(copied.id)) ?? new ArrayBuffer(0));
        expect(new TextDecoder().decode(bytes)).toBe('copied-in-s3');
        expect([copied.hash, copied.size]).toEqual([null, bytes.length]);
    });

    test('a copy of an object that is gone answers 410', async () => {
        const storage = new S3Storage(s3Config);
        await expect(storage.copy('direct/never-written.txt', 'direct/never-copied.txt')).rejects.toMatchObject({
            status: 410,
        });
        expect(await storage.exists('direct/never-copied.txt')).toBe(false);
    });

    // A staged copy may hold other bytes than the row's hash names, so the copy hashes the bytes it takes.
    test('a copy of a file whose newer bytes are still staged copies and hashes those bytes', async () => {
        const data = Buffer.from('stored-bytes');
        const fileId = await seedFile(mount, rootId, 'staged-source.txt', 'text/plain', data.length, data);
        const storageKey = await mount.getStorageKey(fileId);
        createdKeys.push(storageKey);
        const queue = mount.uploadQueue;
        if (!queue) throw new Error('an s3 mount has an upload queue');
        const staged = Buffer.from('staged-newer-bytes');
        const stagingPath = queue.newStagingPath();
        await Bun.write(stagingPath, staged);
        setFileSize(mount, fileId, { size: staged.length, hash: sha256(Buffer.from('other-bytes')) });
        const tree = await mount.listCopy(await mount.getActivePath(fileId));
        queue.enqueueStaged(storageKey, stagingPath, false);
        const { path: copied } = await mount.copyPath(mount, tree, rootId, 'staged-target.txt', discard, TEST_ACTOR);
        createdKeys.push(await mount.getStorageKey(copied.id));
        await queue.drain({ flushNow: true });

        const bytes = new Uint8Array((await mount.readBytes(copied.id)) ?? new ArrayBuffer(0));
        expect(new TextDecoder().decode(bytes)).toBe('staged-newer-bytes');
        expect([copied.hash, copied.size]).toEqual([sha256(bytes), bytes.length]);
    });

    // A restore stages every file of an s3 mount as a pending upload, and the user may overwrite one before the
    // queue drains it. The row is due later, so no drain races the overwrite.
    test('an overwrite of a file whose restored bytes are still pending stays after the drain', async () => {
        const data = Buffer.from('stored-bytes');
        const fileId = await seedFile(mount, rootId, 'pending-overwrite.txt', 'text/plain', data.length, data);
        const storageKey = await mount.getStorageKey(fileId);
        createdKeys.push(storageKey);
        const queue = mount.uploadQueue;
        if (!queue) throw new Error('an s3 mount has an upload queue');
        const stagingPath = queue.newStagingPath();
        await Bun.write(stagingPath, 'restored-bytes');
        const later = Date.now() + 3_600_000;
        mount.db
            .insert(pendingUploads)
            .values({
                storageKey,
                stagingPath: stagingPath.slice(mount.stagingDir.length + 1),
                attempt: 0,
                enqueuedAt: Date.now(),
                nextAttemptAt: later,
                isDatabase: false,
            })
            .run();

        await overwriteFile(mount, fileId, Buffer.from('the-user-overwrite'));
        expect(new TextDecoder().decode((await mount.readBytes(fileId)) ?? new ArrayBuffer(0))).toBe(
            'the-user-overwrite',
        );
        await queue.drain({ flushNow: true });

        const stored = await mount.storage.read(storageKey).bytes();
        expect(new TextDecoder().decode(stored)).toBe('the-user-overwrite');
        expect(new TextDecoder().decode((await mount.readBytes(fileId)) ?? new ArrayBuffer(0))).toBe(
            'the-user-overwrite',
        );
        expect((await mount.getPath(fileId))?.hash).toBe(sha256(stored));
        expect(pendingUploadCount(mount)).toBe(0);
    });

    // Managed data.db writes go through the write-behind queue (docs/SYNC.md). Pin its
    // basic ack against a real S3: close enqueues, drain awaits the PUT, the object lands.
    test('write-behind queue acks a managed data.db flush', async () => {
        const containerId = await mount.createFolder(rootId, 'QueueDoc', 'doc');
        const dataDbId = await mount.touchFile(containerId, 'data.db', 'application/x-sqlite3');
        const storageKey = await mount.getStorageKey(dataDbId);
        createdKeys.push(storageKey);

        const managed = await mount.createDatabase(docConfig, dataDbId);
        managed.db.insert(docSchema.items).values({ id: 1, data: 'acked' }).run();
        await mount.closeDatabase(dataDbId);

        await mount.uploadQueue?.drain({ flushNow: true });
        expect(pendingUploadCount(mount)).toBe(0);
        expect(await mount.storage.exists(storageKey)).toBe(true);
    });
});
