import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Mount } from '../../lib/mount/mount';
import { createGetLocalDatabase } from '../fault-storage-helpers';
import { createTestMountConfig } from '../mount-test-helpers';
import { rejectionOf } from '../rejection-test-helpers';

const TEST_DIR = join(import.meta.dir, `../../../../../data-test/test-resolve-${crypto.randomUUID()}`);
const OWNER_ID = 'test-owner-resolve';

beforeAll(() => {
    mkdirSync(TEST_DIR, { recursive: true });
});

afterAll(() => rmSync(TEST_DIR, { recursive: true, force: true }));

describe('Mount.resolvePath', () => {
    let mount: Mount;
    let rootId: string;

    beforeAll(async () => {
        const config = createTestMountConfig('test-resolve', 'local-key');
        mount = await Mount.open(OWNER_ID, TEST_DIR, config, createGetLocalDatabase(TEST_DIR));
        await mount.init();
        rootId = (await mount.getRootFolder()).id;
    });

    test('returns root for "/"', async () => {
        const root = await mount.resolvePath('/');
        expect(root?.name).toBe('Drive');
        expect(root?.parentId).toBeNull();
        expect(root?.id).toBe(rootId);
    });

    test('returns root for empty string', async () => {
        const root = await mount.resolvePath('');
        expect(root?.id).toBe(rootId);
    });

    test('resolves nested folder', async () => {
        const aId = await mount.createFolder(rootId, 'A');
        const bId = await mount.createFolder(aId, 'B');
        const resolved = await mount.resolvePath('/A/B');
        expect(resolved?.id).toBe(bId);
    });

    test('returns null for missing path', async () => {
        const resolved = await mount.resolvePath('/does-not-exist');
        expect(resolved).toBeNull();
    });

    test('skips trashed entries', async () => {
        const trashedId = await mount.createFolder(rootId, 'Trashed');
        await mount.trashPath(trashedId);
        const resolved = await mount.resolvePath('/Trashed');
        expect(resolved).toBeNull();
    });

    test('NFC vs NFD names match', async () => {
        const nfcName = 'caf\u00e9';
        const nfdName = 'cafe\u0301';
        const folderId = await mount.createFolder(rootId, nfcName);
        const viaNfd = await mount.resolvePath(`/${nfdName}`);
        expect(viaNfd?.id).toBe(folderId);
        expect(viaNfd?.name).toBe(nfcName);
    });

    test('resolves an NFD-stored name by its NFC query form', async () => {
        // The actual bug (reverse of the test above): a name written DECOMPOSED (NFD, as macOS
        // emits) is normalized to NFC on write, so an NFC lookup finds it. A different word from
        // café — both café forms normalize alike and would collide with the folder created above.
        const nfdName = 're\u0301sume\u0301'; // "resume" decomposed: e + U+0301
        const nfcName = 'r\u00e9sum\u00e9'; // "resume" composed: U+00E9
        const folderId = await mount.createFolder(rootId, nfdName);
        const viaNfc = await mount.resolvePath(`/${nfcName}`);
        expect(viaNfc?.id).toBe(folderId);
        expect(viaNfc?.name).toBe(nfcName); // stored NFC, not the raw NFD input
    });

    test('rejects path traversal', async () => {
        expect(await rejectionOf(mount.resolvePath('/../etc/passwd'))).toMatchObject({
            status: 400,
            message: 'Invalid path',
        });
        expect(await rejectionOf(mount.resolvePath('/./foo'))).toMatchObject({ status: 400, message: 'Invalid path' });
    });

    test('rejects control characters', async () => {
        expect(await rejectionOf(mount.resolvePath('/foo\x00bar'))).toMatchObject({
            status: 400,
            message: 'Invalid path',
        });
    });
});
