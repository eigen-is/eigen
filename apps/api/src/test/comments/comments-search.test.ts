import { beforeAll, describe, expect, test } from 'bun:test';
import type { ChatMessage, DrivePath } from '@workspace/lib/types';
import type { DocCommentMatch } from '@workspace/lib/types/doc-search';
import { testRef } from '../reference-test-helpers';
import type { TestContext } from '../setup';
import {
    assertJson,
    authedRequest,
    chatPost,
    createTestGuest,
    createTestUser,
    driveGet,
    drivePost,
    drivePut,
    findOrFail,
    firstMountId,
    getTestContext,
} from '../setup';

const CHARLIE_EMAIL = 'charlie@test.eigen.is';

function commentSearch(token: string, ownerId: string, mountId: string, pathId: string, q: string) {
    return authedRequest(token, `/collab/${ownerId}/${mountId}/${pathId}/comments/search?q=${encodeURIComponent(q)}`);
}

async function createThread(ctx: TestContext, mountId: string, chatFolderId: string, name: string) {
    return drivePost<DrivePath>(
        ctx.alice.user.sessionToken,
        ctx.alice.user.id,
        mountId,
        `folder/${chatFolderId}/create/chat`,
        { fileName: name },
    );
}

async function postComment(ctx: TestContext, mountId: string, chatId: string, content: string) {
    return chatPost<ChatMessage>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `${chatId}/messages`, {
        content,
    });
}

describe('Comment search', () => {
    let ctx: TestContext;
    let mountId: string;
    let docId: string;
    let chatFolderId: string;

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
        const doc = await drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${root.id}/create/doc`,
            { fileName: 'search-comments-doc' },
        );
        docId = doc.id;
        const contents = await driveGet<DrivePath[]>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${docId}`,
        );
        chatFolderId = findOrFail(contents, (p: DrivePath) => p.name === 'chat').id;

        const t1 = await createThread(ctx, mountId, chatFolderId, 'thread-pineapple');
        await postComment(ctx, mountId, t1.id, 'we should discuss the pineapple roadmap');

        // Charlie is a member, so a whisper or an emote may name him.
        await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${docId}/acl`, {
            add: [{ id: CHARLIE_EMAIL, read: true, write: true }],
        });
    });

    test('finds a thread by a word in its body', async () => {
        const res = await commentSearch(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, docId, 'pineapple');
        const matches = await assertJson<DocCommentMatch[]>(res);
        expect(matches.map((m) => m.id)).toEqual(['thread-pineapple.eigenchat']);
        const hit = findOrFail(matches, (m: DocCommentMatch) => m.id === 'thread-pineapple.eigenchat');
        expect(hit.label.toLowerCase()).toContain('pineapple');
        // Who spoke last, by reference.
        expect(hit.context).toBe(testRef(ctx.alice.user.id));
    });

    test('returns empty for a term in no thread', async () => {
        const res = await commentSearch(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            docId,
            'zzznotpresent',
        );
        expect(await assertJson<DocCommentMatch[]>(res)).toEqual([]);
    });

    test('garbage / operator-only query is safe and returns empty', async () => {
        const res = await commentSearch(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, docId, '*(){}:^-');
        expect(res.status).toBe(200);
        expect(await assertJson<DocCommentMatch[]>(res)).toEqual([]);
    });

    test('only the newest 8192 characters are searchable', async () => {
        const t2 = await createThread(ctx, mountId, chatFolderId, 'thread-cap');
        await postComment(ctx, mountId, t2.id, 'earlybirdterm at the very start');
        // A newer, larger message pushes the early term past the 8192-character cap.
        await postComment(ctx, mountId, t2.id, `freshmarkerterm ${'x'.repeat(9000)}`);

        const fresh = await assertJson<DocCommentMatch[]>(
            await commentSearch(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, docId, 'freshmarkerterm'),
        );
        expect(fresh.some((m) => m.id === 'thread-cap.eigenchat')).toBe(true);

        const early = await assertJson<DocCommentMatch[]>(
            await commentSearch(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, docId, 'earlybirdterm'),
        );
        expect(early.some((m) => m.id === 'thread-cap.eigenchat')).toBe(false);
    });

    test('deleted message text stops matching (recompute, not append)', async () => {
        const t3 = await createThread(ctx, mountId, chatFolderId, 'thread-delete');
        const msg = await postComment(ctx, mountId, t3.id, 'ephemeralterm should vanish on delete');
        await postComment(ctx, mountId, t3.id, 'a second message keeps the thread indexed');

        let res = await assertJson<DocCommentMatch[]>(
            await commentSearch(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, docId, 'ephemeralterm'),
        );
        expect(res.some((m) => m.id === 'thread-delete.eigenchat')).toBe(true);

        await authedRequest(
            ctx.alice.user.sessionToken,
            `/chat/${ctx.alice.user.id}/${mountId}/${t3.id}/messages/${msg.id}`,
            { method: 'DELETE' },
        );

        res = await assertJson<DocCommentMatch[]>(
            await commentSearch(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, docId, 'ephemeralterm'),
        );
        expect(res.some((m) => m.id === 'thread-delete.eigenchat')).toBe(false);
    });

    test('whisper text is excluded from the index', async () => {
        const t4 = await createThread(ctx, mountId, chatFolderId, 'thread-whisper');
        // Whisper FIRST: a whisper never triggers a recompute itself, so the filter is only
        // exercised when a later normal message rebuilds recentText over the whole thread.
        await chatPost<ChatMessage>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `${t4.id}/messages`, {
            content: 'secretwhisperterm for your eyes only',
            type: 'whisper',
            whisperTo: ctx.charlie.user.id,
        });
        await postComment(ctx, mountId, t4.id, 'a normal keepthethread message');

        const res = await assertJson<DocCommentMatch[]>(
            await commentSearch(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, docId, 'secretwhisperterm'),
        );
        expect(res.some((m) => m.id === 'thread-whisper.eigenchat')).toBe(false);
    });

    test('a built-in emote is indexed as the sentence a bystander reads, not its stored key', async () => {
        const t5 = await createThread(ctx, mountId, chatFolderId, 'thread-emote');
        await chatPost<ChatMessage>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `${t5.id}/messages`, {
            content: `$mindblown:${ctx.charlie.user.id}`,
            type: 'emote',
        });

        const sentence = await assertJson<DocCommentMatch[]>(
            await commentSearch(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, docId, 'temples'),
        );
        const hit = findOrFail(sentence, (m: DocCommentMatch) => m.id === 'thread-emote.eigenchat');
        expect(hit.label).toContain('touches their temples');

        const key = await assertJson<DocCommentMatch[]>(
            await commentSearch(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, docId, 'mindblown'),
        );
        expect(key.some((m) => m.id === 'thread-emote.eigenchat')).toBe(false);
    });

    test('an emote names its sender and target by name, and never by a member’s address', async () => {
        const dana = await createTestUser(
            `dana-${crypto.randomUUID()}@test.eigen.is`,
            'testpassword123',
            'Dana Quillfeather',
        );
        await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${docId}/acl`, {
            add: [{ id: dana.email, read: true, write: true }],
        });
        const t6 = await createThread(ctx, mountId, chatFolderId, 'thread-emote-name');
        await chatPost<ChatMessage>(dana.sessionToken, ctx.alice.user.id, mountId, `${t6.id}/messages`, {
            content: `$wave:${ctx.charlie.user.id}`,
            type: 'emote',
        });

        const byName = await assertJson<DocCommentMatch[]>(
            await commentSearch(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, docId, 'quillfeather'),
        );
        const hit = findOrFail(byName, (m: DocCommentMatch) => m.id === 'thread-emote-name.eigenchat');
        expect(hit.label).toStartWith('@Dana Quillfeather waves at @Charlie Test');

        const byEmail = await assertJson<DocCommentMatch[]>(
            await commentSearch(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, docId, dana.email),
        );
        expect(byEmail.some((m) => m.id === 'thread-emote-name.eigenchat')).toBe(false);
    });

    test('an email typed in a /me text stays searchable as typed', async () => {
        const t7 = await createThread(ctx, mountId, chatFolderId, 'thread-me-email');
        await postComment(ctx, mountId, t7.id, `/me hands the minutes to ${CHARLIE_EMAIL}`);

        const res = await assertJson<DocCommentMatch[]>(
            await commentSearch(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, docId, CHARLIE_EMAIL),
        );
        // The snippet is ten words long, so it cuts the email short: the hit itself is the proof.
        expect(res.some((m) => m.id === 'thread-me-email.eigenchat')).toBe(true);
    });

    test("an emote at a guest is indexed by the guest's address, which needs no lookup", async () => {
        const guest = await createTestGuest('Emote Guest');
        await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${docId}/acl`, {
            add: [{ id: guest.email, read: true, write: true }],
        });
        const t8 = await createThread(ctx, mountId, chatFolderId, 'thread-guest-target');
        await postComment(ctx, mountId, t8.id, `/wave <@${guest.email}>`);

        const res = await assertJson<DocCommentMatch[]>(
            await commentSearch(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, docId, guest.email),
        );
        const hit = findOrFail(res, (m: DocCommentMatch) => m.id === 'thread-guest-target.eigenchat');
        expect(hit.label).toContain(`@${guest.email}.`);
    });

    // The 403 comes from withCommentIndex → SharedDrive.getPath → requireRead,
    // not from the route handler — the sibling-route ACL pattern.
    describe('permissions (SharedDrive read ACL)', () => {
        test('non-member gets 403', async () => {
            const stranger = await createTestUser(
                `stranger-${crypto.randomUUID()}@test.eigen.is`,
                'testpassword123',
                'Stranger',
            );
            const res = await commentSearch(stranger.sessionToken, ctx.alice.user.id, mountId, docId, 'pineapple');
            expect(res.status).toBe(403);
        });

        test('reader can search after being granted access', async () => {
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${docId}/acl`, {
                add: [{ id: ctx.bob.user.email, read: true, write: false }],
            });
            const res = await commentSearch(ctx.bob.user.sessionToken, ctx.alice.user.id, mountId, docId, 'pineapple');
            expect(res.status).toBe(200);
            const matches = await assertJson<DocCommentMatch[]>(res);
            expect(matches.some((m) => m.id === 'thread-pineapple.eigenchat')).toBe(true);
        });
    });
});
