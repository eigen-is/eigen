import { beforeAll, describe, expect, test } from 'bun:test';
import type { ChatMessage, DrivePath } from '@workspace/lib/types';
import type { TestContext } from '../setup';
import {
    assertJson,
    authedRequest,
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
    let chat: DrivePath;

    function getMessages(token: string): Promise<Response> {
        return authedRequest(token, `/chat/${ctx.alice.user.id}/${MOUNT}/${chat.id}/messages`);
    }

    beforeAll(async () => {
        ctx = await getTestContext();
        const token = ctx.alice.user.sessionToken;
        const aliceId = ctx.alice.user.id;
        const rootId = (await driveGet<DrivePath>(token, aliceId, MOUNT, 'root')).id;
        chat = await drivePost<DrivePath>(token, aliceId, MOUNT, `folder/${rootId}/create/chat`, {
            fileName: `trashed-chat-${crypto.randomUUID()}`,
        });
        await drivePut(token, aliceId, MOUNT, `path/${chat.id}/acl`, {
            add: [{ id: ctx.bob.user.email, read: true, write: true }],
        });
        await chatPost(token, aliceId, MOUNT, `${chat.id}/messages`, { content: 'keep me' });
        await driveTrash(token, aliceId, MOUNT, [chat.id]);
    });

    test('refuses the owner', async () => {
        expect((await getMessages(ctx.alice.user.sessionToken)).status).toBe(404);
    });

    test('refuses a sharee', async () => {
        expect((await getMessages(ctx.bob.user.sessionToken)).status).toBe(403);
    });

    test('restores with its history', async () => {
        const token = ctx.alice.user.sessionToken;
        await driveRestore(token, ctx.alice.user.id, MOUNT, [chat.id]);
        const messages = await assertJson<ChatMessage[]>(await getMessages(token));
        expect(messages.map((m) => m.content)).toContain('keep me');
    });
});
