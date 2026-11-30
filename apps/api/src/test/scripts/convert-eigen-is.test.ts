import { beforeAll, describe, expect, test } from 'bun:test';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { Reference } from '@workspace/lib/types/owner';
import { formatMention } from '@workspace/lib/validation';
import { sql } from 'drizzle-orm';
import * as Y from 'yjs';
import { withCommentIndex } from '../../lib/chat/comment-index';
import { CHAT_ROOM_DB_CONFIG } from '../../lib/chat/db-config';
import { messages } from '../../lib/chat/schema';
import { getHome } from '../../lib/home';
import { CONTAINER_DATA_DB } from '../../lib/mount/container-dbs';
import { convertHome, startRun } from '../../scripts/eigen-is/convert-references';
import { testRef } from '../reference-test-helpers';
import type { TestUser } from '../setup';
import {
    assertJson,
    authedRequest,
    createTestGuest,
    createTestUser,
    driveGet,
    drivePost,
    findOrFail,
    firstMountId,
    getTestContext,
} from '../setup';

// The eigen.is conversion: a container that still holds the addresses of before 0.5.0, converted, equals the one
// 0.5.0 writes for the same people. A member's address becomes their id, and every other value stays.

let alice: TestUser;
let bob: TestUser;
let guest: TestUser;
let mountId: string;
let rootId: string;
// An address on the mail domain that no account holds.
const ghost = 'ghost@test.eigen.is';

beforeAll(async () => {
    const ctx = await getTestContext();
    alice = ctx.alice.user;
    bob = await createTestUser(`bob-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123', 'Bob Visser');
    guest = await createTestGuest('Outside Guest');
    mountId = await firstMountId(alice.sessionToken, alice.id);
    rootId = (await driveGet<DrivePath>(alice.sessionToken, alice.id, mountId, 'root')).id;
});

function call(user: TestUser, method: string, path: string, body?: object): Promise<Response> {
    return authedRequest(user.sessionToken, path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
    });
}

async function create(type: 'chat' | 'doc' | 'stickies', parentId = rootId): Promise<DrivePath> {
    return drivePost<DrivePath>(alice.sessionToken, alice.id, mountId, `folder/${parentId}/create/${type}`, {
        fileName: `eigen-is-${crypto.randomUUID()}`,
    });
}

async function share(pathId: string, ...people: string[]): Promise<void> {
    const add = people.map((id) => ({ id, read: true, write: true }));
    await assertJson(await call(alice, 'PUT', `/drive/${alice.id}/${mountId}/path/${pathId}/acl`, { add }));
}

async function post(user: TestUser, chatId: string, content: string): Promise<void> {
    await assertJson(await call(user, 'POST', `/chat/${alice.id}/${mountId}/${chatId}/messages`, { content }));
}

async function chatDataDb(chatId: string): Promise<string> {
    const { drive } = await getHome(alice.id);
    return findOrFail(await drive.getFolderContents(mountId, chatId), (child) => child.name === CONTAINER_DATA_DB).id;
}

type MessageRow = { author: string; type: string; content: string; whisperTo: string | null };

async function messagesOf(chatId: string): Promise<MessageRow[]> {
    const { drive } = await getHome(alice.id);
    return drive.withDatabase(mountId, CHAT_ROOM_DB_CONFIG, await chatDataDb(chatId), async ({ db }) =>
        db
            .select({
                author: messages.author,
                type: messages.type,
                content: messages.content,
                whisperTo: messages.whisperTo,
            })
            .from(messages)
            .orderBy(sql`rowid`)
            .all(),
    );
}

// Rows as a build from before 0.5.0 wrote them, in the 0.5.0 layout: an address where a person is named.
async function writeOldMessages(chatId: string, rows: readonly MessageRow[]): Promise<void> {
    const { drive } = await getHome(alice.id);
    await drive.withDatabase(mountId, CHAT_ROOM_DB_CONFIG, await chatDataDb(chatId), async ({ db }) => {
        for (const [index, row] of rows.entries()) {
            db.run(
                sql`INSERT INTO messages (id, author, type, content, whisperTo) VALUES (${`old-${index}`}, ${row.author}, ${row.type}, ${row.content}, ${row.whisperTo})`,
            );
        }
    });
}

// A doc with one card's thread, the thread's row in comments.db and the card in the doc's Y.Doc.
async function docWithCard(): Promise<{ doc: DrivePath; chatName: string }> {
    const doc = await create('doc');
    await share(doc.id, bob.email, guest.email);
    const chatFolder = findOrFail(
        await driveGet<DrivePath[]>(alice.sessionToken, alice.id, mountId, `folder/${doc.id}`),
        (child) => child.name === 'chat',
    );
    const thread = await create('chat', chatFolder.id);
    return { doc, chatName: thread.name };
}

async function commentRow(docId: string, chatName: string) {
    const { drive } = await getHome(alice.id);
    return withCommentIndex(drive, mountId, docId, async (index) => {
        const row = await index.get(chatName);
        if (!row) throw new Error(`no row for ${chatName}`);
        return { assignee: row.assignee, resolvedBy: row.resolvedBy, lastAuthor: row.lastAuthor };
    });
}

// Writes the card, and a column on a board, through the open document, as the browser's edit reaches it.
async function writeCard(path: DrivePath, mapName: 'comments' | 'tasks', creator: string): Promise<void> {
    const { drive } = await getHome(alice.id);
    const { doc } = await drive.getCollabDocument(mountId, path.id);
    doc.transact(() => {
        const card = new Y.Map<unknown>();
        card.set('id', 'card-1');
        card.set('title', 'A card');
        card.set('creator', creator);
        doc.getMap(mapName).set('card-1', card);
        if (mapName === 'tasks') {
            const column = new Y.Map<unknown>();
            column.set('id', 'column-1');
            column.set('title', 'To do');
            column.set('creator', creator);
            doc.getMap('columns').set('column-1', column);
        }
    });
    await drive.closeCollabDocument(mountId, path.id);
}

async function creators(path: DrivePath, mapName: 'comments' | 'tasks'): Promise<unknown[]> {
    const { drive } = await getHome(alice.id);
    const { doc } = await drive.getCollabDocument(mountId, path.id);
    const read = (name: string) =>
        [...doc.getMap(name).values()].map((item) => (item instanceof Y.Map ? item.get('creator') : undefined));
    const found = [...read(mapName), ...read('columns')];
    await drive.closeCollabDocument(mountId, path.id);
    return found;
}

async function convertAlicesHome(dryRun = false) {
    const run = startRun(dryRun);
    await convertHome(await getHome(alice.id), run);
    return run.report;
}

describe('A chat', () => {
    test('a member, a whisper to a member and an emote at a member convert to what 0.5.0 writes', async () => {
        const written = await create('chat');
        await share(written.id, bob.email, guest.email);
        await post(bob, written.id, 'hello from bob');
        await post(alice, written.id, `/whisper ${formatMention(testRef(bob.id))} psst`);
        await post(alice, written.id, `/wave ${formatMention(testRef(bob.id))}`);
        await post(guest, written.id, 'hello from outside');

        const old = await create('chat');
        await writeOldMessages(old.id, [
            { author: bob.email.toUpperCase(), type: 'message', content: 'hello from bob', whisperTo: null },
            { author: alice.email, type: 'whisper', content: 'psst', whisperTo: bob.email },
            { author: alice.email, type: 'emote', content: `$wave:${bob.email}`, whisperTo: null },
            { author: guest.email, type: 'message', content: 'hello from outside', whisperTo: null },
        ]);

        const report = await convertAlicesHome();

        expect(await messagesOf(old.id)).toEqual(await messagesOf(written.id));
        expect(report.left.get(guest.email)).toBeDefined();
    });

    test('an own-domain address nobody holds stays, and so does a message that only reads like an emote', async () => {
        const old = await create('chat');
        const rows: MessageRow[] = [
            { author: ghost, type: 'message', content: `a note for ${bob.email}`, whisperTo: null },
            { author: ghost, type: 'whisper', content: 'psst', whisperTo: ghost },
            { author: ghost, type: 'emote', content: `$wave:${ghost}`, whisperTo: null },
            { author: guest.email, type: 'message', content: `$wave:${bob.email}`, whisperTo: null },
        ];
        await writeOldMessages(old.id, rows);

        const report = await convertAlicesHome();

        expect(await messagesOf(old.id)).toEqual(rows);
        expect(report.left.get(ghost)).toBeDefined();
    });
});

describe('A comment', () => {
    test("an assignee, a resolver and a last author convert to what 0.5.0 writes, and a guest's stay", async () => {
        const written = await docWithCard();
        const base = `/collab/${alice.id}/${mountId}/${written.doc.id}/comments/${written.chatName}`;
        await assertJson(await call(alice, 'PATCH', `${base}/assignee`, { assignee: bob.id }));
        await assertJson(await call(bob, 'PATCH', `${base}/status`, { status: 'resolved' }));
        const { drive } = await getHome(alice.id);
        const threadId = findOrFail(
            await drive.getFolderContents(
                mountId,
                findOrFail(await drive.getFolderContents(mountId, written.doc.id), (c) => c.name === 'chat').id,
            ),
            (c) => c.name === written.chatName,
        ).id;
        await post(bob, threadId, 'done');

        const old = await docWithCard();
        const guestRow = await docWithCard();
        for (const [card, person] of [
            [old, bob.email],
            [guestRow, guest.email],
        ] as const) {
            await withCommentIndex(drive, mountId, card.doc.id, async (index) => {
                await index.ensureComment(card.chatName);
                await index.updateActivity(card.chatName, testRef(person));
                await index.resolve(card.chatName, testRef(person));
                await index.assign(card.chatName, testRef(person));
            });
        }

        await convertAlicesHome();

        expect(await commentRow(old.doc.id, old.chatName)).toEqual(await commentRow(written.doc.id, written.chatName));
        const guestRef = testRef(guest.email);
        expect(await commentRow(guestRow.doc.id, guestRow.chatName)).toEqual({
            assignee: guestRef,
            resolvedBy: guestRef,
            lastAuthor: guestRef,
        });
    });
});

describe('A card', () => {
    test("a comment card's creator converts to what 0.5.0 writes", async () => {
        const written = await create('doc');
        const old = await create('doc');
        const member: Reference = testRef(bob.id);
        await writeCard(written, 'comments', member);
        await writeCard(old, 'comments', bob.email);

        await convertAlicesHome();

        expect(await creators(old, 'comments')).toEqual(await creators(written, 'comments'));
    });

    test("a Stickies card's and column's creator convert, and an outside or empty creator stays", async () => {
        const written = await create('stickies');
        const old = await create('stickies');
        const outside = await create('stickies');
        const empty = await create('stickies');
        await writeCard(written, 'tasks', bob.id);
        await writeCard(old, 'tasks', bob.email);
        await writeCard(outside, 'tasks', guest.email);
        await writeCard(empty, 'tasks', '');

        await convertAlicesHome();

        expect(await creators(old, 'tasks')).toEqual([bob.id, bob.id]);
        expect(await creators(old, 'tasks')).toEqual(await creators(written, 'tasks'));
        expect(await creators(outside, 'tasks')).toEqual([guest.email, guest.email]);
        expect(await creators(empty, 'tasks')).toEqual(['', '']);
    });
});

describe('A run', () => {
    test('a dry run lists the change and makes none, and a second run finds nothing to change', async () => {
        const old = await create('chat');
        const row: MessageRow = { author: bob.email, type: 'message', content: 'hi', whisperTo: null };
        await writeOldMessages(old.id, [row]);

        const dry = await convertAlicesHome(true);
        expect(dry.rows).toBeGreaterThan(0);
        expect(await messagesOf(old.id)).toEqual([row]);

        const real = await convertAlicesHome();
        expect(real.rows).toBe(dry.rows);
        expect(real.cards).toBe(dry.cards);
        expect((await messagesOf(old.id))[0]?.author).toBe(bob.id);

        const again = await convertAlicesHome();
        expect({ containers: again.containers, rows: again.rows, cards: again.cards }).toEqual({
            containers: 0,
            rows: 0,
            cards: 0,
        });
    });
});
