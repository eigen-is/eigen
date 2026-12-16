import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { InviteResult } from '@workspace/lib/types';
import { getHome } from '../../lib/home';
import * as mailer from '../../lib/mailer/mailer';
import { testRef } from '../reference-test-helpers';
import type { TestContext } from '../setup';
import {
    assertJson,
    authedRequest,
    createTestGuest,
    driveGet,
    driveGetList,
    drivePost,
    drivePut,
    findOrFail,
    firstMountId,
    getTestContext,
} from '../setup';

function invite(token: string, ownerId: string, mountId: string, chatId: string, member: string) {
    return authedRequest(token, `/chat/${ownerId}/${mountId}/${chatId}/invite`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ member }),
    });
}

describe('ACL Bubbling', () => {
    let ctx: TestContext;
    let aliceMountId: string;
    let aliceRootId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        aliceMountId = await firstMountId(ctx.alice.user.sessionToken, ctx.alice.user.id);
        const root = await driveGet(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, 'root');
        aliceRootId = root.id;
    });

    // Every test makes its own chat or document, so no test reads an ACL another one changed.
    function newChat(name: string): Promise<{ id: string }> {
        return drivePost(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            aliceMountId,
            `folder/${aliceRootId}/create/chat`,
            {
                fileName: `${name}-${crypto.randomUUID()}`,
            },
        );
    }

    function newDoc(name: string): Promise<{ id: string }> {
        return drivePost(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            aliceMountId,
            `folder/${aliceRootId}/create/doc`,
            {
                fileName: `${name}-${crypto.randomUUID()}`,
            },
        );
    }

    // A thread in the document's chat/ folder, the one place a person starts one inside a document.
    async function startThread(docId: string, fileName: string): Promise<{ id: string }> {
        const token = ctx.alice.user.sessionToken;
        const contents = await driveGetList(token, ctx.alice.user.id, aliceMountId, `folder/${docId}`);
        const chatFolder = findOrFail(contents, (p) => p.name === 'chat');
        return drivePost(token, ctx.alice.user.id, aliceMountId, `folder/${chatFolder.id}/create/chat`, { fileName });
    }

    async function docWithThread(name: string): Promise<{ docId: string; chatId: string }> {
        const doc = await newDoc(name);
        const chat = await startThread(doc.id, 'discussion');
        return { docId: doc.id, chatId: chat.id };
    }

    function setAcl(pathId: string, body: Record<string, unknown>): Promise<unknown> {
        return drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${pathId}/acl`, body);
    }

    async function aclOf(pathId: string): Promise<unknown[]> {
        const path = await driveGet(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `path/${pathId}`);
        return path.acl ?? [];
    }

    describe('standalone chat (not inside a container)', () => {
        test('owner invite sets ACL on the chat itself', async () => {
            const chat = await newChat('standalone-room');
            const res = await invite(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                chat.id,
                ctx.charlie.user.email,
            );
            const body = await assertJson<InviteResult>(res);
            expect(body.alreadyHasAccess).toBe(false);
            expect(body.targetPathId).toBe(chat.id);
            expect(await aclOf(chat.id)).toEqual([{ id: ctx.charlie.user.id, read: true, write: true }]);
        });

        test('duplicate invite returns alreadyHasAccess', async () => {
            const chat = await newChat('standalone-room');
            const send = () =>
                invite(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, chat.id, ctx.charlie.user.email);
            expect((await assertJson<InviteResult>(await send())).alreadyHasAccess).toBe(false);
            expect((await assertJson<InviteResult>(await send())).alreadyHasAccess).toBe(true);
            expect(await aclOf(chat.id)).toEqual([{ id: ctx.charlie.user.id, read: true, write: true }]);
        });

        test('editor can invite to standalone chat', async () => {
            const chat = await newChat('standalone-room');
            await setAcl(chat.id, { add: [{ id: ctx.bob.user.email, read: true, write: true }] });
            const res = await invite(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                chat.id,
                'newuser@other.example',
            );
            const body = await assertJson<InviteResult>(res);
            expect(body.alreadyHasAccess).toBe(false);
            expect(body.targetPathId).toBe(chat.id);
            expect(await aclOf(chat.id)).toContainEqual({ id: 'newuser@other.example', read: true, write: true });
        });

        test('an invite and a concurrent ACL change both land', async () => {
            const chat = await newChat('standalone-room');
            const { drive, user } = await getHome(ctx.alice.user.id);
            await Promise.all([
                drive.inviteToChat(aliceMountId, chat.id, 'racer-a@other.example', user),
                drive.updateACLDelta(aliceMountId, chat.id, {
                    add: [{ id: 'racer-b@other.example', read: true, write: false }],
                }),
            ]);
            const acl = await aclOf(chat.id);
            expect(acl).toContainEqual({ id: 'racer-a@other.example', read: true, write: true });
            expect(acl).toContainEqual({ id: 'racer-b@other.example', read: true, write: false });
        });
    });

    describe('embedded chat inside eigendoc', () => {
        test('invite via embedded chat sets ACL on the container doc', async () => {
            const { docId, chatId } = await docWithThread('acl-bubble-doc');
            const res = await invite(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                chatId,
                ctx.charlie.user.email,
            );
            const body = await assertJson<InviteResult>(res);
            expect(body.alreadyHasAccess).toBe(false);
            expect(body.targetPathId).toBe(docId);
            expect(await aclOf(docId)).toEqual([{ id: ctx.charlie.user.id, read: true, write: true }]);
            expect(await aclOf(chatId)).toEqual([]);
        });

        test('editor invite via embedded chat also sets ACL on container doc', async () => {
            const { docId, chatId } = await docWithThread('acl-bubble-doc');
            await setAcl(docId, { add: [{ id: ctx.bob.user.email, read: true, write: true }] });
            const res = await invite(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                chatId,
                'editor-invite@other.example',
            );
            const body = await assertJson<InviteResult>(res);
            expect(body.targetPathId).toBe(docId);
            expect(await aclOf(docId)).toContainEqual({ id: 'editor-invite@other.example', read: true, write: true });
        });

        test('already has access on container returns alreadyHasAccess', async () => {
            const { docId, chatId } = await docWithThread('acl-bubble-doc');
            await setAcl(docId, { add: [{ id: ctx.bob.user.email, read: true, write: true }] });
            const res = await invite(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                chatId,
                ctx.bob.user.email,
            );
            const body = await assertJson<InviteResult>(res);
            expect(body.alreadyHasAccess).toBe(true);
            expect(await aclOf(docId)).toEqual([{ id: ctx.bob.user.id, read: true, write: true }]);
        });

        // A move that lands between the check and the share must not make the invite share a document
        // nobody checked. The spy stands in for that move: every lookup after the first finds the other doc.
        test('an invite shares the container it checked, even if the chat moves meanwhile', async () => {
            const { docId, chatId } = await docWithThread('acl-bubble-doc');
            await setAcl(docId, { add: [{ id: ctx.bob.user.email, read: true, write: true }] });
            const { drive } = await getHome(ctx.alice.user.id);
            const other = await newDoc('acl-bubble-other');
            const findContainerPath = drive.findContainerPath.bind(drive);
            let lookups = 0;
            const spy = spyOn(drive, 'findContainerPath').mockImplementation(async (mountId, pathId) => {
                lookups++;
                return lookups === 1 ? findContainerPath(mountId, pathId) : drive.getPath(mountId, other.id);
            });
            const res = await invite(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                chatId,
                'moved-invite@other.example',
            );
            spy.mockRestore();

            expect((await assertJson<InviteResult>(res)).targetPathId).toBe(docId);
            expect(await aclOf(other.id)).toEqual([]);
            expect(await aclOf(docId)).toContainEqual({ id: 'moved-invite@other.example', read: true, write: true });
        });
    });

    describe('chat inside folder inside eigendoc (nested)', () => {
        test('invite resolves to outermost collab container (doc)', async () => {
            const { docId, chatId } = await docWithThread('nested-container-doc');
            const res = await invite(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                chatId,
                ctx.bob.user.email,
            );
            const body = await assertJson<InviteResult>(res);
            expect(body.targetPathId).toBe(docId);
            expect(await aclOf(docId)).toEqual([{ id: ctx.bob.user.id, read: true, write: true }]);
        });
    });

    describe('validation and permissions', () => {
        test('invalid email returns 400', async () => {
            const chat = await newChat('perm-test-room');
            const res = await invite(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                chat.id,
                'not-an-email',
            );
            expect(res.status).toBe(400);
            expect(await aclOf(chat.id)).toEqual([]);
        });

        test('user without write permission on chat gets 403', async () => {
            const chat = await newChat('perm-test-room');
            const res = await invite(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                chat.id,
                ctx.charlie.user.email,
            );
            expect(res.status).toBe(403);
            expect(await aclOf(chat.id)).toEqual([]);
        });

        test('viewer on chat gets 403', async () => {
            const chat = await newChat('perm-test-room');
            await setAcl(chat.id, { add: [{ id: ctx.bob.user.email, read: true, write: false }] });

            const res = await invite(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                chat.id,
                ctx.charlie.user.email,
            );
            expect(res.status).toBe(403);
            expect(await aclOf(chat.id)).toEqual([{ id: ctx.bob.user.id, read: true, write: false }]);
        });

        test('email is case-insensitive', async () => {
            const chat = await newChat('perm-test-room');
            const first = await invite(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                chat.id,
                'CaseTest@Example.COM',
            );
            expect((await assertJson<InviteResult>(first)).alreadyHasAccess).toBe(false);

            const again = await invite(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                chat.id,
                'casetest@example.com',
            );
            expect((await assertJson<InviteResult>(again)).alreadyHasAccess).toBe(true);
            expect(await aclOf(chat.id)).toHaveLength(1);
        });

        test('self-invite is allowed', async () => {
            const chat = await newChat('perm-test-room');
            const res = await invite(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                chat.id,
                ctx.alice.user.email,
            );
            expect(res.status).toBe(200);
        });
    });

    describe('chat write but no container write', () => {
        test('user with chat write but no container write gets 403', async () => {
            const { docId, chatId } = await docWithThread('no-doc-write-test');
            // The share route refuses a thread, so this is an entry stored before it did.
            const mount = findOrFail(
                (await getHome(ctx.alice.user.id)).drive.getMounts(),
                (candidate) => candidate.id === aliceMountId,
            );
            await mount.updatePath(chatId, { acl: [{ id: testRef(ctx.bob.user.id), read: true, write: true }] });

            const res = await invite(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                chatId,
                ctx.charlie.user.email,
            );
            expect(res.status).toBe(403);
            expect(await aclOf(docId)).toEqual([]);
        });
    });

    describe('sharingRestricted on container', () => {
        // A document shared with Bob as an editor, with sharing restricted to its owner.
        async function restrictedDoc(): Promise<{ docId: string; chatId: string }> {
            const thread = await docWithThread('restricted-container-doc');
            await setAcl(thread.docId, {
                add: [{ id: ctx.bob.user.email, read: true, write: true }],
                sharingRestricted: true,
            });
            return thread;
        }

        test('editor blocked from inviting when container is sharing-restricted', async () => {
            const { docId, chatId } = await restrictedDoc();
            const res = await invite(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                chatId,
                ctx.charlie.user.email,
            );
            expect(res.status).toBe(403);
            expect(await aclOf(docId)).toEqual([{ id: ctx.bob.user.id, read: true, write: true }]);
        });

        test('owner can still invite when container is sharing-restricted', async () => {
            const { docId, chatId } = await restrictedDoc();
            const res = await invite(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                chatId,
                ctx.charlie.user.email,
            );
            const body = await assertJson<InviteResult>(res);
            expect(body.targetPathId).toBe(docId);
            expect(await aclOf(docId)).toContainEqual({ id: ctx.charlie.user.id, read: true, write: true });
        });

        test('editor can invite after owner removes restriction', async () => {
            const { docId, chatId } = await restrictedDoc();
            await setAcl(docId, { sharingRestricted: false });

            const res = await invite(
                ctx.bob.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                chatId,
                'unrestricted-invite@other.example',
            );
            expect(res.status).toBe(200);
            expect(await aclOf(docId)).toContainEqual({
                id: 'unrestricted-invite@other.example',
                read: true,
                write: true,
            });
        });
    });

    describe('a guest', () => {
        test('with write on a chat is refused an invite, which adds no one and mails no one', async () => {
            const { email, sessionToken: guestToken } = await createTestGuest('Invite Guest');
            const chat = await newChat('guest-room');
            await setAcl(chat.id, { add: [{ id: email, read: true, write: true }] });

            const sent = spyOn(mailer, 'sendMail').mockResolvedValue(true);
            try {
                const res = await invite(guestToken, ctx.alice.user.id, aliceMountId, chat.id, 'outsider@external.com');
                expect(res.status).toBe(403);
                expect(sent).not.toHaveBeenCalled();
            } finally {
                sent.mockRestore();
            }
            expect(await aclOf(chat.id)).toHaveLength(1);
        });
    });

    describe('nonexistent chat', () => {
        test('invite to nonexistent chat returns 404', async () => {
            const res = await invite(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                aliceMountId,
                'nonexistent-id',
                ctx.bob.user.email,
            );
            expect(res.status).toBe(404);
        });
    });
});
