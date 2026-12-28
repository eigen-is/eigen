import { Database as BunDatabase } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { chatActivityTag, chatMentionTag } from '@workspace/lib/notification/tags';
import type { ChatMessage, DrivePath } from '@workspace/lib/types';
import { DRIVE_MIME_CHAT } from '@workspace/lib/types';
import type { Notification } from '@workspace/lib/types/notification';
import { SSEventType } from '@workspace/lib/types/sse';
import { formatMention } from '@workspace/lib/validation';
import { sql } from 'drizzle-orm';
import { CHAT_ROOM_DB_CONFIG } from '../../lib/chat/db-config';
import { messages } from '../../lib/chat/schema';
import { ManagedDatabase } from '../../lib/core';
import { getHome } from '../../lib/home';
import * as homeRelay from '../../lib/home/home-relay';
import * as references from '../../lib/user/references';
import { testRef } from '../reference-test-helpers';
import type { SSECollector, TestContext, TestUser } from '../setup';
import {
    assertJson,
    authedRequest,
    bulkFailures,
    call,
    chatGet,
    chatPost,
    collectSSE,
    createTestGuest,
    driveGet,
    driveGetList,
    drivePost,
    drivePut,
    driveTrash,
    driveUpload,
    firstMountId,
    getTestContext,
} from '../setup';
import { TEST_DATA_DIR } from '../test-env';
import { eventually, findOrFail, present } from '../wait-test-helpers';

// The chat notifications are delivered after the post answers, so wait until the list has what the test needs.
async function notificationsWhen(
    token: string,
    userId: string,
    ready: (rows: Notification[]) => boolean,
    what: string,
): Promise<Notification[]> {
    return eventually(async () => {
        const rows = await assertJson<Notification[]>(await authedRequest(token, `/notifications/${userId}`));
        return ready(rows) ? rows : undefined;
    }, what);
}

describe('Chat', () => {
    let ctx: TestContext;
    let aliceRootId: string;
    let aliceMountId: string;

    beforeAll(async () => {
        ctx = await getTestContext();

        aliceMountId = await firstMountId(ctx.alice.user.sessionToken, ctx.alice.user.id);

        const root = await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, 'root');
        aliceRootId = root.id;
    });

    const alice = () => ctx.alice.user;
    const canWrite = (user: TestUser) => ({ id: user.email, read: true, write: true });

    // A chat of Alice's with a name of its own, shared with each entry given.
    async function newChat(
        shares: { id: string; read: boolean; write: boolean }[] = [],
        fileName = `chat-${crypto.randomUUID()}`,
    ): Promise<string> {
        const chat = await drivePost<DrivePath>(
            alice().sessionToken,
            alice().id,
            aliceMountId,
            `folder/${aliceRootId}/create/chat`,
            { fileName },
        );
        if (shares.length > 0) {
            await drivePut(alice().sessionToken, alice().id, aliceMountId, `path/${chat.id}/acl`, { add: shares });
        }
        return chat.id;
    }

    function post(user: TestUser, chatId: string, body: object): Promise<Response> {
        return call(user, 'POST', `/chat/${alice().id}/${aliceMountId}/${chatId}/messages`, body);
    }

    function postOk(user: TestUser, chatId: string, body: Record<string, unknown>): Promise<ChatMessage> {
        return chatPost<ChatMessage>(user.sessionToken, alice().id, aliceMountId, `${chatId}/messages`, body);
    }

    function messagesFor(user: TestUser, chatId: string): Promise<ChatMessage[]> {
        return chatGet<ChatMessage[]>(user.sessionToken, alice().id, aliceMountId, `${chatId}/messages`);
    }

    const messageUrl = (chatId: string, messageId: string) =>
        `/chat/${alice().id}/${aliceMountId}/${chatId}/messages/${messageId}`;

    async function mediaFolderOf(chatId: string): Promise<string> {
        const contents = await driveGet<DrivePath[]>(
            alice().sessionToken,
            alice().id,
            aliceMountId,
            `folder/${chatId}`,
        );
        return findOrFail(contents, (item: DrivePath) => item.name === 'media').id;
    }

    function uploadTo(folderId: string, name: string, text: string): Promise<DrivePath> {
        const file = new File([text], name, { type: 'text/plain' });
        return driveUpload(alice().sessionToken, alice().id, aliceMountId, folderId, file);
    }

    async function dataDbOf(chatId: string) {
        const { mount, path } = await (await getHome(alice().id)).drive.resolveFile(aliceMountId, chatId);
        return { mount, dataDb: present(await mount.getChildByName(path.id, 'data.db'), "the chat's data.db") };
    }

    describe('Chat Creation', () => {
        test('create chat', async () => {
            const fileName = `Team Chat ${crypto.randomUUID()}`;
            const data = await drivePost<DrivePath>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}/create/chat`,
                { fileName },
            );
            expect(data.name).toBe(`${fileName}.eigenchat`);
            expect(data.type).toBe('chat');
            expect(data.mimeType).toBe(DRIVE_MIME_CHAT);
        });

        test('chat appears in folder listing', async () => {
            const chatId = await newChat();
            const contents = await driveGet<DrivePath[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
            );
            const chat = findOrFail(contents, (item: DrivePath) => item.id === chatId);
            expect(chat.type).toBe('chat');
        });

        test('chat has data.db and media subfolder', async () => {
            const chatId = await newChat();
            const contents = await driveGet<DrivePath[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${chatId}`,
            );
            findOrFail(contents, (item: DrivePath) => item.name === 'data.db');
            const media = findOrFail(contents, (item: DrivePath) => item.name === 'media');
            expect(media.type).toBe('folder');
        });
    });

    describe('Embedded Chat in Doc', () => {
        test('create doc creates chat/ subfolder with General chat', async () => {
            const doc = await drivePost<DrivePath>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}/create/doc`,
                { fileName: `Test Doc ${crypto.randomUUID()}` },
            );

            const contents = await driveGet<DrivePath[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${doc.id}`,
            );
            const chatFolder = findOrFail(contents, (item: DrivePath) => item.name === 'chat');
            expect(chatFolder.type).toBe('folder');
        });
    });

    describe('Messages', () => {
        // A chat of its own holding one message of Alice's.
        async function chatWithMessage(): Promise<{ chatId: string; message: ChatMessage }> {
            const chatId = await newChat();
            return { chatId, message: await postOk(alice(), chatId, { content: 'Hello, world!' }) };
        }

        test('post message', async () => {
            const chatId = await newChat();
            const data = await postOk(alice(), chatId, { content: 'Hello, world!' });
            expect(data.content).toBe('Hello, world!');
            expect(data.type).toBe('message');
            expect(data.author).toBe(testRef(ctx.alice.user.id));
            expect('authorId' in data).toBe(false);
            expect((await messagesFor(alice(), chatId)).map((m) => m.id)).toEqual([data.id]);
        });

        test('get messages returns posted message', async () => {
            const { chatId } = await chatWithMessage();
            const data = await messagesFor(alice(), chatId);
            expect(data.map((m) => m.content)).toEqual(['Hello, world!']);
        });

        test('post emote message', async () => {
            const chatId = await newChat();
            const data = await postOk(alice(), chatId, { content: 'waves', type: 'emote' });
            expect(data.type).toBe('emote');
            expect(data.content).toBe('waves');
        });

        test('edit message', async () => {
            const { chatId, message } = await chatWithMessage();
            const res = await call(alice(), 'PATCH', messageUrl(chatId, message.id), { content: 'Hello, edited!' });
            const data = await assertJson<ChatMessage>(res);
            expect(data.content).toBe('Hello, edited!');
            const [stored] = await messagesFor(alice(), chatId);
            // The store keeps whole seconds, the answer the moment of the edit.
            const second = (date: Date | null) => (date ? Math.floor(date.getTime() / 1000) : null);
            expect({ content: stored.content, editedAt: second(stored.editedAt) }).toEqual({
                content: 'Hello, edited!',
                editedAt: second(data.editedAt),
            });
            expect(data.editedAt).toBeInstanceOf(Date);
        });

        test('an edit longer than a post may be is refused and changes nothing', async () => {
            const { chatId, message } = await chatWithMessage();
            const res = await call(alice(), 'PATCH', messageUrl(chatId, message.id), { content: 'x'.repeat(50001) });
            expect(res.status).toBe(422);
            const messages = await messagesFor(alice(), chatId);
            expect(messages.find((m) => m.id === message.id)?.content).toBe('Hello, world!');
        });

        async function storedIds(chatId: string): Promise<string[]> {
            const { mount, dataDb } = await dataDbOf(chatId);
            return mount.withDatabase(CHAT_ROOM_DB_CONFIG, dataDb.id, async ({ db }) =>
                db
                    .select({ id: messages.id })
                    .from(messages)
                    .all()
                    .map((row) => row.id),
            );
        }

        test('a deleted message leaves the chat and its database', async () => {
            const { chatId, message } = await chatWithMessage();
            const res = await call(alice(), 'DELETE', messageUrl(chatId, message.id));
            expect(await assertJson<{ success: boolean }>(res)).toEqual({ success: true });
            expect(await messagesFor(alice(), chatId)).toEqual([]);
            expect(await storedIds(chatId)).toEqual([]);
        });

        test('an edit of a deleted message is refused and brings nothing back', async () => {
            const { chatId, message } = await chatWithMessage();
            await assertJson(await call(alice(), 'DELETE', messageUrl(chatId, message.id)));
            const res = await call(alice(), 'PATCH', messageUrl(chatId, message.id), { content: 'Back from the dead' });
            expect(res.status).toBe(404);
            expect(await messagesFor(alice(), chatId)).toEqual([]);
            expect(await storedIds(chatId)).toEqual([]);
        });

        test('reply to message', async () => {
            const { chatId, message } = await chatWithMessage();
            const reply = await postOk(alice(), chatId, { content: 'This is a reply', replyTo: message.id });
            expect(reply.replyTo).toBe(message.id);
        });
    });

    describe('Message limit query param', () => {
        let chatId: string;

        beforeAll(async () => {
            chatId = await newChat();
            await postOk(alice(), chatId, { content: 'first' });
            await postOk(alice(), chatId, { content: 'second' });
        });

        test('non-numeric limit is rejected with 422', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/chat/${ctx.alice.user.id}/${aliceMountId}/${chatId}/messages?limit=abc`,
            );
            expect(res.status).toBe(422);
        });

        test('fractional limit is rejected with 422', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/chat/${ctx.alice.user.id}/${aliceMountId}/${chatId}/messages?limit=1.5`,
            );
            expect(res.status).toBe(422);
        });

        test('valid numeric limit still works', async () => {
            const msgs = await chatGet<ChatMessage[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages?limit=1`,
            );
            expect(msgs.map((m) => m.content)).toEqual(['second']);
        });
    });

    // createdAt is whole seconds, so messages posted back to back share it: paging back must not skip them.
    test('paging back walks every message sent in the same second, in order', async () => {
        const { sessionToken: token, id: ownerId } = ctx.alice.user;
        const chatId = await newChat();
        const sent = ['one', 'two', 'three', 'four', 'five'];
        for (const content of sent) await chatPost(token, ownerId, aliceMountId, `${chatId}/messages`, { content });
        // Pinned, so the posts share one second however slowly they land.
        const { mount, path } = await (await getHome(ownerId)).drive.resolveFile(aliceMountId, chatId);
        const dataDb = present(await mount.getChildByName(path.id, 'data.db'), "the chat's data.db");
        await mount.withDatabase(CHAT_ROOM_DB_CONFIG, dataDb.id, async (managedDb) => {
            managedDb.db
                .update(messages)
                .set({ createdAt: new Date('2026-10-05T12:00:00Z') })
                .run();
        });

        const page = (before: string) =>
            chatGet<ChatMessage[]>(token, ownerId, aliceMountId, `${chatId}/messages?limit=2${before}`);
        let seen: string[] = [];
        for (let rows = await page(''); rows.length > 0; rows = await page(`&before=${rows[0].id}`)) {
            seen = [...rows.map((m) => m.content), ...seen];
        }
        expect(seen).toEqual(sent);
    });

    test('a page is full past the deleted messages', async () => {
        const chatId = await newChat();
        const sent: string[] = [];
        for (const content of ['one', 'two', 'three', 'four', 'five', 'six']) {
            sent.push((await postOk(alice(), chatId, { content })).id);
        }
        for (const i of [1, 2, 4, 5]) {
            await assertJson(await call(alice(), 'DELETE', messageUrl(chatId, sent[i])));
        }
        const page = async (query: string) => {
            const url = `${chatId}/messages?limit=2${query}`;
            const rows = await chatGet<ChatMessage[]>(alice().sessionToken, alice().id, aliceMountId, url);
            return rows.map((m) => m.content);
        };
        expect(await page('')).toEqual(['one', 'four']);
        expect(await page(`&before=${sent[3]}`)).toEqual(['one']);
        expect(await page(`&after=${sent[0]}`)).toEqual(['four']);
    });

    // SQLite gives the next message the rowid of a deleted newest one.
    test('a message posted after the newest was deleted comes last, once', async () => {
        const chatId = await newChat();
        const first = await postOk(alice(), chatId, { content: 'first' });
        const gone = await postOk(alice(), chatId, { content: 'gone' });
        await assertJson(await call(alice(), 'DELETE', messageUrl(chatId, gone.id)));
        const next = await postOk(alice(), chatId, { content: 'next' });
        expect((await messagesFor(alice(), chatId)).map((m) => m.id)).toEqual([first.id, next.id]);
    });

    // A tab can still ask from a message someone just deleted. An empty answer would read as nothing newer, or as the
    // start of the chat, so the tab hears so and reloads.
    test('a page asked from a message that is gone answers 404, either way', async () => {
        const chatId = await newChat();
        await postOk(alice(), chatId, { content: 'one' });
        const gone = await postOk(alice(), chatId, { content: 'two' });
        await postOk(alice(), chatId, { content: 'three' });
        await assertJson(await call(alice(), 'DELETE', messageUrl(chatId, gone.id)));
        for (const id of [gone.id, 'no-such-message']) {
            for (const side of ['before', 'after']) {
                const url = `/chat/${alice().id}/${aliceMountId}/${chatId}/messages?${side}=${id}`;
                expect((await call(alice(), 'GET', url)).status).toBe(404);
            }
        }
    });

    // Someone who only reads can be the first to open a chat after an update.
    test('a chat from before v4 opens for a reader without its deleted messages', async () => {
        const chatId = await newChat([{ id: ctx.bob.user.email, read: true, write: false }]);
        const { mount, dataDb } = await dataDbOf(chatId);
        await mount.withDatabase(CHAT_ROOM_DB_CONFIG, dataDb.id, async ({ db }) => {
            db.run(sql`DROP TABLE messages`);
            db.run(sql`UPDATE __schema_version SET version = 0`);
        });
        await mount.closeDatabase(dataDb.id, { skipFinalSnapshot: true });
        await mount.withDatabase(V3_CONFIG, dataDb.id, async ({ db }) => {
            db.run(sql.raw(insertV3([V3_LIVE, V3_DELETED, V3_WHISPER, V3_TIED])));
        });
        await mount.closeDatabase(dataDb.id, { skipFinalSnapshot: true });

        const seen = await messagesFor(ctx.bob.user, chatId);
        expect(seen.map((m) => m.id)).toEqual([V3_LIVE.id, V3_WHISPER.id, V3_TIED.id]);
        expect(seen[0]).toMatchObject({ content: V3_LIVE.content, attachments: ['plan.pdf'] });
    });

    // A message event makes an open room read only what came after its newest message, so that read masks and orders
    // exactly as the page read does, and it is no new open on the Recent page.
    describe('Reading only what came after a message', () => {
        let chatId: string;
        let sent: ChatMessage[];
        const read = (user: TestUser, query: string) =>
            authedRequest(user.sessionToken, `/chat/${ctx.alice.user.id}/${aliceMountId}/${chatId}/messages${query}`);
        const messagesOf = (user: TestUser, query: string) =>
            chatGet<ChatMessage[]>(user.sessionToken, ctx.alice.user.id, aliceMountId, `${chatId}/messages${query}`);

        beforeAll(async () => {
            const ownerId = ctx.alice.user.id;
            chatId = await newChat([canWrite(ctx.bob.user), canWrite(ctx.charlie.user)]);
            sent = [
                await postOk(alice(), chatId, { content: 'first' }),
                await postOk(alice(), chatId, { content: 'for Bob only', type: 'whisper', whisperTo: ctx.bob.user.id }),
                await postOk(alice(), chatId, { content: 'second' }),
                await postOk(alice(), chatId, { content: 'third' }),
            ];
            // One second for all, so the order past the anchor rests on the rowid tiebreak.
            const { mount, path } = await (await getHome(ownerId)).drive.resolveFile(aliceMountId, chatId);
            const dataDb = present(await mount.getChildByName(path.id, 'data.db'), "the chat's data.db");
            await mount.withDatabase(CHAT_ROOM_DB_CONFIG, dataDb.id, async (managedDb) => {
                managedDb.db
                    .update(messages)
                    .set({ createdAt: new Date('2026-10-05T12:00:00Z') })
                    .run();
            });
        });

        test('answers only the newer messages, oldest first, at most the limit', async () => {
            const after = async (query: string) => (await messagesOf(ctx.alice.user, query)).map((m) => m.id);
            expect(await after(`?after=${sent[0].id}`)).toEqual(sent.slice(1).map((m) => m.id));
            expect(await after(`?after=${sent[0].id}&limit=2`)).toEqual([sent[1].id, sent[2].id]);
            expect(await after(`?after=${sent[3].id}`)).toEqual([]);
        });

        test('masks a whisper exactly as the page read does, for its author, its reader and a third member', async () => {
            for (const user of [ctx.charlie.user, ctx.bob.user, ctx.alice.user]) {
                const page = await messagesOf(user, '');
                expect(await messagesOf(user, `?after=${sent[0].id}`)).toEqual(page.slice(1));
            }
            const charlie = await messagesOf(ctx.charlie.user, `?after=${sent[0].id}`);
            const whisper = findOrFail(charlie, (m) => m.id === sent[1].id);
            expect(whisper.content).toBe(
                `whispers to ${formatMention(testRef(ctx.bob.user.id))}: [a few hushed words]`,
            );
            expect(whisper.whisperTo).toBeNull();
        });

        test('is no open on the Recent page, as the first page is', async () => {
            const pushes = spyOn(homeRelay, 'pushToHomes');
            const opens = () =>
                pushes.mock.calls.filter(
                    ([, message]) => message.type === 'drive:recent-open' && message.pathId === chatId,
                );
            try {
                expect((await read(ctx.charlie.user, `?after=${sent[0].id}`)).status).toBe(200);
                expect(opens()).toEqual([]);
                expect((await read(ctx.charlie.user, '')).status).toBe(200);
                expect(opens()).toHaveLength(1);
            } finally {
                pushes.mockRestore();
            }
        });

        test('takes no empty id, and not both cursors at once', async () => {
            expect((await read(ctx.alice.user, '?after=')).status).toBe(422);
            expect((await read(ctx.alice.user, '?before=')).status).toBe(422);
            expect((await read(ctx.alice.user, `?after=${sent[0].id}&before=${sent[3].id}`)).status).toBe(400);
        });
    });

    // The ids of the files an open tab heard were deleted from the chat, once it heard of `count` deleted messages.
    // A message's own event comes after those of its files.
    async function filesDeletedWith(count: number, sse: SSECollector, chatId: string, mediaFolderId: string) {
        await eventually(
            () =>
                sse.events.filter(
                    (event) => event.type === SSEventType.CHAT_MESSAGE_DELETED && event.chat.chatId === chatId,
                ).length >= count,
            `${count} deleted messages to be told`,
        );
        return sse.events.flatMap((event) =>
            event.type === SSEventType.DRIVE_FILE_DELETED && event.path.parentId === mediaFolderId
                ? [event.path.id]
                : [],
        );
    }

    describe('Attachments', () => {
        const ref = () => ({
            type: 'reference' as const,
            ownerId: ctx.alice.user.id,
            mountId: aliceMountId,
            id: 'fake-eigendoc-id',
            name: 'My Notes.eigendoc',
            driveType: 'doc',
            mimeType: 'application/eigendoc',
        });

        test('upload file to media and post message with attachment', async () => {
            const chatId = await newChat();
            const uploaded = await uploadTo(await mediaFolderOf(chatId), 'test-attachment.txt', 'attachment content');
            expect(uploaded.name).toBe('test-attachment.txt');

            const msg = await postOk(alice(), chatId, {
                content: 'Message with attachment',
                attachments: [uploaded.name],
            });
            expect(msg.content).toBe('Message with attachment');
            expect(msg.attachments).toEqual([uploaded.name]);
        });

        test('get messages returns attachment names', async () => {
            const chatId = await newChat();
            const uploaded = await uploadTo(await mediaFolderOf(chatId), 'listed.txt', 'listed');
            await postOk(alice(), chatId, { content: 'Message with attachment', attachments: [uploaded.name] });
            const msgs = await messagesFor(alice(), chatId);
            expect(msgs.map((m) => m.attachments)).toEqual([['listed.txt']]);
        });

        // Attachments are stored by file name (matching the client), so the message references
        // the media file by name — deleting the message must clean that file up.
        test('deleting message also deletes attachment file, and tells the members', async () => {
            const chatId = await newChat([canWrite(ctx.bob.user)]);
            const mediaFolderId = await mediaFolderOf(chatId);
            const uploaded = await uploadTo(mediaFolderId, 'delete-me.txt', 'delete-me');
            const msg = await postOk(alice(), chatId, { content: 'Will be deleted', attachments: [uploaded.name] });

            const sse = await collectSSE(ctx.bob.user.id);
            const deleteRes = await call(alice(), 'DELETE', messageUrl(chatId, msg.id));
            expect(await assertJson<{ success: boolean }>(deleteRes)).toEqual({ success: true });
            expect(await filesDeletedWith(1, sse, chatId, mediaFolderId)).toEqual([uploaded.id]);
            sse.stop();

            const mediaContents = await driveGet<DrivePath[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${mediaFolderId}`,
            );
            expect(mediaContents.map((item) => item.id)).not.toContain(uploaded.id);
            // Gone for good like the message itself, so it never shows in the trash.
            const trash = await driveGet<DrivePath[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                'trash',
            );
            expect(trash.map((item) => item.id)).not.toContain(uploaded.id);
        });

        test('deleting a message keeps a file that a message of someone else names', async () => {
            const chatId = await newChat([canWrite(ctx.bob.user)]);
            const mediaFolderId = await mediaFolderOf(chatId);
            const names = async () =>
                (
                    await driveGet<DrivePath[]>(
                        alice().sessionToken,
                        alice().id,
                        aliceMountId,
                        `folder/${mediaFolderId}`,
                    )
                ).map((item) => item.name);
            const remove = async (user: TestUser, messageId: string) => {
                const res = await call(user, 'DELETE', messageUrl(chatId, messageId));
                expect(await assertJson<{ success: boolean }>(res)).toEqual({ success: true });
            };
            const contract = await uploadTo(mediaFolderId, 'contract.txt', 'contract');
            const own = await uploadTo(mediaFolderId, 'own.txt', 'own');
            const sse = await collectSSE(ctx.bob.user.id);
            const original = await postOk(alice(), chatId, { content: 'mine', attachments: ['contract.txt', ref()] });

            // A lookup by name ignores case, so another spelling finds the same file.
            for (const name of ['contract.txt', 'CONTRACT.TXT']) {
                const borrowed = await postOk(ctx.bob.user, chatId, { content: 'x', attachments: [name, ref()] });
                await remove(ctx.bob.user, borrowed.id);
                expect((await names()).sort()).toEqual(['contract.txt', 'own.txt']);
            }

            const last = await postOk(ctx.bob.user, chatId, { content: 'y', attachments: ['contract.txt', 'own.txt'] });
            await remove(alice(), original.id);
            expect((await names()).sort()).toEqual(['contract.txt', 'own.txt']);
            expect(await filesDeletedWith(3, sse, chatId, mediaFolderId)).toEqual([]);
            await remove(ctx.bob.user, last.id);
            expect(await names()).toEqual([]);
            expect((await filesDeletedWith(4, sse, chatId, mediaFolderId)).sort()).toEqual(
                [contract.id, own.id].sort(),
            );
            sse.stop();
        });

        // The browser takes back the files of a send that failed, through the same delete as any other path.
        describe('a file in media/ that a person deletes', () => {
            const INSIDE = 'Cannot change the inside of a document';
            const trash = async (user: TestUser, ids: string[]) =>
                bulkFailures(await driveTrash(user.sessionToken, alice().id, aliceMountId, ids));
            const idsIn = async (list: string) =>
                (await driveGetList(alice().sessionToken, alice().id, aliceMountId, list)).map((item) => item.id);

            test('goes for good, by any writer, when no message names it', async () => {
                const chatId = await newChat([canWrite(ctx.bob.user)]);
                const mediaFolderId = await mediaFolderOf(chatId);
                const unsent = await uploadTo(mediaFolderId, 'unsent.txt', 'unsent');
                const respelled = await uploadTo(mediaFolderId, 'respelled.txt', 'respelled');
                const kept = await uploadTo(mediaFolderId, 'kept.txt', 'kept');
                await postOk(alice(), chatId, { content: 'x', attachments: ['kept.txt', 'RESPELLED.TXT'] });

                const sse = await collectSSE(alice().id);
                expect(await trash(ctx.bob.user, [unsent.id, respelled.id, kept.id])).toEqual([INSIDE]);
                expect(await idsIn(`folder/${mediaFolderId}`)).toEqual([kept.id]);
                expect(await idsIn('trash')).not.toContain(unsent.id);
                for (const { id } of [unsent, respelled]) {
                    await sse.next((event) => event.type === SSEventType.DRIVE_FILE_DELETED && event.path.id === id);
                }
                sse.stop();
            });

            test('stays while a message names it, and may go once that message is deleted', async () => {
                const chatId = await newChat();
                const mediaFolderId = await mediaFolderOf(chatId);
                const file = await uploadTo(mediaFolderId, 'named.txt', 'named');
                const msg = await postOk(alice(), chatId, { content: 'x', attachments: ['named.txt'] });
                expect(await trash(alice(), [file.id])).toEqual([INSIDE]);
                expect(await idsIn(`folder/${mediaFolderId}`)).toEqual([file.id]);

                await call(alice(), 'DELETE', messageUrl(chatId, msg.id));
                // Deleting the message took the file along, so this is another file, under the name it had.
                const again = await uploadTo(mediaFolderId, 'named.txt', 'again');
                expect(again.name).toBe('named.txt');
                expect(await trash(alice(), [again.id])).toEqual([]);
                expect(await idsIn(`folder/${mediaFolderId}`)).toEqual([]);
            });

            test('stays when a reader or a stranger asks', async () => {
                const chatId = await newChat([{ id: ctx.bob.user.email, read: true, write: false }]);
                const mediaFolderId = await mediaFolderOf(chatId);
                const file = await uploadTo(mediaFolderId, 'unsent.txt', 'unsent');
                for (const user of [ctx.bob.user, await createTestGuest('Unsent Stranger')]) {
                    expect(await trash(user, [file.id])).toEqual(['No write permission']);
                }
                expect(await idsIn(`folder/${mediaFolderId}`)).toEqual([file.id]);
            });

            test('is the only part of the chat that goes', async () => {
                const chatId = await newChat();
                const before = await idsIn(`folder/${chatId}`);
                expect(before).toHaveLength(2);
                expect(await trash(alice(), before)).toEqual([INSIDE, INSIDE]);
                expect(await idsIn(`folder/${chatId}`)).toEqual(before);
            });
        });

        test('post message with reference attachment', async () => {
            const chatId = await newChat();
            const msg = await postOk(alice(), chatId, { content: 'Message with reference', attachments: [ref()] });
            expect(msg.content).toBe('Message with reference');
            expect(msg.attachments).toMatchObject([ref()]);
        });

        test('deleting message with reference attachment does not error', async () => {
            const chatId = await newChat();
            const msg = await postOk(alice(), chatId, { content: 'Will be deleted with ref', attachments: [ref()] });
            const deleteRes = await call(alice(), 'DELETE', messageUrl(chatId, msg.id));
            expect(await assertJson<{ success: boolean }>(deleteRes)).toEqual({ success: true });
        });

        test('post message with mixed file and reference attachments', async () => {
            const chatId = await newChat();
            const { name: fileName } = await uploadTo(await mediaFolderOf(chatId), 'mixed-attachment.txt', 'mixed');
            const msg = await postOk(alice(), chatId, {
                content: 'Message with mixed attachments',
                attachments: [fileName, ref()],
            });
            expect(msg.content).toBe('Message with mixed attachments');
            expect(msg.attachments).toMatchObject([fileName, ref()]);
        });
    });

    // A message attachment is a file name inside the chat's own media/ folder. A crafted string
    // that happens to be a pathId elsewhere in the owner's mount must NOT be deletable this way —
    // deleteMessage authorizes against the home owner, so unscoped deletes were an ACL bypass.
    describe('Attachment Delete Security', () => {
        test('deleting a message cannot trash a path outside the chat media folder', async () => {
            const chatId = await newChat([canWrite(ctx.bob.user)]);
            // Alice's private file, in her root — never shared with Bob and not in the chat's media/.
            const outside = await uploadTo(aliceRootId, `alice-secret-${crypto.randomUUID()}.txt`, 'owner-only secret');

            // Bob has write to the chat, so he can post and delete his own message. The crafted
            // attachment points at Alice's private pathId, which he cannot write to directly.
            const msg = await postOk(ctx.bob.user, chatId, {
                content: 'trying to trash a path I cannot write',
                attachments: [outside.id],
            });
            const deleteRes = await call(ctx.bob.user, 'DELETE', messageUrl(chatId, msg.id));
            expect(await assertJson<{ success: boolean }>(deleteRes)).toEqual({ success: true });

            // Alice's file must survive — it was never in the chat's media/ folder.
            const rootContents = await driveGet<DrivePath[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
            );
            expect(rootContents.map((item) => item.id)).toContain(outside.id);
        });
    });

    describe('Slash Commands', () => {
        for (const emote of ['dance', 'cheer', 'taunt', 'greet']) {
            test(`/${emote} creates built-in emote`, async () => {
                const chatId = await newChat();
                const msg = await postOk(alice(), chatId, { content: `/${emote}` });
                expect(msg.type).toBe('emote');
                expect(msg.content).toBe(`$${emote}`);
            });
        }

        test('an emote that may name someone is stored with no target when it names nobody', async () => {
            const chatId = await newChat();
            const msg = await assertJson<ChatMessage>(await post(alice(), chatId, { content: '/wave' }));
            expect({ type: msg.type, content: msg.content }).toEqual({ type: 'emote', content: '$wave' });
            const refused = {
                trout: (await post(alice(), chatId, { content: '/trout' })).status,
                freeText: (await post(alice(), chatId, { content: '/wave everyone' })).status,
            };
            expect(refused).toEqual({ trout: 400, freeText: 400 });
        });

        test('/me creates custom emote', async () => {
            const chatId = await newChat();
            const msg = await postOk(alice(), chatId, { content: '/me tips hat' });
            expect(msg.type).toBe('emote');
            expect(msg.content).toBe('tips hat');
        });

        test('emote first person for author', async () => {
            const chatId = await newChat();
            await postOk(alice(), chatId, { content: '/dance' });
            const msgs = await messagesFor(alice(), chatId);
            expect(msgs.map((m) => m.content)).toEqual(['You dance around the room.']);
        });

        test('emote third person for other user', async () => {
            const chatId = await newChat([canWrite(ctx.bob.user)]);
            await postOk(alice(), chatId, { content: '/dance' });
            const msgs = await messagesFor(ctx.bob.user, chatId);
            expect(msgs.map((m) => m.content)).toEqual([
                `${formatMention(testRef(ctx.alice.user.id))} dances around the room.`,
            ]);
        });

        test('custom emote formatted with author name for other user', async () => {
            const chatId = await newChat([canWrite(ctx.bob.user)]);
            await postOk(alice(), chatId, { content: '/me tips hat' });
            const msgs = await messagesFor(ctx.bob.user, chatId);
            expect(msgs.map((m) => m.content)).toEqual([`${formatMention(testRef(ctx.alice.user.id))} tips hat`]);
        });

        test('/whisper creates whisper message', async () => {
            const guest = await createTestGuest('Slash Guest');
            const chatId = await newChat([canWrite(guest)]);
            const msg = await postOk(alice(), chatId, { content: `/whisper <@${guest.email}> secret hello` });
            expect(msg.type).toBe('whisper');
            expect(msg.whisperTo).toBe(testRef(guest.email));
            expect(msg.content).toBe('secret hello');
        });

        test('/tell alias works for whisper', async () => {
            const guest = await createTestGuest('Tell Guest');
            const chatId = await newChat([canWrite(guest)]);
            const msg = await postOk(alice(), chatId, { content: `/tell <@${guest.email}> tell msg` });
            expect(msg.type).toBe('whisper');
            expect(msg.content).toBe('tell msg');
        });

        test('whisper to someone outside the chat returns error', async () => {
            const chatId = await newChat([canWrite(ctx.bob.user)]);
            const res = await post(alice(), chatId, { content: '/whisper <@nobody@fake.eigen.is> hello' });
            expect(res.status).toBe(400);
        });

        test('whisper to someone outside the chat does not create a message', async () => {
            const chatId = await newChat([canWrite(ctx.bob.user)]);
            await post(alice(), chatId, { content: '/whisper <@nobody@fake.eigen.is> hello' });
            expect(await messagesFor(alice(), chatId)).toEqual([]);
        });

        test('whisper via type field to someone outside the chat returns error', async () => {
            const chatId = await newChat([canWrite(ctx.bob.user)]);
            const res = await post(alice(), chatId, {
                content: 'direct whisper',
                type: 'whisper',
                whisperTo: 'ghost@fake.eigen.is',
            });
            expect(res.status).toBe(400);
        });

        test('invalid command returns 400 error', async () => {
            const chatId = await newChat();
            const response = await post(alice(), chatId, { content: '/unknown command here' });
            expect(response.status).toBe(400);
        });

        test('explicit type overrides command parsing', async () => {
            const chatId = await newChat();
            const msg = await postOk(alice(), chatId, { content: 'explicit emote', type: 'emote' });
            expect(msg.type).toBe('emote');
            expect(msg.content).toBe('explicit emote');
        });
    });

    describe('Read-Only Access', () => {
        // A chat Bob may only read, holding one message of Alice's.
        async function readOnlyChat(): Promise<{ chatId: string; message: ChatMessage }> {
            const chatId = await newChat([{ id: ctx.bob.user.email, read: true, write: false }]);
            return { chatId, message: await postOk(alice(), chatId, { content: 'Hello from Alice' }) };
        }

        test('Bob can read messages with read-only access', async () => {
            const { chatId } = await readOnlyChat();
            const msgs = await messagesFor(ctx.bob.user, chatId);
            expect(msgs.map((m) => m.content)).toEqual(['Hello from Alice']);
        });

        test('Bob cannot post message with read-only access', async () => {
            const { chatId } = await readOnlyChat();
            const res = await post(ctx.bob.user, chatId, { content: 'Bob tries to post' });
            expect(res.status).toBe(403);
        });

        test('Bob cannot edit messages with read-only access', async () => {
            const { chatId, message } = await readOnlyChat();
            const res = await call(ctx.bob.user, 'PATCH', messageUrl(chatId, message.id), { content: 'Bob edits' });
            expect(res.status).toBe(403);
        });

        test('Bob cannot delete messages with read-only access', async () => {
            const { chatId, message } = await readOnlyChat();
            const res = await call(ctx.bob.user, 'DELETE', messageUrl(chatId, message.id));
            expect(res.status).toBe(403);
        });

        test('Bob cannot use slash commands with read-only access', async () => {
            const { chatId } = await readOnlyChat();
            const res = await post(ctx.bob.user, chatId, { content: '/dance' });
            expect(res.status).toBe(403);
        });

        test('Bob cannot whisper with read-only access', async () => {
            const { chatId } = await readOnlyChat();
            const res = await post(ctx.bob.user, chatId, {
                content: 'secret',
                type: 'whisper',
                whisperTo: ctx.alice.user.id,
            });
            expect(res.status).toBe(403);
        });

        test('Alice can still post (owner has write access)', async () => {
            const { chatId } = await readOnlyChat();
            const msg = await postOk(alice(), chatId, { content: 'Alice can still write' });
            expect(msg.type).toBe('message');
            expect(msg.content).toBe('Alice can still write');
        });

        test('Bob read-only messages not leaked from failed posts', async () => {
            const { chatId } = await readOnlyChat();
            await post(ctx.bob.user, chatId, { content: 'Bob tries to post' });
            const msgs = await messagesFor(ctx.bob.user, chatId);
            expect(msgs.map((m) => m.content)).toEqual(['Hello from Alice']);
        });

        test('upgrading Bob to write allows posting', async () => {
            const { chatId } = await readOnlyChat();
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${chatId}/acl`, {
                add: [{ id: ctx.bob.user.id, read: true, write: true }],
            });

            const msg = await postOk(ctx.bob.user, chatId, { content: 'Bob can now write!' });
            expect(msg.type).toBe('message');
            expect(msg.content).toBe('Bob can now write!');
        });
    });

    describe('New Emote Commands', () => {
        for (const emote of ['allthethings', 'facepalm', 'shrug', 'flip']) {
            test(`/${emote} creates emote`, async () => {
                const chatId = await newChat();
                const msg = await postOk(alice(), chatId, { content: `/${emote}` });
                expect(msg.type).toBe('emote');
                expect(msg.content).toBe(`$${emote}`);
            });
        }

        // The author reads an emote in the first person.
        async function readByAuthor(command: string): Promise<string[]> {
            const chatId = await newChat();
            await postOk(alice(), chatId, { content: command });
            return (await messagesFor(alice(), chatId)).map((m) => m.content);
        }

        test('allthethings emote shows correct first person text', async () => {
            expect(await readByAuthor('/allthethings')).toEqual([
                'You raise your arms dramatically and declare: ALL THE THINGS! \\o/',
            ]);
        });

        test('shrug emote shows kaomoji', async () => {
            expect(await readByAuthor('/shrug')).toEqual(['You shrug. ¯\\_(ツ)_/¯']);
        });

        test('flip emote shows table flip', async () => {
            expect(await readByAuthor('/flip')).toEqual(['You flip the table! (╯°□°)╯︵ ┻━┻']);
        });
    });

    describe('Backend Validation', () => {
        test('whisper to non-email target returns 400', async () => {
            const chatId = await newChat([canWrite(ctx.bob.user)]);
            const res = await post(alice(), chatId, { content: '/whisper bob hello there' });
            expect(res.status).toBe(400);
        });

        test('whisper via type field with non-email target returns 400', async () => {
            const chatId = await newChat([canWrite(ctx.bob.user)]);
            const res = await post(alice(), chatId, { content: 'hello', type: 'whisper', whisperTo: 'justAUsername' });
            expect(res.status).toBe(400);
        });

        test('whisper to non-email does not store message', async () => {
            const chatId = await newChat([canWrite(ctx.bob.user)]);
            await post(alice(), chatId, { content: '/whisper bob hello there' });
            await post(alice(), chatId, { content: 'hello', type: 'whisper', whisperTo: 'justAUsername' });
            expect(await messagesFor(alice(), chatId)).toEqual([]);
        });

        test('whisper by reference to someone in the chat succeeds', async () => {
            const chatId = await newChat([canWrite(ctx.bob.user)]);
            const msg = await postOk(alice(), chatId, {
                content: 'valid whisper',
                type: 'whisper',
                whisperTo: ctx.bob.user.id,
            });
            expect(msg.type).toBe('whisper');
            expect(msg.content).toBe('valid whisper');
        });

        test('delete message by non-owner fails', async () => {
            const chatId = await newChat([canWrite(ctx.bob.user)]);
            const msg = await postOk(alice(), chatId, { content: 'Alice message' });
            const delRes = await call(ctx.bob.user, 'DELETE', messageUrl(chatId, msg.id));
            expect(delRes.status).toBe(404);
        });

        test('edit message by non-owner fails', async () => {
            const chatId = await newChat([canWrite(ctx.bob.user)]);
            const msg = await postOk(alice(), chatId, { content: 'Alice message to edit' });
            const editRes = await call(ctx.bob.user, 'PATCH', messageUrl(chatId, msg.id), {
                content: 'Bob should not edit this',
            });
            expect(editRes.status).toBe(404);
        });

        test('/tell alias with non-email target returns 400', async () => {
            const chatId = await newChat([canWrite(ctx.bob.user)]);
            const res = await post(alice(), chatId, { content: '/tell noEmail hi' });
            expect(res.status).toBe(400);
        });
    });

    describe('Delete Chat', () => {
        test('create and delete chat', async () => {
            const chatId = await newChat();

            const res = await driveTrash(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, [chatId]);
            expect(await bulkFailures(res)).toEqual([]);

            const contents = await driveGet<DrivePath[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
            );
            expect(contents.map((item) => item.id)).not.toContain(chatId);
        });
    });

    describe('Activity Notifications', () => {
        const thread = (pathId: string, chatName?: string) => ({
            ownerId: ctx.alice.user.id,
            mountId: aliceMountId,
            pathId,
            chatName,
        });

        // The user's notifications for one tag, once `ready` holds for them.
        function noticesWhen(
            user: TestUser,
            tag: string,
            ready: (rows: Notification[]) => boolean,
            what: string,
        ): Promise<Notification[]> {
            return notificationsWhen(
                user.sessionToken,
                user.id,
                (rows) => ready(rows.filter((n) => n.tag === tag)),
                what,
            ).then((rows) => rows.filter((n) => n.tag === tag));
        }

        async function noticesNow(user: TestUser, tag: string): Promise<Notification[]> {
            const rows = await assertJson<Notification[]>(
                await authedRequest(user.sessionToken, `/notifications/${user.id}`),
            );
            return rows.filter((n) => n.tag === tag);
        }

        test('posting a message notifies previous participants', async () => {
            const name = `Notification ${crypto.randomUUID()}`;
            const chatId = await newChat([canWrite(ctx.bob.user), canWrite(ctx.charlie.user)], name);
            await postOk(alice(), chatId, { content: 'Hello from Alice' });
            // Bob posts second message — Alice (owner + previous author) should be notified
            await postOk(ctx.bob.user, chatId, { content: 'Hello from Bob' });

            const [notice] = await noticesWhen(
                alice(),
                chatActivityTag(thread(chatId)),
                (rows) => rows.length > 0,
                'the chat-message notification',
            );
            expect({ type: notice.type, actor: notice.actor, title: notice.title, body: notice.body }).toEqual({
                type: 'chat-message',
                actor: testRef(ctx.bob.user.id),
                title: `New message from Bob Test in "${name}"`,
                body: 'Hello from Bob',
            });
        });

        test('author does not receive own notification', async () => {
            const chatId = await newChat([canWrite(ctx.bob.user), canWrite(ctx.charlie.user)]);
            await postOk(alice(), chatId, { content: 'Hello from Alice' });
            await postOk(ctx.bob.user, chatId, { content: 'Hello from Bob' });
            const tag = chatActivityTag(thread(chatId));
            // Alice's notice is the same delivery that would have reached Bob.
            await noticesWhen(alice(), tag, (rows) => rows.length > 0, 'the notice to Alice');
            expect(await noticesNow(ctx.bob.user, tag)).toEqual([]);
        });

        test('whisper notifies only the recipient', async () => {
            const chatId = await newChat([canWrite(ctx.bob.user), canWrite(ctx.charlie.user)]);
            await postOk(alice(), chatId, { content: 'Whisper for Bob', type: 'whisper', whisperTo: ctx.bob.user.id });
            const tag = chatActivityTag(thread(chatId));

            const bobNotices = await noticesWhen(ctx.bob.user, tag, (rows) => rows.length > 0, 'the whisper notice');
            expect(bobNotices.map((n) => ({ type: n.type, body: n.body }))).toEqual([
                { type: 'chat-message', body: 'Whisper for Bob' },
            ]);
            // The whisper's one delivery reached Bob, so Charlie's would have landed by now.
            expect(await noticesNow(ctx.charlie.user, tag)).toEqual([]);
        });

        test('mentioned user gets mention notification but not chat-message', async () => {
            const name = `Mention ${crypto.randomUUID()}`;
            const chatId = await newChat([canWrite(ctx.bob.user), canWrite(ctx.charlie.user)], name);
            // Bob and Charlie both wrote here, so a post notifies both: the mention takes Bob out, and Charlie's notice,
            // delivered after Bob's would be, fences the check on him.
            await postOk(ctx.bob.user, chatId, { content: 'Bob was here' });
            await postOk(ctx.charlie.user, chatId, { content: 'Charlie was here' });
            const activity = chatActivityTag(thread(chatId));
            await noticesWhen(ctx.bob.user, activity, (rows) => rows.length > 0, "the notice of Charlie's post");
            const content = `Hey ${formatMention(testRef(ctx.bob.user.id))} check this out`;
            await postOk(alice(), chatId, { content });

            const [mention] = await noticesWhen(
                ctx.bob.user,
                chatMentionTag(thread(chatId), testRef(ctx.bob.user.id)),
                (rows) => rows.length > 0,
                'the mention notification',
            );
            expect({ type: mention.type, title: mention.title }).toEqual({
                type: 'mention-chat',
                title: `Alice Test mentioned you in "${name}"`,
            });
            await noticesWhen(ctx.charlie.user, activity, (rows) => rows.some((n) => n.body === content), 'Charlie');
            // Charlie's own post told Bob once; the mention told him nothing more.
            expect((await noticesNow(ctx.bob.user, activity)).map((n) => n.body)).toEqual(['Charlie was here']);
        });

        // The message is stored before its notifications go out. A lookup that fails then costs only
        // that one notification, never the answer of a message that is posted already.
        test('a failed lookup of a mentioned user still answers the post', async () => {
            const chatId = await newChat([canWrite(ctx.bob.user), canWrite(ctx.charlie.user)]);
            const resolveReference = references.resolveReference;
            let bobLookups = 0;
            // The chat's members are read in one batch before the post; the lookup of Bob for his mention fails.
            const lookup = spyOn(references, 'resolveReference').mockImplementation(async (ref) => {
                if (ref !== ctx.bob.user.id) return resolveReference(ref);
                bobLookups++;
                throw new Error('auth db down');
            });
            const errors = spyOn(console, 'error').mockImplementation(() => {});
            const content = `Lookup fails for ${formatMention(testRef(ctx.bob.user.id))}`;
            let res: Response;
            try {
                res = await post(alice(), chatId, { content });
            } finally {
                lookup.mockRestore();
                errors.mockRestore();
            }
            expect(bobLookups).toBeGreaterThan(0);
            expect(res.status).toBe(200);
            const listed = await messagesFor(alice(), chatId);
            expect(listed.map((m) => m.content)).toEqual([content]);
        });

        test('embedded chat uses comment-reply notification type', async () => {
            const docName = `Comment Notify Doc ${crypto.randomUUID()}`;
            const doc = await drivePost<DrivePath>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}/create/doc`,
                { fileName: docName },
            );
            const docContents = await driveGet<DrivePath[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${doc.id}`,
            );
            const chatFolder = findOrFail(docContents, (item: DrivePath) => item.name === 'chat');
            const embeddedChat = await drivePost<DrivePath>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${chatFolder.id}/create/chat`,
                { fileName: 'General' },
            );
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${doc.id}/acl`, {
                add: [canWrite(ctx.bob.user)],
            });

            await postOk(alice(), embeddedChat.id, { content: 'First comment' });
            // Bob posts in the embedded chat — Alice should get comment-reply
            await postOk(ctx.bob.user, embeddedChat.id, { content: 'Reply comment' });

            const [notice] = await noticesWhen(
                alice(),
                chatActivityTag(thread(doc.id, embeddedChat.name)),
                (rows) => rows.length > 0,
                'the comment-reply notification',
            );
            expect({ type: notice.type, title: notice.title, body: notice.body, details: notice.details }).toEqual({
                type: 'comment-reply',
                title: `Bob Test commented on "${docName}"`,
                body: 'Reply comment',
                details: { pathType: 'doc' },
            });
        });
    });
});

// The v1 migration SQL copied verbatim from chat/db-config.ts — the shape a pre-email-only
// chat data.db carries on disk, with an authorId column and a read_state table.
const V1_SQL = `
                CREATE TABLE IF NOT EXISTS messages (
                    id TEXT PRIMARY KEY,
                    authorId TEXT NOT NULL,
                    authorEmail TEXT NOT NULL,
                    type TEXT NOT NULL,
                    content TEXT NOT NULL,
                    attachments TEXT,
                    whisperTo TEXT,
                    replyTo TEXT,
                    editedAt INTEGER,
                    deletedAt INTEGER,
                    createdAt INTEGER NOT NULL DEFAULT (unixepoch())
                );
                CREATE TABLE IF NOT EXISTS read_state (
                    userId TEXT PRIMARY KEY,
                    lastReadMessageId TEXT,
                    lastReadAt INTEGER
                );
                CREATE INDEX IF NOT EXISTS idx_messages_createdAt ON messages(createdAt);
                CREATE INDEX IF NOT EXISTS idx_messages_replyTo ON messages(replyTo);
                CREATE INDEX IF NOT EXISTS idx_messages_authorId ON messages(authorId);
            `;

// A chat's database as v0.5.0 to v0.5.2 made it. A message that ties with another in its second is ordered by rowid, so
// the ids run against the order.
const V3_CONFIG = {
    ...CHAT_ROOM_DB_CONFIG,
    currentVersion: 3,
    migrations: CHAT_ROOM_DB_CONFIG.migrations.filter(({ version }) => version <= 3),
};
type V3Row = { id: string; type: string; content: string; attachments: string | null; deletedAt: number | null };
const V3_LIVE: V3Row = {
    id: 'z-live',
    type: 'message',
    content: 'Hello',
    attachments: '["plan.pdf"]',
    deletedAt: null,
};
const V3_DELETED: V3Row = { id: 'y-deleted', type: 'message', content: '', attachments: '["gone.pdf"]', deletedAt: 9 };
const V3_WHISPER: V3Row = { id: 'x-whisper', type: 'whisper', content: 'Psst', attachments: null, deletedAt: null };
const V3_TIED: V3Row = { id: 'a-tied', type: 'message', content: 'Same second', attachments: null, deletedAt: null };

function insertV3(rows: readonly V3Row[]): string {
    const text = (value: string | null) => (value === null ? 'NULL' : `'${value}'`);
    const values = rows.map(
        (row) =>
            `(${text(row.id)}, 'anna@acme.com', ${text(row.type)}, ${text(row.content)}, ${text(row.attachments)}, ${row.deletedAt ?? 'NULL'}, 1790000000)`,
    );
    return `INSERT INTO messages (id, author, type, content, attachments, deletedAt, createdAt) VALUES ${values.join(', ')}`;
}

describe('Chat room-db schema migrations', () => {
    const TEST_DIR = join(TEST_DATA_DIR, 'chat-mig');
    let counter = 0;
    const nextDbPath = () => join(TEST_DIR, `chatroom-${counter++}.db`);

    beforeAll(() => mkdirSync(TEST_DIR, { recursive: true }));
    afterAll(() => {
        try {
            rmSync(TEST_DIR, { recursive: true, force: true });
        } catch {}
    });

    const versionOf = (mdb: ManagedDatabase<typeof CHAT_ROOM_DB_CONFIG.schema>) =>
        mdb.db.all<{ version: number }>(sql`SELECT version FROM __schema_version WHERE id = 1`)[0].version;
    const columnsOf = (mdb: ManagedDatabase<typeof CHAT_ROOM_DB_CONFIG.schema>) =>
        mdb.db.all<{ name: string }>(sql`PRAGMA table_info(messages)`).map((c) => c.name);

    test('a fresh chat db reaches v4 with an author column, no authorId, no deletedAt and no read_state table', async () => {
        const mdb = new ManagedDatabase(CHAT_ROOM_DB_CONFIG, nextDbPath());
        await mdb.open(0);

        expect(versionOf(mdb)).toBe(4);
        expect(columnsOf(mdb)).toContain('author');
        for (const gone of ['authorEmail', 'authorId', 'deletedAt']) expect(columnsOf(mdb)).not.toContain(gone);

        const tables = mdb.db
            .all<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE type='table'`)
            .map((r) => r.name);
        expect(tables).not.toContain('read_state');

        const indexes = mdb.db
            .all<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE type='index'`)
            .map((r) => r.name);
        expect(indexes).not.toContain('idx_messages_authorId');

        await mdb.close();
    });

    test('a v1 chat db reaches v4: authorId, read_state and a deleted row go, and a live row keeps its address as its author', async () => {
        const dbPath = nextDbPath();
        const raw = new BunDatabase(dbPath, { create: true });
        raw.exec(V1_SQL);
        raw.exec(`INSERT INTO messages (id, authorId, authorEmail, type, content)
                  VALUES ('m1', 'user-alice', 'alice@eigen.is', 'message', 'Hello');
                  INSERT INTO messages (id, authorId, authorEmail, type, content, deletedAt)
                  VALUES ('m2', 'user-alice', 'alice@eigen.is', 'message', '', 1780000000);
                  INSERT INTO read_state (userId, lastReadMessageId) VALUES ('user-alice', 'm1');
                  CREATE TABLE __schema_version (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL DEFAULT 0);
                  INSERT INTO __schema_version (id, version) VALUES (1, 1);`);
        raw.close();

        const mdb = new ManagedDatabase(CHAT_ROOM_DB_CONFIG, dbPath, {}, true);
        await mdb.open(0);

        expect(versionOf(mdb)).toBe(4);
        expect(columnsOf(mdb)).not.toContain('authorId');

        const tables = mdb.db
            .all<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE type='table'`)
            .map((r) => r.name);
        expect(tables).not.toContain('read_state');

        expect(mdb.db.all(sql`SELECT id, author, content FROM messages`)).toEqual([
            { id: 'm1', author: 'alice@eigen.is', content: 'Hello' },
        ]);

        await mdb.close();
    });

    // A chat written before 0.5.0 opens with no accounts at hand, as every chat does, and keeps its addresses.
    test('a v2 chat db reaches v4 and keeps the addresses of its authors and whisper readers', async () => {
        const dbPath = nextDbPath();
        const raw = new BunDatabase(dbPath, { create: true });
        raw.exec(V1_SQL);
        raw.exec(`DROP INDEX idx_messages_authorId;
                  ALTER TABLE messages DROP COLUMN authorId;
                  DROP TABLE read_state;
                  INSERT INTO messages (id, authorEmail, type, content, whisperTo)
                  VALUES ('m1', 'anna@acme.com', 'message', 'Hello', NULL),
                         ('m2', 'anna@acme.com', 'whisper', 'Psst', 'jan@other.org');
                  CREATE TABLE __schema_version (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL DEFAULT 0);
                  INSERT INTO __schema_version (id, version) VALUES (1, 2);`);
        raw.close();

        const mdb = new ManagedDatabase(CHAT_ROOM_DB_CONFIG, dbPath, {}, true);
        await mdb.open(0);

        expect(versionOf(mdb)).toBe(4);
        expect(columnsOf(mdb)).not.toContain('authorEmail');
        expect(mdb.db.all(sql`SELECT id, author, whisperTo FROM messages ORDER BY id`)).toEqual([
            { id: 'm1', author: 'anna@acme.com', whisperTo: null },
            { id: 'm2', author: 'anna@acme.com', whisperTo: 'jan@other.org' },
        ]);

        await mdb.close();
    });

    // Every column of every live row, in the order a page reads them.
    const liveRowsOf = (db: ManagedDatabase<typeof CHAT_ROOM_DB_CONFIG.schema>['db']) =>
        db.all(sql`SELECT rowid, id, author, type, content, attachments, whisperTo, replyTo, editedAt, createdAt
                   FROM messages ORDER BY createdAt, rowid`);

    test.each([
        ['live and deleted messages', [V3_LIVE, V3_DELETED, V3_WHISPER, V3_TIED], [1, 3, 4]],
        ['no deleted message', [V3_LIVE, V3_WHISPER, V3_TIED], [1, 2, 3]],
        ['only a deleted message', [V3_DELETED], []],
    ])('a v3 chat db with %s keeps every live row as it was, in order', async (_, rows, rowids) => {
        const dbPath = nextDbPath();
        const v3 = new ManagedDatabase(V3_CONFIG, dbPath);
        await v3.open(0);
        v3.db.run(sql.raw(insertV3(rows)));
        const live =
            v3.db.all(sql`SELECT rowid, id, author, type, content, attachments, whisperTo, replyTo, editedAt, createdAt
                                   FROM messages WHERE deletedAt IS NULL ORDER BY createdAt, rowid`);
        await v3.close();

        const mdb = new ManagedDatabase(CHAT_ROOM_DB_CONFIG, dbPath, {}, true);
        await mdb.open(0);
        expect(versionOf(mdb)).toBe(4);
        expect(columnsOf(mdb)).not.toContain('deletedAt');
        expect(liveRowsOf(mdb.db)).toEqual(live);
        expect(mdb.db.all<{ rowid: number }>(sql`SELECT rowid FROM messages`).map((row) => row.rowid)).toEqual(rowids);
        await mdb.close();
    });
});
