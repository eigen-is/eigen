import { beforeAll, describe, expect, test } from 'bun:test';
import type { ChatMessage } from '@workspace/lib/types';
import type { CollabDocumentInfo } from '@workspace/lib/types/collab';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { TestContext } from '../setup';
import { assertJson, authedRequest, driveGet, drivePost, driveUpload, getTestContext } from '../setup';
import { present } from '../wait-test-helpers';

describe('Cross-Domain Integration', () => {
    let ctx: TestContext;
    let aliceRootId: string;
    let aliceMountId: string;

    beforeAll(async () => {
        ctx = await getTestContext();

        const { data: mounts } = await ctx.alice.api.drive({ ownerId: ctx.alice.user.id }).mounts.get();
        aliceMountId = present(mounts?.[0], "Alice's first mount").id;
        aliceRootId = (await driveGet(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, 'root')).id;
    });

    describe('Drive and Chat Integration', () => {
        let chatId: string;

        beforeAll(async () => {
            const chat = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}/create/chat`,
                { fileName: `Integration Chat ${crypto.randomUUID()}` },
            );
            chatId = chat.id;
        });

        test('chat file is accessible via drive API', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/file/${chatId}`,
            );

            const data = await assertJson<DrivePath>(res);
            expect(data.type).toBe('chat');
        });

        test('chat has internal structure via drive API', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/folder/${chatId}`,
            );

            const data = await assertJson<DrivePath[]>(res);
            expect(data.map((item) => item.name)).toEqual(expect.arrayContaining(['data.db', 'media']));
        });

        test('chat messages are accessible via chat API', async () => {
            const postRes = await authedRequest(
                ctx.alice.user.sessionToken,
                `/chat/${ctx.alice.user.id}/${aliceMountId}/${chatId}/messages`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ content: 'Integration test message' }),
                },
            );
            expect(postRes.status).toBe(200);

            const getRes = await authedRequest(
                ctx.alice.user.sessionToken,
                `/chat/${ctx.alice.user.id}/${aliceMountId}/${chatId}/messages`,
            );

            const messages = await assertJson<ChatMessage[]>(getRes);
            expect(messages.some((m) => m.content === 'Integration test message')).toBe(true);
        });

        test('chat and drive permissions are synchronized', async () => {
            const share = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${chatId}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        add: [{ id: ctx.bob.user.email, read: true, write: true }],
                    }),
                },
            );
            expect(share.status).toBe(200);

            const drivePermRes = await authedRequest(
                ctx.bob.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${chatId}/permissions`,
            );
            const drivePerm = await assertJson<{ canRead: boolean; canWrite: boolean }>(drivePermRes);
            expect(drivePerm.canRead).toBe(true);

            const chatPostRes = await authedRequest(
                ctx.bob.user.sessionToken,
                `/chat/${ctx.alice.user.id}/${aliceMountId}/${chatId}/messages`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ content: 'Bob can write' }),
                },
            );
            expect(chatPostRes.status).toBe(200);
        });
    });

    describe('Public API', () => {
        test('waitlist endpoint validates missing email', async () => {
            const res = await ctx.app.handle(
                new Request(`http://localhost/p/waitlist`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ notes: 'test' }),
                }),
            );
            expect(res.status).toBe(422); // Elysia validation error
        });

        test('a body that is not valid JSON is a 400, not a server error', async () => {
            const res = await ctx.app.handle(
                new Request(`http://localhost/p/waitlist`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: '{"email": [',
                }),
            );
            expect(res.status).toBe(400);
        });
    });

    describe('Home and Drive Integration', () => {
        test('home size increases after drive upload', async () => {
            const { data: sizeBefore } = await ctx.alice.api.home({ ownerId: ctx.alice.user.id }).size.get();
            const driveSizeBefore = present(sizeBefore, 'the size before').drive.default.used;

            const file = new File(['test content for size'], 'size-test.txt', { type: 'text/plain' });
            await driveUpload(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, aliceRootId, file);

            const { data: sizeAfter } = await ctx.alice.api.home({ ownerId: ctx.alice.user.id }).size.get();
            expect(present(sizeAfter, 'the size after').drive.default.used).toBeGreaterThan(driveSizeBefore);
        });
    });

    describe('Collaboration Integration', () => {
        let docId: string;

        beforeAll(async () => {
            const doc = await drivePost(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                `folder/${aliceRootId}/create/doc`,
                { fileName: `Collaboration Test ${crypto.randomUUID()}` },
            );
            docId = doc.id;
        });

        test('document is accessible via collab API after drive creation', async () => {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/collab/${ctx.alice.user.id}/${aliceMountId}/${docId}/info`,
            );

            const data = await assertJson<CollabDocumentInfo>(res);
            expect(data.path?.id).toBe(docId);
        });

        test('collab permissions match drive permissions', async () => {
            const share = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/path/${docId}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        add: [{ id: ctx.bob.user.email, read: true, write: false }],
                    }),
                },
            );
            expect(share.status).toBe(200);

            const collabRes = await authedRequest(
                ctx.bob.user.sessionToken,
                `/collab/${ctx.alice.user.id}/${aliceMountId}/${docId}/info`,
            );
            const collabData = await assertJson<CollabDocumentInfo>(collabRes);

            expect(collabData.canRead).toBe(true);
            expect(collabData.canWrite).toBe(false);
        });
    });
});
