import { beforeAll, describe, expect, test } from 'bun:test';
import type { ChatMessage, DrivePath } from '@workspace/lib/types';
import type { TestContext } from '../setup';
import {
    assertJson,
    authedRequest,
    bulkFailures,
    chatPost,
    driveGet,
    drivePost,
    drivePut,
    driveRestore,
    driveTrash,
    getTestContext,
} from '../setup';

const MOUNT = 'default';

// A trashed chat refuses reads, and its restore brings its history back.
describe('A trashed chat', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    function getMessages(token: string, chat: DrivePath): Promise<Response> {
        return authedRequest(token, `/chat/${ctx.alice.user.id}/${MOUNT}/${chat.id}/messages`);
    }

    // A chat of Alice's, shared with Bob, holding one message, in the trash.
    async function trashedChat(): Promise<DrivePath> {
        const token = ctx.alice.user.sessionToken;
        const aliceId = ctx.alice.user.id;
        const rootId = (await driveGet<DrivePath>(token, aliceId, MOUNT, 'root')).id;
        const chat = await drivePost<DrivePath>(token, aliceId, MOUNT, `folder/${rootId}/create/chat`, {
            fileName: `trashed-chat-${crypto.randomUUID()}`,
        });
        await drivePut(token, aliceId, MOUNT, `path/${chat.id}/acl`, {
            add: [{ id: ctx.bob.user.email, read: true, write: true }],
        });
        await chatPost(token, aliceId, MOUNT, `${chat.id}/messages`, { content: 'keep me' });
        expect(await bulkFailures(await driveTrash(token, aliceId, MOUNT, [chat.id]))).toEqual([]);
        return chat;
    }

    test('refuses the owner', async () => {
        const chat = await trashedChat();
        expect((await getMessages(ctx.alice.user.sessionToken, chat)).status).toBe(404);
    });

    test('refuses a sharee', async () => {
        const chat = await trashedChat();
        expect((await getMessages(ctx.bob.user.sessionToken, chat)).status).toBe(403);
    });

    test('restores with its history', async () => {
        const chat = await trashedChat();
        const token = ctx.alice.user.sessionToken;
        expect(await bulkFailures(await driveRestore(token, ctx.alice.user.id, MOUNT, [chat.id]))).toEqual([]);
        const messages = await assertJson<ChatMessage[]>(await getMessages(token, chat));
        expect(messages.map((m) => m.content)).toEqual(['keep me']);
    });
});
