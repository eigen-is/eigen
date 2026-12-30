import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'node:fs';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { collabStateEpoch } from '@workspace/lib/collab/collab-state';
import { batchLog } from '@workspace/lib/sheets';
import { commentMapName } from '@workspace/lib/types/comments';
import type { DriveCollabType, DrivePath } from '@workspace/lib/types/drive';
import { eq } from 'drizzle-orm';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { COLLAB_DB_CONFIG } from '../../lib/collab/db-config';
import { FOLD_MIN_BYTES } from '../../lib/collab/db-provider';
import * as schema from '../../lib/collab/schema';
import { readYjsStateVersion } from '../../lib/collab/yjs-loader';
import { updateServerSettings } from '../../lib/config/server-settings';
import { eventLoopTurn } from '../../lib/core';
import { ApiError } from '../../lib/core/errors';
import * as collabSource from '../../lib/document/transform/collab-source';
import type { TransformPriority } from '../../lib/document/transform/runner';
import { BUSY_MESSAGE, documentTransformRunner } from '../../lib/document/transform/runner';
import * as drive from '../../lib/drive';
import { getDataEpoch } from '../../lib/home/data-epoch';
import { getHome } from '../../lib/home/get-home';
import { CONTAINER_DATA_DB } from '../../lib/mount/container-dbs';
import { restoreEnvAfterEach } from '../env-test-helpers';
import {
    addMarkedCard,
    buildCanvas,
    buildDoc,
    buildSheets,
    buildStickies,
    entry,
} from '../fixtures/commented-documents';
import { statusOf } from '../rejection-test-helpers';
import type { TestContext, TestUser } from '../setup';
import {
    app,
    authedRequest,
    chatGet,
    chatPost,
    driveGet,
    driveGetList,
    drivePost,
    driveTrash,
    driveUpload,
    firstMountId,
    getTestContext,
    listenOnPort,
    stopListening,
} from '../setup';
import { eventually, findOrFail, present } from '../wait-test-helpers';

// The state route: a document's state as one Yjs update, for a reader who gets no socket. A member's edits arrive over
// a real socket, so the tests need a listening server. A visitor is a request with no cookie.

let ctx: TestContext;
let alice: TestUser;
let bob: TestUser;
let charlie: TestUser;
let aliceId: string;
let mountId: string;
let root: DrivePath;
let port: number | undefined;
const sockets = new Set<WebSocket>();

beforeAll(async () => {
    ctx = await getTestContext();
    alice = ctx.alice.user;
    bob = ctx.bob.user;
    charlie = ctx.charlie.user;
    aliceId = alice.id;
    mountId = await firstMountId(alice.sessionToken, aliceId);
    root = await driveGet(alice.sessionToken, aliceId, mountId, 'root');
    port = listenOnPort();
});

afterEach(() => {
    for (const ws of sockets) ws.close();
    sockets.clear();
});

afterAll(async () => {
    await stopListening();
});

async function putACL(pathId: string, body: object): Promise<void> {
    const res = await authedRequest(alice.sessionToken, `/drive/${aliceId}/${mountId}/path/${pathId}/acl`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    expect(res.status).toBe(200);
}

function newDoc(parentId = root.id, type: DriveCollabType = 'doc'): Promise<DrivePath> {
    return drivePost(alice.sessionToken, aliceId, mountId, `folder/${parentId}/create/${type}`, {
        fileName: `State probe ${crypto.randomUUID()}`,
    });
}

async function newPublicDoc(type: DriveCollabType = 'doc'): Promise<DrivePath> {
    const doc = await newDoc(root.id, type);
    await putACL(doc.id, { visibility: 'link' });
    return doc;
}

// A public document Charlie also reads by name, so his miss is foreground work.
async function newPublicDocForCharlie(): Promise<DrivePath> {
    const doc = await newDoc();
    await putACL(doc.id, { visibility: 'link', add: [{ id: charlie.email, read: true, write: false }] });
    return doc;
}

function newFolder(): Promise<DrivePath> {
    return drivePost<DrivePath>(alice.sessionToken, aliceId, mountId, `folder/${root.id}`, {
        folderName: `State folder ${crypto.randomUUID()}`,
    });
}

const stateUrl = (pathId: string) => `/collab/${aliceId}/${mountId}/${pathId}/state`;

function visit(pathId: string, etag?: string): Promise<Response> {
    return app.handle(
        new Request(`http://localhost${stateUrl(pathId)}`, { headers: etag ? { 'If-None-Match': etag } : {} }),
    );
}

// The document a reader holds after applying the body to an empty one.
async function docOf(res: Response): Promise<Y.Doc> {
    expect(res.status).toBe(200);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, await res.bytes());
    return doc;
}

async function serverDoc(pathId: string): Promise<Y.Doc> {
    return (await (await getHome(aliceId)).drive.getCollabDocument(mountId, pathId)).doc;
}

async function isOpen(pathId: string): Promise<boolean> {
    return (await getHome(aliceId)).drive.hasCollabDocument(mountId, pathId);
}

async function mountOf(pathId: string) {
    return (await (await getHome(aliceId)).drive.resolveFile(mountId, pathId)).mount;
}

async function cachedFiles(pathId: string): Promise<string[]> {
    return readdirSync((await mountOf(pathId)).previewsDir).filter((name) => name.startsWith(`${pathId}-`));
}

// Alice's socket on the document. Each edit is one update, and resolves once the server's document holds it, which is
// when its row is stored too: the store runs in the same update event.
async function member(pathId: string) {
    // Bun's WebSocket takes headers, which the DOM type the compiler sees does not know.
    const ws: WebSocket = Reflect.construct(WebSocket, [
        `ws://localhost:${port}/ws/collab/${aliceId}/${mountId}/${pathId}`,
        { headers: { cookie: `better-auth.session_token=${alice.sessionToken}` } },
    ]);
    sockets.add(ws);
    await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }));
    const doc = new Y.Doc();
    doc.on('update', (update: Uint8Array) => {
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, 0);
        syncProtocol.writeUpdate(encoder, update);
        ws.send(new Uint8Array(encoding.toUint8Array(encoder)));
    });
    const edit = async (change: (held: Y.Doc) => void) => {
        change(doc);
        const stored = await serverDoc(pathId);
        const behind = () =>
            stored.getText('probe').toString() !== doc.getText('probe').toString() ||
            !Buffer.from(Y.encodeStateVector(stored)).equals(Buffer.from(Y.encodeStateVector(doc)));
        await eventually(async () => (behind() ? undefined : true), 'the server document to hold the edit');
    };
    const write = (text: string) => edit((held) => held.getText('probe').insert(held.getText('probe').length, text));
    return { edit, write };
}

// The transform jobs the route enqueued, read off the runner's calls.
function stateJobs(run: ReturnType<typeof spyOn<typeof documentTransformRunner, 'run'>>) {
    return run.mock.calls.filter(([request]) => request.kind === 'collab-state');
}

// Counts the state requests for a path that have read their access, after which each has joined a build or started
// its own. `settled` resolves once `count` of them have, and every step that follows the read has run.
function watchAccessReads(pathId: string) {
    const real = drive.getReaderAccess;
    const reads: Promise<unknown>[] = [];
    const spy = spyOn(drive, 'getReaderAccess').mockImplementation((ownerId, mountId, id, user) => {
        const read = real(ownerId, mountId, id, user);
        if (id === pathId) reads.push(read);
        return read;
    });
    return {
        settled: async (count: number) => {
            await eventually(async () => reads.length >= count, `${count} access reads`);
            await Promise.all(reads);
            await eventLoopTurn();
        },
        restore: () => spy.mockRestore(),
    };
}

// Holds every state job of the given priorities before it reaches the runner, until released or failed, and counts the
// state jobs of each priority that started.
function holdStateJobs(...held: TransformPriority[]) {
    const real = documentTransformRunner.run.bind(documentTransformRunner);
    const gates = new Map(held.map((priority) => [priority, Promise.withResolvers<void>()]));
    const started = { foreground: 0, background: 0 };
    const run = spyOn(documentTransformRunner, 'run').mockImplementation(async (request, opts) => {
        if (request.kind === 'collab-state') {
            started[opts.priority] += 1;
            await gates.get(opts.priority)?.promise;
        }
        return real(request, opts);
    });
    const release = (priority?: TransformPriority) => {
        for (const [held, gate] of gates) if (!priority || held === priority) gate.resolve();
    };
    return {
        started: (priority: TransformPriority) => started[priority],
        release,
        fail: (priority: TransformPriority) => gates.get(priority)?.reject(new Error('The held job failed')),
        restore: () => {
            release();
            run.mockRestore();
        },
    };
}

describe('the body is the merged state', () => {
    test("a visitor's body is what a member's first sync carries, edits after the last snapshot and behind an open socket included", async () => {
        const doc = await newPublicDoc();
        const { write } = await member(doc.id);
        // This much text folds the rows into a snapshot, which the next two updates follow.
        await write('x'.repeat(FOLD_MIN_BYTES));
        const mount = await mountOf(doc.id);
        const dataDb = present(await mount.getChildByName(doc.id, CONTAINER_DATA_DB), "the container's data.db");
        await eventually(
            () => mount.withDatabase(COLLAB_DB_CONFIG, dataDb.id, async (db) => readYjsStateVersion(db).snapshotId > 0),
            'the snapshot',
        );
        await write('after,');
        await write('the snapshot');

        // A member's first sync is sync step 2 for an empty state vector: the server document's whole state.
        const held = await docOf(await visit(doc.id));
        const synced = new Y.Doc();
        Y.applyUpdate(synced, Y.encodeStateAsUpdate(await serverDoc(doc.id)));
        expect(held.getText('probe').toString()).toBe(synced.getText('probe').toString());
        expect(Y.encodeStateAsUpdate(held)).toEqual(Y.encodeStateAsUpdate(synced));

        // A newer body on top of the document a tab already holds brings it up to date.
        await write('later');
        Y.applyUpdate(held, await (await visit(doc.id)).bytes());
        expect(Y.encodeStateAsUpdate(held)).toEqual(Y.encodeStateAsUpdate(await serverDoc(doc.id)));
    });

    test('text the author deleted is not in the body, while a member holds the document open and before any snapshot', async () => {
        const doc = await newPublicDoc();
        const { edit } = await member(doc.id);
        await edit((held) => held.getText('probe').insert(0, 'hello SECRETPASSWORD world'));
        await edit((held) => held.getText('probe').delete('hello '.length, 'SECRETPASSWORD '.length));

        const res = await visit(doc.id);
        const body = Buffer.from(await res.bytes());
        expect(body.includes('SECRETPASSWORD')).toBe(false);
        expect(await isOpen(doc.id)).toBe(true);
        // No snapshot yet: the version's snapshot part is 0.
        expect(res.headers.get('etag')).toMatch(/\.0\.\d+\.[^.]+"$/);
        const held = new Y.Doc();
        Y.applyUpdate(held, body);
        expect(held.getText('probe').toString()).toBe('hello world');
    });

    test('a document nobody has open is answered from its rows and stays closed', async () => {
        const doc = await newPublicDoc();
        const { write } = await member(doc.id);
        await write('stored');
        for (const ws of sockets) ws.close();
        await (await getHome(aliceId)).drive.closeCollabDocument(mountId, doc.id);
        expect(await isOpen(doc.id)).toBe(false);

        const held = await docOf(await visit(doc.id));
        expect(held.getText('probe').toString()).toBe('stored');
        expect(await isOpen(doc.id)).toBe(false);
    });

    test('a new document answers an empty state', async () => {
        const doc = await newPublicDoc();
        const held = await docOf(await visit(doc.id));
        expect(held.getText('probe').toString()).toBe('');
        expect(await isOpen(doc.id)).toBe(false);
    });

    // A member's open refuses it instead, since its next fold would delete the row.
    test("a corrupt stored row is skipped, and a member's open is refused", async () => {
        const doc = await newPublicDoc();
        const { write } = await member(doc.id);
        await write('kept');
        for (const ws of sockets) ws.close();
        const { drive } = await getHome(aliceId);
        await drive.closeCollabDocument(mountId, doc.id);
        const mount = await mountOf(doc.id);
        const dataDb = present(await mount.getChildByName(doc.id, CONTAINER_DATA_DB), "the container's data.db");
        // The zstd magic and then nothing a decoder reads.
        const corrupt = await mount.withDatabase(COLLAB_DB_CONFIG, dataDb.id, async ({ db }) =>
            db
                .insert(schema.docUpdates)
                .values({ updateData: Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 1, 2, 3]) })
                .returning({ id: schema.docUpdates.id })
                .get(),
        );
        const errors = spyOn(console, 'error').mockImplementation(() => {});
        try {
            expect((await docOf(await visit(doc.id))).getText('probe').toString()).toBe('kept');
            expect(await statusOf(serverDoc(doc.id))).toBe(410);
        } finally {
            errors.mockRestore();
            // The home is the whole suite's, and a later backup fails a home holding a document it cannot read.
            await mount.withDatabase(COLLAB_DB_CONFIG, dataDb.id, async ({ db }) => {
                db.delete(schema.docUpdates).where(eq(schema.docUpdates.id, corrupt.id)).run();
            });
        }
    });
});

// Takes the comment mark `cardId` off the doc's text, as the editor's delete does through its Yjs binding.
function stripMark(doc: Y.Doc, cardId: string): void {
    for (const block of doc.getXmlFragment('default').toArray()) {
        if (!(block instanceof Y.XmlElement)) continue;
        for (const text of block.toArray()) {
            if (!(text instanceof Y.XmlText)) continue;
            for (const { attributes } of text.toDelta()) {
                for (const [key, value] of Object.entries(attributes ?? {})) {
                    if (JSON.stringify(value).includes(cardId)) text.format(0, text.length, { [key]: null });
                }
            }
        }
    }
}

// The canvas marks the card deleted and takes its id off the element.
function deleteFromCanvas(doc: Y.Doc): void {
    const card = doc.getMap('comments').get('c-anchored');
    const element = doc.getMap('elements').get('el-1');
    if (!(card instanceof Y.Map) || !(element instanceof Y.Map)) throw new Error('the canvas lacks its comment');
    card.set('deletedAt', Date.now());
    element.set('commentCardIds', '["c-deleted-anchored"]');
}

function boardOfTwo(): Y.Doc {
    const doc = buildStickies();
    const column = doc.getMap('columns').get('c1');
    const taskIds = column instanceof Y.Map ? column.get('taskIds') : undefined;
    if (taskIds instanceof Y.Array) taskIds.push(['on-board-too']);
    return doc;
}

// Each kind with a comment its editor deletes, that delete, and a comment that stays.
const DELETES: {
    type: DriveCollabType;
    build: () => Y.Doc;
    gone: string;
    live: string;
    remove: (doc: Y.Doc) => void;
}[] = [
    { type: 'doc', build: buildDoc, gone: 'c-mark', live: 'c-figure', remove: (doc) => stripMark(doc, 'c-mark') },
    { type: 'doc', build: buildDoc, gone: 'c-word', live: 'c-sentence', remove: (doc) => stripMark(doc, 'c-word') },
    { type: 'slides', build: buildCanvas, gone: 'c-anchored', live: 'c-document', remove: deleteFromCanvas },
    { type: 'vector', build: buildCanvas, gone: 'c-anchored', live: 'c-document', remove: deleteFromCanvas },
    {
        type: 'sheets',
        build: buildSheets,
        gone: 'c-snapshot',
        live: 'c-tab-two',
        remove: (doc) =>
            batchLog(doc).push([entry([{ kind: 'record', sheet: 's1', type: 'comment', id: 'c-snapshot' }])]),
    },
    {
        type: 'stickies',
        build: boardOfTwo,
        gone: 'on-board',
        live: 'on-board-too',
        remove: (doc) => {
            const column = doc.getMap('columns').get('c1');
            const taskIds = column instanceof Y.Map ? column.get('taskIds') : undefined;
            if (taskIds instanceof Y.Array) taskIds.delete(0);
            doc.getMap('tasks').delete('on-board');
        },
    },
];

describe('a deleted comment', () => {
    test.each(DELETES)('of $type is not in what a link reader gets, and a live one is', async (kind) => {
        const { type, build, gone, live, remove } = kind;
        const path = await newPublicDoc(type);
        const stored = await serverDoc(path.id);
        const written = build();
        addMarkedCard(written, type, gone, 'SECRET');
        addMarkedCard(written, type, live, 'LIVE');
        Y.applyUpdate(stored, Y.encodeStateAsUpdate(written));
        const readers = [
            ['a visitor', () => visit(path.id)],
            ['a signed-in link reader', () => authedRequest(bob.sessionToken, stateUrl(path.id))],
        ] as const;
        for (const [who, read] of readers) {
            const body = Buffer.from(await (await read()).bytes());
            expect([who, body.includes('SECRET title'), body.includes('LIVE title')]).toEqual([who, true, true]);
        }

        stored.transact(() => remove(stored));
        for (const [who, read] of readers) {
            const res = await read();
            expect([who, res.status]).toEqual([who, 200]);
            const body = await res.bytes();
            expect([who, Buffer.from(body).includes('SECRET')]).toEqual([who, false]);
            const held = new Y.Doc();
            Y.applyUpdate(held, body);
            const cards = held.getMap(commentMapName(type)).toJSON();
            expect(cards[live]).toEqual(written.getMap(commentMapName(type)).toJSON()[live]);
        }
    });

    // The read leaves cards out of its own copy, so the stored document can still bring the comment back.
    test.each(['an undo', 'a version restore'] as const)(
        'comes back whole with %s after a link reader loaded the document',
        async (way) => {
            const path = await newPublicDoc();
            const { edit } = await member(path.id);
            const written = buildDoc();
            addMarkedCard(written, 'doc', 'c-mark', 'BACK');
            let undo = () => {};
            await edit((held) => {
                Y.applyUpdate(held, Y.encodeStateAsUpdate(written));
                const manager = new Y.UndoManager(held.getXmlFragment('default'));
                undo = () => void manager.undo();
            });
            const parts = await driveGetList(alice.sessionToken, aliceId, mountId, `folder/${path.id}`);
            const chatFolder = findOrFail(parts, (part) => part.name === 'chat');
            const thread = await drivePost<DrivePath>(
                alice.sessionToken,
                aliceId,
                mountId,
                `folder/${chatFolder.id}/create/chat`,
                { fileName: 'BACK.eigenchat' },
            );
            await chatPost(alice.sessionToken, aliceId, mountId, `${thread.id}/messages`, { content: 'a reply' });
            const home = await getHome(aliceId);
            const saved = await home.drive.saveVersion(mountId, path.id);
            const stored = await serverDoc(path.id);
            const anchored = (doc: Y.Doc) => doc.getXmlFragment('default').toString().includes('c-mark');
            const card = (doc: Y.Doc) => doc.getMap('comments').toJSON()['c-mark'];

            await edit((held) => stripMark(held, 'c-mark'));
            await eventually(async () => !anchored(stored), 'the delete to reach the server document');
            const without = await docOf(await visit(path.id));
            expect([anchored(without), card(without)]).toEqual([false, undefined]);

            if (way === 'an undo') await edit(undo);
            else await home.drive.restoreContainer(mountId, path.id, saved.name, home.user);
            await eventually(async () => anchored(stored), 'the anchor to be back');
            expect(card(stored)).toEqual(card(written));
            const messages = await chatGet<{ content: string }[]>(
                alice.sessionToken,
                aliceId,
                mountId,
                `${thread.id}/messages`,
            );
            expect(messages.map((message) => message.content)).toEqual(['a reply']);
            const back = await docOf(await visit(path.id));
            expect([anchored(back), card(back)]).toEqual([true, card(written)]);
        },
    );
});

describe('the ETag names the stored version', () => {
    test('the same ETag answers 304 with no body, and one edit later 200 with another', async () => {
        const doc = await newPublicDoc();
        const { write } = await member(doc.id);
        await write('one');

        const first = await visit(doc.id);
        const etag = first.headers.get('etag') ?? '';
        expect(etag).toMatch(/^"[^"]+"$/);
        expect(collabStateEpoch(etag)).toBe(getDataEpoch(aliceId));

        const unchanged = await visit(doc.id, etag);
        expect(unchanged.status).toBe(304);
        expect(unchanged.headers.get('etag')).toBe(etag);
        expect(unchanged.headers.get('cache-control')).toBe('no-store');
        expect((await unchanged.bytes()).byteLength).toBe(0);

        await write('two');
        const changed = await visit(doc.id, etag);
        expect(changed.headers.get('etag')).not.toBe(etag);
        expect((await docOf(changed)).getText('probe').toString()).toBe('onetwo');
    });

    test('a snapshot that replaces the updates changes it, and a close with nothing new does not', async () => {
        const doc = await newPublicDoc();
        const { write } = await member(doc.id);
        await write('one');
        const before = (await visit(doc.id)).headers.get('etag') ?? '';

        // The close folds the one update into a snapshot.
        for (const ws of sockets) ws.close();
        const { drive } = await getHome(aliceId);
        await drive.closeCollabDocument(mountId, doc.id);
        const folded = (await visit(doc.id)).headers.get('etag') ?? '';
        expect(folded).not.toBe(before);
        expect((await docOf(await visit(doc.id))).getText('probe').toString()).toBe('one');

        // An open and a close with no edit write no new snapshot.
        await drive.getCollabDocument(mountId, doc.id);
        await drive.closeCollabDocument(mountId, doc.id);
        expect((await visit(doc.id, folded)).status).toBe(304);
    });
});

describe('one version is built once and then served from its file', () => {
    test('two requests for one version run one transform, and a later request or a 304 reads no blob', async () => {
        const doc = await newPublicDoc();
        const { write } = await member(doc.id);
        await write('once');
        const run = spyOn(documentTransformRunner, 'run');
        const capture = spyOn(collabSource, 'captureCollabSource');
        const captures = () => capture.mock.calls.filter(([, path]) => path.id === doc.id).length;
        try {
            const [first, second] = await Promise.all([visit(doc.id), visit(doc.id)]);
            expect([first.status, second.status]).toEqual([200, 200]);
            expect(await first.bytes()).toEqual(await second.bytes());
            expect(stateJobs(run).length).toBe(1);
            expect(captures()).toBe(1);

            const hit = await visit(doc.id);
            expect((await docOf(hit)).getText('probe').toString()).toBe('once');
            expect((await visit(doc.id, hit.headers.get('etag') ?? '')).status).toBe(304);
            expect(stateJobs(run).length).toBe(1);
            expect(captures()).toBe(1);
        } finally {
            run.mockRestore();
            capture.mockRestore();
        }
    });

    // Another version's write prunes this one's file at any moment, such as between a look at the file and its send.
    test('a state file that goes as it is read is built again, and the request answers it', async () => {
        const doc = await newPublicDoc();
        const { write } = await member(doc.id);
        await write('kept');
        expect((await visit(doc.id)).status).toBe(200);
        const [cached] = (await cachedFiles(doc.id)).filter((name) => name.endsWith('.yjs'));
        const cacheFile = join((await mountOf(doc.id)).previewsDir, cached);
        const createReadStream = fs.createReadStream;
        const open = spyOn(fs, 'createReadStream').mockImplementation((file, options) => {
            if (file === cacheFile) fs.rmSync(cacheFile, { force: true });
            return createReadStream(file, options);
        });
        const run = spyOn(documentTransformRunner, 'run');
        try {
            const res = await visit(doc.id);
            expect((await docOf(res)).getText('probe').toString()).toBe('kept');
            expect(stateJobs(run).length).toBe(1);
        } finally {
            open.mockRestore();
            run.mockRestore();
        }
        expect(await cachedFiles(doc.id)).toContain(cached);
    });

    test("a miss runs in the background for whoever reads only through the link, and a named reader's in the foreground", async () => {
        const readers = [
            ['a visitor', null, 'background'],
            ['a signed-in non-member', bob.sessionToken, 'background'],
            ['a named reader', charlie.sessionToken, 'foreground'],
            ['the owner', alice.sessionToken, 'foreground'],
        ] as const;
        const docs = await Promise.all(
            readers.map(async () => {
                const doc = await newDoc();
                await putACL(doc.id, { visibility: 'link', add: [{ id: charlie.email, read: true, write: false }] });
                return doc;
            }),
        );
        const run = spyOn(documentTransformRunner, 'run');
        try {
            for (const [i, [who, token, expected]] of readers.entries()) {
                const res = token ? await authedRequest(token, stateUrl(docs[i].id)) : await visit(docs[i].id);
                expect([who, res.status]).toEqual([who, 200]);
                const priorities = stateJobs(run)
                    .splice(0)
                    .map(([, opts]) => opts.priority);
                run.mockClear();
                expect([who, priorities]).toEqual([who, [expected]]);
            }
        } finally {
            run.mockRestore();
        }
    });

    test("a named reader's miss starts its own build instead of waiting on a visitor's", async () => {
        const doc = await newPublicDoc();
        const { write } = await member(doc.id);
        await write('raced');
        const held = holdStateJobs('background');
        try {
            const visitor = visit(doc.id);
            await eventually(async () => held.started('background') === 1);
            const owner = authedRequest(alice.sessionToken, stateUrl(doc.id));
            await eventually(async () => held.started('foreground') === 1, "the owner's own build");
            // The visitor's build is still held, so only the owner's own build can answer it.
            const owned = await owner;
            expect(held.started('foreground')).toBe(1);
            expect(held.started('background')).toBe(1);
            held.release();
            const visited = await visitor;
            expect((await docOf(visited)).getText('probe').toString()).toBe('raced');
            expect((await docOf(owned)).getText('probe').toString()).toBe('raced');
        } finally {
            held.restore();
        }
        expect((await cachedFiles(doc.id)).filter((name) => name.endsWith('.yjs')).length).toBe(1);
    });

    test("a visitor joins a named reader's build, and so does a second named reader", async () => {
        const doc = await newPublicDocForCharlie();
        const { write } = await member(doc.id);
        await write('joined');
        const held = holdStateJobs('foreground');
        const reads = watchAccessReads(doc.id);
        try {
            const first = authedRequest(alice.sessionToken, stateUrl(doc.id));
            await eventually(async () => held.started('foreground') === 1);
            const second = authedRequest(charlie.sessionToken, stateUrl(doc.id));
            const visitor = visit(doc.id);
            await reads.settled(3);
            held.release();
            const answers = await Promise.all([first, second, visitor]);
            expect(answers.map((res) => res.status)).toEqual([200, 200, 200]);
            expect([held.started('foreground'), held.started('background')]).toEqual([1, 0]);
        } finally {
            reads.restore();
            held.restore();
        }
    });

    // The visitor's build ends first and must not take the named build's place with it.
    test("a named reader after a visitor's build failed joins the named build still running", async () => {
        const doc = await newPublicDocForCharlie();
        const { write } = await member(doc.id);
        await write('after');
        const held = holdStateJobs('background', 'foreground');
        const reads = watchAccessReads(doc.id);
        try {
            const visitor = visit(doc.id);
            await eventually(async () => held.started('background') === 1);
            const owner = authedRequest(alice.sessionToken, stateUrl(doc.id));
            await eventually(async () => held.started('foreground') === 1);
            held.fail('background');
            expect((await visitor).status).toBe(500);
            const late = authedRequest(charlie.sessionToken, stateUrl(doc.id));
            await reads.settled(3);
            held.release('foreground');
            expect([(await owner).status, (await late).status]).toEqual([200, 200]);
            expect(held.started('foreground')).toBe(1);
        } finally {
            reads.restore();
            held.restore();
        }
    });

    test('with the queue full a miss answers what a preview route answers', async () => {
        const doc = await newPublicDoc();
        const { write } = await member(doc.id);
        await write('busy');
        const admit = spyOn(documentTransformRunner, 'assertAdmissible').mockImplementation(() => {
            throw new ApiError(503, BUSY_MESSAGE);
        });
        try {
            const state = await visit(doc.id);
            const preview = await app.handle(
                new Request(`http://localhost/drive/${aliceId}/${mountId}/file/${doc.id}/text-preview`),
            );
            expect(state.status).toBe(503);
            expect(state.headers.get('etag')).toBeNull();
            expect([state.status, await state.text()]).toEqual([preview.status, await preview.text()]);
        } finally {
            admit.mockRestore();
        }
        expect((await visit(doc.id)).status).toBe(200);
    });

    test('a state file and a text preview of one document keep each other, and a newer state prunes the older', async () => {
        const doc = await newPublicDoc();
        const { edit, write } = await member(doc.id);
        // A doc's preview renders its body, so a paragraph gives it one.
        await edit((held) => {
            const paragraph = new Y.XmlElement('paragraph');
            paragraph.insert(0, [new Y.XmlText('first')]);
            held.getXmlFragment('default').insert(0, [paragraph]);
        });
        const older = await visit(doc.id);
        expect(older.status).toBe(200);
        const preview = await authedRequest(
            alice.sessionToken,
            `/drive/${aliceId}/${mountId}/file/${doc.id}/text-preview`,
        );
        expect(preview.status).toBe(200);
        const both = await eventually(async () => {
            const files = await cachedFiles(doc.id);
            return files.length === 2 ? files : undefined;
        }, 'a state file beside the text preview');
        expect(both.map((name) => name.split('.').at(-1)).sort()).toEqual(['json', 'yjs']);

        await write(' second');
        expect((await visit(doc.id)).status).toBe(200);
        const kept = await eventually(async () => {
            const files = await cachedFiles(doc.id);
            return files.length === 2 && !files.every((name) => both.includes(name)) ? files : undefined;
        }, 'the prune of the older state file');
        expect(kept.filter((name) => name.endsWith('.json'))).toEqual(both.filter((name) => name.endsWith('.json')));
    });
});

// The version names the rows of one data.db, so a data.db replaced by an older copy can name a cached state again.
describe('a data.db replaced by a version', () => {
    test('drops the cached state, so the same row ids answer the restored content', async () => {
        const doc = await newPublicDoc();
        const home = await getHome(aliceId);
        const { drive } = home;
        const first = await member(doc.id);
        await first.write('v1');
        const saved = await drive.saveVersion(mountId, doc.id);
        await first.write(' v2');
        const before = await visit(doc.id);
        expect((await docOf(before)).getText('probe').toString()).toBe('v1 v2');

        // A data.db whose stored object is gone takes the version's bytes in place.
        for (const ws of sockets) ws.close();
        await drive.closeCollabDocument(mountId, doc.id, { skipFinalSnapshot: true });
        const mount = await mountOf(doc.id);
        const dataDb = present(await mount.getChildByName(doc.id, CONTAINER_DATA_DB), "the container's data.db");
        await mount.reindexQueue?.drain();
        await mount.closeDatabase(dataDb.id, { skipFinalSnapshot: true });
        await mount.storage.delete(await mount.getStorageKey(dataDb.id));
        await drive.restoreContainer(mountId, doc.id, saved.name, home.user);

        // The version's next update takes the id the cached state's last one had.
        const restored = (await serverDoc(doc.id)).getText('probe');
        restored.insert(restored.length, ' restored');
        const after = await visit(doc.id);
        expect(after.headers.get('etag')).toBe(before.headers.get('etag'));
        expect((await docOf(after)).getText('probe').toString()).toBe('v1 restored');
    });
});

// A build that ran out of time or memory would again, each time on the only transform slot, and a link reader's tab
// would retry a 5xx every few seconds. So the version answers the 413 an export or an index answers, once remembered.
describe('a state whose build keeps failing', () => {
    test.each(['timeout', 'out-of-memory'] as const)(
        'one that hit %s runs once for three requests, and a new version tries again',
        async (code) => {
            const doc = await newPublicDoc();
            const { write } = await member(doc.id);
            await write('huge');
            const run = spyOn(documentTransformRunner, 'run').mockImplementation(async () => ({
                ok: false as const,
                error: { code, message: 'Document transform failed' },
            }));
            const errorSpy = spyOn(console, 'error').mockImplementation(() => {});
            try {
                const answers = [await visit(doc.id), await visit(doc.id), await visit(doc.id)];
                expect(answers.map((res) => res.status)).toEqual([413, 413, 413]);
                expect(answers.map((res) => res.headers.get('etag'))).toEqual([null, null, null]);
                expect(stateJobs(run).length).toBe(1);
                expect((await cachedFiles(doc.id)).some((name) => name.endsWith('.yjs.failed'))).toBe(true);

                await write(' and more');
                expect((await visit(doc.id)).status).toBe(413);
                expect(stateJobs(run).length).toBe(2);
            } finally {
                errorSpy.mockRestore();
                run.mockRestore();
            }
            expect((await visit(doc.id)).status).toBe(413);
            await write('!');
            expect((await docOf(await visit(doc.id))).getText('probe').toString()).toBe('huge and more!');
        },
    );
});

describe('who is served', () => {
    test("a visitor's answer is binary and kept by no cache, and a signed-in caller's revalidates", async () => {
        const doc = await newPublicDoc();
        const visitor = await visit(doc.id);
        expect(visitor.headers.get('content-type')).toBe('application/octet-stream');
        expect(visitor.headers.get('cache-control')).toBe('no-store');
        expect(visitor.headers.get('x-robots-tag')).toBe('noindex');

        const owner = await authedRequest(alice.sessionToken, stateUrl(doc.id));
        expect(owner.headers.get('cache-control')).toBe('private, no-cache');
        expect(owner.headers.get('x-robots-tag')).toBeNull();
        expect(owner.headers.get('etag')).toBe(visitor.headers.get('etag'));
    });

    test('a signed-in non-member on an "Anyone signed in" document and a named reader are served', async () => {
        const signedIn = await newDoc();
        await putACL(signedIn.id, { visibility: 'public-read' });
        const named = await newDoc();
        await putACL(named.id, { add: [{ id: charlie.email, read: true, write: false }] });
        const { write } = await member(named.id);
        await write('for charlie');

        expect((await authedRequest(bob.sessionToken, stateUrl(signedIn.id))).status).toBe(200);
        // "Anyone signed in" is no link, so a request with no login is refused.
        expect((await visit(signedIn.id)).status).toBe(403);

        const held = await docOf(await authedRequest(charlie.sessionToken, stateUrl(named.id)));
        expect(held.getText('probe').toString()).toBe('for charlie');
        expect((await authedRequest(bob.sessionToken, stateUrl(named.id))).status).toBe(403);
    });
});

describe('what is refused, as the routes beside it refuse', () => {
    restoreEnvAfterEach(['EIGEN_DEMO']);
    test('a private document and an unknown id: 403 for a visitor and for a signed-in non-member', async () => {
        const doc = await newDoc();
        for (const pathId of [doc.id, crypto.randomUUID()]) {
            expect((await visit(pathId)).status).toBe(403);
            expect((await authedRequest(bob.sessionToken, stateUrl(pathId))).status).toBe(403);
        }
    });

    test('a chat in a public folder: 403 for a visitor, and no document for its owner', async () => {
        const folder = await newFolder();
        await putACL(folder.id, { visibility: 'link' });
        const chat = await drivePost<DrivePath>(
            alice.sessionToken,
            aliceId,
            mountId,
            `folder/${folder.id}/create/chat`,
            { fileName: `state-room-${crypto.randomUUID()}` },
        );
        expect((await visit(chat.id)).status).toBe(403);
        expect((await authedRequest(alice.sessionToken, stateUrl(chat.id))).status).toBe(404);
    });

    test('a public plain file and a public folder are no document: 404, for a visitor and the owner', async () => {
        const folder = await newFolder();
        await putACL(folder.id, { visibility: 'link' });
        const file = await driveUpload(
            alice.sessionToken,
            aliceId,
            mountId,
            folder.id,
            new File(['plain'], 'plain.txt', { type: 'text/plain' }),
        );
        for (const pathId of [folder.id, file.id]) {
            expect((await visit(pathId)).status).toBe(404);
            expect((await authedRequest(alice.sessionToken, stateUrl(pathId))).status).toBe(404);
        }
    });

    test('a path inside a document is no document: its media folder 404, and its data.db 403 for a visitor', async () => {
        const doc = await newPublicDoc();
        const inside = await driveGetList(alice.sessionToken, aliceId, mountId, `folder/${doc.id}`);
        const media = findOrFail(inside, (path) => path.name === 'media');
        const dataDb = findOrFail(inside, (path) => path.name === 'data.db');

        expect((await visit(media.id)).status).toBe(404);
        expect((await visit(dataDb.id)).status).toBe(403);
        for (const pathId of [media.id, dataDb.id]) {
            expect((await authedRequest(alice.sessionToken, stateUrl(pathId))).status).toBe(404);
        }
    });

    test('with public links off a public document is refused', async () => {
        const doc = await newPublicDoc();
        await updateServerSettings({ sharing: { publicLinks: false } });
        try {
            expect((await visit(doc.id)).status).toBe(403);
        } finally {
            await updateServerSettings({ sharing: { publicLinks: true } });
        }
    });

    test('on a demo server a public document is refused', async () => {
        const doc = await newPublicDoc();
        process.env['EIGEN_DEMO'] = '1';
        expect((await visit(doc.id)).status).toBe(403);
        delete process.env['EIGEN_DEMO'];
        expect((await visit(doc.id)).status).toBe(200);
    });

    test('a public document in the trash, or under a trashed folder, is refused', async () => {
        const trashed = await newPublicDoc();
        const folder = await newFolder();
        await putACL(folder.id, { visibility: 'link' });
        const below = await newDoc(folder.id);
        for (const doc of [trashed, below]) expect((await visit(doc.id)).status).toBe(200);

        await driveTrash(alice.sessionToken, aliceId, mountId, [trashed.id]);
        await driveTrash(alice.sessionToken, aliceId, mountId, [folder.id]);
        for (const doc of [trashed, below]) {
            expect((await visit(doc.id)).status).toBe(403);
            expect((await authedRequest(bob.sessionToken, stateUrl(doc.id))).status).toBe(403);
        }
    });
});
