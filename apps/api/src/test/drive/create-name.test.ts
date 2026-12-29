import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DrivePath } from '@workspace/lib/types/drive';
import { getHome } from '../../lib/home/get-home';
import type { Mount } from '../../lib/mount';
import type { TestContext } from '../setup';
import { authedRequest, createTestUserOnStorage, driveGet, drivePost, getTestContext } from '../setup';

const MOUNT = 'default';

// Drive.create appends the type's extension before the mount validates the name, so the stem needs its
// own gate: an empty stem would otherwise land as a bare `.eigendoc` dotfile that renders nameless and
// that the rename route refuses to produce. Same rule the chat rooms route already enforces by hand.
describe('Drive.create stem validation', () => {
    let ctx: TestContext;
    let folderId: string;

    beforeEach(async () => {
        ctx = await getTestContext();
        const rootId = (await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, MOUNT, 'root')).id;
        const folder = await drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            MOUNT,
            `folder/${rootId}`,
            { folderName: `create-name-${crypto.randomUUID()}` },
        );
        folderId = folder.id;
    });

    async function create(fileName: string): Promise<Response> {
        return authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${MOUNT}/folder/${folderId}/create/doc`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ fileName }),
            },
        );
    }

    test('rejects the stems the rename route rejects, before any row is written', async () => {
        for (const stem of ['', '.', '..', 'a/b', `x${String.fromCharCode(0)}y`, '.Trash']) {
            const res = await create(stem);
            expect(res.status).toBe(400);
        }
        const children = await driveGet<DrivePath[]>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            MOUNT,
            `folder/${folderId}`,
        );
        expect(children).toEqual([]);
    });

    test('stores the stem NFC-normalized, matching the rename route', async () => {
        const res = await create('café'.normalize('NFD'));
        expect(res.status).toBe(200);
        const created = (await res.json()) as DrivePath;
        expect(created.name).toBe('café.eigendoc');
    });
});

// A name is checked as the unique index on names compares, with SQLite's LOWER(), which folds ASCII only. So `Ä.txt`
// beside `ä.txt` passes the table, and on `local` the disk decides: a disk that folds case has one file for both
// names, so the write answers 409 and leaves the first file, and a case-sensitive one keeps two files.
describe("names that differ only in a non-ASCII letter's case", () => {
    let home: Awaited<ReturnType<typeof getHome>>;
    let mount: Mount;
    let rootId: string;
    let diskFoldsCase: boolean;

    beforeAll(async () => {
        const user = await createTestUserOnStorage('local-fullnames', 'Accent Case');
        home = await getHome(user.id);
        [mount] = home.drive.getMounts();
        const root = await home.drive.getRootFolder(mount.id);
        if (!root) throw new Error('no root');
        rootId = root.id;
        writeFileSync(join(mount.dataDir, 'probe-Ä'), '');
        diskFoldsCase = existsSync(join(mount.dataDir, 'probe-ä'));
        rmSync(join(mount.dataDir, 'probe-Ä'));
    });

    function upload(parentId: string, name: string, bytes: string): Promise<DrivePath> {
        return home.drive.createFileFromData(mount.id, parentId, name, 'text/plain', Buffer.from(bytes), home.user);
    }

    // A file named `Ä.txt` holding `second`, in a folder of its own.
    async function elsewhere(): Promise<DrivePath> {
        const source = await home.drive.createFolder(mount.id, rootId, crypto.randomUUID(), home.user);
        return upload(source.id, 'Ä.txt', 'second');
    }

    // Each puts a file named `Ä.txt` holding `second` into a folder that holds `ä.txt`. The restore's twin is
    // trashed from that folder before `ä.txt` lands.
    const writes: Record<string, (folderId: string, trashedId: string) => Promise<unknown>> = {
        create: (folderId) => upload(folderId, 'Ä.txt', 'second'),
        copy: async (folderId) =>
            home.drive.receiveCopy(mount.id, folderId, mount, await elsewhere(), home.user, undefined, { spent: 0 }),
        rename: async (folderId) => {
            const other = await upload(folderId, 'other.txt', 'second');
            return home.drive.renamePath(mount.id, other.id, 'Ä.txt', home.user);
        },
        move: async (folderId) => home.drive.movePath(mount.id, (await elsewhere()).id, folderId, home.user),
        restore: (_, trashedId) => home.drive.restorePath(mount.id, trashedId, home.user),
    };

    test.each(Object.keys(writes))('a %s of Ä.txt beside ä.txt follows the disk', async (kind) => {
        const folder = await home.drive.createFolder(mount.id, rootId, `twins-${kind}`, home.user);
        const trashed = await upload(folder.id, 'Ä.txt', 'second');
        await home.drive.deletePath(mount.id, trashed.id, home.user);
        const first = await upload(folder.id, 'ä.txt', 'first');

        const outcome = await writes[kind](folder.id, trashed.id).then(
            () => 200,
            (e: { status: number }) => e.status,
        );

        const twins = (await home.drive.getFolderContents(mount.id, folder.id)).filter(
            (p) => p.name.toLowerCase() === 'ä.txt',
        );
        expect(await (await home.drive.downloadFile(mount.id, first.id))?.text()).toBe('first');
        if (diskFoldsCase) {
            expect(outcome).toBe(409);
            expect(twins.map((p) => p.name)).toEqual(['ä.txt']);
        } else {
            expect(outcome).toBe(200);
            expect(twins.map((p) => p.name).sort()).toEqual(['Ä.txt', 'ä.txt']);
            const twin = twins.find((p) => p.name === 'Ä.txt');
            expect(twin && (await (await home.drive.downloadFile(mount.id, twin.id))?.text())).toBe('second');
        }
    });
});
