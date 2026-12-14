import { Database } from 'bun:sqlite';
import { beforeAll, describe, expect, setSystemTime, test } from 'bun:test';
import type { ChatMessage, CommentEntry, DrivePath } from '@workspace/lib/types';
import type { DocCommentMatch } from '@workspace/lib/types/doc-search';
import type { FileEvent } from '@workspace/lib/types/file-history';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { CommentIndex } from '../../lib/chat';
import { COMMENT_INDEX_DB_CONFIG } from '../../lib/chat/comment-db-config';
import * as commentSchema from '../../lib/chat/comment-schema';
import { testRef } from '../reference-test-helpers';
import type { TestContext } from '../setup';
import {
    assertJson,
    authedRequest,
    call,
    chatPost,
    createTestUser,
    driveGet,
    drivePost,
    drivePut,
    findOrFail,
    firstMountId,
    getTestContext,
} from '../setup';

const BOB_EMAIL = 'bob@test.eigen.is';

function collabGet(token: string, ownerId: string, mountId: string, pathId: string, sub: string) {
    return authedRequest(token, `/collab/${ownerId}/${mountId}/${pathId}/${sub}`);
}

function collabPatch(
    token: string,
    ownerId: string,
    mountId: string,
    pathId: string,
    sub: string,
    body: Record<string, unknown>,
) {
    return authedRequest(token, `/collab/${ownerId}/${mountId}/${pathId}/${sub}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
}

describe('Comment Index', () => {
    let ctx: TestContext;
    let mountId: string;
    let rootId: string;

    // A doc of its own, whose CollabDocument.create() made comments.db and the chat/ folder.
    async function newDoc(fileName: string): Promise<{ docId: string; chatFolderId: string }> {
        const doc = await drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${rootId}/create/doc`,
            { fileName: `${fileName}-${crypto.randomUUID()}` },
        );
        const contents = await driveGet<DrivePath[]>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${doc.id}`,
        );
        return { docId: doc.id, chatFolderId: findOrFail(contents, (p: DrivePath) => p.name === 'chat').id };
    }

    async function newThread(chatFolderId: string, fileName: string): Promise<DrivePath> {
        return drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${chatFolderId}/create/chat`,
            { fileName },
        );
    }

    async function listOf(docId: string): Promise<CommentEntry[]> {
        return assertJson<CommentEntry[]>(
            await collabGet(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, docId, 'comments'),
        );
    }

    beforeAll(async () => {
        ctx = await getTestContext();
        mountId = await firstMountId(ctx.alice.user.sessionToken, ctx.alice.user.id);

        const top = await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root');
        // A folder of this run's own, so a rerun's documents do not meet the names of the last run's.
        const root = await drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${top.id}`,
            {
                folderName: `run-${crypto.randomUUID()}`,
            },
        );
        rootId = root.id;
    });

    describe('empty state', () => {
        test('list returns empty array', async () => {
            const { docId } = await newDoc('empty-doc');
            expect(await listOf(docId)).toEqual([]);
        });
    });

    describe('comment creation via chat message', () => {
        let docId: string;

        beforeAll(async () => {
            const doc = await newDoc('comment-test-doc');
            docId = doc.docId;
            const chat = await newThread(doc.chatFolderId, 'discussion-1');

            // Post a message — triggers comment index update
            await chatPost<ChatMessage>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                mountId,
                `${chat.id}/messages`,
                {
                    content: 'First comment message',
                },
            );
        });

        test('comment appears in list after message post', async () => {
            const comments = await listOf(docId);
            expect(comments).toHaveLength(1);
            expect(comments[0].chatName).toBe('discussion-1.eigenchat');
            expect(comments[0].status).toBe('open');
            expect(comments[0].lastAuthor).toBe(testRef(ctx.alice.user.id));
            expect(comments[0].messageCount).toBe(1);
        });

        test('second message updates activity', async () => {
            const doc = await newDoc('second-message-doc');
            const chat = await newThread(doc.chatFolderId, 'second-message');
            const post = (content: string) =>
                chatPost<ChatMessage>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `${chat.id}/messages`, {
                    content,
                });
            await post('First comment message');
            const before = findOrFail(await listOf(doc.docId), (c: CommentEntry) => c.chatName === chat.name);

            await post('Follow-up message');

            const after = findOrFail(await listOf(doc.docId), (c: CommentEntry) => c.chatName === chat.name);
            expect(after.messageCount).toBe(before.messageCount + 1);
        });

        // The search text stays on the server. No client reads it, and it can be RECENT_TEXT_MAX_LENGTH characters a thread.
        test('the list ships the panel fields only', async () => {
            const comments = await listOf(docId);
            expect(Object.keys(comments[0]).sort()).toEqual([
                'assignee',
                'chatName',
                'createdAt',
                'lastActivityAt',
                'lastAuthor',
                'messageCount',
                'resolvedAt',
                'resolvedBy',
                'status',
                'title',
            ]);
        });
    });

    describe('resolve and reopen', () => {
        let docId: string;
        let chatName: string;

        beforeAll(async () => {
            const doc = await newDoc('resolve-doc');
            docId = doc.docId;
            const chat = await newThread(doc.chatFolderId, 'resolve-test');
            chatName = 'resolve-test.eigenchat';

            await chatPost<ChatMessage>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                mountId,
                `${chat.id}/messages`,
                {
                    content: 'Comment to resolve',
                },
            );
        });

        async function statusEvents(type: 'resolved' | 'reopened'): Promise<FileEvent[]> {
            const events = await assertJson<FileEvent[]>(
                await authedRequest(
                    ctx.alice.user.sessionToken,
                    `/drive/${ctx.alice.user.id}/${mountId}/path/${docId}/history`,
                ),
            );
            return events.filter((e) => e.eventType === type);
        }

        test('resolve sets status and resolvedBy', async () => {
            // The row stores whole seconds, so the clock is held on one to compare the stamp exactly.
            const at = new Date(Math.ceil(Date.now() / 1000) * 1000);
            setSystemTime(at);
            try {
                const res = await collabPatch(
                    ctx.alice.user.sessionToken,
                    ctx.alice.user.id,
                    mountId,
                    docId,
                    `comments/${chatName}/status`,
                    { status: 'resolved', title: 'Fix header' },
                );
                expect(res.status).toBe(200);
            } finally {
                setSystemTime();
            }

            const listRes = await collabGet(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, docId, 'comments');
            const comments = await assertJson<CommentEntry[]>(listRes);
            const resolved = findOrFail(comments, (c: CommentEntry) => c.chatName === chatName);
            expect(resolved.status).toBe('resolved');
            expect(resolved.resolvedBy).toBe(testRef(ctx.alice.user.id));
            expect(resolved.resolvedAt).toEqual(at);
            expect(resolved.title).toBe('Fix header');

            const event = findOrFail(await statusEvents('resolved'), (e: FileEvent) => {
                const d = e.details;
                return !!d && 'chatName' in d && d.chatName === chatName;
            });
            const details = event.details && 'card' in event.details ? event.details : null;
            expect(details?.card).toBe('Fix header');
        });

        test('reopen clears resolved state', async () => {
            const resolve = await collabPatch(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                mountId,
                docId,
                `comments/${chatName}/status`,
                { status: 'resolved' },
            );
            expect(resolve.status).toBe(200);

            const res = await collabPatch(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                mountId,
                docId,
                `comments/${chatName}/status`,
                { status: 'open', title: 'Fix header' },
            );
            expect(res.status).toBe(200);

            const listRes = await collabGet(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, docId, 'comments');
            const comments = await assertJson<CommentEntry[]>(listRes);
            const reopened = findOrFail(comments, (c: CommentEntry) => c.chatName === chatName);
            expect(reopened.status).toBe('open');
            expect(reopened.resolvedBy).toBeNull();
            expect(reopened.resolvedAt).toBeNull();

            const event = findOrFail(await statusEvents('reopened'), (e: FileEvent) => {
                const d = e.details;
                return !!d && 'chatName' in d && d.chatName === chatName;
            });
            const details = event.details && 'card' in event.details ? event.details : null;
            expect(details?.card).toBe('Fix header');
        });
    });

    describe('edit and delete update index', () => {
        // A thread of the test's own with two messages. A delete is soft and the list keeps the deleted message,
        // so a test that met another's delete would edit or delete a message that is already gone.
        async function twoMessageThread(): Promise<{ docId: string; chat: DrivePath; lastId: string }> {
            const { docId, chatFolderId } = await newDoc('edit-delete-doc');
            const chat = await newThread(chatFolderId, 'edit-chat');
            await chatPost<ChatMessage>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                mountId,
                `${chat.id}/messages`,
                {
                    content: 'original message',
                },
            );
            const last = await chatPost<ChatMessage>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                mountId,
                `${chat.id}/messages`,
                { content: 'second message' },
            );
            return { docId, chat, lastId: last.id };
        }

        test('an edit does not count as a new message', async () => {
            const { docId, chat, lastId } = await twoMessageThread();
            const countBefore = (await listOf(docId))[0].messageCount;

            const edit = await authedRequest(
                ctx.alice.user.sessionToken,
                `/chat/${ctx.alice.user.id}/${mountId}/${chat.id}/messages/${lastId}`,
                {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ content: 'edited content' }),
                },
            );
            expect(edit.ok).toBe(true);

            expect((await listOf(docId))[0].messageCount).toBe(countBefore);
            const matches = await assertJson<DocCommentMatch[]>(
                await collabGet(
                    ctx.alice.user.sessionToken,
                    ctx.alice.user.id,
                    mountId,
                    docId,
                    'comments/search?q=edited',
                ),
            );
            expect(matches.map((m) => m.id)).toEqual([chat.name]);
        });

        test('delete decrements count', async () => {
            const { docId, chat, lastId } = await twoMessageThread();
            const countBefore = (await listOf(docId))[0].messageCount;

            await authedRequest(
                ctx.alice.user.sessionToken,
                `/chat/${ctx.alice.user.id}/${mountId}/${chat.id}/messages/${lastId}`,
                {
                    method: 'DELETE',
                },
            );

            expect((await listOf(docId))[0].messageCount).toBe(countBefore - 1);
        });
    });

    describe('a deleted message is gone for edit and delete', () => {
        let deletedDocId: string;
        let threadsFolderId: string;

        beforeAll(async () => {
            const root = await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root');
            const doc = await drivePost<DrivePath>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                mountId,
                `folder/${root.id}/create/doc`,
                { fileName: `deleted-message-${crypto.randomUUID()}` },
            );
            deletedDocId = doc.id;
            const contents = await driveGet<DrivePath[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                mountId,
                `folder/${deletedDocId}`,
            );
            threadsFolderId = findOrFail(contents, (p: DrivePath) => p.name === 'chat').id;
        });

        // A thread of its own with two messages: the count never drops below 0, so one message would hide a second
        // decrement.
        async function threadOfTwo(): Promise<{ chat: DrivePath; messagesPath: string; first: ChatMessage }> {
            const chat = await drivePost<DrivePath>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                mountId,
                `folder/${threadsFolderId}/create/chat`,
                { fileName: crypto.randomUUID() },
            );
            const messagesPath = `/chat/${ctx.alice.user.id}/${mountId}/${chat.id}/messages`;
            const first = await assertJson<ChatMessage>(
                await call(ctx.alice.user, 'POST', messagesPath, { content: 'first' }),
            );
            await assertJson(await call(ctx.alice.user, 'POST', messagesPath, { content: 'second' }));
            return { chat, messagesPath, first };
        }

        async function messageCount(chat: DrivePath): Promise<number> {
            const res = await collabGet(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                mountId,
                deletedDocId,
                'comments',
            );
            const comments = await assertJson<CommentEntry[]>(res);
            return findOrFail(comments, (c) => c.chatName === chat.name).messageCount;
        }

        test('a second delete answers 404 and the count drops once', async () => {
            const { chat, messagesPath, first } = await threadOfTwo();
            const before = await messageCount(chat);

            expect((await call(ctx.alice.user, 'DELETE', `${messagesPath}/${first.id}`)).status).toBe(200);
            expect((await call(ctx.alice.user, 'DELETE', `${messagesPath}/${first.id}`)).status).toBe(404);

            expect(await messageCount(chat)).toBe(before - 1);
        });

        test('an edit answers 404 and the message stays deleted and empty', async () => {
            const { messagesPath, first } = await threadOfTwo();
            expect((await call(ctx.alice.user, 'DELETE', `${messagesPath}/${first.id}`)).status).toBe(200);

            const edit = await call(ctx.alice.user, 'PATCH', `${messagesPath}/${first.id}`, { content: 'back again' });
            expect(edit.status).toBe(404);

            const messages = await assertJson<ChatMessage[]>(await call(ctx.alice.user, 'GET', messagesPath));
            const deleted = findOrFail(messages, (m) => m.id === first.id);
            expect(deleted.deletedAt).toBeInstanceOf(Date);
            expect(deleted.content).toBe('');
        });
    });

    describe('multiple comments', () => {
        let doc2Id: string;

        beforeAll(async () => {
            const doc2 = await drivePost<DrivePath>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                mountId,
                `folder/${rootId}/create/doc`,
                { fileName: 'multi-comment-doc' },
            );
            doc2Id = doc2.id;

            const contents = await driveGet<DrivePath[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                mountId,
                `folder/${doc2Id}`,
            );
            const chatFolder = findOrFail(contents, (p: DrivePath) => p.name === 'chat');

            // Create 3 chats and post messages
            for (const name of ['comment-a', 'comment-b', 'comment-c']) {
                const chat = await drivePost<DrivePath>(
                    ctx.alice.user.sessionToken,
                    ctx.alice.user.id,
                    mountId,
                    `folder/${chatFolder.id}/create/chat`,
                    { fileName: name },
                );
                await chatPost<ChatMessage>(
                    ctx.alice.user.sessionToken,
                    ctx.alice.user.id,
                    mountId,
                    `${chat.id}/messages`,
                    {
                        content: `Message in ${name}`,
                    },
                );
            }
        });

        test('all comments listed in creation order', async () => {
            const res = await collabGet(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, doc2Id, 'comments');
            const comments = await assertJson<CommentEntry[]>(res);
            expect(comments).toHaveLength(3);
            expect(comments.map((c: CommentEntry) => c.chatName)).toEqual([
                'comment-a.eigenchat',
                'comment-b.eigenchat',
                'comment-c.eigenchat',
            ]);
        });
    });

    describe('whispers do not affect the comment index', () => {
        let doc3Id: string;

        beforeAll(async () => {
            const doc3 = await drivePost<DrivePath>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                mountId,
                `folder/${rootId}/create/doc`,
                { fileName: 'whisper-doc' },
            );
            doc3Id = doc3.id;

            const contents = await driveGet<DrivePath[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                mountId,
                `folder/${doc3Id}`,
            );
            const chatFolder = findOrFail(contents, (p: DrivePath) => p.name === 'chat');

            // Chat creation seeds a row in comments.db with createdBy=alice, messageCount=0.
            const chat = await drivePost<DrivePath>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                mountId,
                `folder/${chatFolder.id}/create/chat`,
                { fileName: 'whisper-chat' },
            );

            // Share with Bob so whisper target exists
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${chat.id}/acl`, {
                add: [{ id: BOB_EMAIL, read: true, write: true }],
            });

            // Post a whisper — should NOT increment the seeded row's messageCount or set lastAuthor.
            await chatPost<ChatMessage>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                mountId,
                `${chat.id}/messages`,
                {
                    content: 'secret',
                    type: 'whisper',
                    whisperTo: ctx.bob.user.id,
                },
            );
        });

        test('whisper leaves the seeded row untouched', async () => {
            const res = await collabGet(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, doc3Id, 'comments');
            const comments = await assertJson<CommentEntry[]>(res);
            expect(comments).toHaveLength(1);
            expect(comments[0].chatName).toBe('whisper-chat.eigenchat');
            expect(comments[0].messageCount).toBe(0);
            expect(comments[0].lastAuthor).toBeNull();
        });
    });

    describe('standalone chat is not indexed', () => {
        test('standalone chat messages do not affect any comment index', async () => {
            // Create standalone chat (not inside a doc)
            const chat = await drivePost<DrivePath>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                mountId,
                `folder/${rootId}/create/chat`,
                { fileName: 'standalone-chat' },
            );

            // Post message — should not throw or affect any index
            await chatPost<ChatMessage>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                mountId,
                `${chat.id}/messages`,
                {
                    content: 'standalone message',
                },
            );

            // Verify the message was posted successfully
            const messages = await authedRequest(
                ctx.alice.user.sessionToken,
                `/chat/${ctx.alice.user.id}/${mountId}/${chat.id}/messages`,
            );
            const msgs = await assertJson<ChatMessage[]>(messages);
            expect(msgs.map((message) => message.content)).toEqual(['standalone message']);
        });
    });

    describe('permissions', () => {
        // A doc of the test's own with one thread on it, shared with nobody yet.
        async function permDoc(): Promise<string> {
            const { docId, chatFolderId } = await newDoc('perm-doc');
            const chat = await newThread(chatFolderId, 'perm-chat');
            await chatPost<ChatMessage>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                mountId,
                `${chat.id}/messages`,
                {
                    content: 'test message',
                },
            );
            return docId;
        }

        async function grantCharlie(docId: string, write: boolean): Promise<void> {
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${docId}/acl`, {
                add: [{ id: ctx.charlie.user.id, read: true, write }],
            });
        }

        test('user without access gets 403 on list', async () => {
            const permDocId = await permDoc();
            const stranger = await createTestUser(
                `stranger-${crypto.randomUUID()}@test.eigen.is`,
                'testpassword123',
                'Stranger',
            );
            const res = await collabGet(stranger.sessionToken, ctx.alice.user.id, mountId, permDocId, 'comments');
            expect(res.status).toBe(403);
        });

        test('reader can list comments', async () => {
            const permDocId = await permDoc();
            await grantCharlie(permDocId, false);

            const res = await collabGet(
                ctx.charlie.user.sessionToken,
                ctx.alice.user.id,
                mountId,
                permDocId,
                'comments',
            );
            const comments = await assertJson<CommentEntry[]>(res);
            expect(comments.map((comment) => comment.chatName)).toEqual(['perm-chat.eigenchat']);
        });

        test('reader cannot resolve comments', async () => {
            const permDocId = await permDoc();
            await grantCharlie(permDocId, false);

            const res = await collabPatch(
                ctx.charlie.user.sessionToken,
                ctx.alice.user.id,
                mountId,
                permDocId,
                'comments/perm-chat.eigenchat/status',
                { status: 'resolved' },
            );
            expect(res.status).toBe(403);
        });

        test('writer can resolve comments', async () => {
            const permDocId = await permDoc();
            await grantCharlie(permDocId, true);

            const res = await collabPatch(
                ctx.charlie.user.sessionToken,
                ctx.alice.user.id,
                mountId,
                permDocId,
                'comments/perm-chat.eigenchat/status',
                { status: 'resolved' },
            );
            expect(res.status).toBe(200);
        });
    });

    describe('nonexistent container', () => {
        test('comments on nonexistent path returns 404', async () => {
            const res = await collabGet(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                mountId,
                'nonexistent-id',
                'comments',
            );
            expect(res.status).toBe(404);
        });
    });

    describe('comments.db created with collab document', () => {
        test('new doc has comments.db in folder contents', async () => {
            const doc = await drivePost<DrivePath>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                mountId,
                `folder/${rootId}/create/doc`,
                { fileName: 'check-comments-db' },
            );

            const contents = await driveGet<DrivePath[]>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                mountId,
                `folder/${doc.id}`,
            );
            expect(contents.map((p: DrivePath) => p.name)).toContain('comments.db');
        });
    });
});

// Unit-level coverage of CommentIndex.assign semantics over an in-memory db (route round-trip is in comment-assignee.test.ts).
describe('CommentIndex.assign', () => {
    function makeIndex(): CommentIndex {
        const raw = new Database(':memory:');
        for (const m of COMMENT_INDEX_DB_CONFIG.migrations) m.up(raw);
        return new CommentIndex(drizzle(raw, { schema: commentSchema }));
    }

    test('assigning an unknown chatName is a no-op (UPDATE matches nothing, no throw)', async () => {
        const index = makeIndex();
        await index.ensureComment('a.eigenchat');

        await index.assign('ghost.eigenchat', testRef('bob@test.eigen.is'));

        const entries = await index.list();
        expect(entries).toHaveLength(1);
        expect(entries[0].chatName).toBe('a.eigenchat');
    });

    test('list() rows expose assignee (null when unset)', async () => {
        const index = makeIndex();
        await index.ensureComment('a.eigenchat');

        const [entry] = await index.list();
        expect(Object.keys(entry)).toContain('assignee');
        expect(entry).toMatchObject({ assignee: null });
    });
});

// The sweep drops the rows of the threads that are gone.
describe('CommentIndex.deleteRowsWithoutThread', () => {
    function makeIndex(): { index: CommentIndex; raw: Database } {
        const raw = new Database(':memory:');
        for (const m of COMMENT_INDEX_DB_CONFIG.migrations) m.up(raw);
        return { index: new CommentIndex(drizzle(raw, { schema: commentSchema })), raw };
    }

    test('drops the row and the search hit of every thread that is gone', async () => {
        const { index } = makeIndex();
        for (const name of ['kept.eigenchat', 'gone.eigenchat']) {
            await index.ensureComment(name);
            await index.setRecentText(name, `needle in ${name}`);
        }

        index.deleteRowsWithoutThread(new Set(['kept.eigenchat']));

        expect((await index.list()).map((entry) => entry.chatName)).toEqual(['kept.eigenchat']);
        expect((await index.searchComments('needle')).map((match) => match.id)).toEqual(['kept.eigenchat']);
    });

    test('drops nothing while every thread is there, whatever the case of its name', async () => {
        const { index } = makeIndex();
        await index.ensureComment('Kept.eigenchat');
        index.deleteRowsWithoutThread(new Set(['kept.eigenchat']));
        expect(await index.list()).toHaveLength(1);
    });
});
