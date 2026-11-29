import { beforeAll, describe, expect, test } from 'bun:test';
import { chatMentionTag } from '@workspace/lib/notification/tags';
import type { ChatMessage } from '@workspace/lib/types/chat';
import type { DocCommentMatch } from '@workspace/lib/types/doc-search';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { FileEvent } from '@workspace/lib/types/file-history';
import type { Notification } from '@workspace/lib/types/notification';
import { formatMention } from '@workspace/lib/validation';
import { CHAT_ROOM_DB_CONFIG } from '../../lib/chat/db-config';
import { messages } from '../../lib/chat/schema';
import { readChatContent } from '../../lib/document/chat';
import { getHome } from '../../lib/home';
import { CONTAINER_DATA_DB } from '../../lib/mount/container-dbs';
import { deleteUserCompletely } from '../../lib/user/delete-user';
import { lyingReferences } from '../lying-references';
import { testRef } from '../reference-test-helpers';
import type { TestUser } from '../setup';
import {
    assertJson,
    authedRequest,
    createTestGuest,
    createTestUser,
    driveGet,
    drivePost,
    eventually,
    findOrFail,
    firstMountId,
    getTestContext,
} from '../setup';

type TestCtx = Awaited<ReturnType<typeof getTestContext>>;
let ctx: TestCtx;
let mountId: string;
let rootId: string;

beforeAll(async () => {
    ctx = await getTestContext();
    mountId = await firstMountId(ctx.alice.user.sessionToken, ctx.alice.user.id);
    rootId = (await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root')).id;
});

const alice = () => ctx.alice.user;
const mention = (value: string) => formatMention(testRef(value));

function call(user: TestUser, method: string, path: string, body?: object): Promise<Response> {
    return authedRequest(user.sessionToken, path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
    });
}

async function share(pathId: string, people: readonly string[]): Promise<void> {
    const add = people.map((id) => ({ id, read: true, write: true }));
    await assertJson(await call(alice(), 'PUT', `/drive/${alice().id}/${mountId}/path/${pathId}/acl`, { add }));
}

// A chat of Alice's, shared for writing with each person named.
async function chatWith(...people: string[]): Promise<DrivePath> {
    const chat = await drivePost<DrivePath>(alice().sessionToken, alice().id, mountId, `folder/${rootId}/create/chat`, {
        fileName: `tokens-${crypto.randomUUID()}`,
    });
    if (people.length > 0) await share(chat.id, people);
    return chat;
}

// A comment thread on a document of Alice's, which keeps a comment index and a history.
async function threadWith(...people: string[]): Promise<{ doc: DrivePath; thread: DrivePath }> {
    const doc = await drivePost<DrivePath>(alice().sessionToken, alice().id, mountId, `folder/${rootId}/create/doc`, {
        fileName: `tokens-doc-${crypto.randomUUID()}`,
    });
    if (people.length > 0) await share(doc.id, people);
    const contents = await driveGet<DrivePath[]>(alice().sessionToken, alice().id, mountId, `folder/${doc.id}`);
    const chatFolder = findOrFail(contents, (item) => item.name === 'chat');
    const thread = await drivePost<DrivePath>(
        alice().sessionToken,
        alice().id,
        mountId,
        `folder/${chatFolder.id}/create/chat`,
        { fileName: `thread-${crypto.randomUUID()}` },
    );
    return { doc, thread };
}

function post(user: TestUser, chatId: string, body: object): Promise<Response> {
    return call(user, 'POST', `/chat/${alice().id}/${mountId}/${chatId}/messages`, body);
}

function edit(user: TestUser, chatId: string, messageId: string, content: string): Promise<Response> {
    return call(user, 'PATCH', `/chat/${alice().id}/${mountId}/${chatId}/messages/${messageId}`, { content });
}

async function messagesFor(user: TestUser, chatId: string): Promise<ChatMessage[]> {
    return assertJson<ChatMessage[]>(await call(user, 'GET', `/chat/${alice().id}/${mountId}/${chatId}/messages`));
}

async function noticesOf(user: TestUser): Promise<Notification[]> {
    return assertJson<Notification[]>(await call(user, 'GET', `/notifications/${user.id}`));
}

async function mentionOf(user: TestUser, chatId: string): Promise<Notification> {
    const tag = chatMentionTag({ ownerId: alice().id, mountId, pathId: chatId }, testRef(user.id));
    return eventually(async () => (await noticesOf(user)).find((n) => n.tag === tag), `the mention of ${user.name}`);
}

// A notification is delivered after the post answers, so a later post's notification proves the earlier one's
// would have landed by now.
async function settled(user: TestUser, chatId: string): Promise<Notification[]> {
    await assertJson(await post(alice(), chatId, { content: `${mention(user.id)} settle` }));
    await mentionOf(user, chatId);
    return noticesOf(user);
}

describe('A mention is a token', () => {
    test('a token notifies the member it names, by their reference, and the message keeps the token', async () => {
        const bob = ctx.bob.user;
        const chat = await chatWith(bob.email);
        const message = await assertJson<ChatMessage>(
            await post(alice(), chat.id, { content: `hi ${mention(bob.id)}` }),
        );
        expect(message.content).toBe(`hi ${mention(bob.id)}`);
        const notice = await mentionOf(bob, chat.id);
        expect(notice.tag).toBe(chatMentionTag({ ownerId: alice().id, mountId, pathId: chat.id }, testRef(bob.id)));
        expect(notice.body).toBe(`hi ${mention(bob.id)}`);
    });

    test('a guest on the chat is mentioned by the token of their address', async () => {
        const guest = await createTestGuest('Token Guest');
        const chat = await chatWith(guest.email);
        await assertJson(await post(alice(), chat.id, { content: `hi ${mention(guest.email)}` }));
        const tag = chatMentionTag({ ownerId: alice().id, mountId, pathId: chat.id }, testRef(guest.email));
        await eventually(async () => (await noticesOf(guest)).find((n) => n.tag === tag), 'the guest mention');
    });

    test('a message with only a typed address notifies nobody, and keeps the address as text', async () => {
        const charlie = ctx.charlie.user;
        const chat = await chatWith(charlie.email);
        const typed = await assertJson<ChatMessage>(
            await post(alice(), chat.id, { content: `ask ${charlie.email} or @${charlie.email}` }),
        );
        expect(typed.content).toBe(`ask ${charlie.email} or @${charlie.email}`);
        const all = await settled(charlie, chat.id);
        expect(all.filter((n) => n.type === 'mention-chat' && n.body?.startsWith('ask'))).toEqual([]);
    });

    test('a token in a whisper’s text notifies nobody', async () => {
        const { bob, charlie } = { bob: ctx.bob.user, charlie: ctx.charlie.user };
        const chat = await chatWith(bob.email, charlie.email);
        await assertJson(
            await post(alice(), chat.id, { content: `/whisper ${mention(bob.id)} ask ${mention(charlie.id)}` }),
        );
        // Settled in a chat of its own, because a mention in this chat would take the same tag.
        const all = await settled(charlie, (await chatWith(charlie.email)).id);
        expect(all.filter((n) => n.type !== 'share' && n.tag?.includes(chat.id))).toEqual([]);
    });

    test('new Anna: an old mention of old Anna’s address notifies nobody', async () => {
        const email = `anna-${crypto.randomUUID()}@test.eigen.is`;
        const oldAnna = await createTestUser(email, 'testpassword123', 'Anna Jansen');
        await deleteUserCompletely(oldAnna.id, null);
        const newAnna = await createTestUser(email, 'testpassword123', 'Anna Bakker');
        const chat = await chatWith(newAnna.email);
        await assertJson(await post(alice(), chat.id, { content: `for ${email}` }));
        const refused = await post(alice(), chat.id, { content: `for ${mention(oldAnna.id)}` });
        expect(refused.status).toBe(400);
        const all = await settled(newAnna, chat.id);
        expect(all.filter((n) => n.body?.startsWith('for'))).toEqual([]);
    });
});

describe('The server checks every token', () => {
    test('a token naming a lie or a person outside the chat is refused at save, in an emote and in a whisper', async () => {
        const bob = ctx.bob.user;
        const outsider = await createTestGuest('Token Outsider');
        const lying = await lyingReferences();
        const lies = [
            ...lying,
            { what: 'a member outside the chat', value: ctx.charlie.user.id },
            { what: 'a guest outside the chat', value: outsider.email },
        ];
        // The member whose address lies is in the chat, so only the address in the token is refused.
        const chat = await chatWith(bob.email, ...lying.filter((lie) => lie.memberAddress).map((lie) => lie.value));
        for (const lie of lies) {
            const token = `<@${lie.value}>`;
            const attempts = {
                message: await post(alice(), chat.id, { content: `hi ${token}` }),
                me: await post(alice(), chat.id, { content: `/me waves at ${token}` }),
                emoteBody: await post(alice(), chat.id, { content: `waves at ${token}`, type: 'emote' }),
                typedWhisper: await post(alice(), chat.id, { content: `/whisper ${mention(bob.id)} see ${token}` }),
                whisperBody: await post(alice(), chat.id, {
                    content: `see ${token}`,
                    type: 'whisper',
                    whisperTo: bob.id,
                }),
                typedEmote: await post(alice(), chat.id, { content: `/wave ${token}` }),
            };
            const statuses = Object.fromEntries(Object.entries(attempts).map(([key, res]) => [key, res.status]));
            expect({ lie: lie.what, statuses }).toEqual({
                lie: lie.what,
                statuses: {
                    message: 400,
                    me: 400,
                    emoteBody: 400,
                    typedWhisper: 400,
                    whisperBody: 400,
                    typedEmote: 400,
                },
            });
        }
        expect(await messagesFor(alice(), chat.id)).toEqual([]);
    });

    test('a plain message that reads as a built-in emote names only someone in the chat', async () => {
        const guest = await createTestGuest('Emote Text Guest');
        const chat = await chatWith(ctx.bob.user.email, guest.email);
        for (const content of [`$wave:${ctx.charlie.user.id}`, `$poke:${guest.id}`]) {
            const res = await post(alice(), chat.id, { content });
            expect({ content, status: res.status }).toEqual({ content, status: 400 });
        }
        expect(await messagesFor(alice(), chat.id)).toEqual([]);
    });

    test('a person a share lets write but not read is not in the chat: no token names them, and nothing reaches them', async () => {
        const writer = await createTestUser(
            `writer-${crypto.randomUUID()}@test.eigen.is`,
            'testpassword123',
            'Wri Ter',
        );
        const chat = await chatWith(ctx.bob.user.email);
        const add = [{ id: writer.email, read: false, write: true }];
        await assertJson(await call(alice(), 'PUT', `/drive/${alice().id}/${mountId}/path/${chat.id}/acl`, { add }));
        // They wrote here once, so a message would tell them as a participant.
        const { drive } = await getHome(alice().id);
        const dataDb = await drive.getChildByName(mountId, chat.id, CONTAINER_DATA_DB);
        if (!dataDb) throw new Error('the chat has no data.db');
        await drive.withDatabase(mountId, CHAT_ROOM_DB_CONFIG, dataDb.id, async ({ db }) => {
            await db.insert(messages).values({
                id: 'writer-wrote',
                author: testRef(writer.id),
                type: 'message',
                content: 'earlier',
                createdAt: new Date(),
            });
        });

        expect((await post(alice(), chat.id, { content: `hi ${mention(writer.id)}` })).status).toBe(400);
        await assertJson(await post(alice(), chat.id, { content: 'news for the readers' }));
        const all = await settled(writer, (await chatWith(writer.email)).id);
        expect(all.filter((n) => n.type !== 'share' && n.tag?.includes(chat.id))).toEqual([]);
    });

    test('an edit refuses a new token that lies, and keeps the message as it was', async () => {
        const bob = ctx.bob.user;
        const lies = await lyingReferences();
        const chat = await chatWith(bob.email, ...lies.filter((lie) => lie.memberAddress).map((lie) => lie.value));
        const message = await assertJson<ChatMessage>(await post(alice(), chat.id, { content: 'plain' }));
        for (const lie of lies) {
            const res = await edit(alice(), chat.id, message.id, `plain <@${lie.value}>`);
            expect({ lie: lie.what, status: res.status }).toEqual({ lie: lie.what, status: 400 });
        }
        expect((await edit(alice(), chat.id, message.id, `plain ${mention(bob.id)}`)).status).toBe(200);
        const [stored] = await messagesFor(alice(), chat.id);
        expect(stored.content).toBe(`plain ${mention(bob.id)}`);
    });

    test('an edit of a message that mentions a former member keeps that token and saves', async () => {
        const former = await createTestUser(`former-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123', 'Gone');
        const chat = await chatWith(former.email);
        const message = await assertJson<ChatMessage>(
            await post(alice(), chat.id, { content: `thanks ${mention(former.id)}` }),
        );
        await deleteUserCompletely(former.id, null);
        const res = await edit(alice(), chat.id, message.id, `thanks again ${mention(former.id)}`);
        expect(res.status).toBe(200);
        const [stored] = await messagesFor(alice(), chat.id);
        expect(stored.content).toBe(`thanks again ${mention(former.id)}`);
    });
});

describe('The sentences the server writes', () => {
    test('a whisper and an emote name their people by token, and the browser names the tokens', async () => {
        const { bob, charlie } = { bob: ctx.bob.user, charlie: ctx.charlie.user };
        const chat = await chatWith(bob.email, charlie.email);
        await assertJson(await post(alice(), chat.id, { content: `/whisper ${mention(bob.id)} for you` }));
        await assertJson(await post(alice(), chat.id, { content: `/greet ${mention(bob.id)}` }));
        const seenBy = async (user: TestUser) => (await messagesFor(user, chat.id)).map((m) => m.content);
        expect(await seenBy(charlie)).toEqual([
            `whispers to ${mention(bob.id)}: [a few hushed words]`,
            `${mention(alice().id)} greets ${mention(bob.id)} warmly.`,
        ]);
        expect(await seenBy(bob)).toEqual(['whispers to you: for you', `${mention(alice().id)} greets you warmly.`]);
    });

    test('an old emote at old Anna’s address reads you to nobody but a guest with it', async () => {
        const email = `anna-${crypto.randomUUID()}@test.eigen.is`;
        const anna = await createTestUser(email, 'testpassword123', 'Anna Bakker');
        const chat = await chatWith(anna.email);
        const { drive } = await getHome(alice().id);
        const dataDb = await drive.getChildByName(mountId, chat.id, CONTAINER_DATA_DB);
        if (!dataDb) throw new Error('the chat has no data.db');
        await drive.withDatabase(mountId, CHAT_ROOM_DB_CONFIG, dataDb.id, async ({ db }) => {
            await db.insert(messages).values({
                id: 'old-emote',
                author: testRef(alice().id),
                type: 'emote',
                content: `$wave:${email}`,
                createdAt: new Date(),
            });
        });
        const [old] = await messagesFor(anna, chat.id);
        expect(old.content).toBe(`${mention(alice().id)} waves at <@${email}>.`);
    });
});

describe('Text cut from a message', () => {
    test('the notification body and the history preview never cut through a token', async () => {
        const bob = ctx.bob.user;
        const { doc, thread } = await threadWith(bob.email);
        const content = `${'x'.repeat(78)}${mention(bob.id)} and more text after it`;
        await assertJson(await post(alice(), thread.id, { content }));

        const notice = await eventually(
            async () => (await noticesOf(bob)).find((n) => n.type === 'mention-comment' && n.body?.startsWith('xxx')),
            'the comment mention',
        );
        expect(notice.body).toBe(`${'x'.repeat(78)}${mention(bob.id)} and more te...`);

        const history = await assertJson<FileEvent[]>(
            await call(alice(), 'GET', `/drive/${alice().id}/${mountId}/path/${doc.id}/history`),
        );
        const commented = findOrFail(history, (e) => e.eventType === 'commented');
        expect(commented.details).toMatchObject({ preview: 'x'.repeat(78) });
    });
});

describe('The search text names each token', () => {
    test('a search for Anna finds a comment that mentions her, and a member’s address is not in the text', async () => {
        const anna = await createTestUser(`anna-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123', 'Anna Quist');
        const { doc, thread } = await threadWith(anna.email);
        await assertJson(await post(alice(), thread.id, { content: `ask ${mention(anna.id)} about it` }));

        const hits = await assertJson<DocCommentMatch[]>(
            await call(alice(), 'GET', `/collab/${alice().id}/${mountId}/${doc.id}/comments/search?q=quist`),
        );
        const hit = findOrFail(hits, (m) => m.id === thread.name);
        expect(hit.label).toContain('ask @Anna Quist about it');

        const { drive } = await getHome(alice().id);
        const mount = findOrFail(drive.getMounts(), (m) => m.id === mountId);
        const text = await readChatContent(mount, thread, 10_000);
        expect(text).toContain(`${alice().name}: ask @Anna Quist about it`);
        expect(text).not.toContain(anna.email);
    });

    test('a deleted member is named "(deleted)", and their last address never enters the search text', async () => {
        const leaver = await createTestUser(
            `leaver-${crypto.randomUUID()}@test.eigen.is`,
            'testpassword123',
            'Lea Ver',
        );
        const chat = await chatWith(leaver.email);
        await assertJson(await post(leaver, chat.id, { content: `/wave ${mention(alice().id)}` }));
        await assertJson(await post(alice(), chat.id, { content: `bye ${mention(leaver.id)}` }));
        await deleteUserCompletely(leaver.id, null);

        const { drive } = await getHome(alice().id);
        const mount = findOrFail(drive.getMounts(), (m) => m.id === mountId);
        const text = await readChatContent(mount, chat, 10_000);
        expect(text).toContain('bye @Lea Ver (deleted)');
        expect(text).toContain(`Lea Ver (deleted): @Lea Ver (deleted) waves at @${alice().name}.`);
        expect(text).not.toContain(leaver.email);
    });
});
