import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Mount } from '../../lib/mount/mount';
import { createGetLocalDatabase } from '../fault-storage-helpers';
import { createTestMountConfig, seedFile, TEST_ACTOR } from '../mount-test-helpers';
import { rejectionOf } from '../rejection-test-helpers';

const TEST_DIR = join(import.meta.dir, `../../../../../data-test/test-folder-depth-${crypto.randomUUID()}`);
const TOO_DEEP = { status: 400, message: 'Folders can be nested at most 256 levels deep' };

beforeAll(() => {
    mkdirSync(TEST_DIR, { recursive: true });
});

afterAll(() => {
    try {
        rmSync(TEST_DIR, { recursive: true, force: true });
    } catch {}
});

describe('Folders nest at most 256 levels deep', () => {
    let mount: Mount;
    let rootId: string;
    // levels[d] is a folder at depth d, the root at 0.
    const levels: string[] = [];

    beforeAll(async () => {
        mount = await Mount.open(
            'test-owner-depth',
            TEST_DIR,
            createTestMountConfig('test-depth', 'local-key'),
            createGetLocalDatabase(TEST_DIR),
        );
        await mount.init();
        rootId = (await mount.getRootFolder()).id;
        levels.push(rootId);
        for (let depth = 1; depth <= 255; depth++) {
            levels.push(await mount.createFolder(levels[depth - 1]!, `L${depth}`));
        }
    });

    // A folder A with B inside and C inside B: moved or copied, it adds three levels.
    async function threeDeep(name: string): Promise<string> {
        const a = await mount.createFolder(rootId, name);
        const b = await mount.createFolder(a, 'B');
        await mount.createFolder(b, 'C');
        return a;
    }

    test('a folder at depth 256 is created, and a folder or file at 257 is refused', async () => {
        const deepest = await mount.createFolder(levels[255]!, 'L256');
        expect(await rejectionOf(mount.createFolder(deepest, 'L257'))).toMatchObject(TOO_DEEP);
        expect(await rejectionOf(seedFile(mount, deepest, 'f.txt', 'text/plain', 1, Buffer.from('x')))).toMatchObject(
            TOO_DEEP,
        );
        expect(await mount.listFolder(deepest)).toHaveLength(0);
    });

    test('a move whose subtree would end past 256 levels is refused, and one ending at 256 lands', async () => {
        const a = await threeDeep('MoveMe');
        expect(await rejectionOf(mount.updatePath(a, { parentId: levels[254]! }))).toMatchObject(TOO_DEEP);
        expect((await mount.getPath(a))!.parentId).toBe(rootId);

        await mount.updatePath(a, { parentId: levels[253]! });
        expect((await mount.getPath(a))!.parentId).toBe(levels[253]!);
    });

    test('a subtree that ends at 256 levels moves beside or above where it is', async () => {
        const level = (depth: number): string => levels[depth] ?? '';
        const a = await threeDeep('AtTheLimit');
        await mount.updatePath(a, { parentId: level(253) });
        const beside = await mount.createFolder(level(252), 'Beside');
        await mount.updatePath(a, { parentId: beside });
        expect((await mount.getPath(a))?.parentId).toBe(beside);
        const besideDeeper = await mount.createFolder(beside, 'Deeper');
        expect(await rejectionOf(mount.updatePath(a, { parentId: besideDeeper }))).toMatchObject(TOO_DEEP);
        await mount.updatePath(a, { parentId: level(100) });
        expect((await mount.getPath(a))?.parentId).toBe(level(100));
        expect(await rejectionOf(mount.updatePath(a, { parentId: level(254) }))).toMatchObject(TOO_DEEP);
    });

    test('a folder moved into itself or its own subtree is refused', async () => {
        const a = await threeDeep('IntoItself');
        const c = (await mount.resolvePath('/IntoItself/B/C'))?.id ?? '';
        const intoItself = { status: 400, message: 'Cannot move a folder into itself or its own descendant' };
        expect(await rejectionOf(mount.updatePath(a, { parentId: c }))).toMatchObject(intoItself);
        expect(await rejectionOf(mount.updatePath(a, { parentId: a }))).toMatchObject(intoItself);
    });

    test('a copy whose subtree would end past 256 levels is refused and leaves nothing behind', async () => {
        const a = await threeDeep('CopyMe');
        const discard = (pathId: string): Promise<void> => mount.deletePath(pathId);
        const before = await mount.listFolder(levels[254]!);
        expect(
            await rejectionOf(
                mount.copyPath(
                    mount,
                    await mount.listCopy(await mount.getActivePath(a)),
                    levels[254]!,
                    'CopyMe',
                    discard,
                    TEST_ACTOR,
                ),
            ),
        ).toMatchObject(TOO_DEEP);
        expect(await mount.listFolder(levels[254]!)).toEqual(before);
    });
});
