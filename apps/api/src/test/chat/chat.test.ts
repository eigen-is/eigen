import { Database as BunDatabase } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { ChatMessage, DrivePath } from '@workspace/lib/types';
import { DRIVE_MIME_CHAT } from '@workspace/lib/types';
import type { Notification } from '@workspace/lib/types/notification';
import { formatMention } from '@workspace/lib/validation';
import { sql } from 'drizzle-orm';
import { CHAT_ROOM_DB_CONFIG } from '../../lib/chat/db-config';
import { messages } from '../../lib/chat/schema';
import { ManagedDatabase } from '../../lib/core';
import { getHome } from '../../lib/home';
import * as homeRelay from '../../lib/home/home-relay';
import * as references from '../../lib/user/references';
import { testRef } from '../reference-test-helpers';
import type { TestContext, TestUser } from '../setup';
import {
    authedRequest,
    bulkFailures,
    chatGet,
    chatPost,
    createTestGuest,
    driveGet,
    drivePost,
    driveTrash,
    eventually,
    findOrFail,
    firstMountId,
    getTestContext,
} from '../setup';

// The chat notifications are delivered after the post answers, so wait until the list has what the test needs.
async function notificationsWhen(
    token: string,
    userId: string,
    ready: (rows: Notification[]) => boolean,
    what: string,
): Promise<Notification[]> {
    return eventually(async () => {
        const res = await authedRequest(token, `/notifications/${userId}`);
        const rows = (await res.json()) as Notification[];
        return ready(rows) ? rows : undefined;
    }, what);
}

function chatPostRaw(
    token: string,
    ownerId: string,
    mountId: string,
    path: string,
    body: Record<string, unknown>,
): Promise<Response> {
    return authedRequest(token, `/chat/${ownerId}/${mountId}/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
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

    describe('Chat Creation', () => {
        let chatId: string;

        test('create chat', async () => {
            const data = await drivePost<DrivePath>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}/create/chat`,
                { fileName: 'Team Chat' },
            );
            expect(data.name).toBe('Team Chat.eigenchat');
            expect(data.type).toBe('chat');
            expect(data.mimeType).toBe(DRIVE_MIME_CHAT);
            chatId = data.id;
        });

        test('chat appears in folder listing', async () => {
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
            const contents = await driveGet<DrivePath[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${chatId}`,
            );
            expect(Array.isArray(contents)).toBe(true);
            findOrFail(contents, (item: DrivePath) => item.name === 'data.db');
            const media = findOrFail(contents, (item: DrivePath) => item.name === 'media');
            expect(media.type).toBe('folder');
        });
    });

    describe('Embedded Chat in Doc', () => {
        let docId: string;

        test('create doc creates chat/ subfolder with General chat', async () => {
            const doc = await drivePost<DrivePath>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}/create/doc`,
                { fileName: 'Test Doc' },
            );
            docId = doc.id;

            const contents = await driveGet<DrivePath[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${docId}`,
            );
            const chatFolder = findOrFail(contents, (item: DrivePath) => item.name === 'chat');
            expect(chatFolder.type).toBe('folder');
        });
    });

    describe('Messages', () => {
        let chatId: string;
        let messageId: string;

        beforeAll(async () => {
            const chat = await drivePost<DrivePath>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}/create/chat`,
                { fileName: 'Message Test Chat' },
            );
            chatId = chat.id;
        });

        test('post message', async () => {
            const data = await chatPost<ChatMessage>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
                { content: 'Hello, world!' },
            );
            expect(data.id).toBeDefined();
            expect(data.content).toBe('Hello, world!');
            expect(data.type).toBe('message');
            expect(data.author).toBe(testRef(ctx.alice.user.id));
            expect('authorId' in data).toBe(false);
            messageId = data.id;
        });

        test('get messages returns posted message', async () => {
            const data = await chatGet<ChatMessage[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
            );
            expect(Array.isArray(data)).toBe(true);
            expect(data.length).toBe(1);
            expect(data[0].content).toBe('Hello, world!');
        });

        test('post emote message', async () => {
            const data = await chatPost<ChatMessage>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
                { content: 'waves', type: 'emote' },
            );
            expect(data.type).toBe('emote');
            expect(data.content).toBe('waves');
        });

        test('edit message', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/chat/${ctx.alice.user.id}/${aliceMountId}/${chatId}/messages/${messageId}`,
                {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ content: 'Hello, edited!' }),
                },
            );
            const data = (await res.json()) as ChatMessage;
            expect(data.content).toBe('Hello, edited!');
            expect(data.editedAt).toBeDefined();
        });

        test('an edit longer than a post may be is refused and changes nothing', async () => {
            const url = `/chat/${ctx.alice.user.id}/${aliceMountId}/${chatId}/messages/${messageId}`;
            const res = await authedRequest(ctx.alice.user.sessionToken, url, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ content: 'x'.repeat(50001) }),
            });
            expect(res.status).toBe(422);
            const messages = await chatGet<ChatMessage[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
            );
            expect(messages.find((m) => m.id === messageId)?.content).toBe('Hello, edited!');
        });

        test('delete message (soft delete)', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/chat/${ctx.alice.user.id}/${aliceMountId}/${chatId}/messages/${messageId}`,
                {
                    method: 'DELETE',
                },
            );
            const data = (await res.json()) as { success: boolean };
            expect(data.success).toBe(true);
        });

        test('an edit of a deleted message is refused and brings no text back', async () => {
            const url = `/chat/${ctx.alice.user.id}/${aliceMountId}/${chatId}/messages/${messageId}`;
            const res = await authedRequest(ctx.alice.user.sessionToken, url, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ content: 'Back from the dead' }),
            });
            expect(res.status).toBe(404);
            const messages = await chatGet<ChatMessage[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
            );
            expect(messages.find((m) => m.id === messageId)?.content).toBe('');
        });

        test('reply to message', async () => {
            const original = await chatPost<ChatMessage>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
                { content: 'Original message' },
            );

            const reply = await chatPost<ChatMessage>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
                { content: 'This is a reply', replyTo: original.id },
            );
            expect(reply.replyTo).toBe(original.id);
        });
    });

    describe('Message limit query param', () => {
        let chatId: string;

        beforeAll(async () => {
            const chat = await drivePost<DrivePath>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}/create/chat`,
                { fileName: 'Limit Test Chat' },
            );
            chatId = chat.id;

            await chatPost<ChatMessage>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
                { content: 'Hello, world!' },
            );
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
            expect(msgs.length).toBe(1);
        });
    });

    // createdAt is whole seconds, so messages posted back to back share it: paging back must not skip them.
    test('paging back walks every message sent in the same second, in order', async () => {
        const { sessionToken: token, id: ownerId } = ctx.alice.user;
        const chat = await drivePost<DrivePath>(token, ownerId, aliceMountId, `folder/${aliceRootId}/create/chat`, {
            fileName: 'Paging Test Chat',
        });
        const sent = ['one', 'two', 'three', 'four', 'five'];
        for (const content of sent) await chatPost(token, ownerId, aliceMountId, `${chat.id}/messages`, { content });
        // Pinned, so the posts share one second however slowly they land.
        const { mount, path } = await (await getHome(ownerId)).drive.resolveFile(aliceMountId, chat.id);
        const dataDb = await mount.getChildByName(path.id, 'data.db');
        if (!dataDb) throw new Error('chat has no data.db');
        await mount.withDatabase(CHAT_ROOM_DB_CONFIG, dataDb.id, async (managedDb) => {
            managedDb.db
                .update(messages)
                .set({ createdAt: new Date('2026-10-05T12:00:00Z') })
                .run();
        });

        const page = (before: string) =>
            chatGet<ChatMessage[]>(token, ownerId, aliceMountId, `${chat.id}/messages?limit=2${before}`);
        let seen: string[] = [];
        for (let rows = await page(''); rows.length > 0; rows = await page(`&before=${rows[0].id}`)) {
            seen = [...rows.map((m) => m.content), ...seen];
        }
        expect(seen).toEqual(sent);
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
            const { sessionToken: token, id: ownerId } = ctx.alice.user;
            const chat = await drivePost<DrivePath>(token, ownerId, aliceMountId, `folder/${aliceRootId}/create/chat`, {
                fileName: 'After Test Chat',
            });
            chatId = chat.id;
            await authedRequest(token, `/drive/${ownerId}/${aliceMountId}/path/${chatId}/acl`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    add: [
                        { id: ctx.bob.user.email, read: true, write: true },
                        { id: ctx.charlie.user.email, read: true, write: true },
                    ],
                }),
            });
            const post = (body: Record<string, unknown>) =>
                chatPost<ChatMessage>(token, ownerId, aliceMountId, `${chatId}/messages`, body);
            sent = [
                await post({ content: 'first' }),
                await post({ content: 'for Bob only', type: 'whisper', whisperTo: ctx.bob.user.id }),
                await post({ content: 'second' }),
                await post({ content: 'third' }),
            ];
            // One second for all, so the order past the anchor rests on the rowid tiebreak.
            const { mount, path } = await (await getHome(ownerId)).drive.resolveFile(aliceMountId, chatId);
            const dataDb = await mount.getChildByName(path.id, 'data.db');
            if (!dataDb) throw new Error('chat has no data.db');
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
            expect((await read(ctx.charlie.user, `?after=${sent[0].id}`)).status).toBe(200);
            expect(opens()).toEqual([]);
            expect((await read(ctx.charlie.user, '')).status).toBe(200);
            expect(opens()).toHaveLength(1);
            pushes.mockRestore();
        });

        // An empty answer would read as nothing new, so a room whose anchor is gone hears so and reloads instead.
        test('an unknown message answers 404', async () => {
            expect((await read(ctx.alice.user, '?after=no-such-message')).status).toBe(404);
        });

        test('takes no empty id, and not both cursors at once', async () => {
            expect((await read(ctx.alice.user, '?after=')).status).toBe(422);
            expect((await read(ctx.alice.user, '?before=')).status).toBe(422);
            expect((await read(ctx.alice.user, `?after=${sent[0].id}&before=${sent[3].id}`)).status).toBe(400);
        });
    });

    describe('Whisper Visibility', () => {
        let chatId: string;

        beforeAll(async () => {
            const chat = await drivePost<DrivePath>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}/create/chat`,
                { fileName: 'Whisper Test Chat' },
            );
            chatId = chat.id;

            const BOB_EMAIL = 'bob@test.eigen.is';
            const CHARLIE_EMAIL = 'charlie@test.eigen.is';
            await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${chatId}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        add: [
                            { id: BOB_EMAIL, read: true, write: true },
                            { id: CHARLIE_EMAIL, read: true, write: true },
                        ],
                    }),
                },
            );
        });

        test('Alice whispers to Bob', async () => {
            const msg = await chatPost<ChatMessage>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
                {
                    content: 'Secret message for Bob only',
                    type: 'whisper',
                    whisperTo: ctx.bob.user.id,
                },
            );
            expect(msg.type).toBe('whisper');
            expect(msg.whisperTo).toBe(testRef(ctx.bob.user.id));
            expect(msg.content).toBe('Secret message for Bob only');
        });

        test('Alice posts a normal message', async () => {
            await chatPost<ChatMessage>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
                {
                    content: 'Public message from Alice',
                },
            );
        });

        test('Alice sees whisper content (she is the author)', async () => {
            const msgs = await chatGet<ChatMessage[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
            );
            const whisper = findOrFail(msgs, (m: ChatMessage) => m.type === 'whisper');
            expect(whisper.content).toBe(
                `whispers to ${formatMention(testRef(ctx.bob.user.id))}: Secret message for Bob only`,
            );
            expect(whisper.whisperTo).toBe(testRef(ctx.bob.user.id));
        });

        test('Bob sees whisper content (he is the recipient)', async () => {
            const msgs = await chatGet<ChatMessage[]>(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
            );
            const whisper = findOrFail(msgs, (m: ChatMessage) => m.type === 'whisper');
            expect(whisper.content).toBe('whispers to you: Secret message for Bob only');
            expect(whisper.whisperTo).toBe(testRef(ctx.bob.user.id));
        });

        test('Charlie sees whisper exists but content is hidden', async () => {
            const msgs = await chatGet<ChatMessage[]>(
                ctx.charlie.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
            );
            const whisper = findOrFail(msgs, (m: ChatMessage) => m.type === 'whisper');
            expect(whisper.content).toContain('[a few hushed words]');
            expect(whisper.whisperTo).toBeNull();
        });

        test('Charlie sees normal messages normally', async () => {
            const msgs = await chatGet<ChatMessage[]>(
                ctx.charlie.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
            );
            const normal = findOrFail(msgs, (m: ChatMessage) => m.type === 'message');
            expect(normal.content).toBe('Public message from Alice');
        });
    });

    describe('Attachments', () => {
        let chatId: string;
        let mediaFolderId: string;

        beforeAll(async () => {
            const chat = await drivePost<DrivePath>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}/create/chat`,
                { fileName: 'Attachment Test Chat' },
            );
            chatId = chat.id;

            const contents = await driveGet<DrivePath[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${chatId}`,
            );
            const media = findOrFail(contents, (item: DrivePath) => item.name === 'media');
            mediaFolderId = media.id;
        });

        test('upload file to media and post message with attachment', async () => {
            const file = new File(['attachment content'], 'test-attachment.txt', { type: 'text/plain' });
            const formData = new FormData();
            formData.append('file', file);
            const uploadRes = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/file/${mediaFolderId}`,
                {
                    method: 'POST',
                    body: formData,
                },
            );
            const uploadedArr = (await uploadRes.json()) as DrivePath[];
            const uploaded = uploadedArr[0];
            expect(uploaded.id).toBeDefined();
            expect(uploaded.name).toBe('test-attachment.txt');

            const msg = await chatPost<ChatMessage>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
                { content: 'Message with attachment', attachments: [uploaded.name] },
            );
            expect(msg.id).toBeDefined();
            expect(msg.content).toBe('Message with attachment');
            expect(msg.attachments).toEqual([uploaded.name]);
        });

        test('get messages returns attachment names', async () => {
            const msgs = await chatGet<ChatMessage[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
            );
            const withAttachment = findOrFail(
                msgs,
                (m: ChatMessage) => m.attachments !== null && m.attachments.length > 0,
            );
            expect(withAttachment.attachments).toHaveLength(1);
        });

        // Attachments are stored by file name (matching the client), so the message references
        // the media file by name — deleting the message must clean that file up.
        test('deleting message also deletes attachment file', async () => {
            const file = new File(['delete-me'], 'delete-me.txt', { type: 'text/plain' });
            const formData = new FormData();
            formData.append('file', file);
            const uploadRes = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/file/${mediaFolderId}`,
                {
                    method: 'POST',
                    body: formData,
                },
            );
            const uploaded = ((await uploadRes.json()) as DrivePath[])[0];

            const msg = await chatPost<ChatMessage>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
                { content: 'Will be deleted', attachments: [uploaded.name] },
            );

            const deleteRes = await authedRequest(
                ctx.alice.user.sessionToken,
                `/chat/${ctx.alice.user.id}/${aliceMountId}/${chatId}/messages/${msg.id}`,
                {
                    method: 'DELETE',
                },
            );
            const deleteData = (await deleteRes.json()) as { success: boolean };
            expect(deleteData.success).toBe(true);

            const mediaContents = await driveGet<DrivePath[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${mediaFolderId}`,
            );
            const deletedFile = mediaContents.find((item: DrivePath) => item.id === uploaded.id);
            expect(deletedFile).toBeUndefined();
            // Gone for good like the message itself, so it never shows in the trash.
            const trash = await driveGet<DrivePath[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                'trash',
            );
            expect(trash.map((item) => item.id)).not.toContain(uploaded.id);
        });

        test('post message with reference attachment', async () => {
            const ref = {
                type: 'reference' as const,
                ownerId: ctx.alice.user.id,
                mountId: aliceMountId,
                id: 'fake-eigendoc-id',
                name: 'My Notes.eigendoc',
                driveType: 'doc',
                mimeType: 'application/eigendoc',
            };

            const msg = await chatPost<ChatMessage>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
                { content: 'Message with reference', attachments: [ref] },
            );
            expect(msg.id).toBeDefined();
            expect(msg.content).toBe('Message with reference');
            expect(msg.attachments).toHaveLength(1);
            expect(msg.attachments![0]).toMatchObject(ref);
        });

        test('deleting message with reference attachment does not error', async () => {
            const ref = {
                type: 'reference' as const,
                ownerId: ctx.alice.user.id,
                mountId: aliceMountId,
                id: 'fake-eigendoc-id',
                name: 'My Notes.eigendoc',
                driveType: 'doc',
                mimeType: 'application/eigendoc',
            };

            const msg = await chatPost<ChatMessage>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
                { content: 'Will be deleted with ref', attachments: [ref] },
            );

            const deleteRes = await authedRequest(
                ctx.alice.user.sessionToken,
                `/chat/${ctx.alice.user.id}/${aliceMountId}/${chatId}/messages/${msg.id}`,
                {
                    method: 'DELETE',
                },
            );
            const deleteData = (await deleteRes.json()) as { success: boolean };
            expect(deleteData.success).toBe(true);
        });

        test('post message with mixed file and reference attachments', async () => {
            const file = new File(['mixed content'], 'mixed-attachment.txt', { type: 'text/plain' });
            const formData = new FormData();
            formData.append('file', file);
            const uploadRes = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/file/${mediaFolderId}`,
                {
                    method: 'POST',
                    body: formData,
                },
            );
            const fileName = ((await uploadRes.json()) as DrivePath[])[0].name;

            const ref = {
                type: 'reference' as const,
                ownerId: ctx.alice.user.id,
                mountId: aliceMountId,
                id: 'fake-eigendoc-id',
                name: 'My Notes.eigendoc',
                driveType: 'doc',
                mimeType: 'application/eigendoc',
            };

            const msg = await chatPost<ChatMessage>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
                { content: 'Message with mixed attachments', attachments: [fileName, ref] },
            );
            expect(msg.id).toBeDefined();
            expect(msg.content).toBe('Message with mixed attachments');
            expect(msg.attachments).toHaveLength(2);
            expect(msg.attachments![0]).toBe(fileName);
            expect(msg.attachments![1]).toMatchObject(ref);
        });
    });

    // A message attachment is a file name inside the chat's own media/ folder. A crafted string
    // that happens to be a pathId elsewhere in the owner's mount must NOT be deletable this way —
    // deleteMessage authorizes against the home owner, so unscoped deletes were an ACL bypass.
    describe('Attachment Delete Security', () => {
        let chatId: string;

        beforeAll(async () => {
            const chat = await drivePost<DrivePath>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}/create/chat`,
                { fileName: 'Attachment Security Chat' },
            );
            chatId = chat.id;

            await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${chatId}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ add: [{ id: ctx.bob.user.email, read: true, write: true }] }),
                },
            );
        });

        test('deleting a message cannot trash a path outside the chat media folder', async () => {
            // Alice's private file, in her root — never shared with Bob and not in the chat's media/.
            const file = new File(['owner-only secret'], 'alice-secret.txt', { type: 'text/plain' });
            const formData = new FormData();
            formData.append('file', file);
            const uploadRes = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/file/${aliceRootId}`,
                { method: 'POST', body: formData },
            );
            const outsideId = ((await uploadRes.json()) as DrivePath[])[0].id;

            // Bob has write to the chat, so he can post and delete his own message. The crafted
            // attachment points at Alice's private pathId, which he cannot write to directly.
            const msg = await chatPost<ChatMessage>(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
                { content: 'trying to trash a path I cannot write', attachments: [outsideId] },
            );
            const deleteRes = await authedRequest(
                ctx.bob.user.sessionToken,
                `/chat/${ctx.alice.user.id}/${aliceMountId}/${chatId}/messages/${msg.id}`,
                { method: 'DELETE' },
            );
            expect(((await deleteRes.json()) as { success: boolean }).success).toBe(true);

            // Alice's file must survive — it was never in the chat's media/ folder.
            const rootContents = await driveGet<DrivePath[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
            );
            expect(rootContents.find((item: DrivePath) => item.id === outsideId)).toBeDefined();
        });
    });

    describe('Slash Commands', () => {
        let chatId: string;
        let guest: TestUser;

        beforeAll(async () => {
            guest = await createTestGuest('Slash Guest');
            const chat = await drivePost<DrivePath>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}/create/chat`,
                { fileName: 'Slash Command Chat' },
            );
            chatId = chat.id;

            await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${chatId}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        add: [
                            { id: 'bob@test.eigen.is', read: true, write: true },
                            { id: guest.email, read: true, write: true },
                        ],
                    }),
                },
            );
        });

        for (const emote of ['dance', 'cheer', 'taunt', 'greet']) {
            test(`/${emote} creates built-in emote`, async () => {
                const msg = await chatPost<ChatMessage>(
                    ctx.alice.user.sessionToken,
                    ctx.alice.user.id,
                    aliceMountId,
                    `${chatId}/messages`,
                    { content: `/${emote}` },
                );
                expect(msg.type).toBe('emote');
                expect(msg.content).toBe(`$${emote}`);
            });
        }

        test('an emote that may name someone is stored with no target when it names nobody', async () => {
            const post = (content: string) =>
                chatPostRaw(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `${chatId}/messages`, {
                    content,
                });
            const wave = await post('/wave');
            expect(wave.status).toBe(200);
            const msg = (await wave.json()) as ChatMessage;
            expect({ type: msg.type, content: msg.content }).toEqual({ type: 'emote', content: '$wave' });
            const refused = { trout: (await post('/trout')).status, freeText: (await post('/wave everyone')).status };
            expect(refused).toEqual({ trout: 400, freeText: 400 });
        });

        test('/me creates custom emote', async () => {
            const msg = await chatPost<ChatMessage>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
                { content: '/me tips hat' },
            );
            expect(msg.type).toBe('emote');
            expect(msg.content).toBe('tips hat');
        });

        test('emote first person for author', async () => {
            const msgs = await chatGet<ChatMessage[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
            );
            const dance = msgs.find(
                (m: ChatMessage) => m.type === 'emote' && m.content === 'You dance around the room.',
            );
            expect(dance).toBeDefined();
        });

        test('emote third person for other user', async () => {
            const msgs = await chatGet<ChatMessage[]>(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
            );
            const dance = msgs.find(
                (m: ChatMessage) => m.type === 'emote' && m.content.includes('dances around the room.'),
            );
            expect(dance).toBeDefined();
        });

        test('custom emote formatted with author name for other user', async () => {
            const msgs = await chatGet<ChatMessage[]>(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
            );
            const me = findOrFail(msgs, (m: ChatMessage) => m.type === 'emote' && m.content.includes('tips hat'));
            expect(me.content).toBe(`${formatMention(testRef(ctx.alice.user.id))} tips hat`);
        });

        test('/whisper creates whisper message', async () => {
            const msg = await chatPost<ChatMessage>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
                { content: `/whisper <@${guest.email}> secret hello` },
            );
            expect(msg.type).toBe('whisper');
            expect(msg.whisperTo).toBe(testRef(guest.email));
            expect(msg.content).toBe('secret hello');
        });

        test('/tell alias works for whisper', async () => {
            const msg = await chatPost<ChatMessage>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
                { content: `/tell <@${guest.email}> tell msg` },
            );
            expect(msg.type).toBe('whisper');
            expect(msg.content).toBe('tell msg');
        });

        test('whisper to someone outside the chat returns error', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/chat/${ctx.alice.user.id}/${aliceMountId}/${chatId}/messages`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ content: '/whisper <@nobody@fake.eigen.is> hello' }),
                },
            );
            expect(res.status).toBe(400);
        });

        test('whisper to someone outside the chat does not create a message', async () => {
            const msgs = await chatGet<ChatMessage[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
            );
            const leaked = msgs.find(
                (m: ChatMessage) => m.content === 'hello' && m.whisperTo === 'nobody@fake.eigen.is',
            );
            expect(leaked).toBeUndefined();
        });

        test('whisper via type field to someone outside the chat returns error', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/chat/${ctx.alice.user.id}/${aliceMountId}/${chatId}/messages`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        content: 'direct whisper',
                        type: 'whisper',
                        whisperTo: 'ghost@fake.eigen.is',
                    }),
                },
            );
            expect(res.status).toBe(400);
        });

        test('the guest sees the whisper sent via /whisper command', async () => {
            const msgs = await chatGet<ChatMessage[]>(
                guest.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
            );
            const whisper = findOrFail(
                msgs,
                (m: ChatMessage) => m.type === 'whisper' && m.content === 'whispers to you: secret hello',
            );
            expect(whisper.whisperTo).toBe(testRef(guest.email));
        });

        test('invalid command returns 400 error', async () => {
            const response = await chatPostRaw(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
                { content: '/unknown command here' },
            );
            expect(response.status).toBe(400);
        });

        test('explicit type overrides command parsing', async () => {
            const msg = await chatPost<ChatMessage>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
                { content: 'explicit emote', type: 'emote' },
            );
            expect(msg.type).toBe('emote');
            expect(msg.content).toBe('explicit emote');
        });
    });

    describe('Read-Only Access', () => {
        let chatId: string;

        beforeAll(async () => {
            const chat = await drivePost<DrivePath>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}/create/chat`,
                { fileName: 'Read Only Chat' },
            );
            chatId = chat.id;

            await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${chatId}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        add: [{ id: 'bob@test.eigen.is', read: true, write: false }],
                    }),
                },
            );

            await chatPost<ChatMessage>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
                {
                    content: 'Hello from Alice',
                },
            );
        });

        test('Bob can read messages with read-only access', async () => {
            const msgs = await chatGet<ChatMessage[]>(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
            );
            expect(msgs.length).toBeGreaterThanOrEqual(1);
            const aliceMsg = msgs.find((m: ChatMessage) => m.content === 'Hello from Alice');
            expect(aliceMsg).toBeDefined();
        });

        test('Bob cannot post message with read-only access', async () => {
            const res = await authedRequest(
                ctx.bob.user.sessionToken,
                `/chat/${ctx.alice.user.id}/${aliceMountId}/${chatId}/messages`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ content: 'Bob tries to post' }),
                },
            );
            expect(res.status).toBe(403);
        });

        test('Bob cannot edit messages with read-only access', async () => {
            const msgs = await chatGet<ChatMessage[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
            );
            const msg = msgs[0];
            const res = await authedRequest(
                ctx.bob.user.sessionToken,
                `/chat/${ctx.alice.user.id}/${aliceMountId}/${chatId}/messages/${msg.id}`,
                {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ content: 'Bob edits' }),
                },
            );
            expect(res.status).toBe(403);
        });

        test('Bob cannot delete messages with read-only access', async () => {
            const msgs = await chatGet<ChatMessage[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
            );
            const msg = msgs[0];
            const res = await authedRequest(
                ctx.bob.user.sessionToken,
                `/chat/${ctx.alice.user.id}/${aliceMountId}/${chatId}/messages/${msg.id}`,
                {
                    method: 'DELETE',
                },
            );
            expect(res.status).toBe(403);
        });

        test('Bob cannot use slash commands with read-only access', async () => {
            const res = await authedRequest(
                ctx.bob.user.sessionToken,
                `/chat/${ctx.alice.user.id}/${aliceMountId}/${chatId}/messages`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ content: '/dance' }),
                },
            );
            expect(res.status).toBe(403);
        });

        test('Bob cannot whisper with read-only access', async () => {
            const res = await authedRequest(
                ctx.bob.user.sessionToken,
                `/chat/${ctx.alice.user.id}/${aliceMountId}/${chatId}/messages`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ content: 'secret', type: 'whisper', whisperTo: ctx.alice.user.id }),
                },
            );
            expect(res.status).toBe(403);
        });

        test('Alice can still post (owner has write access)', async () => {
            const msg = await chatPost<ChatMessage>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
                { content: 'Alice can still write' },
            );
            expect(msg.type).toBe('message');
            expect(msg.content).toBe('Alice can still write');
        });

        test('Bob read-only messages not leaked from failed posts', async () => {
            const msgs = await chatGet<ChatMessage[]>(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
            );
            const bobMsg = msgs.find((m: ChatMessage) => m.content === 'Bob tries to post');
            expect(bobMsg).toBeUndefined();
        });

        test('upgrading Bob to write allows posting', async () => {
            await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${chatId}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        add: [{ id: ctx.bob.user.id, read: true, write: true }],
                    }),
                },
            );

            const msg = await chatPost<ChatMessage>(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
                { content: 'Bob can now write!' },
            );
            expect(msg.type).toBe('message');
            expect(msg.content).toBe('Bob can now write!');
        });
    });

    describe('New Emote Commands', () => {
        let chatId: string;

        beforeAll(async () => {
            const chat = await drivePost<DrivePath>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}/create/chat`,
                { fileName: 'Emote Chat' },
            );
            chatId = chat.id;
        });

        for (const emote of ['allthethings', 'facepalm', 'shrug', 'flip']) {
            test(`/${emote} creates emote`, async () => {
                const msg = await chatPost<ChatMessage>(
                    ctx.alice.user.sessionToken,
                    ctx.alice.user.id,
                    aliceMountId,
                    `${chatId}/messages`,
                    { content: `/${emote}` },
                );
                expect(msg.type).toBe('emote');
                expect(msg.content).toBe(`$${emote}`);
            });
        }

        test('allthethings emote shows correct first person text', async () => {
            const msgs = await chatGet<ChatMessage[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
            );
            const emote = findOrFail(
                msgs,
                (m: ChatMessage) => m.type === 'emote' && m.content.includes('ALL THE THINGS'),
            );
            expect(emote.content).toContain('\\o/');
        });

        test('shrug emote shows kaomoji', async () => {
            const msgs = await chatGet<ChatMessage[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
            );
            const emote = findOrFail(msgs, (m: ChatMessage) => m.type === 'emote' && m.content.includes('shrug'));
            expect(emote.content).toContain('¯\\_(ツ)_/¯');
        });

        test('flip emote shows table flip', async () => {
            const msgs = await chatGet<ChatMessage[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
            );
            const emote = findOrFail(msgs, (m: ChatMessage) => m.type === 'emote' && m.content.includes('flip'));
            expect(emote.content).toContain('(╯°□°)╯︵ ┻━┻');
        });
    });

    describe('Backend Validation', () => {
        let chatId: string;

        beforeAll(async () => {
            const chat = await drivePost<DrivePath>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}/create/chat`,
                { fileName: 'Validation Chat' },
            );
            chatId = chat.id;

            await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${chatId}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        add: [{ id: 'bob@test.eigen.is', read: true, write: true }],
                    }),
                },
            );
        });

        test('whisper to non-email target returns 400', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/chat/${ctx.alice.user.id}/${aliceMountId}/${chatId}/messages`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ content: '/whisper bob hello there' }),
                },
            );
            expect(res.status).toBe(400);
        });

        test('whisper via type field with non-email target returns 400', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/chat/${ctx.alice.user.id}/${aliceMountId}/${chatId}/messages`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ content: 'hello', type: 'whisper', whisperTo: 'justAUsername' }),
                },
            );
            expect(res.status).toBe(400);
        });

        test('whisper to non-email does not store message', async () => {
            const msgs = await chatGet<ChatMessage[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
            );
            const leaked = msgs.find((m: ChatMessage) => m.content.includes('hello there') || m.whisperTo === 'bob');
            expect(leaked).toBeUndefined();
        });

        test('whisper by reference to someone in the chat succeeds', async () => {
            const msg = await chatPost<ChatMessage>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
                { content: 'valid whisper', type: 'whisper', whisperTo: ctx.bob.user.id },
            );
            expect(msg.type).toBe('whisper');
            expect(msg.content).toBe('valid whisper');
        });

        test('delete message clears content in database', async () => {
            const msg = await chatPost<ChatMessage>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
                { content: 'This will be deleted' },
            );
            expect(msg.id).toBeDefined();

            const delRes = await authedRequest(
                ctx.alice.user.sessionToken,
                `/chat/${ctx.alice.user.id}/${aliceMountId}/${chatId}/messages/${msg.id}`,
                {
                    method: 'DELETE',
                },
            );
            const delData = (await delRes.json()) as { success: boolean };
            expect(delData.success).toBe(true);

            const msgs = await chatGet<ChatMessage[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
            );
            const deleted = findOrFail(msgs, (m: ChatMessage) => m.id === msg.id);
            expect(deleted.deletedAt).not.toBeNull();
            expect(deleted.content).toBe('');
        });

        test('delete message by non-owner fails', async () => {
            const msg = await chatPost<ChatMessage>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
                { content: 'Alice message' },
            );

            const delRes = await authedRequest(
                ctx.bob.user.sessionToken,
                `/chat/${ctx.alice.user.id}/${aliceMountId}/${chatId}/messages/${msg.id}`,
                {
                    method: 'DELETE',
                },
            );
            expect(delRes.status).toBe(404);
        });

        test('edit message by non-owner fails', async () => {
            const msg = await chatPost<ChatMessage>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
                { content: 'Alice message to edit' },
            );

            const editRes = await authedRequest(
                ctx.bob.user.sessionToken,
                `/chat/${ctx.alice.user.id}/${aliceMountId}/${chatId}/messages/${msg.id}`,
                {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ content: 'Bob should not edit this' }),
                },
            );
            expect(editRes.status).toBe(404);
        });

        test('/tell alias with non-email target returns 400', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/chat/${ctx.alice.user.id}/${aliceMountId}/${chatId}/messages`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ content: '/tell noEmail hi' }),
                },
            );
            expect(res.status).toBe(400);
        });
    });

    describe('Delete Chat', () => {
        test('create and delete chat', async () => {
            const chat = await drivePost<DrivePath>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}/create/chat`,
                { fileName: 'Deletable Chat' },
            );

            const res = await driveTrash(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, [chat.id]);
            expect(await bulkFailures(res)).toEqual([]);

            const contents = await driveGet<DrivePath[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}`,
            );
            const deleted = contents.find((item: DrivePath) => item.id === chat.id);
            expect(deleted).toBeUndefined();
        });
    });

    describe('Activity Notifications', () => {
        let chatId: string;

        beforeAll(async () => {
            const chat = await drivePost<DrivePath>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}/create/chat`,
                { fileName: 'Notification Chat' },
            );
            chatId = chat.id;

            await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${chatId}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        add: [
                            { id: ctx.bob.user.email, read: true, write: true },
                            { id: ctx.charlie.user.email, read: true, write: true },
                        ],
                    }),
                },
            );

            // Clear any existing notifications
            await authedRequest(ctx.bob.user.sessionToken, `/notifications/${ctx.bob.user.id}/mark-all-read`, {
                method: 'POST',
            });
            await authedRequest(ctx.charlie.user.sessionToken, `/notifications/${ctx.charlie.user.id}/mark-all-read`, {
                method: 'POST',
            });
        });

        test('posting a message notifies previous participants', async () => {
            // Alice posts first message
            await chatPost<ChatMessage>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
                { content: 'Hello from Alice' },
            );

            // Bob posts second message — Alice (owner + previous author) should be notified
            await chatPost<ChatMessage>(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
                { content: 'Hello from Bob' },
            );

            const notifications = await notificationsWhen(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                (rows) => rows.some((n) => n.type === 'chat-message' && n.title.includes('Notification Chat')),
                'the chat-message notification',
            );
            const chatNotification = notifications.find(
                (n) => n.type === 'chat-message' && n.title.includes('Notification Chat'),
            );
            expect(chatNotification).toBeDefined();
            expect(chatNotification!.actor).toBe(testRef(ctx.bob.user.id));
            expect(chatNotification!.title).toBe('New message from Bob Test in "Notification Chat"');
            expect(chatNotification!.body).toBe('Hello from Bob');
        });

        test('author does not receive own notification', async () => {
            const res = await authedRequest(ctx.bob.user.sessionToken, `/notifications/${ctx.bob.user.id}`);
            const notifications = (await res.json()) as Notification[];
            const selfNotification = notifications.find(
                (n) => n.type === 'chat-message' && n.actor === ctx.bob.user.id,
            );
            expect(selfNotification).toBeUndefined();
        });

        test('whisper notifies only the recipient', async () => {
            // Clear notifications
            await authedRequest(ctx.bob.user.sessionToken, `/notifications/${ctx.bob.user.id}/mark-all-read`, {
                method: 'POST',
            });
            await authedRequest(ctx.charlie.user.sessionToken, `/notifications/${ctx.charlie.user.id}/mark-all-read`, {
                method: 'POST',
            });

            await chatPost<ChatMessage>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
                { content: 'Whisper for Bob', type: 'whisper', whisperTo: ctx.bob.user.id },
            );

            // Bob should get a notification
            const bobNotifications = await notificationsWhen(
                ctx.bob.user.sessionToken,
                ctx.bob.user.id,
                (rows) => rows.some((n) => !n.read && n.body === 'Whisper for Bob'),
                'the whisper notification',
            );
            const bobWhisperNotif = bobNotifications.find((n) => !n.read && n.body === 'Whisper for Bob');
            expect(bobWhisperNotif).toBeDefined();
            expect(bobWhisperNotif!.type).toBe('chat-message');

            // Charlie should NOT get a notification for the whisper
            const charlieRes = await authedRequest(
                ctx.charlie.user.sessionToken,
                `/notifications/${ctx.charlie.user.id}`,
            );
            const charlieNotifications = (await charlieRes.json()) as Notification[];
            const charlieWhisperNotif = charlieNotifications.find((n) => !n.read && n.body === 'Whisper for Bob');
            expect(charlieWhisperNotif).toBeUndefined();
        });

        test('mentioned user gets mention notification but not chat-message', async () => {
            // Clear notifications
            await authedRequest(ctx.bob.user.sessionToken, `/notifications/${ctx.bob.user.id}/mark-all-read`, {
                method: 'POST',
            });

            await chatPost<ChatMessage>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
                { content: `Hey ${formatMention(testRef(ctx.bob.user.id))} check this out` },
            );

            const notifications = await notificationsWhen(
                ctx.bob.user.sessionToken,
                ctx.bob.user.id,
                (rows) => rows.some((n) => !n.read && n.type === 'mention-chat'),
                'the mention notification',
            );
            const unread = notifications.filter((n) => !n.read);
            const mention = unread.find((n) => n.type === 'mention-chat');
            const chatMessage = unread.find((n) => n.type === 'chat-message');
            expect(mention).toBeDefined();
            expect(chatMessage).toBeUndefined();
            expect(mention!.title).toBe('Alice Test mentioned you in "Notification Chat"');
        });

        // The message is stored before its notifications go out. A lookup that fails then costs only
        // that one notification, never the answer of a message that is posted already.
        test('a failed lookup of a mentioned user still answers the post', async () => {
            const resolveReference = references.resolveReference;
            let bobLookups = 0;
            // The chat's members are read in one batch before the post; the lookup of Bob for his mention fails.
            const lookup = spyOn(references, 'resolveReference').mockImplementation(async (ref) => {
                if (ref !== ctx.bob.user.id) return resolveReference(ref);
                bobLookups++;
                throw new Error('auth db down');
            });
            const errors = spyOn(console, 'error').mockImplementation(() => {});
            let res: Response;
            try {
                res = await chatPostRaw(
                    ctx.alice.user.sessionToken,
                    ctx.alice.user.id,
                    aliceMountId,
                    `${chatId}/messages`,
                    {
                        content: `Lookup fails for ${formatMention(testRef(ctx.bob.user.id))}`,
                    },
                );
            } finally {
                lookup.mockRestore();
                errors.mockRestore();
            }
            expect(bobLookups).toBeGreaterThan(0);
            expect(res.status).toBe(200);
            const listed = await chatGet<ChatMessage[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${chatId}/messages`,
            );
            expect(
                listed.some((m) => m.content === `Lookup fails for ${formatMention(testRef(ctx.bob.user.id))}`),
            ).toBe(true);
        });

        test('embedded chat uses comment-reply notification type', async () => {
            // Create a doc (which has an embedded chat)
            const doc = await drivePost<DrivePath>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}/create/doc`,
                { fileName: 'Comment Notify Doc' },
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

            // Share doc with Bob
            await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${doc.id}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ add: [{ id: ctx.bob.user.email, read: true, write: true }] }),
                },
            );

            // Alice posts in the embedded chat
            await chatPost<ChatMessage>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${embeddedChat.id}/messages`,
                { content: 'First comment' },
            );

            // Clear Bob's notifications
            await authedRequest(ctx.bob.user.sessionToken, `/notifications/${ctx.bob.user.id}/mark-all-read`, {
                method: 'POST',
            });

            // Bob posts in the embedded chat — Alice should get comment-reply
            await chatPost<ChatMessage>(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `${embeddedChat.id}/messages`,
                { content: 'Reply comment' },
            );

            const notifications = await notificationsWhen(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                (rows) => rows.some((n) => !n.read && n.type === 'comment-reply'),
                'the comment-reply notification',
            );
            const commentNotif = notifications.find((n) => !n.read && n.type === 'comment-reply');
            expect(commentNotif).toBeDefined();
            expect(commentNotif!.title).toBe('Bob Test commented on "Comment Notify Doc"');
            expect(commentNotif!.body).toBe('Reply comment');
            expect(commentNotif!.details).toEqual({ pathType: 'doc' });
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

describe('Chat room-db schema migrations', () => {
    const TEST_DIR = join(import.meta.dir, `../../../../../data-test/test-chat-mig-${crypto.randomUUID()}`);
    let counter = 0;
    const nextDbPath = () => join(TEST_DIR, `chatroom-${counter++}.db`);

    beforeAll(() => mkdirSync(TEST_DIR, { recursive: true }));
    afterAll(() => {
        try {
            rmSync(TEST_DIR, { recursive: true, force: true });
        } catch {}
    });

    const versionOf = (mdb: ManagedDatabase<typeof CHAT_ROOM_DB_CONFIG.schema>) =>
        (mdb.db.all(sql`SELECT version FROM __schema_version WHERE id = 1`)[0] as { version: number }).version;
    const columnsOf = (mdb: ManagedDatabase<typeof CHAT_ROOM_DB_CONFIG.schema>) =>
        (mdb.db.all(sql`PRAGMA table_info(messages)`) as { name: string }[]).map((c) => c.name);

    test('a fresh chat db reaches v3 with an author column, no authorId and no read_state table', async () => {
        const mdb = new ManagedDatabase(CHAT_ROOM_DB_CONFIG, nextDbPath());
        await mdb.open(0);

        expect(versionOf(mdb)).toBe(3);
        expect(columnsOf(mdb)).toContain('author');
        expect(columnsOf(mdb)).not.toContain('authorEmail');
        expect(columnsOf(mdb)).not.toContain('authorId');

        const tables = (mdb.db.all(sql`SELECT name FROM sqlite_master WHERE type='table'`) as { name: string }[]).map(
            (r) => r.name,
        );
        expect(tables).not.toContain('read_state');

        const indexes = (mdb.db.all(sql`SELECT name FROM sqlite_master WHERE type='index'`) as { name: string }[]).map(
            (r) => r.name,
        );
        expect(indexes).not.toContain('idx_messages_authorId');

        await mdb.close();
    });

    test('a v1 chat db reaches v3: authorId and read_state go, and the row keeps its address as its author', async () => {
        const dbPath = nextDbPath();
        const raw = new BunDatabase(dbPath, { create: true });
        raw.exec(V1_SQL);
        raw.exec(`INSERT INTO messages (id, authorId, authorEmail, type, content)
                  VALUES ('m1', 'user-alice', 'alice@eigen.is', 'message', 'Hello');
                  INSERT INTO read_state (userId, lastReadMessageId) VALUES ('user-alice', 'm1');
                  CREATE TABLE __schema_version (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL DEFAULT 0);
                  INSERT INTO __schema_version (id, version) VALUES (1, 1);`);
        raw.close();

        const mdb = new ManagedDatabase(CHAT_ROOM_DB_CONFIG, dbPath, {}, true);
        await mdb.open(0);

        expect(versionOf(mdb)).toBe(3);
        expect(columnsOf(mdb)).not.toContain('authorId');

        const tables = (mdb.db.all(sql`SELECT name FROM sqlite_master WHERE type='table'`) as { name: string }[]).map(
            (r) => r.name,
        );
        expect(tables).not.toContain('read_state');

        expect(mdb.db.all(sql`SELECT id, author, content FROM messages`)).toEqual([
            { id: 'm1', author: 'alice@eigen.is', content: 'Hello' },
        ]);

        await mdb.close();
    });

    // A chat written before 0.5.0 opens with no accounts at hand, as every chat does, and keeps its addresses.
    test('a v2 chat db reaches v3 and keeps the addresses of its authors and whisper readers', async () => {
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

        expect(versionOf(mdb)).toBe(3);
        expect(columnsOf(mdb)).not.toContain('authorEmail');
        expect(mdb.db.all(sql`SELECT id, author, whisperTo FROM messages ORDER BY id`)).toEqual([
            { id: 'm1', author: 'anna@acme.com', whisperTo: null },
            { id: 'm2', author: 'anna@acme.com', whisperTo: 'jan@other.org' },
        ]);

        await mdb.close();
    });
});
