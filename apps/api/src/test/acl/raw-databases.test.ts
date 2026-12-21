import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { CollabDocumentInfo } from '@workspace/lib/types/collab';
import type { DrivePath, DrivePathType } from '@workspace/lib/types/drive';
import { teamOwnerId } from '@workspace/lib/types/owner';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { updateServerSettings } from '../../lib/config/server-settings';
import { callerOf, canReadFromAncestors, isRawDatabase } from '../../lib/drive/acl';
import { getHome } from '../../lib/home/get-home';
import { Mount } from '../../lib/mount';
import type { User } from '../../lib/user';
import { getUserByEmail } from '../../lib/user';
import { testRef } from '../reference-test-helpers';
import type { TestContext, TestUser } from '../setup';
import {
    assertJson,
    authedRequest,
    bulkFailures,
    chatPost,
    driveCopy,
    driveGet,
    driveGetPermission,
    drivePost,
    drivePut,
    driveTrash,
    driveUpload,
    firstMountId,
    getTestContext,
    listenOnPort,
    stopListening,
    TEST_PNG_BYTES,
} from '../setup';
import { eventually, findOrFail } from '../wait-test-helpers';
import { webdavRequest } from '../webdav/setup';

// A container's raw databases, such as a document's data.db with every edit and deleted text in it, are read only by
// a live reader. Charlie reads the folder only through its link, so he is not live; Bob reads it by name.

let alice: TestUser;
let bob: TestUser;
let charlie: TestUser;
let mountId: string;
let port: number | undefined;
let ctx: TestContext;
const sockets = new Set<WebSocket>();

const SECRET = `DELETED-${crypto.randomUUID()}`;
const drive = (...parts: string[]) => [`/drive/${alice.id}/${mountId}`, ...parts].join('/');

// A folder with a link that Bob reads by name, holding a document whose text had a secret its author deleted, a picture
// in its media/, and a comment thread with an attachment.
type Fixture = {
    folder: DrivePath;
    doc: DrivePath;
    picture: DrivePath;
    png: DrivePath;
    chatFolder: DrivePath;
    thread: DrivePath;
    attachment: DrivePath;
    versions: DrivePath;
    // The databases, as the owner lists them: the document's data.db and comments.db, the thread's data.db and a saved
    // version, which holds the deleted text.
    databases: DrivePath[];
};
let fx: Fixture;

async function childrenOf(token: string, folderId: string): Promise<DrivePath[]> {
    return assertJson<DrivePath[]>(await authedRequest(token, drive('folder', folderId)));
}

function named(children: readonly DrivePath[], name: string): DrivePath {
    const found = children.find((child) => child.name === name);
    if (!found) throw new Error(`No ${name} among ${children.map((child) => child.name).join(', ')}`);
    return found;
}

// Charlie's copy of one of Alice's paths into his own home.
async function charlieCopies(pathId: string): Promise<Response> {
    const home = await driveGet(
        charlie.sessionToken,
        charlie.id,
        await firstMountId(charlie.sessionToken, charlie.id),
        'root',
    );
    const to = { targetOwnerId: charlie.id, targetMountId: home.mountId, targetParentId: home.id };
    return driveCopy(charlie.sessionToken, alice.id, mountId, [pathId], to);
}

// Alice's edit over a real socket, so its row is stored as a member's is. Resolves once the server's document holds it.
async function aliceEdits(docId: string, change: (doc: Y.Doc) => void): Promise<void> {
    const ws: WebSocket = Reflect.construct(WebSocket, [
        `ws://localhost:${port}/ws/collab/${alice.id}/${mountId}/${docId}`,
        { headers: { cookie: `better-auth.session_token=${alice.sessionToken}` } },
    ]);
    sockets.add(ws);
    await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }));
    const doc = new Y.Doc();
    const server = (await (await getHome(alice.id)).drive.getCollabDocument(mountId, docId)).doc;
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(server));
    doc.on('update', (update: Uint8Array) => {
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, 0);
        syncProtocol.writeUpdate(encoder, update);
        ws.send(new Uint8Array(encoding.toUint8Array(encoder)));
    });
    change(doc);
    const held = () => server.getText('probe').toString() === doc.getText('probe').toString();
    await eventually(async () => held(), "the server's document to hold Alice's edit");
}

beforeAll(async () => {
    ctx = await getTestContext();
    ({ alice, bob, charlie } = { alice: ctx.alice.user, bob: ctx.bob.user, charlie: ctx.charlie.user });
    mountId = await firstMountId(alice.sessionToken, alice.id);
    port = listenOnPort();
    await updateServerSettings({ sharing: { publicLinks: true } });
    const root = await driveGet(alice.sessionToken, alice.id, mountId, 'root');
    const token = alice.sessionToken;
    const folder = await drivePost(token, alice.id, mountId, `folder/${root.id}`, {
        folderName: `Raw ${crypto.randomUUID()}`,
    });
    await drivePut(token, alice.id, mountId, `path/${folder.id}/acl`, {
        visibility: 'link',
        add: [{ id: bob.email, read: true, write: false }],
    });
    const doc = await drivePost(token, alice.id, mountId, `folder/${folder.id}/create/doc`, { fileName: 'Notes' });
    await aliceEdits(doc.id, (held) => held.getText('probe').insert(0, `keep ${SECRET} tail`));
    await drivePost(token, alice.id, mountId, `file/${doc.id}/versions/save`, {});
    await aliceEdits(doc.id, (held) => held.getText('probe').delete(5, SECRET.length));
    const parts = await childrenOf(token, doc.id);
    const media = named(parts, 'media');
    const chatFolder = named(parts, 'chat');
    const picture = await driveUpload(
        token,
        alice.id,
        mountId,
        media.id,
        new File([TEST_PNG_BYTES], 'pic.png', { type: 'image/png' }),
    );
    const png = await driveUpload(
        token,
        alice.id,
        mountId,
        folder.id,
        new File([TEST_PNG_BYTES], 'plain.png', { type: 'image/png' }),
    );
    const thread = await drivePost(token, alice.id, mountId, `folder/${chatFolder.id}/create/chat`, {
        fileName: 'thread-1',
    });
    await chatPost(token, alice.id, mountId, `${thread.id}/messages`, { content: 'a reply' });
    const threadMedia = named(await childrenOf(token, thread.id), 'media');
    const attachment = await driveUpload(
        token,
        alice.id,
        mountId,
        threadMedia.id,
        new File([TEST_PNG_BYTES], 'att.png', { type: 'image/png' }),
    );
    await (await getHome(alice.id)).drive.flushContainerDb(mountId, doc.id);
    const versions = named(await childrenOf(token, doc.id), 'versions');
    const [version] = await childrenOf(token, versions.id);
    const databases = [
        named(parts, 'data.db'),
        named(parts, 'comments.db'),
        named(await childrenOf(token, thread.id), 'data.db'),
        version,
    ];
    fx = { folder, doc, picture, png, chatFolder, thread, attachment, versions, databases };
});

afterAll(async () => {
    for (const ws of sockets) ws.close();
    await stopListening();
});

describe('a reader who is not live', () => {
    test('lists a document, a thread and the saved versions without their databases', async () => {
        const docNames = (await childrenOf(charlie.sessionToken, fx.doc.id)).map((child) => child.name);
        expect(docNames.sort()).toEqual(['chat', 'media', 'versions']);
        expect(await childrenOf(charlie.sessionToken, fx.versions.id)).toEqual([]);
        const threadNames = (await childrenOf(charlie.sessionToken, fx.thread.id)).map((child) => child.name);
        expect(threadNames).toEqual(['media']);
        const info = await assertJson<CollabDocumentInfo>(
            await authedRequest(charlie.sessionToken, `/collab/${alice.id}/${mountId}/${fx.doc.id}/info`),
        );
        expect(info.folderContents?.map((child) => child.name).sort()).toEqual(['chat', 'media', 'versions']);
    });

    test('is refused every read of a database, by id and over WebDAV', async () => {
        for (const db of fx.databases) {
            for (const route of [
                drive('path', db.id),
                drive('file', db.id, 'download'),
                drive('file', db.id, 'preview'),
                drive('file', db.id, 'text-preview'),
                drive('file', db.id, 'embed', db.name),
                drive('thumb', `${db.id}.webp`),
            ]) {
                const res = await authedRequest(charlie.sessionToken, route);
                expect([route, res.status]).toEqual([route, 403]);
            }
            const crumbs = await authedRequest(charlie.sessionToken, drive('path', db.id, 'breadcrumb'));
            expect(await assertJson(crumbs)).toEqual([]);
            expect(await driveGetPermission(charlie.sessionToken, alice.id, mountId, db.id)).toEqual({
                canRead: false,
                canWrite: false,
            });
        }
        const dav = `/webdav/${alice.id}/${mountId}/${fx.folder.name}/${fx.doc.name}`;
        expect((await webdavRequest(charlie.email, 'GET', `${dav}/data.db`)).status).toBe(404);
        const listing = await webdavRequest(charlie.email, 'PROPFIND', `${dav}/`, { headers: { Depth: '1' } });
        expect(listing.status).toBe(207);
        const body = await listing.text();
        expect(body).toContain('media');
        expect(body).not.toContain('data.db');
        expect(body).not.toContain('comments.db');
    });

    test('cannot copy a document, a folder holding one, its saved versions or a database, and still copies a plain file', async () => {
        for (const pathId of [
            fx.doc.id,
            fx.folder.id,
            fx.thread.id,
            fx.versions.id,
            ...fx.databases.map((db) => db.id),
        ]) {
            const refused = await bulkFailures(await charlieCopies(pathId));
            expect([pathId, refused.length]).toEqual([pathId, 1]);
        }
        expect(await bulkFailures(await charlieCopies(fx.doc.id))).toEqual([
            'Only people with access can copy this document',
        ]);
        expect(await bulkFailures(await charlieCopies(fx.png.id))).toEqual([]);
        expect(await bulkFailures(await charlieCopies(fx.picture.id))).toEqual([]);
    });

    test('cannot copy a document that lands in the folder while the copy lists it', async () => {
        const token = alice.sessionToken;
        const folder = await drivePost(token, alice.id, mountId, `folder/${fx.folder.id}`, {
            folderName: `Empty ${crypto.randomUUID()}`,
        });
        const listCopy = Mount.prototype.listCopy;
        // What the late document held as the copy listed it, asserted after the request so a miss fails the test.
        let lateParts: string[] = [];
        const spy = spyOn(Mount.prototype, 'listCopy').mockImplementationOnce(async function (this: Mount, pathId) {
            const doc = await drivePost(token, alice.id, mountId, `folder/${folder.id}/create/doc`, {
                fileName: 'Late',
            });
            lateParts = (await childrenOf(token, doc.id)).map((child) => child.name);
            return listCopy.call(this, pathId);
        });
        try {
            const res = await charlieCopies(folder.id);
            expect(await bulkFailures(res)).toEqual(['Only people with access can copy this document']);
            expect(lateParts).toContain('data.db');
            expect(spy).toHaveBeenCalled();
        } finally {
            spy.mockRestore();
        }
    });

    // Charlie may write the folder by name, but reads the document only through its link, so he is not live there.
    test('cannot WebDAV COPY a document over a file, and the file stays where it was', async () => {
        const token = alice.sessionToken;
        const root = await driveGet(token, alice.id, mountId, 'root');
        const name = `Writable-${crypto.randomUUID()}`;
        const target = await drivePost(token, alice.id, mountId, `folder/${root.id}`, { folderName: name });
        await drivePut(token, alice.id, mountId, `path/${target.id}/acl`, {
            add: [{ id: charlie.email, read: true, write: true }],
        });
        const dav = `/webdav/${alice.id}/${mountId}`;
        const kept = `${dav}/${name}/keep.txt`;
        expect((await webdavRequest(charlie.email, 'PUT', kept, { body: 'old' })).status).toBe(201);
        const res = await webdavRequest(charlie.email, 'COPY', `${dav}/${fx.folder.name}/${fx.doc.name}`, {
            headers: { Destination: `http://localhost${kept}`, Overwrite: 'T' },
        });
        expect(res.status).toBe(403);
        expect(await res.text()).toContain('Only people with access can copy this document');
        expect(await (await webdavRequest(charlie.email, 'GET', kept)).text()).toBe('old');
        const trash = await (await getHome(alice.id)).drive.listTrash(mountId);
        expect(trash.map((path) => path.name)).not.toContain('keep.txt');
    });

    test('still opens the document, its pictures, comments, threads, history and members', async () => {
        const as = (route: string) => authedRequest(charlie.sessionToken, route);
        const state = await as(`/collab/${alice.id}/${mountId}/${fx.doc.id}/state`);
        expect(state.status).toBe(200);
        expect(Buffer.from(await state.arrayBuffer()).includes(SECRET)).toBe(false);
        expect((await as(drive('file', fx.picture.id, 'preview'))).status).toBe(200);
        expect((await as(`/collab/${alice.id}/${mountId}/${fx.doc.id}/comments`)).status).toBe(200);
        expect((await childrenOf(charlie.sessionToken, fx.chatFolder.id)).map((child) => child.id)).toEqual([
            fx.thread.id,
        ]);
        const messages = await as(`/chat/${alice.id}/${mountId}/${fx.thread.id}/messages`);
        expect(messages.status).toBe(200);
        expect(JSON.stringify(await assertJson(messages))).toContain('a reply');
        expect((await as(drive('file', fx.attachment.id, 'preview'))).status).toBe(200);
        expect((await as(drive('file', fx.doc.id, 'versions'))).status).toBe(200);
        expect((await as(drive('path', fx.doc.id, 'effective-members'))).status).toBe(200);
    });

    test('still exports the document, without the text its author deleted', async () => {
        const exported = await authedRequest(charlie.sessionToken, drive('file', fx.doc.id, 'export', 'html'));
        expect(exported.status).toBe(200);
        expect((await exported.text()).includes(SECRET)).toBe(false);
    });
});

describe('a live reader keeps the databases', () => {
    test('a reader by name lists, downloads and copies them', async () => {
        const names = (await childrenOf(bob.sessionToken, fx.doc.id)).map((child) => child.name);
        expect(names).toContain('data.db');
        for (const db of fx.databases) {
            expect((await authedRequest(bob.sessionToken, drive('file', db.id, 'download'))).status).toBe(200);
        }
        const home = await driveGet(bob.sessionToken, bob.id, await firstMountId(bob.sessionToken, bob.id), 'root');
        const to = { targetOwnerId: bob.id, targetMountId: home.mountId, targetParentId: home.id };
        expect(await bulkFailures(await driveCopy(bob.sessionToken, alice.id, mountId, [fx.doc.id], to))).toEqual([]);
    });

    test('someone who may write it reads them, an ACL entry granting write alone included', async () => {
        const doc = await drivePost(alice.sessionToken, alice.id, mountId, `folder/${fx.folder.id}/create/doc`, {
            fileName: `Writable ${crypto.randomUUID()}`,
        });
        await drivePut(alice.sessionToken, alice.id, mountId, `path/${doc.id}/acl`, {
            add: [{ id: charlie.email, read: false, write: true }],
        });
        const dataDb = named(await childrenOf(charlie.sessionToken, doc.id), 'data.db');
        expect((await authedRequest(charlie.sessionToken, drive('file', dataDb.id, 'download'))).status).toBe(200);
    });

    test('the owner reads them', async () => {
        for (const db of fx.databases) {
            expect((await authedRequest(alice.sessionToken, drive('file', db.id, 'download'))).status).toBe(200);
        }
    });
});

// A chat keeps versions too, a standalone one and a comment thread alike. Bob may read and write each by name, and
// Charlie only reads it through the visibility.
describe("a chat's saved version holds deleted messages and whispers", () => {
    test.each([
        ['a chat anyone signed in can read', 'chat', 'public-read'],
        ['a thread in a document anyone signed in can read', 'thread', 'public-read'],
        ['a thread in a document with a link', 'thread', 'link'],
    ] as const)('%s: only someone it is shared with reads or copies it', async (_, kind, visibility) => {
        const token = alice.sessionToken;
        const root = await driveGet(token, alice.id, mountId, 'root');
        const fileName = `Versioned ${crypto.randomUUID()}`;
        const shared = await drivePost(
            token,
            alice.id,
            mountId,
            `folder/${root.id}/create/${kind === 'chat' ? 'chat' : 'doc'}`,
            { fileName },
        );
        const chat =
            kind === 'chat'
                ? shared
                : await drivePost(
                      token,
                      alice.id,
                      mountId,
                      `folder/${named(await childrenOf(token, shared.id), 'chat').id}/create/chat`,
                      { fileName: 'thread' },
                  );
        await drivePut(token, alice.id, mountId, `path/${shared.id}/acl`, {
            visibility,
            add: [{ id: bob.email, read: true, write: true }],
        });
        const whisper = `WHISPER-${crypto.randomUUID()}`;
        await chatPost(token, alice.id, mountId, `${chat.id}/messages`, {
            content: whisper,
            type: 'whisper',
            whisperTo: testRef(bob.id),
        });
        await drivePost(token, alice.id, mountId, `file/${chat.id}/versions/save`, {});
        const versions = named(await childrenOf(token, chat.id), 'versions');
        const [version] = await childrenOf(token, versions.id);

        const as = (user: TestUser, route: string) => authedRequest(user.sessionToken, route);
        for (const read of ['download', 'preview', 'text-preview']) {
            const res = await as(charlie, drive('file', version.id, read));
            expect([read, res.status, await res.text()]).toEqual([read, 403, 'No read permission']);
        }
        expect(await childrenOf(charlie.sessionToken, versions.id)).toEqual([]);
        expect(await bulkFailures(await charlieCopies(version.id))).toEqual(['No read permission on source']);
        expect(await bulkFailures(await charlieCopies(versions.id))).toEqual([
            'Only people with access can copy this document',
        ]);
        const restore = await authedRequest(
            charlie.sessionToken,
            drive('file', chat.id, 'versions', version.name, 'restore'),
            { method: 'POST' },
        );
        expect([restore.status, await restore.text()]).toEqual([403, 'No write permission']);
        expect((await as(charlie, `/chat/${alice.id}/${mountId}/${chat.id}/messages`)).status).toBe(200);

        const download = await as(bob, drive('file', version.id, 'download'));
        expect(download.status).toBe(200);
        expect(Buffer.from(await download.arrayBuffer()).includes(whisper)).toBe(true);
        expect((await childrenOf(bob.sessionToken, versions.id)).map((child) => child.id)).toEqual([version.id]);
        const home = await driveGet(bob.sessionToken, bob.id, await firstMountId(bob.sessionToken, bob.id), 'root');
        const to = { targetOwnerId: bob.id, targetMountId: home.mountId, targetParentId: home.id };
        expect(await bulkFailures(await driveCopy(bob.sessionToken, alice.id, mountId, [versions.id], to))).toEqual([]);
    });
});

// Sharing belongs to the whole document, as no screen lists the grants on its parts.
describe('a part of a document has no sharing of its own', () => {
    const REFUSAL = 'Share the document itself, not a part of it';

    function putACL(user: TestUser, pathId: string, body: object): Promise<Response> {
        return authedRequest(user.sessionToken, drive('path', pathId, 'acl'), {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
    }

    async function downloadStatus(user: TestUser, pathId: string): Promise<number> {
        return (await authedRequest(user.sessionToken, drive('file', pathId, 'download'))).status;
    }

    async function sharingOf(pathId: string): Promise<Pick<DrivePath, 'acl' | 'visibility'>> {
        const { acl, visibility } = await driveGet(alice.sessionToken, alice.id, mountId, `path/${pathId}`);
        return { acl, visibility };
    }

    // A grant on a part, as a build that still took one stored it.
    async function storeGrant(pathId: string): Promise<void> {
        const mount = findOrFail((await getHome(alice.id)).drive.getMounts(), (m) => m.id === mountId);
        const entry = { id: testRef(charlie.id), read: true, write: false };
        await mount.updatePath(pathId, { acl: [entry], visibility: 'public-write' });
    }

    test('an editor who may not share the document cannot keep its databases past his removal', async () => {
        const token = alice.sessionToken;
        const root = await driveGet(token, alice.id, mountId, 'root');
        const doc = await drivePost(token, alice.id, mountId, `folder/${root.id}/create/doc`, {
            fileName: `Restricted ${crypto.randomUUID()}`,
        });
        await aliceEdits(doc.id, (held) => held.getText('probe').insert(0, SECRET));
        await drivePost(token, alice.id, mountId, `file/${doc.id}/versions/save`, {});
        const parts = await childrenOf(token, doc.id);
        const [version] = await childrenOf(token, named(parts, 'versions').id);
        const databases = [named(parts, 'data.db'), version];
        await drivePut(token, alice.id, mountId, `path/${doc.id}/acl`, {
            add: [{ id: bob.email, read: true, write: true }],
            sharingRestricted: true,
        });
        expect((await putACL(bob, doc.id, { visibility: 'public-write' })).status).toBe(403);

        for (const db of databases) {
            expect(await downloadStatus(bob, db.id)).toBe(200);
            for (const body of [
                { visibility: 'public-write' },
                { add: [{ id: bob.email, read: true, write: true }] },
                { add: [{ id: charlie.email, read: true, write: false }] },
            ]) {
                const res = await putACL(bob, db.id, body);
                expect([res.status, await res.text()]).toEqual([400, REFUSAL]);
            }
        }

        await drivePut(token, alice.id, mountId, `path/${doc.id}/acl`, { remove: [testRef(bob.id)] });
        for (const db of databases) {
            expect(await downloadStatus(bob, db.id)).toBe(403);
            expect(await downloadStatus(charlie, db.id)).toBe(403);
        }
    });

    test('the owner is refused too, for every part and every way to open it', async () => {
        const entry = { id: charlie.email, read: true, write: false };
        for (const part of [...fx.databases, fx.versions, fx.chatFolder, fx.thread, fx.attachment, fx.picture]) {
            for (const body of [
                { visibility: 'public-read' },
                { visibility: 'public-write' },
                { visibility: 'link' },
                { add: [entry] },
                { add: [entry], visibility: 'private' },
            ]) {
                const res = await putACL(alice, part.id, body);
                expect([part.name, res.status, await res.text()]).toEqual([part.name, 400, REFUSAL]);
            }
            expect(await sharingOf(part.id)).toEqual({ acl: null, visibility: 'private' });
        }
    });

    test('a grant stored on a part stays until its entry is removed and it is set to private', async () => {
        for (const db of fx.databases) {
            await storeGrant(db.id);
            expect(await downloadStatus(charlie, db.id)).toBe(200);
            expect((await putACL(alice, db.id, { remove: [testRef(charlie.id)] })).status).toBe(200);
            expect(await sharingOf(db.id)).toEqual({ acl: null, visibility: 'public-write' });
            expect((await putACL(alice, db.id, { visibility: 'private' })).status).toBe(200);
            expect(await sharingOf(db.id)).toEqual({ acl: null, visibility: 'private' });
            expect(await downloadStatus(charlie, db.id)).toBe(403);
        }
    });

    test('someone named on a part can still leave it, and the part stays', async () => {
        const [dataDb] = fx.databases;
        await storeGrant(dataDb.id);
        const left = await driveTrash(charlie.sessionToken, alice.id, mountId, [dataDb.id]);
        expect(await bulkFailures(left)).toEqual([]);
        expect((await sharingOf(dataDb.id)).acl).toBeNull();
        expect(await downloadStatus(alice, dataDb.id)).toBe(200);
        await drivePut(alice.sessionToken, alice.id, mountId, `path/${dataDb.id}/acl`, { visibility: 'private' });
    });
});

// The rule itself, for the readers the routes above can't stand for, such as a member of the team that owns the drive.
describe('canReadFromAncestors on a raw database', () => {
    function chainOf(
        ownerId: string,
        visibility: DrivePath['visibility'],
        ...types: [DrivePathType, string][]
    ): DrivePath[] {
        let parentId: string | null = null;
        return [['folder', ''] as [DrivePathType, string], ...types].map(([type, name], i) => {
            const path: DrivePath = {
                id: `p${i}`,
                mountId: 'default',
                name,
                type,
                parentId,
                ownerId,
                mimeType: '',
                size: 0,
                hash: null,
                thumbnail: null,
                acl: null,
                visibility: i === 1 ? visibility : 'private',
                visibilityExpiresAt: null,
                endedVisibility: null,
                sharingRestricted: false,
                details: null,
                trashedAt: null,
                createdAt: new Date(),
                updatedAt: new Date(),
            };
            parentId = path.id;
            return path;
        });
    }
    let reader: User;
    beforeAll(async () => {
        const found = await getUserByEmail(charlie.email);
        if (!found) throw new Error('No charlie');
        reader = found;
    });
    const none = { orgIds: [], teamIds: [] };
    const TEAM_ID = 'a'.repeat(32);

    test('names a database only as the direct file of a container', () => {
        expect(isRawDatabase(chainOf('o', 'link', ['doc', 'Notes.eigendoc'], ['file', 'data.db']))).toBe(true);
        expect(isRawDatabase(chainOf('o', 'link', ['doc', 'Notes.eigendoc'], ['file', 'comments.db']))).toBe(true);
        expect(
            isRawDatabase(chainOf('o', 'link', ['doc', 'N'], ['folder', 'chat'], ['chat', 't'], ['file', 'data.db'])),
        ).toBe(true);
        expect(isRawDatabase(chainOf('o', 'link', ['chat', 't'], ['file', 'comments.db']))).toBe(false);
        expect(isRawDatabase(chainOf('o', 'link', ['folder', 'f'], ['file', 'data.db']))).toBe(false);
        expect(isRawDatabase(chainOf('o', 'link', ['doc', 'N'], ['folder', 'media'], ['file', 'data.db']))).toBe(false);
        expect(isRawDatabase(chainOf('o', 'link', ['doc', 'N'], ['folder', 'versions'], ['file', 'v.db']))).toBe(true);
        expect(isRawDatabase(chainOf('o', 'link', ['chat', 't'], ['folder', 'versions'], ['file', 'v.db']))).toBe(true);
        expect(isRawDatabase(chainOf('o', 'link', ['folder', 'f'], ['folder', 'versions'], ['file', 'v.db']))).toBe(
            false,
        );
    });

    test('refuses a reader through a link or "Anyone signed in", and lets a team member, an editor and the owner read', () => {
        const db = (ownerId: string, visibility: DrivePath['visibility']) =>
            chainOf(ownerId, visibility, ['doc', 'N'], ['file', 'data.db']);
        const alone = callerOf(reader, none);
        expect(canReadFromAncestors(db('o', 'link'), alone, true)).toBe(false);
        expect(canReadFromAncestors(db('o', 'public-read'), alone, true)).toBe(false);
        expect(canReadFromAncestors(db('o', 'public-write'), alone, true)).toBe(true);
        const inTeam = callerOf(reader, { orgIds: [], teamIds: [TEAM_ID] });
        expect(canReadFromAncestors(db(teamOwnerId(TEAM_ID), 'private'), inTeam, true)).toBe(true);
        expect(canReadFromAncestors(db(reader.id, 'private'), alone, true)).toBe(true);
        expect(canReadFromAncestors(chainOf('o', 'link', ['doc', 'N'], ['folder', 'media']), alone, true)).toBe(true);
    });
});
