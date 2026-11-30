import { Database } from 'bun:sqlite';
import { beforeAll, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { teamOwnerId } from '@workspace/lib/types';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { Reference } from '@workspace/lib/types/owner';
import { formatMention } from '@workspace/lib/validation';
import { sql } from 'drizzle-orm';
import * as Y from 'yjs';
import { withCommentIndex } from '../../lib/chat/comment-index';
import { CHAT_ROOM_DB_CONFIG } from '../../lib/chat/db-config';
import { messages } from '../../lib/chat/schema';
import { getServerConfig } from '../../lib/config/server-config';
import { getHome } from '../../lib/home';
import { CONTAINER_DATA_DB } from '../../lib/mount/container-dbs';
import { convertOwner, startRun } from '../../scripts/eigen-is/convert-references';
import { testRef } from '../reference-test-helpers';
import type { TestUser } from '../setup';
import {
    addMember,
    addTeamMount,
    assertJson,
    authedRequest,
    createTeam,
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
// Alice's own drive, where the helpers write unless a test names another.
let mine: Place;
// An address on the mail domain that no account holds.
const ghost = 'ghost@test.eigen.is';
const API_DIR = path.join(import.meta.dir, '../../..');

type Place = { ownerId: string; mountId: string; rootId: string };

beforeAll(async () => {
    const ctx = await getTestContext();
    alice = ctx.alice.user;
    bob = await createTestUser(`bob-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123', 'Bob Visser');
    guest = await createTestGuest('Outside Guest');
    mine = await placeOf(alice.id);
});

async function placeOf(ownerId: string): Promise<Place> {
    const mountId = await firstMountId(alice.sessionToken, ownerId);
    const rootId = (await driveGet<DrivePath>(alice.sessionToken, ownerId, mountId, 'root')).id;
    return { ownerId, mountId, rootId };
}

function call(user: TestUser, method: string, path: string, body?: object): Promise<Response> {
    return authedRequest(user.sessionToken, path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
    });
}

async function create(type: 'chat' | 'doc' | 'stickies', parentId = mine.rootId, place = mine): Promise<DrivePath> {
    return drivePost<DrivePath>(alice.sessionToken, place.ownerId, place.mountId, `folder/${parentId}/create/${type}`, {
        fileName: `eigen-is-${crypto.randomUUID()}`,
    });
}

async function share(pathId: string, ...people: string[]): Promise<void> {
    const add = people.map((id) => ({ id, read: true, write: true }));
    await assertJson(await call(alice, 'PUT', `/drive/${alice.id}/${mine.mountId}/path/${pathId}/acl`, { add }));
}

async function post(user: TestUser, chatId: string, content: string): Promise<void> {
    await assertJson(await call(user, 'POST', `/chat/${alice.id}/${mine.mountId}/${chatId}/messages`, { content }));
}

async function childOf(parentId: string, name: string, place = mine): Promise<DrivePath> {
    const { drive } = await getHome(place.ownerId);
    return findOrFail(await drive.getFolderContents(place.mountId, parentId), (child) => child.name === name);
}

type MessageRow = { author: string; type: string; content: string; whisperTo: string | null };

async function messagesOf(chatId: string, place = mine): Promise<MessageRow[]> {
    const { drive } = await getHome(place.ownerId);
    const dataDb = await childOf(chatId, CONTAINER_DATA_DB, place);
    return drive.withDatabase(place.mountId, CHAT_ROOM_DB_CONFIG, dataDb.id, async ({ db }) =>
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
async function writeOldMessages(chatId: string, rows: readonly MessageRow[], place = mine): Promise<void> {
    const { drive } = await getHome(place.ownerId);
    const dataDb = await childOf(chatId, CONTAINER_DATA_DB, place);
    await drive.withDatabase(place.mountId, CHAT_ROOM_DB_CONFIG, dataDb.id, async ({ db }) => {
        for (const [index, row] of rows.entries()) {
            db.run(
                sql`INSERT INTO messages (id, author, type, content, whisperTo) VALUES (${`old-${index}`}, ${row.author}, ${row.type}, ${row.content}, ${row.whisperTo})`,
            );
        }
    });
}

// A doc with one card's thread, the thread's row in comments.db and the card in the doc's Y.Doc.
async function docWithCard(): Promise<{ doc: DrivePath; thread: DrivePath }> {
    const doc = await create('doc');
    await share(doc.id, bob.email, guest.email);
    const thread = await create('chat', (await childOf(doc.id, 'chat')).id);
    return { doc, thread };
}

async function commentRow(docId: string, chatName: string) {
    const { drive } = await getHome(alice.id);
    return withCommentIndex(drive, mine.mountId, docId, async (index) => {
        const row = await index.get(chatName);
        if (!row) throw new Error(`no row for ${chatName}`);
        return { assignee: row.assignee, resolvedBy: row.resolvedBy, lastAuthor: row.lastAuthor };
    });
}

// Comment rows as a build from before 0.5.0 wrote them: the person's address in every column.
async function writeOldCommentRow(docId: string, chatName: string, person: string): Promise<void> {
    const { drive } = await getHome(alice.id);
    await withCommentIndex(drive, mine.mountId, docId, async (index) => {
        await index.ensureComment(chatName);
        await index.updateActivity(chatName, testRef(person));
        await index.resolve(chatName, testRef(person));
        await index.assign(chatName, testRef(person));
    });
}

// Writes the card, and a column on a board, through the open document, as the browser's edit reaches it.
async function writeCard(path: DrivePath, mapName: 'comments' | 'tasks', creator: string): Promise<void> {
    const { drive } = await getHome(alice.id);
    const { doc } = await drive.getCollabDocument(mine.mountId, path.id);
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
    await drive.closeCollabDocument(mine.mountId, path.id);
}

async function creators(path: DrivePath, mapName: 'comments' | 'tasks'): Promise<unknown[]> {
    const { drive } = await getHome(alice.id);
    const { doc } = await drive.getCollabDocument(mine.mountId, path.id);
    const read = (name: string) =>
        [...doc.getMap(name).values()].map((item) => (item instanceof Y.Map ? item.get('creator') : undefined));
    const found = [...read(mapName), ...read('columns')];
    await drive.closeCollabDocument(mine.mountId, path.id);
    return found;
}

async function updatedAt(path: DrivePath): Promise<Date | undefined> {
    const { drive } = await getHome(alice.id);
    return (await drive.getPath(mine.mountId, path.id))?.updatedAt;
}

// Through the run's own entry for one home, which opens it, converts it and closes it again.
async function convert(dryRun = false, ownerId = alice.id) {
    const run = startRun(dryRun);
    await convertOwner(ownerId, run);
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

        const report = await convert();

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

        const report = await convert();

        expect(await messagesOf(old.id)).toEqual(rows);
        expect(report.left.get(ghost)).toBeDefined();
    });
});

describe('A comment', () => {
    test("an assignee, a resolver and a last author convert to what 0.5.0 writes, and a guest's stay", async () => {
        const written = await docWithCard();
        const base = `/collab/${alice.id}/${mine.mountId}/${written.doc.id}/comments/${written.thread.name}`;
        await assertJson(await call(alice, 'PATCH', `${base}/assignee`, { assignee: bob.id }));
        await assertJson(await call(bob, 'PATCH', `${base}/status`, { status: 'resolved' }));
        await post(bob, written.thread.id, 'done');

        const old = await docWithCard();
        const guestRow = await docWithCard();
        await writeOldCommentRow(old.doc.id, old.thread.name, bob.email);
        await writeOldCommentRow(guestRow.doc.id, guestRow.thread.name, guest.email);

        await convert();

        expect(await commentRow(old.doc.id, old.thread.name)).toEqual(
            await commentRow(written.doc.id, written.thread.name),
        );
        const guestRef = testRef(guest.email);
        expect(await commentRow(guestRow.doc.id, guestRow.thread.name)).toEqual({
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

        await convert();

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

        await convert();

        expect(await creators(old, 'tasks')).toEqual([bob.id, bob.id]);
        expect(await creators(old, 'tasks')).toEqual(await creators(written, 'tasks'));
        expect(await creators(outside, 'tasks')).toEqual([guest.email, guest.email]);
        expect(await creators(empty, 'tasks')).toEqual(['', '']);
    });

    test('a converted document and board keep their Modified time', async () => {
        const doc = await create('doc');
        const board = await create('stickies');
        await writeCard(doc, 'comments', bob.email);
        await writeCard(board, 'tasks', bob.email);
        const modified = new Date('2025-03-04T05:06:07Z');
        const { drive } = await getHome(alice.id);
        for (const path of [doc, board]) await drive.touchUpdatedAt(mine.mountId, path.id, modified);

        await convert();

        expect(await creators(doc, 'comments')).toEqual([bob.id]);
        expect(await updatedAt(doc)).toEqual(modified);
        expect(await updatedAt(board)).toEqual(modified);
    });
});

describe('The walk', () => {
    test("reaches a thread in a document's chat folder and a chat in a folder", async () => {
        const { thread } = await docWithCard();
        const folder = await drivePost<DrivePath>(alice.sessionToken, alice.id, mine.mountId, `folder/${mine.rootId}`, {
            folderName: `eigen-is-${crypto.randomUUID()}`,
        });
        const nested = await create('chat', folder.id);
        const row: MessageRow = { author: bob.email, type: 'message', content: 'hi', whisperTo: null };
        await writeOldMessages(thread.id, [row]);
        await writeOldMessages(nested.id, [row]);

        await convert();

        for (const chat of [thread, nested]) expect((await messagesOf(chat.id)).at(-1)?.author).toBe(bob.id);
    });

    test("reaches a team's drive", async () => {
        const ctx = await getTestContext();
        const orgId = getServerConfig()?.orgId ?? '';
        await authedRequest(alice.sessionToken, '/auth/organization/set-active', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ organizationId: orgId }),
        });
        const teamId = await createTeam(ctx, orgId, `Team ${crypto.randomUUID()}`);
        await addMember(ctx, teamId, alice.id);
        await addTeamMount(ctx, teamId, 'Team drive');
        const team = await placeOf(teamOwnerId(teamId));
        const chat = await create('chat', team.rootId, team);
        await writeOldMessages(chat.id, [{ author: bob.email, type: 'message', content: 'hi', whisperTo: null }], team);

        await convert(false, team.ownerId);

        expect((await messagesOf(chat.id, team))[0]?.author).toBe(bob.id);
    });
});

describe('A run', () => {
    test('a dry run lists the change and makes none, and a second run finds nothing to change', async () => {
        const old = await create('chat');
        const row: MessageRow = { author: bob.email, type: 'message', content: 'hi', whisperTo: null };
        await writeOldMessages(old.id, [row]);
        const board = await create('stickies');
        await writeCard(board, 'tasks', bob.email);

        const dry = await convert(true);
        expect(dry.rows).toBeGreaterThan(0);
        expect(dry.cards).toBe(2);
        expect(await messagesOf(old.id)).toEqual([row]);
        expect(await creators(board, 'tasks')).toEqual([bob.email, bob.email]);

        const real = await convert();
        expect(real.rows).toBe(dry.rows);
        expect(real.cards).toBe(dry.cards);
        expect((await messagesOf(old.id))[0]?.author).toBe(bob.id);

        const again = await convert();
        expect({ containers: again.containers, rows: again.rows, cards: again.cards }).toEqual({
            containers: 0,
            rows: 0,
            cards: 0,
        });
    });

    test('a document whose Y.Doc fails to open still counts the comment rows it converted', async () => {
        const { doc, thread } = await docWithCard();
        await writeOldCommentRow(doc.id, thread.name, bob.email);
        const { drive } = await getHome(alice.id);
        const mount = findOrFail(drive.getMounts(), (each) => each.id === mine.mountId);
        await mount.deletePath((await childOf(doc.id, CONTAINER_DATA_DB)).id);

        const report = await convert();

        expect(report.rows).toBe(1);
        expect(report.containers).toBe(1);
        expect(report.skipped.some((line) => line.includes(doc.name))).toBe(true);
        expect((await commentRow(doc.id, thread.name)).assignee).toBe(testRef(bob.id));
    });
});

// The proof of one holder per address reads a copy of the data from before 0.5.0, so it runs as the script does, on a
// data folder built by hand: its accounts, and one drive's file history.
describe('The two-holder proof', () => {
    test('lists an address with two ids, with an id that does not hold it now, and with no holder now', async () => {
        const root = fs.mkdtempSync(path.join(tmpdir(), 'eigen-is-two-holders-'));
        const write = (file: string, statements: string) => {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            const db = new Database(file, { create: true });
            db.run(statements);
            db.close();
        };
        try {
            write(path.join(root, 'server/eigen.db'), 'CREATE TABLE shares (id TEXT)');
            write(
                path.join(root, 'server/users3.db'),
                `CREATE TABLE user (id TEXT, email TEXT, role TEXT);
                 INSERT INTO user VALUES ('id-two-b', 'two@test.eigen.is', 'user'), ('id-moved-new', 'moved@test.eigen.is', 'user'), ('id-kept', 'kept@test.eigen.is', 'user')`,
            );
            write(
                path.join(root, 'home/id-kept/mounts/default/metadata.db'),
                `CREATE TABLE file_events (actorUserId TEXT, actorEmail TEXT);
                 INSERT INTO file_events VALUES ('id-two-a', 'two@test.eigen.is'), ('id-two-b', 'two@test.eigen.is'),
                     ('id-moved-old', 'moved@test.eigen.is'), ('id-gone', 'gone@test.eigen.is'),
                     ('id-kept', 'kept@test.eigen.is'), ('id-outside', 'someone@example.com')`,
            );
            const proc = Bun.spawn([process.execPath, 'src/scripts/convert-eigen-is.ts', '--two-holders'], {
                cwd: API_DIR,
                env: { ...process.env, EIGEN_DATA_ROOT: root, MAIL_DOMAIN: 'test.eigen.is' },
                stdout: 'pipe',
                stderr: 'pipe',
            });
            const [stdout, stderr, code] = await Promise.all([
                new Response(proc.stdout).text(),
                new Response(proc.stderr).text(),
                proc.exited,
            ]);
            expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
            const section = (heading: string) => {
                const lines = stdout.split('\n');
                const start = lines.findIndex((line) => line.includes(heading));
                const end = lines.findIndex((line, i) => i > start && line.startsWith('[eigen-is]'));
                return lines
                    .slice(start + 1, end === -1 ? undefined : end)
                    .flatMap((line) => (line.trim() ? [line.trim().split(':')[0]] : []));
            };
            expect(section('two holders or more')).toEqual(['two@test.eigen.is']);
            expect(section('an id that does not hold the address now')).toEqual([
                'moved@test.eigen.is',
                'two@test.eigen.is',
            ]);
            expect(section('nobody holds now')).toEqual(['gone@test.eigen.is']);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });
});
