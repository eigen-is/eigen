import { afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { MAX_BULK_IDS } from '@workspace/lib/constants/bulk';
import { teamOwnerId } from '@workspace/lib/types';
import type { DrivePath } from '@workspace/lib/types/drive';
import { getServerConfig } from '../../lib/config/server-config';
import { getServerSettings, updateServerSettings } from '../../lib/config/server-settings';
import { eventLoopTurn } from '../../lib/core';
import { openZip } from '../../lib/core/zip';
import type { Home } from '../../lib/home';
import { getHome } from '../../lib/home';
import { evictHome } from '../../lib/home/get-home';
import type { Mount } from '../../lib/mount';
import { deleteUserCompletely } from '../../lib/user/delete-user';
import type { FakeS3Mount } from '../fault-storage-helpers';
import {
    createFakeS3Mount,
    passStorageDeadline,
    removeFakeS3Mount,
    STALL_BOUND_MS,
    settlesWithin,
} from '../fault-storage-helpers';
import { overwriteFile, seedFile } from '../mount-test-helpers';
import { rejectionOf } from '../rejection-test-helpers';
import type { TestContext, TestUser } from '../setup';
import {
    addMember,
    addTeamMount,
    app,
    assertJson,
    authedRequest,
    call,
    capUserDrive,
    countLoopTurns,
    createTeam,
    createTestGuest,
    createTestUserOnStorage,
    driveDeleteForever,
    driveGet,
    driveGetList,
    driveMove,
    drivePost,
    drivePut,
    driveTrash,
    driveUpload,
    eventually,
    findOrFail,
    firstMountId,
    getTestContext,
    present,
    TEST_DATA_DIR,
} from '../setup';
import { runSlow } from '../test-env';

const NOTE = 'Not in this zip.txt';
const AN_EIGEN_DOCUMENT = 'an Eigen document. Open it and use Download to save it as a file.';
const GONE = 'removed or no longer shared with you.';
const SQLITE_HEADER = 'SQLite format 3';

// Past what a stream and a socket hold between them, so a download nobody reads can't finish.
const BIG_BYTES = 24 * 1024 * 1024;

let ctx: TestContext;

beforeAll(async () => {
    ctx = await getTestContext();
});

afterEach(() => mock.restore());

// A drive with a fresh folder at its top, which each test fills itself.
class Place {
    public constructor(
        public readonly token: string,
        public readonly ownerId: string,
        public readonly mountId: string,
        public readonly root: DrivePath,
    ) {}

    public static async of(user: TestUser, ownerId = user.id, mountId?: string): Promise<Place> {
        const id = mountId ?? (await firstMountId(user.sessionToken, ownerId));
        return new Place(user.sessionToken, ownerId, id, await driveGet(user.sessionToken, ownerId, id, 'root'));
    }

    public folder(parent: DrivePath, folderName: string): Promise<DrivePath> {
        return drivePost(this.token, this.ownerId, this.mountId, `folder/${parent.id}`, { folderName });
    }

    public fresh(): Promise<DrivePath> {
        return this.folder(this.root, `zip-${crypto.randomUUID()}`);
    }

    public document(parent: DrivePath, type: string, fileName: string): Promise<DrivePath> {
        return drivePost(this.token, this.ownerId, this.mountId, `folder/${parent.id}/create/${type}`, { fileName });
    }

    public file(parent: DrivePath, name: string, body = name): Promise<DrivePath> {
        return driveUpload(this.token, this.ownerId, this.mountId, parent.id, new File([body], name));
    }

    public async share(path: DrivePath, body: object): Promise<void> {
        await drivePut(this.token, this.ownerId, this.mountId, `path/${path.id}/acl`, { ...body });
    }

    public list(path: DrivePath): Promise<DrivePath[]> {
        return driveGetList(this.token, this.ownerId, this.mountId, `folder/${path.id}`);
    }

    public async trash(...paths: DrivePath[]): Promise<void> {
        await assertJson(
            await driveTrash(
                this.token,
                this.ownerId,
                this.mountId,
                paths.map(({ id }) => id),
            ),
        );
    }

    public async move(path: DrivePath, to: DrivePath): Promise<void> {
        await assertJson(await driveMove(this.token, this.ownerId, this.mountId, [path.id], to.id));
    }

    public async rename(path: DrivePath, newName: string): Promise<void> {
        await drivePut(this.token, this.ownerId, this.mountId, `path/${path.id}/rename`, { newName });
    }

    public get url(): string {
        return `/drive/${this.ownerId}/${this.mountId}/path/download`;
    }

    // As `token`, or as a visitor without a login.
    public zip(paths: readonly { id: string }[], token: string | null = this.token): Promise<Response> {
        const init = { method: 'POST', body: new URLSearchParams({ ids: paths.map(({ id }) => id).join(',') }) };
        return token === null
            ? app.handle(new Request(`http://localhost${this.url}`, init))
            : authedRequest(token, this.url, init);
    }

    public compress(paths: readonly { id: string }[], token = this.token): Promise<Response> {
        return authedRequest(token, `/drive/${this.ownerId}/${this.mountId}/path/compress`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ids: paths.map(({ id }) => id) }),
        });
    }

    // What a stored zip holds, read back as a user downloads it.
    public async stored({ id }: DrivePath): Promise<Record<string, string>> {
        const res = await authedRequest(this.token, `/drive/${this.ownerId}/${this.mountId}/file/${id}/download`);
        return (await unzip(res)).files;
    }

    public async names(path: DrivePath): Promise<string[]> {
        return (await this.list(path)).map(({ name }) => name).sort();
    }
}

const reader = (ref: string) => ({ add: [{ id: ref, read: true, write: false }] });

// Every entry with its text, and the whole archive as text, for what must be nowhere in it.
async function unzip(res: Response): Promise<{ files: Record<string, string>; raw: string }> {
    expect(res.status).toBe(200);
    const bytes = await res.bytes();
    const zip = openZip(bytes);
    const textOf = (name: string) => new TextDecoder().decode(zip.read(name));
    return {
        files: Object.fromEntries(zip.names().map((name) => [name, textOf(name)])),
        raw: Buffer.from(bytes).toString('latin1'),
    };
}

const noteOf = (...lines: string[]) => `Not in this zip:\n\n${lines.join('\n')}\n`;

function fileNameOf(res: Response): string {
    return res.headers.get('content-disposition') ?? '';
}

// Runs `act` once the walk has the folder's listing and before it reads anything in it.
function afterListing(home: Home, folder: DrivePath, act: () => Promise<unknown>): void {
    const list = home.drive.getFolderContents.bind(home.drive);
    spyOn(home.drive, 'getFolderContents').mockImplementation(async (mountId, pathId) => {
        const children = await list(mountId, pathId);
        if (pathId === folder.id) await act();
        return children;
    });
}

// The downloads that hold the home: the holders that asked to hear of its close.
function countDownloads(home: Home): { open: number; taken: number } {
    const count = { open: 0, taken: 0 };
    const hold = home.hold.bind(home);
    spyOn(home, 'hold').mockImplementation((onClosing) => {
        const release = hold(onClosing);
        if (!onClosing) return release;
        count.open++;
        count.taken++;
        let released = false;
        return () => {
            if (!released) count.open--;
            released = true;
            release();
        };
    });
    return count;
}

describe('what goes in', () => {
    let alice: Place;

    beforeAll(async () => {
        alice = await Place.of(ctx.alice.user);
    });

    test('a folder with all it holds, under its own name', async () => {
        const photos = await alice.folder(await alice.fresh(), 'Photos');
        const trip = await alice.folder(photos, 'Trip');
        await alice.folder(photos, 'Empty');
        await alice.file(photos, 'a.txt', 'first');
        await alice.file(trip, 'b.txt', 'second');
        const res = await alice.zip([photos]);
        expect(res.headers.get('content-type')).toBe('application/zip');
        expect(res.headers.get('cache-control')).toBe('private, no-store');
        expect(fileNameOf(res)).toBe('attachment; filename="Photos.zip"');
        expect((await unzip(res)).files).toEqual({
            'Photos/': '',
            'Photos/Empty/': '',
            'Photos/Trip/': '',
            'Photos/Trip/b.txt': 'second',
            'Photos/a.txt': 'first',
        });
    });

    test('names in another script and with an emoji, in the zip and in its own name', async () => {
        const folder = await alice.folder(await alice.fresh(), 'Фото 🎉');
        await alice.file(folder, 'été.txt', 'x');
        const res = await alice.zip([folder]);
        expect(fileNameOf(res)).toContain(`filename*=UTF-8''${encodeURIComponent('Фото 🎉.zip')}`);
        expect(Object.keys((await unzip(res)).files).sort()).toEqual(['Фото 🎉/', 'Фото 🎉/été.txt']);
    });

    test('a selection is named after the folder it is in', async () => {
        const folder = await alice.folder(await alice.fresh(), 'Work');
        const picks = [await alice.file(folder, 'a.txt'), await alice.file(folder, 'b.txt')];
        const res = await alice.zip(picks);
        expect(fileNameOf(res)).toBe('attachment; filename="Work.zip"');
        expect((await unzip(res)).files).toEqual({ 'a.txt': 'a.txt', 'b.txt': 'b.txt' });
    });

    test('a selection at the top of the drive is named after the root folder', async () => {
        const res = await alice.zip([await alice.fresh(), await alice.fresh()]);
        expect(fileNameOf(res)).toBe(`attachment; filename="${alice.root.name}.zip"`);
        await res.body?.cancel();
    });

    test('a selection from several folders is named Download', async () => {
        const [one, two] = [await alice.fresh(), await alice.fresh()];
        const res = await alice.zip([await alice.file(one, 'a.txt'), await alice.file(two, 'b.txt')]);
        expect(fileNameOf(res)).toBe('attachment; filename="Download.zip"');
        await res.body?.cancel();
    });

    test('a pick inside a picked folder, and an id sent twice, go in once', async () => {
        const outer = await alice.folder(await alice.fresh(), 'Outer');
        const inner = await alice.folder(outer, 'Inner');
        const file = await alice.file(inner, 'a.txt');
        const res = await alice.zip([file, outer, inner, outer]);
        expect(fileNameOf(res)).toBe('attachment; filename="Outer.zip"');
        expect(Object.keys((await unzip(res)).files).sort()).toEqual(['Outer/', 'Outer/Inner/', 'Outer/Inner/a.txt']);
    });

    // The walk never goes into a document, so its folder doesn't bring this file.
    test('a pick inside a document goes in beside the folder the document is in', async () => {
        const outer = await alice.folder(await alice.fresh(), 'Outer');
        const doc = await alice.document(outer, 'doc', 'Plan');
        const media = findOrFail(await alice.list(doc), (child) => child.name === 'media');
        const picture = await alice.file(media, 'picture.txt');
        for (const picks of [
            [outer, picture],
            [outer, doc, picture],
        ]) {
            const { files } = await unzip(await alice.zip(picks));
            expect(files).toEqual({
                'Outer/': '',
                'picture.txt': 'picture.txt',
                [NOTE]: noteOf(`Outer/Plan: ${AN_EIGEN_DOCUMENT}`),
            });
        }
    });

    test('picks with one name are numbered, whatever their case, and none takes the name of the note', async () => {
        const [one, two, three] = [await alice.fresh(), await alice.fresh(), await alice.fresh()];
        const { files } = await unzip(
            await alice.zip([
                await alice.file(one, 'a.txt', '1'),
                await alice.file(two, 'A.txt', '2'),
                await alice.file(three, 'a.txt', '3'),
                await alice.file(one, NOTE, 'mine'),
                await alice.document(one, 'doc', 'Plan'),
            ]),
        );
        expect(files).toEqual({
            'a.txt': '1',
            'a (2).txt': '2',
            'a (3).txt': '3',
            'Not in this zip (2).txt': 'mine',
            [NOTE]: noteOf(`Plan: ${AN_EIGEN_DOCUMENT}`),
        });
    });

    test('picks whose names end in a large number are numbered on from it', async () => {
        const names = ['Scan (20240101).pdf', 'Scan (20240102).pdf', 'Scan (20240103).pdf'];
        const picks: DrivePath[] = [];
        for (const folder of [await alice.fresh(), await alice.fresh()]) {
            for (const name of names) picks.push(await alice.file(folder, name));
        }
        expect(Object.keys((await unzip(await alice.zip(picks))).files)).toEqual([
            ...names,
            'Scan (20240104).pdf',
            'Scan (20240105).pdf',
            'Scan (20240106).pdf',
        ]);
    });

    test('documents, boards and chats are named in the note, and no byte of them goes in', async () => {
        const folder = await alice.folder(await alice.fresh(), 'Photos');
        await alice.document(folder, 'doc', 'Plan');
        await alice.document(folder, 'stickies', 'Board');
        await alice.document(folder, 'chat', 'Team chat');
        const { files, raw } = await unzip(await alice.zip([folder]));
        expect(Object.keys(files).sort()).toEqual([NOTE, 'Photos/']);
        const [title, blank, ...lines] = files[NOTE].trimEnd().split('\n');
        expect([title, blank]).toEqual(['Not in this zip:', '']);
        expect(lines.sort()).toEqual([
            "Photos/Board: this can't be downloaded.",
            `Photos/Plan: ${AN_EIGEN_DOCUMENT}`,
            "Photos/Team chat: this can't be downloaded.",
        ]);
        expect(raw).not.toContain(SQLITE_HEADER);
    });

    test('a path past 900 bytes is named in the note with all below it, and the rest goes in', async () => {
        let deepest = await alice.folder(await alice.fresh(), 'Top');
        const top = deepest;
        for (const letter of ['a', 'b', 'c']) deepest = await alice.folder(deepest, letter.repeat(250));
        // Two bytes a letter, as the limit counts bytes.
        const room =
            900 - Buffer.byteLength(`${['Top', 'a'.repeat(250), 'b'.repeat(250), 'c'.repeat(250)].join('/')}/`);
        const fits = `${'é'.repeat(Math.floor(room / 2))}${'x'.repeat(room % 2)}`;
        await alice.file(deepest, fits, 'fits');
        await alice.file(deepest, `${fits}x`, 'long');
        await alice.file(await alice.folder(deepest, 'y'.repeat(200)), 'below.txt', 'below');
        const { files, raw } = await unzip(await alice.zip([top]));
        const path = `Top/${'a'.repeat(250)}/${'b'.repeat(250)}/${'c'.repeat(250)}`;
        expect(files[`${path}/${fits}`]).toBe('fits');
        expect(Object.keys(files)).toHaveLength(4 + 2);
        expect(files[NOTE].trimEnd().split('\n').slice(2).sort()).toEqual(
            [
                `${path}/${fits}x: its path is too long for a zip.`,
                `${path}/${'y'.repeat(200)}: its path is too long for a zip, and so is everything in it.`,
            ].sort(),
        );
        expect(raw).not.toContain('below');
    });

    // Nothing else in this walk waits for I/O, so without its own turns it would hold the event loop.
    test('the event loop turns between one folder and the next', async () => {
        const folder = await alice.fresh();
        for (const name of ['a', 'b', 'c', 'd']) await alice.folder(folder, name);
        const { drive } = await getHome(alice.ownerId);
        const turns = countLoopTurns();
        const samples: number[] = [];
        const list = drive.getFolderContents.bind(drive);
        spyOn(drive, 'getFolderContents').mockImplementation((mountId, pathId) => {
            samples.push(turns.read());
            return list(mountId, pathId);
        });
        try {
            await unzip(await alice.zip([folder]));
        } finally {
            turns.stop();
        }
        expect(samples).toHaveLength(5);
        expect(new Set(samples).size).toBe(5);
    });

    test('more ids than a bulk takes answer 422', async () => {
        const ids = Array.from({ length: MAX_BULK_IDS + 1 }, (_, index) => ({ id: `${index}` }));
        expect((await alice.zip(ids)).status).toBe(422);
    });
});

describe('who gets what', () => {
    let alice: Place;

    beforeAll(async () => {
        alice = await Place.of(ctx.alice.user);
    });

    test('a sharee never learns the name of the folder above what is shared', async () => {
        const closed = await alice.folder(await alice.fresh(), 'Secret plans');
        const shared = [await alice.file(closed, 'a.txt'), await alice.file(closed, 'b.txt')];
        const hidden = await alice.file(closed, 'hidden.txt', 'hidden bytes');
        for (const path of shared) await alice.share(path, reader(ctx.bob.user.id));
        const res = await alice.zip([...shared, hidden], ctx.bob.user.sessionToken);
        expect(fileNameOf(res)).toBe('attachment; filename="Download.zip"');
        const { files, raw } = await unzip(res);
        expect(files).toEqual({ 'a.txt': 'a.txt', 'b.txt': 'b.txt', [NOTE]: noteOf("1 item you can't open.") });
        expect(raw).not.toContain('Secret plans');
        expect(raw).not.toContain('hidden');
    });

    test('a folder shared inside a private one goes in under its own name alone', async () => {
        const closed = await alice.folder(await alice.fresh(), 'Secret plans');
        const shared = await alice.folder(closed, 'Shared');
        await alice.file(shared, 'a.txt');
        await alice.share(shared, reader(ctx.bob.user.id));
        const { files, raw } = await unzip(await alice.zip([shared], ctx.bob.user.sessionToken));
        expect(files).toEqual({ 'Shared/': '', 'Shared/a.txt': 'a.txt' });
        expect(raw).not.toContain('Secret plans');
        expect((await alice.zip([closed], ctx.bob.user.sessionToken)).status).toBe(403);
    });

    test('picks nobody may open answer 403 in plain text, and hold no home', async () => {
        const paths = [await alice.fresh(), await alice.fresh()];
        const downloads = countDownloads(await getHome(alice.ownerId));
        const res = await alice.zip(paths, ctx.bob.user.sessionToken);
        expect(res.status).toBe(403);
        expect(await res.text()).toBe('No read permission');
        expect(downloads.taken).toBe(0);
    });

    test('a pick in the trash is counted and not named, and alone it answers 404', async () => {
        const folder = await alice.fresh();
        const [kept, trashed, gone] = [
            await alice.file(folder, 'kept.txt'),
            await alice.file(folder, 'trashed.txt'),
            await alice.file(folder, 'gone.txt'),
        ];
        await alice.trash(trashed, gone);
        await driveDeleteForever(alice.token, alice.ownerId, alice.mountId, [gone.id]);
        const { files } = await unzip(await alice.zip([trashed, kept, gone]));
        expect(files).toEqual({ 'kept.txt': 'kept.txt', [NOTE]: noteOf("2 items you can't open.") });
        expect((await alice.zip([trashed])).status).toBe(404);
        expect(Object.keys((await unzip(await alice.zip([folder]))).files)).toEqual([
            `${folder.name}/`,
            `${folder.name}/kept.txt`,
        ]);
    });

    test('a sharee gets nothing from the trash, nor from a folder in it', async () => {
        const folder = await alice.fresh();
        const file = await alice.file(folder, 'a.txt');
        await alice.share(folder, reader(ctx.bob.user.id));
        await alice.trash(folder);
        expect((await alice.zip([folder], ctx.bob.user.sessionToken)).status).toBe(403);
        expect((await alice.zip([file], ctx.bob.user.sessionToken)).status).toBe(403);
    });

    test('a guest gets what is shared with their address, and no more', async () => {
        const guest = await createTestGuest('Zip Guest');
        const [shared, closed] = [await alice.fresh(), await alice.fresh()];
        await alice.file(shared, 'a.txt');
        await alice.share(shared, reader(guest.email));
        const { files } = await unzip(await alice.zip([shared, closed], guest.sessionToken));
        expect(Object.keys(files).sort()).toEqual([NOTE, `${shared.name}/`, `${shared.name}/a.txt`].sort());
    });

    test('a member of the team gets a folder of the team drive, and anyone else a 403', async () => {
        const orgId = present(getServerConfig()?.orgId, 'the org');
        const teamId = await createTeam(ctx, orgId, `Zip ${crypto.randomUUID()}`);
        await call(ctx.alice.user, 'POST', '/auth/organization/set-active', { organizationId: orgId });
        await addMember(ctx, teamId, ctx.alice.user.id);
        await addMember(ctx, teamId, ctx.bob.user.id);
        await addTeamMount(ctx, teamId, 'Zip drive');
        const team = await Place.of(ctx.alice.user, teamOwnerId(teamId));
        const folder = await team.fresh();
        await team.file(folder, 'a.txt');
        const { files } = await unzip(await team.zip([folder], ctx.bob.user.sessionToken));
        expect(files[`${folder.name}/a.txt`]).toBe('a.txt');
        expect((await team.zip([folder], ctx.charlie.user.sessionToken)).status).toBe(403);
    });

    describe('through a public link', () => {
        afterEach(() => updateServerSettings({ sharing: { publicLinks: true } }));

        test('a visitor gets the folder, and never hears of the chat in it or the folder above it', async () => {
            const closed = await alice.folder(await alice.fresh(), 'Secret plans');
            const open = await alice.folder(closed, 'Open');
            const sub = await alice.folder(open, 'Sub');
            await alice.file(sub, 'a.txt');
            await alice.document(open, 'doc', 'Plan');
            await alice.document(open, 'chat', 'Gossip');
            const beside = await alice.file(closed, 'beside.txt');
            await alice.share(open, { visibility: 'link' });

            const { files, raw } = await unzip(await alice.zip([open, beside], null));
            expect(files).toEqual({
                'Open/': '',
                'Open/Sub/': '',
                'Open/Sub/a.txt': 'a.txt',
                [NOTE]: noteOf(`Open/Plan: ${AN_EIGEN_DOCUMENT}`, "1 item you can't open."),
            });
            for (const secret of ['Gossip', 'Secret plans', 'beside']) expect(raw).not.toContain(secret);

            const inOpen = await alice.zip([sub, await alice.file(open, 'b.txt')], null);
            expect(fileNameOf(inOpen)).toBe('attachment; filename="Open.zip"');
            await inOpen.body?.cancel();
            const two = [await alice.file(closed, 'c.txt'), await alice.file(closed, 'd.txt')];
            for (const path of two) await alice.share(path, { visibility: 'link' });
            const inClosed = await alice.zip(two, null);
            expect(fileNameOf(inClosed)).toBe('attachment; filename="Download.zip"');
            await inClosed.body?.cancel();
        });

        test('a visitor gets nothing while public links are off', async () => {
            const open = await alice.fresh();
            await alice.share(open, { visibility: 'link' });
            await updateServerSettings({ sharing: { publicLinks: false } });
            const res = await alice.zip([open], null);
            expect(res.status).toBe(403);
            expect(await res.text()).toBe('No read permission');
        });

        // A version keeps text an author deleted, so only someone who has the document by name reads one.
        test('a versions folder and a raw database give a reader through a link no database', async () => {
            const open = await alice.fresh();
            const doc = await alice.document(open, 'doc', 'Plan');
            await drivePost(alice.token, alice.ownerId, alice.mountId, `file/${doc.id}/versions/save`, {});
            const parts = await alice.list(doc);
            const versions = findOrFail(parts, (child) => child.name === 'versions');
            const data = findOrFail(parts, (child) => child.name === 'data.db');
            await alice.share(open, { visibility: 'link' });

            const own = await unzip(await alice.zip([versions]));
            expect(own.raw).toContain(SQLITE_HEADER);
            const linked = await unzip(await alice.zip([versions, data], ctx.bob.user.sessionToken));
            expect(linked.files).toEqual({ 'versions/': '', [NOTE]: noteOf("1 item you can't open.") });
            expect(linked.raw).not.toContain(SQLITE_HEADER);
            expect((await alice.zip([versions, data], null)).status).toBe(403);
        });
    });

    describe('access that ends during a download', () => {
        afterEach(() => updateServerSettings({ sharing: { publicLinks: true } }));

        const withdraw = (open: DrivePath) => alice.share(open, { remove: [ctx.bob.user.id] });
        const makePrivate = (open: DrivePath) => alice.share(open, { visibility: 'private' });
        const switchOff = () => updateServerSettings({ sharing: { publicLinks: false } });
        const moveAway = async (_open: DrivePath, file: DrivePath) => alice.move(file, await alice.fresh());

        test.each([
            ['a share withdrawn', 'a sharee', withdraw],
            ['a file moved to a private folder', 'a sharee', moveAway],
            ['a file moved to a private folder', 'a visitor', moveAway],
            ['a link set to private', 'a reader through the link', makePrivate],
            ['a link set to private', 'a visitor', makePrivate],
            ['public links switched off', 'a reader through the link', switchOff],
            ['public links switched off', 'a visitor', switchOff],
        ] as const)('%s keeps a file already listed from %s', async (_, who, end) => {
            const home = await getHome(alice.ownerId);
            const open = await alice.folder(await alice.fresh(), 'Open');
            const file = await alice.file(open, 'a.txt', 'written before');
            await alice.share(open, who === 'a sharee' ? reader(ctx.bob.user.id) : { visibility: 'link' });
            const mount = findOrFail(home.drive.getMounts(), ({ id }) => id === alice.mountId);
            afterListing(home, open, async () => {
                await end(open, file);
                await overwriteFile(mount, file.id, Buffer.from('written after'));
            });
            const res = await alice.zip([open], who === 'a visitor' ? null : ctx.bob.user.sessionToken);
            const { files, raw } = await unzip(res);
            expect(files).toEqual({ 'Open/': '', [NOTE]: noteOf(`Open/a.txt: ${GONE}`) });
            expect(raw).not.toContain('written');
        });

        test.each([
            ['a share withdrawn', 'a sharee', withdraw],
            ['public links switched off', 'a visitor', switchOff],
        ] as const)('%s closes the folders the download has not reached to %s', async (_, who, end) => {
            const open = await alice.folder(await alice.fresh(), 'Open');
            const sub = await alice.folder(open, 'Sub');
            await alice.file(sub, 'secret.txt');
            await alice.share(open, who === 'a sharee' ? reader(ctx.bob.user.id) : { visibility: 'link' });
            afterListing(await getHome(alice.ownerId), open, () => end(open));
            const { files, raw } = await unzip(
                await alice.zip([open], who === 'a visitor' ? null : ctx.bob.user.sessionToken),
            );
            expect(files).toEqual({ 'Open/': '', [NOTE]: noteOf(`Open/Sub: ${GONE}`) });
            expect(raw).not.toContain('secret');
        });

        const signOut = async ({ sessionToken }: TestUser) => {
            expect((await authedRequest(sessionToken, '/auth/sign-out', { method: 'POST' })).status).toBe(200);
        };
        const deleteAccount = ({ id }: TestUser) => deleteUserCompletely(id);

        test.each([
            ['a sign-out', 'a sharee', signOut],
            ['a deleted account', 'a sharee', deleteAccount],
            ['a sign-out', 'the owner', signOut],
        ] as const)('%s ends the download of %s with an error', async (_, who, end) => {
            const user = await createTestUserOnStorage('local-id', 'Zip Session');
            const place = who === 'the owner' ? await Place.of(user) : alice;
            const home = await getHome(place.ownerId);
            const open = await place.folder(await place.fresh(), 'Open');
            const file = await place.file(open, 'a.txt', 'written before');
            if (who === 'a sharee') await place.share(open, reader(user.id));
            const mount = findOrFail(home.drive.getMounts(), ({ id }) => id === place.mountId);
            afterListing(home, open, async () => {
                await end(user);
                await overwriteFile(mount, file.id, Buffer.from('written after'));
            });
            const downloads = countDownloads(home);
            const body = present((await place.zip([open], user.sessionToken)).body, 'a body').getReader();
            let sent = '';
            const readAll = async () => {
                for (let next = await body.read(); !next.done; next = await body.read()) {
                    sent += Buffer.from(next.value).toString('latin1');
                }
            };
            expect(await rejectionOf(readAll())).toMatchObject({ status: 401 });
            expect(sent).toContain('Open/');
            expect(sent).not.toContain('a.txt');
            expect(sent).not.toContain('written');
            expect(downloads).toEqual({ open: 0, taken: 1 });
        });

        test('a sign-out of the owner leaves the download of a visitor whole', async () => {
            const owner = await createTestUserOnStorage('local-id', 'Zip Session');
            const place = await Place.of(owner);
            const open = await place.folder(await place.fresh(), 'Open');
            await place.file(open, 'a.txt');
            await place.share(open, { visibility: 'link' });
            afterListing(await getHome(place.ownerId), open, () => signOut(owner));
            const { files } = await unzip(await place.zip([open], null));
            expect(files).toEqual({ 'Open/': '', 'Open/a.txt': 'a.txt' });
        });
    });

    test.each([
        ['the owner', 'is named', false],
        ['the owner', 'sends no file beside it in twice', true],
        ['a sharee', 'is named', false],
        ['a sharee', 'sends no file beside it in twice', true],
        ['a visitor', 'is named', false],
        ['a visitor', 'sends no file beside it in twice', true],
    ])('a pick of %s that goes for good while the picks are compared %s', async (who, _, withFolder) => {
        const open = await alice.folder(await alice.fresh(), 'Open');
        const [gone, kept] = [await alice.file(open, 'gone.txt'), await alice.file(open, 'kept.txt')];
        await alice.share(open, who === 'a visitor' ? { visibility: 'link' } : reader(ctx.bob.user.id));
        const { drive } = await getHome(alice.ownerId);
        const resolve = drive.resolveFile.bind(drive);
        spyOn(drive, 'resolveFile').mockImplementation(async (mountId, pathId) => {
            const found = await resolve(mountId, pathId);
            if (pathId === gone.id) {
                await alice.trash(gone);
                await driveDeleteForever(alice.token, alice.ownerId, alice.mountId, [gone.id]);
            }
            return found;
        });
        const picks = [gone, kept, ...(withFolder ? [open] : [])];
        const signedIn = who === 'the owner' ? alice.token : ctx.bob.user.sessionToken;
        const { files } = await unzip(await alice.zip(picks, who === 'a visitor' ? null : signedIn));
        expect(files).toEqual(
            withFolder
                ? { 'Open/': '', 'Open/kept.txt': 'kept.txt' }
                : { 'kept.txt': 'kept.txt', [NOTE]: noteOf(`gone.txt: ${GONE}`) },
        );
    });
});

describe.each(['local-fullnames', 'local-id'] as const)('on a %s drive', (storageType) => {
    let place: Place;
    let home: Home;
    let mount: Mount;

    beforeAll(async () => {
        place = await Place.of(await createTestUserOnStorage(storageType, 'Zip'));
        home = await getHome(place.ownerId);
        mount = home.drive.getMounts()[0];
    });

    test('what goes into the trash or for good during the download is named in the note', async () => {
        const folder = await place.folder(await place.fresh(), 'Photos');
        const kept = await place.file(folder, 'kept.txt');
        const sub = await place.folder(folder, 'Sub');
        await place.file(sub, 'a.txt');
        const trashed = await place.file(folder, 'trashed.txt');
        const gone = await place.file(folder, 'gone.txt');
        afterListing(home, folder, async () => {
            await place.trash(sub, trashed, gone);
            await driveDeleteForever(place.token, place.ownerId, place.mountId, [gone.id]);
        });
        const { files } = await unzip(await place.zip([folder]));
        expect(Object.keys(files).sort()).toEqual([NOTE, 'Photos/', `Photos/${kept.name}`]);
        expect(files[NOTE].trimEnd().split('\n').slice(2).sort()).toEqual([
            `Photos/Sub: ${GONE}`,
            `Photos/gone.txt: ${GONE}`,
            `Photos/trashed.txt: ${GONE}`,
        ]);
    });

    test('a file whose bytes are missing is named, and an empty one goes in empty', async () => {
        const folder = await place.folder(await place.fresh(), 'Photos');
        await place.file(folder, 'kept.txt');
        const lost = await place.file(folder, 'lost.txt');
        await mount.storage.delete(await mount.getStorageKey(lost.id));
        // A row made without bytes, as its object never came.
        await mount.touchFile(folder.id, 'empty.txt', 'text/plain');
        const { files } = await unzip(await place.zip([folder]));
        expect(files).toEqual({
            'Photos/': '',
            'Photos/kept.txt': 'kept.txt',
            'Photos/empty.txt': '',
            [NOTE]: noteOf('Photos/lost.txt: its contents are missing on the server.'),
        });
    });

    test('a drive that has none of its bytes ends the download with an error', async () => {
        const folder = await place.fresh();
        await mount.touchFile(folder.id, 'empty.txt', 'text/plain');
        for (const name of ['a.txt', 'b.txt']) {
            const file = await place.file(folder, name);
            await mount.storage.delete(await mount.getStorageKey(file.id));
        }
        expect(await rejectionOf((await place.zip([folder])).bytes())).toMatchObject({ status: 503 });
    });

    test('a rename of the folder after its listing loses no file', async () => {
        const folder = await place.fresh();
        await place.file(folder, 'a.txt', 'kept');
        afterListing(home, folder, () => place.rename(folder, `renamed-${crypto.randomUUID()}`));
        const { files } = await unzip(await place.zip([folder]));
        expect(files).toEqual({ [`${folder.name}/`]: '', [`${folder.name}/a.txt`]: 'kept' });
    });

    test('a rename between finding a file and opening it loses no file', async () => {
        const folder = await place.fresh();
        const file = await place.file(folder, 'a.txt', 'kept');
        const keyOf = mount.getStorageKey.bind(mount);
        let renamed: Promise<void> | undefined;
        spyOn(mount, 'getStorageKey').mockImplementation(async (pathId) => {
            const key = await keyOf(pathId);
            if (pathId === file.id && !renamed) {
                renamed = place.rename(folder, `renamed-${crypto.randomUUID()}`);
                // On a drive by name the rename waits for the open.
                await settlesWithin([renamed], STALL_BOUND_MS);
            }
            return key;
        });
        const { files } = await unzip(await place.zip([folder]));
        await renamed;
        expect(files[`${folder.name}/a.txt`]).toBe('kept');
    });

    test('a paused download keeps no rename waiting, and its open file stays whole', async () => {
        const folder = await place.fresh();
        const bytes = new Uint8Array(BIG_BYTES).fill(7);
        await seedFile(mount, folder.id, 'big.bin', 'application/octet-stream', bytes.length, bytes);
        const body = present((await place.zip([folder])).body, 'a body').getReader();
        const chunks: Uint8Array[] = [];
        // The folder's header, the file's header and its first bytes.
        for (let i = 0; i < 3; i++) chunks.push(present((await body.read()).value, 'a chunk'));
        const renamed = place.rename(folder, `renamed-${crypto.randomUUID()}`);
        expect(await settlesWithin([renamed], 10 * STALL_BOUND_MS)).toBe(true);
        for (let next = await body.read(); !next.done; next = await body.read()) chunks.push(next.value);
        expect(openZip(Buffer.concat(chunks)).entry(`${folder.name}/big.bin`)).toMatchObject({
            size: bytes.length,
            crc32: Bun.hash.crc32(bytes),
        });
    });
});

describe('Compress', () => {
    let alice: Place;

    beforeAll(async () => {
        alice = await Place.of(ctx.alice.user);
    });

    test('a folder lands beside itself as a zip of all it holds', async () => {
        const parent = await alice.fresh();
        const photos = await alice.folder(parent, 'Photos');
        await alice.file(await alice.folder(photos, 'Trip'), 'b.txt', 'second');
        const zip = await assertJson<DrivePath>(await alice.compress([photos]));
        expect(zip).toMatchObject({ name: 'Photos.zip', parentId: parent.id, mimeType: 'application/zip' });
        expect(await alice.stored(zip)).toEqual({ 'Photos/': '', 'Photos/Trip/': '', 'Photos/Trip/b.txt': 'second' });
        expect(await alice.names(parent)).toEqual(['Photos', 'Photos.zip']);
    });

    test('a file keeps its extension, and a name too long for .zip is cut', async () => {
        const parent = await alice.fresh();
        const long = 'x'.repeat(255);
        for (const [name, expected] of [
            ['photo.jpg', 'photo.jpg.zip'],
            [long, `${'x'.repeat(251)}.zip`],
        ]) {
            const zip = await assertJson<DrivePath>(await alice.compress([await alice.file(parent, name, 'x')]));
            expect(zip.name).toBe(expected);
            expect(await alice.stored(zip)).toEqual({ [name]: 'x' });
        }
    });

    test('a selection is named Archive, the next one is numbered, and a document is named in the note', async () => {
        const parent = await alice.fresh();
        const picks = [
            await alice.file(parent, 'a.txt'),
            await alice.file(parent, 'b.txt'),
            await alice.document(parent, 'doc', 'Plan'),
        ];
        for (const name of ['Archive.zip', 'Archive (2).zip']) {
            const zip = await assertJson<DrivePath>(await alice.compress(picks));
            expect(zip.name).toBe(name);
            expect(await alice.stored(zip)).toEqual({
                'a.txt': 'a.txt',
                'b.txt': 'b.txt',
                [NOTE]: noteOf(`Plan: ${AN_EIGEN_DOCUMENT}`),
            });
        }
    });

    test('someone who may only read the folder gets a 403, and an editor gets the zip', async () => {
        const parent = await alice.fresh();
        const file = await alice.file(parent, 'a.txt');
        await alice.share(parent, reader(ctx.bob.user.id));
        const refused = await alice.compress([file], ctx.bob.user.sessionToken);
        expect(refused.status).toBe(403);
        expect(await alice.names(parent)).toEqual(['a.txt']);
        await alice.share(parent, { add: [{ id: ctx.bob.user.id, read: true, write: true }] });
        const zip = await assertJson<DrivePath>(await alice.compress([file], ctx.bob.user.sessionToken));
        expect(await alice.stored(zip)).toEqual({ 'a.txt': 'a.txt' });
    });

    test('the root of a drive has no folder to hold its zip', async () => {
        expect((await alice.compress([alice.root])).status).toBe(400);
    });

    // A folder of its own user, so nothing else writes to the drive or its temp folder.
    async function ownFolder() {
        const user = await createTestUserOnStorage('local-id', 'Compress');
        const place = await Place.of(user);
        const home = await getHome(place.ownerId);
        const folder = await place.folder(await place.fresh(), 'Photos');
        const beside = { ...folder, id: present(folder.parentId, 'a parent') };
        return { user, place, home, mount: home.drive.getMounts()[0], folder, beside };
    }

    test.each([
        ['no room', 0, 0],
        ['less room than the zip takes', 0.5, 1],
    ])('a drive with %s refuses with a 507 and keeps nothing', async (_, roomMB, listings) => {
        const { place, home, mount, folder, beside } = await ownFolder();
        await place.file(folder, 'big.bin', 'x'.repeat(1024 * 1024));
        const list = spyOn(home.drive, 'getFolderContents');
        const temps = readdirSync(mount.tmpDir);
        const usedMB = home.drive.size(place.mountId) / (1024 * 1024);
        const restore = await capUserDrive(place.ownerId, place.mountId, usedMB + roomMB);
        try {
            expect((await place.compress([folder])).status).toBe(507);
            expect(list).toHaveBeenCalledTimes(listings);
        } finally {
            await restore();
        }
        expect(await place.names(beside)).toEqual(['Photos']);
        expect(readdirSync(mount.tmpDir)).toEqual(temps);
    });

    test('a zip past the cap of one upload is kept, as a copy is', async () => {
        const { place, mount, folder } = await ownFolder();
        const bytes = new Uint8Array(2 * 1024 * 1024);
        await seedFile(mount, folder.id, 'big.bin', 'application/octet-stream', bytes.length, bytes);
        const { maxUploadSizeMB } = getServerSettings().quotas;
        await updateServerSettings({ quotas: { maxUploadSizeMB: 1 } });
        try {
            const zip = await assertJson<DrivePath>(await place.compress([folder]));
            expect(zip.size).toBeGreaterThan(bytes.length);
        } finally {
            await updateServerSettings({ quotas: { maxUploadSizeMB } });
        }
    });

    test('a sign-out on the way ends it and keeps nothing', async () => {
        const { user, place, home, mount, folder, beside } = await ownFolder();
        await place.file(folder, 'a.txt');
        afterListing(home, folder, () => authedRequest(user.sessionToken, '/auth/sign-out', { method: 'POST' }));
        const temps = readdirSync(mount.tmpDir);
        const downloads = countDownloads(home);
        expect((await place.compress([folder])).status).toBe(401);
        expect(downloads).toEqual({ open: 0, taken: 1 });
        expect((await home.drive.getFolderContents(place.mountId, beside.id)).map(({ name }) => name)).toEqual([
            'Photos',
        ]);
        expect(readdirSync(mount.tmpDir)).toEqual(temps);
    });
});

describe('on an s3 drive', () => {
    let home: Home;
    let s3: FakeS3Mount;
    let place: Place;
    let folder: DrivePath;

    beforeEach(async () => {
        home = await getHome(ctx.alice.user.id);
        const id = `zip-s3-${crypto.randomUUID()}`;
        s3 = await createFakeS3Mount(home, join(TEST_DATA_DIR, id), id);
        place = await Place.of(ctx.alice.user, ctx.alice.user.id, id);
        folder = await place.folder(place.root, 'Photos');
    });

    afterEach(() => removeFakeS3Mount(s3));

    async function stored(name: string, bytes = new Uint8Array(256 * 1024).fill(7)) {
        const id = await seedFile(s3.mount, folder.id, name, 'application/octet-stream', bytes.length, bytes);
        return { id, key: await s3.mount.getStorageKey(id) };
    }

    test('files of any size go in with one GET each and no HEAD', async () => {
        const { key } = await stored('a.bin');
        await stored('empty.bin', new Uint8Array(0));
        const { files } = await unzip(await place.zip([folder]));
        expect(Object.keys(files).sort()).toEqual(['Photos/', 'Photos/a.bin', 'Photos/empty.bin']);
        expect(files['Photos/a.bin']).toHaveLength(256 * 1024);
        expect([s3.fake.gets.get(key), s3.fake.heads.get(key)]).toEqual([1, undefined]);
    });

    test('a file deleted for good while its object is asked for is removed, not missing', async () => {
        await stored('kept.bin');
        const { id, key } = await stored('gone.bin');
        const read = s3.mount.storage.read.bind(s3.mount.storage);
        const keyOf = s3.mount.getStorageKey.bind(s3.mount);
        spyOn(s3.mount, 'getStorageKey').mockImplementation(async (pathId) => {
            const found = await keyOf(pathId);
            if (pathId === id) await s3.mount.deletePath(id);
            return found;
        });
        const { files } = await unzip(await place.zip([folder]));
        expect(files[NOTE]).toBe(noteOf(`Photos/gone.bin: ${GONE}`));
        expect(await read(key).exists()).toBe(false);
    });

    test.each(['fail-get', 'cut', 'no-bucket'] as const)(
        'a storage failure (%s) ends the download with an error, after a file that went in',
        async (fault) => {
            const first = await stored('first.bin');
            const second = await stored('second.bin');
            s3.fake.faults.set(second.key, fault);
            const downloads = countDownloads(home);
            const res = await place.zip([first, second]);
            expect(res.status).toBe(200);
            expect(await rejectionOf(res.bytes())).toMatchObject({ status: 503 });
            expect(downloads).toEqual({ open: 0, taken: 1 });
        },
    );

    // Reads all the server sent, so the next read hangs in its GET.
    async function stalledDownload() {
        const { key } = await stored('a.bin');
        s3.fake.faults.set(key, 'stall-body');
        const body = present((await place.zip([folder])).body, 'a body').getReader();
        // The folder's header and the file's header come first.
        for (let i = 0; i < 2; i++) await body.read();
        for (let left = 128 * 1024; left > 0; ) left -= present((await body.read()).value, 'a chunk').length;
        return body;
    }

    test('a storage read that hangs ends the download at the storage deadline', async () => {
        const { key } = await stored('a.bin');
        s3.fake.faults.set(key, 'stall-body');
        const downloads = countDownloads(home);
        const { started } = await passStorageDeadline(
            () => place.zip([folder]).then((res) => rejectionOf(res.bytes())),
            () => s3.fake.heldCount > 0,
        );
        expect(await settlesWithin([started], STALL_BOUND_MS)).toBe(true);
        expect(await started).toMatchObject({ status: 503 });
        expect(downloads.open).toBe(0);
    });

    test('a Home that closes ends a Compress whose read hangs, and no zip lands', async () => {
        const { key } = await stored('a.bin');
        s3.fake.faults.set(key, 'stall-body');
        const downloads = countDownloads(home);
        const compressing = place.compress([folder]);
        await eventually(async () => s3.fake.heldCount > 0 || undefined, 'the read to hang');
        home.endHolders();
        expect((await compressing).status).toBe(503);
        expect(downloads).toEqual({ open: 0, taken: 1 });
        expect(await place.names(place.root)).toEqual(['Photos']);
    });

    test('a client that leaves while a read hangs lets go of the Home and the read at once', async () => {
        const downloads = countDownloads(home);
        const body = await stalledDownload();
        expect(downloads.open).toBe(1);
        await body.cancel();
        expect(downloads.open).toBe(0);
        await eventually(async () => s3.fake.abandoned === 1 || undefined, 'the GET to close');
    });
});

describe('a download and the Home it holds', () => {
    let place: Place;
    let home: Home;
    let folder: DrivePath;
    let downloads: { open: number; taken: number };

    beforeAll(async () => {
        place = await Place.of(await createTestUserOnStorage('local-id', 'Zip Hold'));
        folder = await place.fresh();
        const bytes = new Uint8Array(BIG_BYTES);
        const mount = (await getHome(place.ownerId)).drive.getMounts()[0];
        await seedFile(mount, folder.id, 'big.bin', 'application/octet-stream', bytes.length, bytes);
    });

    beforeEach(async () => {
        home = await getHome(place.ownerId);
        downloads = countDownloads(home);
    });

    test('a download read to its end comes whole and lets go', async () => {
        const body = await (await place.zip([folder])).bytes();
        expect(openZip(body).names()).toEqual([`${folder.name}/`, `${folder.name}/big.bin`]);
        expect(downloads).toEqual({ open: 0, taken: 1 });
    });

    test.each([0, 3])('a cancel after %i reads lets go', async (reads) => {
        const body = present((await place.zip([folder])).body, 'a body').getReader();
        for (let i = 0; i < reads; i++) await body.read();
        expect(downloads.open).toBe(1);
        await body.cancel();
        expect(downloads.open).toBe(0);
    });

    // A listing, as a lock or a HEAD, takes no signal, so the walk ends only once it answers.
    test('a cancel lets go while a listing hangs', async () => {
        const gate = Promise.withResolvers<void>();
        const listing = Promise.withResolvers<void>();
        afterListing(home, folder, () => {
            listing.resolve();
            return gate.promise;
        });
        const body = present((await place.zip([folder])).body, 'a body').getReader();
        await listing.promise;
        await body.cancel();
        expect(downloads).toEqual({ open: 0, taken: 1 });
        gate.resolve();
        await eventLoopTurn();
    });

    test.each(['the owner', 'a visitor'])('a close of the Home ends the paused download of %s at once', async (who) => {
        await place.share(folder, { visibility: 'link' });
        const res = await place.zip([folder], who === 'a visitor' ? null : place.token);
        const body = present(res.body, 'a body').getReader();
        await body.read();
        expect(downloads.open).toBe(1);
        expect(await settlesWithin([evictHome(place.ownerId)], 10 * STALL_BOUND_MS)).toBe(true);
        expect(downloads.open).toBe(0);
        expect(await rejectionOf(body.read())).toMatchObject({ message: 'The drive closed during a download' });
    });

    test.each(['waits for the tree lock', 'has just got the tree lock'])(
        'a close of the Home that starts when the download of a visitor %s ends',
        async (when) => {
            const early = when === 'waits for the tree lock';
            const local = await Place.of(await createTestUserOnStorage('local-fullnames', 'Zip Close'));
            const open = await local.fresh();
            await local.file(open, 'a.txt');
            await local.share(open, { visibility: 'link' });
            const closing = await getHome(local.ownerId);
            const mount = closing.drive.getMounts()[0];
            const [rename, asked] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
            const renaming = mount.withTreeExclusive(() => rename.promise);
            const share = mount.withTreeShared.bind(mount);
            const closed = Promise.withResolvers<void>();
            const close = () => closed.resolve(closing.close());
            spyOn(mount, 'withTreeShared').mockImplementation((fn) => {
                const opened = share(() => {
                    // So the close begins during the first read under the lock.
                    if (!early) queueMicrotask(close);
                    return fn();
                });
                asked.resolve();
                return opened;
            });
            const ended = rejectionOf((await local.zip([open], null)).bytes());
            await asked.promise;
            // As the purge of the trash, which the close waits for, with its turn after the download's.
            mount.runInBackground('a purge', () => mount.withTreeExclusive(async () => {}));
            if (early) close();
            rename.resolve();
            expect(await settlesWithin([closed.promise, renaming], 10 * STALL_BOUND_MS)).toBe(true);
            expect(await ended).toMatchObject({ message: 'The drive closed during a download' });
        },
    );

    describe('over a socket', () => {
        function serve(idleTimeout: number) {
            return Bun.serve({ port: 0, hostname: '127.0.0.1', idleTimeout, fetch: (request) => app.handle(request) });
        }

        // Sends the request and reads nothing back.
        function silentClient(port: number | undefined) {
            const form = `ids=${folder.id}`;
            const socket = connect(present(port, 'a port'), '127.0.0.1');
            socket.on('error', () => {});
            socket.pause();
            socket.write(
                `POST ${place.url} HTTP/1.1\r\nHost: localhost\r\nCookie: better-auth.session_token=${place.token}\r\n` +
                    `Content-Type: application/x-www-form-urlencoded\r\nContent-Length: ${form.length}\r\n\r\n${form}`,
            );
            return socket;
        }

        const letGo = (timeoutMs?: number) =>
            eventually(
                async () => (downloads.taken === 1 && downloads.open === 0) || undefined,
                'the download to let go',
                timeoutMs,
            );

        test('a client that left before the answer lets go', async () => {
            const gate = Promise.withResolvers<void>();
            const asked = Promise.withResolvers<void>();
            const resolve = home.drive.resolveFile.bind(home.drive);
            spyOn(home.drive, 'resolveFile').mockImplementation(async (mountId, pathId) => {
                asked.resolve();
                await gate.promise;
                return resolve(mountId, pathId);
            });
            const server = serve(10);
            try {
                const client = silentClient(server.port);
                await asked.promise;
                client.destroy();
                await eventually(async () => server.pendingRequests === 0 || undefined, 'the server to see it leave');
                gate.resolve();
                await letGo();
            } finally {
                await server.stop(true);
            }
        });

        test('a client that leaves during the download lets go', async () => {
            const server = serve(10);
            try {
                const client = silentClient(server.port);
                await eventually(async () => downloads.open === 1 || undefined, 'the download to start');
                client.destroy();
                await letGo();
            } finally {
                await server.stop(true);
            }
        });

        // Bun cuts a silent connection 10 to 20 s after its last byte.
        test.skipIf(!runSlow)('a client that stops reading is cut and lets go', async () => {
            const server = serve(10);
            const client = silentClient(server.port);
            try {
                await eventually(async () => downloads.open === 1 || undefined, 'the download to start');
                await letGo(28_000);
            } finally {
                client.destroy();
                await server.stop(true);
            }
        });
    });
});
