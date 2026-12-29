import { beforeAll, describe, expect, test } from 'bun:test';
import { chatActivityTag } from '@workspace/lib/notification/tags';
import { testRef } from '@workspace/lib/test/reference';
import type { ChatMatch, ChatMessage } from '@workspace/lib/types/chat';
import type { DrivePath } from '@workspace/lib/types/drive';
import { DRIVE_MIME_DOC } from '@workspace/lib/types/drive';
import type { DriveACL } from '@workspace/lib/types/drive-access';
import type { Notification } from '@workspace/lib/types/notification';
import { formatMention } from '@workspace/lib/validation';
import { eq } from 'drizzle-orm';
import { CHAT_ROOM_DB_CONFIG } from '../../lib/chat/db-config';
import { messages } from '../../lib/chat/schema';
import { getHome } from '../../lib/home';
import { CONTAINER_DATA_DB } from '../../lib/mount/container-dbs';
import { deleteUserCompletely } from '../../lib/user/delete-user';
import { lyingReferences } from '../lying-references';
import { mailing } from '../mail-test-helpers';
import type { TestContext, TestUser } from '../setup';
import {
    assertJson,
    call,
    createTestGuest,
    createTestUser,
    driveGet,
    drivePost,
    firstMountId,
    freshUser,
    getTestContext,
} from '../setup';
import { findOrFail } from '../wait-test-helpers';

let ctx: TestContext;
let mountId: string;
let rootId: string;

beforeAll(async () => {
    ctx = await getTestContext();
    mountId = await firstMountId(ctx.alice.user.sessionToken, ctx.alice.user.id);
    rootId = (await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root')).id;
});

const alice = () => ctx.alice.user;

// A chat of Alice's, shared for writing with each person named, by address or by reference.
async function chatWith(...people: string[]): Promise<string> {
    const chat = await drivePost<DrivePath>(alice().sessionToken, alice().id, mountId, `folder/${rootId}/create/chat`, {
        fileName: `by-reference-${crypto.randomUUID()}`,
    });
    if (people.length > 0) {
        const add = people.map((id) => ({ id, read: true, write: true }));
        await assertJson(await call(alice(), 'PUT', `/drive/${alice().id}/${mountId}/path/${chat.id}/acl`, { add }));
    }
    return chat.id;
}

function post(user: TestUser, chatId: string, body: object): Promise<Response> {
    return call(user, 'POST', `/chat/${alice().id}/${mountId}/${chatId}/messages`, body);
}

function edit(user: TestUser, chatId: string, messageId: string, content = 'edited'): Promise<Response> {
    return call(user, 'PATCH', `/chat/${alice().id}/${mountId}/${chatId}/messages/${messageId}`, { content });
}

function remove(user: TestUser, chatId: string, messageId: string): Promise<Response> {
    return call(user, 'DELETE', `/chat/${alice().id}/${mountId}/${chatId}/messages/${messageId}`);
}

async function messagesFor(user: TestUser, chatId: string): Promise<ChatMessage[]> {
    return assertJson<ChatMessage[]>(await call(user, 'GET', `/chat/${alice().id}/${mountId}/${chatId}/messages`));
}

async function chatNotices(user: TestUser, chatId: string): Promise<Notification[]> {
    const tag = chatActivityTag({ ownerId: alice().id, mountId, pathId: chatId });
    const all = await assertJson<Notification[]>(await call(user, 'GET', `/notifications/${user.id}`));
    return all.filter((notification) => notification.tag === tag);
}

async function byMembers(members: string): Promise<Response> {
    return call(alice(), 'GET', `/chat/${alice().id}/rooms/by-members?members=${encodeURIComponent(members)}`);
}

// Rows as a build from before 0.5.0 wrote them, with an address where a person is named.
async function writeOldMessages(
    chatId: string,
    rows: readonly { id: string; author: string; type?: 'message' | 'whisper'; whisperTo?: string; content?: string }[],
): Promise<void> {
    const { drive } = await getHome(alice().id);
    const dataDb = await drive.getChildByName(mountId, chatId, CONTAINER_DATA_DB);
    if (!dataDb) throw new Error('the chat has no data.db');
    await drive.withDatabase(mountId, CHAT_ROOM_DB_CONFIG, dataDb.id, async ({ db }) => {
        for (const row of rows) {
            await db.insert(messages).values({
                id: row.id,
                author: testRef(row.author),
                type: row.type ?? 'message',
                content: row.content ?? `old ${row.id}`,
                whisperTo: row.whisperTo ? testRef(row.whisperTo) : null,
                createdAt: new Date(),
            });
        }
    });
}

async function storedMessage(chatId: string, messageId: string): Promise<typeof messages.$inferSelect | undefined> {
    const { drive } = await getHome(alice().id);
    const dataDb = await drive.getChildByName(mountId, chatId, CONTAINER_DATA_DB);
    if (!dataDb) throw new Error('the chat has no data.db');
    return drive.withDatabase(mountId, CHAT_ROOM_DB_CONFIG, dataDb.id, async ({ db }) =>
        db.select().from(messages).where(eq(messages.id, messageId)).get(),
    );
}

// A share entry as a build from before 0.5.0 wrote it.
async function writeOldAcl(chatId: string, acl: DriveACL[]): Promise<void> {
    const { drive } = await getHome(alice().id);
    const mount = findOrFail(drive.getMounts(), (m) => m.id === mountId);
    await mount.updatePath(chatId, { acl });
}

async function annaAndHerSuccessor(): Promise<{ oldAnna: TestUser; newAnna: () => Promise<TestUser> }> {
    const email = `anna-${crypto.randomUUID()}@test.eigen.is`;
    const oldAnna = await createTestUser(email, 'testpassword123', 'Anna Jansen');
    return {
        oldAnna,
        newAnna: async () => {
            await deleteUserCompletely(oldAnna.id);
            return createTestUser(email, 'testpassword123', 'Anna Bakker');
        },
    };
}

describe('New Anna gets nothing of old Anna in a chat', () => {
    test("new Anna cannot edit or delete old Anna's messages and reads none of her whispers", async () => {
        const bob = ctx.bob.user;
        const { oldAnna, newAnna } = await annaAndHerSuccessor();
        const chatId = await chatWith(bob.email, oldAnna.email);
        const mine = await assertJson<ChatMessage>(await post(oldAnna, chatId, { content: 'from old Anna' }));
        await assertJson(await post(oldAnna, chatId, { content: 'to Bob', type: 'whisper', whisperTo: bob.id }));
        await assertJson(await post(bob, chatId, { content: 'to Anna', type: 'whisper', whisperTo: oldAnna.id }));
        await writeOldMessages(chatId, [
            { id: 'old-by-address', author: oldAnna.email },
            { id: 'old-whisper-from', author: oldAnna.email, type: 'whisper', whisperTo: bob.email },
            { id: 'old-whisper-to', author: bob.email, type: 'whisper', whisperTo: oldAnna.email },
        ]);

        const anna = await newAnna();
        await assertJson(
            await call(alice(), 'PUT', `/drive/${alice().id}/${mountId}/path/${chatId}/acl`, {
                add: [{ id: anna.email, read: true, write: true }],
            }),
        );

        for (const id of [mine.id, 'old-by-address']) {
            expect({ id, edit: (await edit(anna, chatId, id)).status }).toEqual({ id, edit: 404 });
            expect({ id, remove: (await remove(anna, chatId, id)).status }).toEqual({ id, remove: 404 });
        }
        const whispers = (await messagesFor(anna, chatId)).filter((m) => m.type === 'whisper');
        expect(whispers).toHaveLength(4);
        for (const whisper of whispers) {
            expect(whisper.content).toEndWith('[a few hushed words]');
            expect(whisper.whisperTo).toBeNull();
        }
    });

    test('a post that would reach old Anna as a participant, and a whisper to her id, reach new Anna nothing', async () => {
        const bob = ctx.bob.user;
        const { oldAnna, newAnna } = await annaAndHerSuccessor();
        const chatId = await chatWith(bob.email, oldAnna.email);
        await assertJson(await post(oldAnna, chatId, { content: 'from old Anna' }));
        await assertJson(await post(bob, chatId, { content: 'from Bob' }));
        await writeOldMessages(chatId, [{ id: 'old-by-address', author: oldAnna.email }]);
        const anna = await newAnna();
        await assertJson(
            await call(alice(), 'PUT', `/drive/${alice().id}/${mountId}/path/${chatId}/acl`, {
                add: [{ id: anna.email, read: true, write: true }],
            }),
        );

        const whisper = await post(bob, chatId, { content: 'to Anna', type: 'whisper', whisperTo: oldAnna.id });
        expect(whisper.status).toBe(400);
        await assertJson(await post(alice(), chatId, { content: 'to everyone here' }));
        expect(await chatNotices(bob, chatId)).toHaveLength(1);
        expect(await chatNotices(anna, chatId)).toEqual([]);
    });

    test('Start chat with new Anna finds none of the chats with old Anna', async () => {
        const { oldAnna, newAnna } = await annaAndHerSuccessor();
        const byId = await chatWith(oldAnna.email);
        const byAddress = await chatWith();
        await writeOldAcl(byAddress, [{ id: testRef(oldAnna.email), read: true, write: true }]);
        await writeOldMessages(byAddress, [{ id: 'old-hello', author: oldAnna.email }]);
        const before = await assertJson<{ matches: ChatMatch[] }>(await byMembers(oldAnna.email));
        expect(before.matches.map((match) => match.path.id)).toContain(byId);

        const anna = await newAnna();
        const after = await assertJson<{ matches: ChatMatch[] }>(await byMembers(anna.email));
        expect(after.matches).toEqual([]);
    });

    test("Email collaborators on a chat that still names old Anna's address mails new Anna nothing", async () => {
        const bob = ctx.bob.user;
        const { oldAnna, newAnna } = await annaAndHerSuccessor();
        const chatId = await chatWith();
        await writeOldAcl(chatId, [
            { id: testRef(oldAnna.email), read: true, write: true },
            { id: testRef(bob.id), read: true, write: true },
        ]);
        await writeOldMessages(chatId, [{ id: 'old-hello', author: oldAnna.email }]);
        const anna = await newAnna();

        await mailing(async ({ sent }) => {
            const res = await call(
                alice(),
                'POST',
                `/drive/${alice().id}/${mountId}/path/${chatId}/email-collaborators`,
                {
                    message: 'about the old chat',
                    sendCopyToSelf: false,
                },
            );
            expect(await assertJson(res)).toEqual({ failedRecipients: [] });
            const recipients = sent().flatMap((mail) => mail.to.map((to) => to.address));
            expect(recipients).toEqual([bob.email]);
            expect(recipients).not.toContain(anna.email);
        });
    });
});

// Characters nobody sees before the slash, and the slash a Japanese or Chinese keyboard types.
const UNSEEN_STARTS = ['\u200b', '\u200f', '\u2060', '\u00ad', '\u0085', '\u0000', '\ufe0f', '\u3164', ' \u200b '];
const FULL_WIDTH = '\uff0f';

describe('Who may edit and delete a message', () => {
    test('a member edits and deletes their own new message, stored by their id', async () => {
        const chatId = await chatWith();
        const message = await assertJson<ChatMessage>(await post(alice(), chatId, { content: 'mine' }));
        expect(message.author).toBe(testRef(alice().id));
        expect((await storedMessage(chatId, message.id))?.author).toBe(testRef(alice().id));
        expect((await edit(alice(), chatId, message.id)).status).toBe(200);
        expect((await remove(alice(), chatId, message.id)).status).toBe(200);
    });

    test("a guest's message is stored under the guest's address, and the guest edits it and an old one", async () => {
        const guest = await createTestGuest('Chat Author Guest');
        const chatId = await chatWith(guest.email);
        const message = await assertJson<ChatMessage>(await post(guest, chatId, { content: 'from a guest' }));
        expect(message.author).toBe(testRef(guest.email));
        expect((await storedMessage(chatId, message.id))?.author).toBe(testRef(guest.email));
        await writeOldMessages(chatId, [{ id: 'old-guest', author: guest.email }]);

        for (const id of [message.id, 'old-guest']) {
            expect({ id, edit: (await edit(guest, chatId, id)).status }).toEqual({ id, edit: 200 });
            expect({ id, remove: (await remove(guest, chatId, id)).status }).toEqual({ id, remove: 200 });
        }
    });

    test('a member cannot edit or delete their own old message whose author is their address', async () => {
        const bob = ctx.bob.user;
        const chatId = await chatWith(bob.email);
        await writeOldMessages(chatId, [{ id: 'old-bob', author: bob.email }]);
        expect((await edit(bob, chatId, 'old-bob')).status).toBe(404);
        expect((await remove(bob, chatId, 'old-bob')).status).toBe(404);
        const old = findOrFail(await messagesFor(bob, chatId), (m) => m.id === 'old-bob');
        expect(old.author).toBe(testRef(bob.email));
    });

    test('only a plain message can be edited, so an edit cannot retarget an own emote or whisper', async () => {
        const bob = ctx.bob.user;
        const chatId = await chatWith(bob.email);
        const emote = await assertJson<ChatMessage>(
            await post(alice(), chatId, { content: `$greet:${bob.id}`, type: 'emote' }),
        );
        const whisper = await assertJson<ChatMessage>(
            await post(alice(), chatId, { content: 'for Bob', type: 'whisper', whisperTo: bob.id }),
        );
        const plain = await assertJson<ChatMessage>(await post(alice(), chatId, { content: 'plain' }));

        for (const message of [emote, whisper]) {
            const status = (await edit(alice(), chatId, message.id, `$wave:${ctx.charlie.user.id}`)).status;
            const stored = await storedMessage(chatId, message.id);
            const after = { type: message.type, status, content: stored?.content, edited: stored?.editedAt };
            expect(after).toEqual({ type: message.type, status: 400, content: message.content, edited: null });
        }
        expect((await edit(alice(), chatId, plain.id)).status).toBe(200);
    });

    test('an edit into a command is refused, so a third member reads none of its text', async () => {
        const { bob, charlie } = { bob: ctx.bob.user, charlie: ctx.charlie.user };
        const chatId = await chatWith(bob.email, charlie.email);
        const message = await assertJson<ChatMessage>(await post(alice(), chatId, { content: 'plain' }));
        const whisper = `/whisper ${formatMention(testRef(bob.id))} secret`;
        const starts = [' \n', ...UNSEEN_STARTS].map((start) => `${start}${whisper}`);
        const others = [FULL_WIDTH + whisper.slice(1), '/reply secret', '/me waves', '/nonsense secret'];
        for (const content of [whisper, ...starts, ...others]) {
            const res = await edit(alice(), chatId, message.id, content);
            const answer = { content, status: res.status, words: await res.text() };
            expect(answer).toEqual({
                content,
                status: 400,
                words: "An edited message can't start with a slash. Send a command as a new message.",
            });
            const [seen] = await messagesFor(charlie, chatId);
            expect({ content: seen.content, editedAt: seen.editedAt }).toEqual({ content: 'plain', editedAt: null });
        }
    });

    test('a stored message that starts with a slash can be edited once the slash goes', async () => {
        const chatId = await chatWith();
        await writeOldMessages(chatId, [{ id: 'old-slash', author: alice().id, content: '/etc/hosts is wrong' }]);
        expect((await edit(alice(), chatId, 'old-slash', '/etc/hosts is right')).status).toBe(400);
        expect((await edit(alice(), chatId, 'old-slash', 'etc/hosts is right')).status).toBe(200);
        expect((await storedMessage(chatId, 'old-slash'))?.content).toBe('etc/hosts is right');
    });
});

describe('The target of a whisper or an emote', () => {
    test('a whisper by reference is read by its author and its reader, and named by token to the rest', async () => {
        const { bob, charlie } = { bob: ctx.bob.user, charlie: ctx.charlie.user };
        const chatId = await chatWith(bob.email, charlie.email);
        const whisper = await assertJson<ChatMessage>(
            await post(alice(), chatId, { content: 'for Bob', type: 'whisper', whisperTo: bob.id }),
        );
        expect(whisper.whisperTo).toBe(testRef(bob.id));

        const seenBy = async (user: TestUser) => {
            const { content, whisperTo } = findOrFail(await messagesFor(user, chatId), (m) => m.id === whisper.id);
            return { content, whisperTo };
        };
        const toBob = `whispers to ${formatMention(testRef(bob.id))}`;
        // The app's /reply answers the last whisper whose whisperTo is the reader.
        expect(await seenBy(alice())).toEqual({ content: `${toBob}: for Bob`, whisperTo: testRef(bob.id) });
        expect(await seenBy(bob)).toEqual({ content: 'whispers to you: for Bob', whisperTo: testRef(bob.id) });
        expect(await seenBy(charlie)).toEqual({ content: `${toBob}: [a few hushed words]`, whisperTo: null });
    });

    test('a whisper typed after a space or a line break is still a whisper, which a third member cannot read', async () => {
        const { bob, charlie } = { bob: ctx.bob.user, charlie: ctx.charlie.user };
        const chatId = await chatWith(bob.email, charlie.email);
        const person = formatMention(testRef(bob.id));
        for (const start of [' /whisper', '\n\t/tell']) {
            await assertJson(await post(alice(), chatId, { content: `${start} ${person} secret` }));
        }
        const hushed = `whispers to ${person}: [a few hushed words]`;
        expect((await messagesFor(charlie, chatId)).map((m) => m.content)).toEqual([hushed, hushed]);
        const read = 'whispers to you: secret';
        expect((await messagesFor(bob, chatId)).map((m) => m.content)).toEqual([read, read]);
    });

    test('a whisper the server cannot read is refused, so a third member reads none of its text', async () => {
        const { bob, charlie } = { bob: ctx.bob.user, charlie: ctx.charlie.user };
        const chatId = await chatWith(bob.email, charlie.email);
        const whisper = `/whisper ${formatMention(testRef(bob.id))} secret`;
        for (const content of [...UNSEEN_STARTS.map((start) => start + whisper), FULL_WIDTH + whisper.slice(1)]) {
            const { status } = await post(alice(), chatId, { content });
            expect({ content, status }).toEqual({ content, status: 400 });
        }
        expect(await messagesFor(charlie, chatId)).toEqual([]);
    });

    test('text that is no command goes to everyone as it was written', async () => {
        const { bob, charlie } = { bob: ctx.bob.user, charlie: ctx.charlie.user };
        const chatId = await chatWith(bob.email, charlie.email);
        const family = String.fromCodePoint(0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467);
        const texts = [`${family}/whisper`, '\u200f\u05e9\u05dc\u05d5\u05dd /help', '\u200band/or', 'and\n/or'];
        for (const content of texts) await assertJson(await post(alice(), chatId, { content }));
        expect((await messagesFor(charlie, chatId)).map((m) => m.content)).toEqual(texts);
    });

    test('a whisper that names nobody, or a person named beside another kind of message, is refused and stores nothing', async () => {
        const bob = ctx.bob.user;
        const chatId = await chatWith(bob.email);
        const attempts: Record<string, object> = {
            'a whisper to nobody': { content: 'secret', type: 'whisper' },
            'a message to one person': { content: 'secret', whisperTo: bob.id },
            'an emote to one person': { content: 'secret', type: 'emote', whisperTo: bob.id },
            'a typed emote to one person': { content: '/me secret', whisperTo: bob.id },
        };
        for (const [what, body] of Object.entries(attempts)) {
            expect({ what, status: (await post(alice(), chatId, body)).status }).toEqual({ what, status: 400 });
        }
        expect(await messagesFor(alice(), chatId)).toEqual([]);
    });

    test('a whisper to a reference outside the chat is refused and stores nothing', async () => {
        const outsider = await createTestGuest('Whisper Outsider');
        const chatId = await chatWith(ctx.bob.user.email);
        for (const target of [outsider.email, ctx.charlie.user.id]) {
            const typed = await post(alice(), chatId, { content: `/whisper <@${target}> hello` });
            const field = await post(alice(), chatId, { content: 'hello', type: 'whisper', whisperTo: target });
            expect({ target, typed: typed.status, field: field.status }).toEqual({ target, typed: 400, field: 400 });
        }
        expect(await messagesFor(alice(), chatId)).toEqual([]);
    });

    test('a whisper to a guest address on the chat is kept, typed or by field', async () => {
        const guest = await createTestGuest('Whisper Reader');
        const chatId = await chatWith(guest.email);
        const typed = await assertJson<ChatMessage>(
            await post(alice(), chatId, { content: `/whisper <@${guest.email}> hi` }),
        );
        expect(typed.whisperTo).toBe(testRef(guest.email));
        const field = await assertJson<ChatMessage>(
            await post(alice(), chatId, { content: 'hello', type: 'whisper', whisperTo: guest.email }),
        );
        expect(field.whisperTo).toBe(testRef(guest.email));
        const read = (await messagesFor(guest, chatId)).map(({ content, whisperTo }) => ({ content, whisperTo }));
        expect(read).toEqual([
            { content: 'whispers to you: hi', whisperTo: testRef(guest.email) },
            { content: 'whispers to you: hello', whisperTo: testRef(guest.email) },
        ]);
    });

    test('a whisper with a file or a drive reference is refused and stores nothing', async () => {
        const bob = ctx.bob.user;
        const chatId = await chatWith(bob.email);
        const doc = {
            type: 'reference',
            ownerId: alice().id,
            mountId,
            id: 'plan',
            name: 'Plan.eigendoc',
            driveType: 'doc',
            mimeType: DRIVE_MIME_DOC,
        };
        const field = { content: 'hi', type: 'whisper', whisperTo: bob.id };
        const attempts: Record<string, object> = {
            'typed, with a file': { content: `/whisper <@${bob.id}> hi`, attachments: ['photo.png'] },
            'by field, with a file': { ...field, attachments: ['photo.png'] },
            'by field, with a drive reference': { ...field, attachments: [doc] },
        };
        for (const [what, body] of Object.entries(attempts)) {
            expect({ what, status: (await post(alice(), chatId, body)).status }).toEqual({ what, status: 400 });
        }
        expect(await messagesFor(alice(), chatId)).toEqual([]);
    });

    test("a member's address as a whisper or emote target is refused by the server", async () => {
        const bob = ctx.bob.user;
        const chatId = await chatWith(bob.email);
        const attempts: Record<string, object> = {
            'a typed whisper': { content: `/whisper ${bob.email} hi` },
            'a typed whisper token': { content: `/whisper <@${bob.email}> hi` },
            'a whisper field': { content: 'hi', type: 'whisper', whisperTo: bob.email },
            'a typed emote': { content: `/greet ${bob.email}` },
            'a typed emote token': { content: `/greet <@${bob.email}>` },
            'an emote body': { content: `$greet:${bob.email}`, type: 'emote' },
        };
        for (const [what, body] of Object.entries(attempts)) {
            expect({ what, status: (await post(alice(), chatId, body)).status }).toEqual({ what, status: 400 });
        }
        expect(await messagesFor(alice(), chatId)).toEqual([]);
    });

    test('an emote stores $key:<reference>, and its target reads it as you', async () => {
        const { bob, charlie } = { bob: ctx.bob.user, charlie: ctx.charlie.user };
        const guest = await createTestGuest('Emote Target');
        const chatId = await chatWith(bob.email, charlie.email, guest.email);
        const atBob = await assertJson<ChatMessage>(
            await post(alice(), chatId, { content: `$greet:${bob.id}`, type: 'emote' }),
        );
        expect(atBob.content).toBe(`$greet:${bob.id}`);
        const atGuest = await assertJson<ChatMessage>(
            await post(alice(), chatId, { content: `/greet <@${guest.email}>` }),
        );
        expect(atGuest.content).toBe(`$greet:${guest.email}`);

        const [aliceToken, bobToken, guestToken] = [alice().id, bob.id, guest.email].map((v) =>
            formatMention(testRef(v)),
        );
        const seenBy = async (user: TestUser) =>
            (await messagesFor(user, chatId)).filter((m) => m.type === 'emote').map((m) => m.content);
        expect(await seenBy(bob)).toEqual([
            `${aliceToken} greets you warmly.`,
            `${aliceToken} greets ${guestToken} warmly.`,
        ]);
        expect(await seenBy(charlie)).toEqual([
            `${aliceToken} greets ${bobToken} warmly.`,
            `${aliceToken} greets ${guestToken} warmly.`,
        ]);
        expect((await seenBy(guest))[1]).toBe(`${aliceToken} greets you warmly.`);
    });

    test('a whisper or an emote at a former member still on the ACL is refused', async () => {
        const former = await freshUser('Former');
        await deleteUserCompletely(former.id);
        const chatId = await chatWith();
        await writeOldAcl(chatId, [{ id: testRef(former.id), read: true, write: true }]);
        const whisper = await post(alice(), chatId, { content: 'hi', type: 'whisper', whisperTo: former.id });
        const emote = await post(alice(), chatId, { content: `$greet:${former.id}`, type: 'emote' });
        expect({ whisper: whisper.status, emote: emote.status }).toEqual({ whisper: 400, emote: 400 });
        expect(await messagesFor(alice(), chatId)).toEqual([]);
    });

    test("a whisper or an emote at a guest's account id is refused, as the guest's address names them", async () => {
        const guest = await createTestGuest('Target By Id');
        const chatId = await chatWith(guest.email);
        const whisper = await post(alice(), chatId, { content: 'hi', type: 'whisper', whisperTo: guest.id });
        const emote = await post(alice(), chatId, { content: `$greet:${guest.id}`, type: 'emote' });
        expect({ whisper: whisper.status, emote: emote.status }).toEqual({ whisper: 400, emote: 400 });
        expect(await messagesFor(alice(), chatId)).toEqual([]);
    });

    test('an emote at a reference outside the chat is refused', async () => {
        const outsider = await createTestGuest('Emote Outsider');
        const chatId = await chatWith(ctx.bob.user.email);
        for (const target of [outsider.email, ctx.charlie.user.id]) {
            const res = await post(alice(), chatId, { content: `$greet:${target}`, type: 'emote' });
            expect({ target, status: res.status }).toEqual({ target, status: 400 });
        }
        expect(await messagesFor(alice(), chatId)).toEqual([]);
    });
});

describe('Every chat field that takes a person refuses a lying reference', () => {
    test('the members of a new chat, by-members and the invite take a person or a typed address and no lie', async () => {
        const lies = (await lyingReferences()).filter((lie) => !lie.memberAddress);
        const chatId = await chatWith(ctx.bob.user.email);
        for (const lie of lies) {
            const created = await call(alice(), 'POST', `/chat/${alice().id}/${mountId}/rooms`, {
                fileName: `lie-${crypto.randomUUID()}`,
                members: [lie.value],
            });
            const found = await byMembers(lie.value);
            const invited = await call(alice(), 'POST', `/chat/${alice().id}/${mountId}/${chatId}/invite`, {
                member: lie.value,
            });
            expect({ lie: lie.what, created: created.status, found: found.status, invited: invited.status }).toEqual({
                lie: lie.what,
                created: 400,
                found: 400,
                invited: 400,
            });
        }
    });

    test('a guest may not ask by-members, which would tell who holds an address', async () => {
        const guest = await createTestGuest('By Members Guest');
        const res = await call(guest, 'GET', `/chat/${guest.id}/rooms/by-members?members=${ctx.bob.user.email}`);
        expect(res.status).toBe(403);
    });

    test('a member is taken by id or by address, and both name the same person', async () => {
        const charlie = ctx.charlie.user;
        const room = await assertJson<DrivePath>(
            await call(alice(), 'POST', `/chat/${alice().id}/${mountId}/rooms`, {
                fileName: `by-id-${crypto.randomUUID()}`,
                members: [charlie.id],
            }),
        );
        expect(room.acl).toEqual([{ id: testRef(charlie.id), read: true, write: true }]);
        const byId = await assertJson<{ matches: ChatMatch[] }>(await byMembers(charlie.id));
        const byAddress = await assertJson<{ matches: ChatMatch[] }>(await byMembers(charlie.email));
        expect(byId.matches.map((m) => m.path.id)).toContain(room.id);
        expect(byAddress.matches).toEqual(byId.matches);

        const chatId = await chatWith();
        const invite = await call(alice(), 'POST', `/chat/${alice().id}/${mountId}/${chatId}/invite`, {
            member: charlie.id,
        });
        expect(await assertJson(invite)).toEqual({ alreadyHasAccess: false, targetPathId: chatId });
    });

    test('a whisper and an emote target refuse every lie, a member address included', async () => {
        const lies = await lyingReferences();
        const chatId = await chatWith(ctx.bob.user.email);
        for (const lie of lies) {
            const whisper = await post(alice(), chatId, { content: 'hi', type: 'whisper', whisperTo: lie.value });
            const emote = await post(alice(), chatId, { content: `$greet:${lie.value}`, type: 'emote' });
            expect({ lie: lie.what, whisper: whisper.status, emote: emote.status }).toEqual({
                lie: lie.what,
                whisper: 400,
                emote: 400,
            });
        }
        expect(await messagesFor(alice(), chatId)).toEqual([]);
    });
});
