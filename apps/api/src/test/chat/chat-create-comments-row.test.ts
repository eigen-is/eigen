import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { testRef } from '@workspace/lib/test/reference';
import type { ChatMessage, CommentEntry } from '@workspace/lib/types/chat';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { FileEvent } from '@workspace/lib/types/file-history';
import { withCommentIndex } from '../../lib/chat';
import { callerOf } from '../../lib/drive/acl';
import { getHome } from '../../lib/home';
import { getMemberships } from '../../lib/user';
import type { TestContext } from '../setup';
import {
    assertJson,
    authedRequest,
    chatPost,
    driveGet,
    drivePost,
    drivePut,
    firstMountId,
    getTestContext,
} from '../setup';
import { findOrFail } from '../wait-test-helpers';

describe('Comment lifecycle via chat-create', () => {
    let ctx: TestContext;
    let mountId: string;
    let docId: string;
    let docChatFolderId: string;
    let mountRootId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        mountId = await firstMountId(ctx.alice.user.sessionToken, ctx.alice.user.id);

        const root = await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root');
        mountRootId = root.id;

        const doc = await drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${mountRootId}/create/doc`,
            { fileName: `chat-create-test-${crypto.randomUUID()}` },
        );
        docId = doc.id;

        const docChildren = await driveGet<DrivePath[]>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${docId}`,
        );
        docChatFolderId = findOrFail(docChildren, (c: DrivePath) => c.name === 'chat').id;
    });

    async function listComments(): Promise<CommentEntry[]> {
        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/collab/${ctx.alice.user.id}/${mountId}/${docId}/comments`,
        );
        return assertJson<CommentEntry[]>(res);
    }

    // A comment thread of its own in the doc, by its file name.
    async function newThread(): Promise<DrivePath> {
        return drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${docChatFolderId}/create/chat`,
            { fileName: `thread-${crypto.randomUUID()}` },
        );
    }

    test('chat created under container/chat/ → comments.db row', async () => {
        const thread = await newThread();

        const row = findOrFail(await listComments(), (r: CommentEntry) => r.chatName === thread.name);
        expect({ status: row.status, messageCount: row.messageCount }).toEqual({ status: 'open', messageCount: 0 });
    });

    test('chat created at mount root (no container) → no comments.db row created', async () => {
        const standalone = `standalone-${crypto.randomUUID()}`;
        await drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${mountRootId}/create/chat`,
            { fileName: standalone },
        );

        expect((await listComments()).map((r) => r.chatName)).not.toContain(`${standalone}.eigenchat`);
    });

    test('post message → row updates messageCount, lastAuthor, lastActivityAt', async () => {
        const chat = await newThread();

        await chatPost(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `${chat.id}/messages`, {
            content: `hello ${ctx.bob.user.email}`,
        });

        const row = findOrFail(await listComments(), (r: CommentEntry) => r.chatName === chat.name);
        expect(row.messageCount).toBe(1);
        expect(row.lastAuthor).toBe(testRef(ctx.alice.user.id));
        expect(row.lastActivityAt).toBeInstanceOf(Date);
    });

    test('resolve → status=resolved + resolvedBy set; re-open → status=open + resolvedBy null', async () => {
        const chatName = (await newThread()).name;
        const base = `/collab/${ctx.alice.user.id}/${mountId}/${docId}/comments/${chatName}`;

        await assertJson(
            await authedRequest(ctx.alice.user.sessionToken, `${base}/status`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ status: 'resolved' }),
            }),
        );

        let row = findOrFail(await listComments(), (r: CommentEntry) => r.chatName === chatName);
        expect(row.status).toBe('resolved');
        expect(row.resolvedBy).toBe(testRef(ctx.alice.user.id));
        expect(row.resolvedAt).toBeInstanceOf(Date);

        await assertJson(
            await authedRequest(ctx.alice.user.sessionToken, `${base}/status`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ status: 'open' }),
            }),
        );

        row = findOrFail(await listComments(), (r: CommentEntry) => r.chatName === chatName);
        expect(row.status).toBe('open');
        expect(row.resolvedBy).toBeNull();
        expect(row.resolvedAt).toBeNull();
    });

    test('bob creates a chat in alice-shared doc → it gets its row', async () => {
        const byBob = `by-bob-${crypto.randomUUID()}`;
        // Give bob write access to the doc container so he can create a chat inside it
        await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${docId}/acl`, {
            add: [{ id: ctx.bob.user.email, read: true, write: true }],
        });

        await drivePost<DrivePath>(
            ctx.bob.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${docChatFolderId}/create/chat`,
            { fileName: byBob },
        );

        expect((await listComments()).map((r) => r.chatName)).toContain(`${byBob}.eigenchat`);
    });

    test('status PATCH on a nonexistent chatName → 404, no history event', async () => {
        // No .eigenchat under this name → the status write must 404, not record a phantom
        // 'resolved'/'reopened' event against a name that identifies no thread.
        const ghostName = 'ghost-status.eigenchat';
        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/collab/${ctx.alice.user.id}/${mountId}/${docId}/comments/${ghostName}/status`,
            {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ status: 'resolved' }),
            },
        );
        expect(res.status).toBe(404);

        const events = await assertJson<FileEvent[]>(
            await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${mountId}/path/${docId}/history`,
            ),
        );
        const ghostEvent = events.some((e: FileEvent) => {
            const d = e.details;
            return (
                (e.eventType === 'resolved' || e.eventType === 'reopened') &&
                !!d &&
                'chatName' in d &&
                d.chatName === ghostName
            );
        });
        expect(ghostEvent).toBe(false);
    });

    test('of two deletes of one message at once one is refused, and the reply count drops once', async () => {
        const { sessionToken: token, id: ownerId } = ctx.alice.user;
        const chat = await drivePost<DrivePath>(token, ownerId, mountId, `folder/${docChatFolderId}/create/chat`, {
            fileName: `delete-twice-${crypto.randomUUID()}`,
        });
        await chatPost(token, ownerId, mountId, `${chat.id}/messages`, { content: 'stays' });
        await chatPost(token, ownerId, mountId, `${chat.id}/messages`, { content: 'stays too' });
        const gone = await chatPost<ChatMessage>(token, ownerId, mountId, `${chat.id}/messages`, { content: 'goes' });

        const { drive, user } = await getHome(ownerId);
        const room = await drive.getChat(mountId, chat.id);
        const caller = callerOf(user, await getMemberships(ownerId));
        const deletes = await Promise.allSettled([1, 2].map(() => room.deleteMessage(gone.id, caller)));
        expect(deletes.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);

        const row = findOrFail(await listComments(), (r: CommentEntry) => r.chatName === chat.name);
        expect(row.messageCount).toBe(2);
    });

    // The second post lands while the first waits for its members. The first then writes the
    // index last, and its text must still hold both messages.
    test('two posts at once leave both messages in the thread search text', async () => {
        const { sessionToken: token, id: ownerId } = ctx.alice.user;
        const chat = await drivePost<DrivePath>(token, ownerId, mountId, `folder/${docChatFolderId}/create/chat`, {
            fileName: `two-posts-${crypto.randomUUID()}`,
        });
        const home = await getHome(ownerId);
        const entered = Promise.withResolvers<void>();
        const gate = Promise.withResolvers<void>();
        const members = home.drive.getEffectiveMembers.bind(home.drive);
        const spy = spyOn(home.drive, 'getEffectiveMembers').mockImplementationOnce(async (...args) => {
            entered.resolve();
            await gate.promise;
            return members(...args);
        });
        try {
            const first = chatPost(token, ownerId, mountId, `${chat.id}/messages`, { content: 'first post' });
            await entered.promise;
            await chatPost(token, ownerId, mountId, `${chat.id}/messages`, { content: 'second post' });
            gate.resolve();
            await first;
        } finally {
            gate.resolve();
            spy.mockRestore();
        }

        const recentText = await withCommentIndex(
            home.drive,
            mountId,
            docId,
            async (index) => (await index.get(chat.name))?.recentText,
        );
        expect(recentText).toContain('first post');
        expect(recentText).toContain('second post');
    });
});
