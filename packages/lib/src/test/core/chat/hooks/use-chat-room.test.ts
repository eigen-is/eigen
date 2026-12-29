// A send clears the drive attachments waiting beside the composer at once. Pinned here: a post that fails puts them
// back and still rejects, so the composer restores its own text, and a post that succeeds leaves them gone. A send that
// fails also deletes, without a word, the files it put in the room, however late one of them landed. A local command,
// such as /help, posts and uploads nothing, leaves them waiting and tells the composer whether it ran or was refused.
// A file picked from Drive is copied into the room only by the send, so one removed again never gets there. The
// composer can't send until the room's media folder is known, so no staged file is ever skipped. A typed whisper or an
// emote goes out as the text the box wrote, its person a mention token, for the server to parse. A /reply goes to
// whoever last whispered to the viewer. The message a file came with is looked for page by page, and a search nobody
// waits for any more stops and stays silent. A deleted message leaves the room by a reload, so a scroll up never
// cancels one. A comment thread loads its older replies by itself. Messages and files that fail to load hand on why.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import type { ChatMessage, SendOutcome } from '../../../../types/chat';
import type { DrivePath } from '../../../../types/drive';
import { DRIVE_MIME_DOC } from '../../../../types/drive';
import type { EffectiveMember } from '../../../../types/drive-access';
import { toAttachmentReference } from '../../../../types/drive-reference';
import type { Reference } from '../../../../types/owner';
import { parseReference } from '../../../../types/owner';
import type { Person } from '../../../../types/public';
import { SSEventType } from '../../../../types/sse';
import { formatMention } from '../../../../validation';
import { installHappyDom } from '../../../happy-dom';
import { renderHook } from '../../../render-hook';
import { waitUntil } from '../../../wait-until';

installHappyDom();

const realAuthContextModule = await import('../../../../core/auth/auth-context');
mock.module('../../../../core/auth/auth-context', () => ({
    useAuth: () => ({ user: { id: 'ada00000000000000000000000000000', email: 'ada@example.com', role: 'user' } }),
}));
const realSonnerModule = { ...(await import('sonner')) };
const toasts: string[] = [];
const toast = (message: string) => toasts.push(message);
mock.module('sonner', () => ({ toast: Object.assign(toast, { error: toast }) }));
afterAll(() => {
    mock.module('../../../../core/auth/auth-context', () => realAuthContextModule);
    mock.module('sonner', () => realSonnerModule);
});

const { act } = await import('react');
const { chatKeys, MESSAGE_PAGE_SIZE } = await import('../../../../core/chat/hooks/keys');
const { driveKeys } = await import('../../../../core/drive/hooks/keys');
const { publicUserKeys } = await import('../../../../core/public/hooks/keys');
const { handleChatSSEvent } = await import('../../../../core/chat/sse-handlers');
const { useChatRoom } = await import('../../../../core/chat/hooks/use-chat-room');

const realFetch = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = realFetch;
    toasts.length = 0;
    posts.length = 0;
    heldUploads.clear();
    bodies.length = 0;
});

function ref(value: string): Reference {
    const parsed = parseReference(value);
    if (!parsed) throw new Error(`${value} is no reference`);
    return parsed.ref;
}

// The viewer, then a member of the room and a guest on it, each with the address the lookup gives, and a share that only writes.
const ADA = ref('ada00000000000000000000000000000');
const BOB = ref('bob00000000000000000000000000000');
const JAN = ref('jan@other.org');
const WREN = ref('wren0000000000000000000000000000');
const MEMBERS: EffectiveMember[] = [
    { ref: BOB, read: true, write: true },
    { ref: JAN, read: true, write: true },
    { ref: WREN, read: false, write: true },
];
const LOOKUP: Record<string, Person> = {
    [BOB]: { kind: 'member', name: 'Bob Jansen', email: 'Bob@acme.com', avatar: `p/avatar/${BOB}` },
    [JAN]: { kind: 'email', email: JAN, memberDomain: false },
    [WREN]: { kind: 'member', name: 'Wren Writer', email: 'wren@acme.com', avatar: `p/avatar/${WREN}` },
};

function path(over: Partial<DrivePath> & Pick<DrivePath, 'id' | 'name' | 'type' | 'mimeType'>): DrivePath {
    return {
        mountId: 'm1',
        parentId: 'chat-1',
        ownerId: 'owner-1',
        size: 1,
        hash: null,
        thumbnail: null,
        acl: null,
        visibility: 'private',
        visibilityExpiresAt: null,
        sharingRestricted: false,
        details: null,
        trashedAt: null,
        createdAt: new Date(0),
        updatedAt: new Date(0),
        ...over,
    };
}
const media = path({ id: 'media-1', name: 'media', type: 'folder', mimeType: '' });
const report = path({
    id: 'file-1',
    name: 'report.pdf',
    type: 'file',
    mimeType: 'application/pdf',
    parentId: 'home-1',
});
const doc = path({ id: 'doc-1', name: 'Plan.eigendoc', type: 'doc', mimeType: DRIVE_MIME_DOC });

// A staged file goes up by XHR, which the fetch stub never sees, so its upload is a post answered the same way.
let uploadAnswer = { status: 0, body: '' };
// An upload the test answers itself, by its file's name.
const heldUploads = new Map<string, Promise<typeof uploadAnswer>>();
class AnsweredUpload {
    public withCredentials = false;
    public status = 0;
    public responseText = '';
    public upload = { onprogress: null };
    public onload: (() => void) | null = null;
    public onerror: (() => void) | null = null;
    public onabort: (() => void) | null = null;
    private url = '';

    public open(_method: string, url: string) {
        this.url = url;
    }

    public async send(form: FormData) {
        posts.push(this.url);
        const file = form.get('file');
        const answer = (file instanceof File && (await heldUploads.get(file.name))) || uploadAnswer;
        this.status = answer.status;
        this.responseText = answer.body;
        this.onload?.();
    }

    public getResponseHeader() {
        return 'application/json';
    }
}
Object.assign(globalThis, { XMLHttpRequest: AnsweredUpload });

// Reads fail, so the room keeps what the test seeded. Only a post answers with the status under test.
const posts: string[] = [];
const bodies: unknown[] = [];
function answerPostsWith(status: number, body: unknown = { id: 'message-1' }) {
    uploadAnswer = { status, body: JSON.stringify(body) };
    globalThis.fetch = Object.assign(
        async (input: RequestInfo | URL, init?: RequestInit) => {
            const isPost = init?.method === 'POST' || (input instanceof Request && input.method === 'POST');
            if (isPost) {
                posts.push(input instanceof Request ? input.url : String(input));
                bodies.push(JSON.parse(input instanceof Request ? await input.clone().text() : String(init?.body)));
            }
            return Response.json(body, { status: isPost ? status : 503 });
        },
        { preconnect: realFetch.preconnect },
    );
}

async function renderRoom(containerPathId?: string) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(driveKeys.folder('owner-1', 'm1', 'chat-1'), [media]);
    queryClient.setQueryData(driveKeys.effectiveMembers('owner-1', 'm1', 'chat-1'), MEMBERS);
    for (const member of MEMBERS) queryClient.setQueryData(publicUserKeys.person(member.ref, true), LOOKUP[member.ref]);
    const seen: { room?: ReturnType<typeof useChatRoom> } = {};
    const { unmount } = await renderHook(() => {
        seen.room = useChatRoom('owner-1', 'm1', 'chat-1', containerPathId);
        return null;
    }, queryClient);
    const room = () => {
        if (!seen.room) throw new Error('the hook never rendered');
        return seen.room;
    };
    await act(async () => room().addDriveAttachments([doc]));
    return { room, queryClient, unmount };
}

async function sendRejects(room: ReturnType<typeof useChatRoom>, files?: readonly File[]): Promise<boolean> {
    let rejected = false;
    await act(async () => {
        await room.handleSendMessage('hello', files).catch(() => {
            rejected = true;
        });
    });
    return rejected;
}

test('a post that fails puts the drive attachments back, rejects, and toasts once', async () => {
    answerPostsWith(503);
    const { room, unmount } = await renderRoom();
    expect(room().driveAttachments).toEqual([toAttachmentReference(doc)]);

    expect(await sendRejects(room())).toBe(true);
    expect(room().driveAttachments).toEqual([toAttachmentReference(doc)]);
    expect(toasts).toHaveLength(1);
    await unmount();
});

test("an edit the server refuses rejects, and the toast says the server's words", async () => {
    const words = "An edited message can't start with a slash. Send a command as a new message.";
    globalThis.fetch = Object.assign(async () => new Response(words, { status: 400 }), {
        preconnect: realFetch.preconnect,
    });
    const { room, unmount } = await renderRoom();
    let rejected = false;
    await act(async () => {
        await room()
            .handleEditMessage('message-1', '/whisper secret')
            .catch(() => {
                rejected = true;
            });
    });
    expect(rejected).toBe(true);
    expect(toasts).toEqual([words]);
    await unmount();
});

test('messages and files that fail to load hand on why, and files that did load do not', async () => {
    answerPostsWith(200, { message: 'Server busy' });
    const { room, queryClient, unmount } = await renderRoom();
    await waitUntil(() => room().messagesError !== null, 'the messages to fail');
    expect(room().messagesError?.message).toBe('Server busy');
    expect(room().filesError).toBeNull();
    await act(async () => queryClient.resetQueries({ queryKey: driveKeys.folder('owner-1', 'm1', 'chat-1') }));
    await waitUntil(() => room().filesError !== null, 'the files to fail');
    expect(room().filesError?.message).toBe('Server busy');
    await unmount();
});

test('a later read that fails keeps the messages and files there are, and names no error', async () => {
    answerPostsWith(200);
    const { room, queryClient, unmount } = await renderRoom();
    const messages = chatKeys.messages('owner-1', 'm1', 'chat-1');
    const files = driveKeys.folder('owner-1', 'm1', 'chat-1');
    await waitUntil(() => room().messagesError !== null, 'the first read to fail');
    await act(async () => queryClient.setQueryData(messages, { pages: [[]], pageParams: [undefined] }));
    await act(async () => {
        await queryClient.refetchQueries({ queryKey: messages });
        await queryClient.refetchQueries({ queryKey: files });
    });
    expect([messages, files].map((key) => queryClient.getQueryState(key)?.status)).toEqual(['error', 'error']);
    // One more render, which reads both as they are now.
    await act(async () => room().addDriveAttachments([report]));
    expect([room().messagesError, room().filesError]).toEqual([null, null]);
    await unmount();
});

test('a post that succeeds leaves the drive attachments gone', async () => {
    answerPostsWith(200);
    const { room, unmount } = await renderRoom();
    await act(async () => room().handleSendMessage('hello'));
    expect(room().driveAttachments).toEqual([]);
    await unmount();
});

const staged = [new File(['x'], 'photo.png', { type: 'image/png' })];

// The room's messages never load here, so a /reply finds no reader.
test.each<[string, SendOutcome]>([
    ['/help', 'ran'],
    ['/whoami', 'ran'],
    ['/inspect <@ada@example.com>', 'ran'],
    ['/nosuchcommand', 'refused'],
    ['/invite not-an-email', 'refused'],
    ['/reply hello', 'refused'],
    ['\uff0fwhisper <@bob00000000000000000000000000000> hello', 'refused'],
])('%s is %s: it posts and uploads nothing, and leaves the attachments waiting', async (command, expected) => {
    answerPostsWith(200);
    const { room, unmount } = await renderRoom();
    let outcome: SendOutcome | undefined;
    await act(async () => {
        outcome = await room().handleSendMessage(command, staged);
    });
    expect(posts).toEqual([]);
    expect(outcome).toBe(expected);
    expect(room().driveAttachments).toEqual([toAttachmentReference(doc)]);
    expect(room().messages.at(-1)?.type).toBe('system');
    await unmount();
});

test('an /invite that reaches the server uploads nothing and leaves the attachments waiting', async () => {
    answerPostsWith(200, { alreadyHasAccess: false });
    const { room, unmount } = await renderRoom();
    let outcome: SendOutcome | undefined;
    await act(async () => {
        outcome = await room().handleSendMessage('/invite bob@example.com', staged);
    });
    expect(posts).toHaveLength(1);
    expect(posts[0]).toEndWith('/invite');
    expect(outcome).toBe('ran');
    expect(room().driveAttachments).toEqual([toAttachmentReference(doc)]);
    expect(room().messages.at(-1)?.content).toBe('You invited bob@example.com.');
    await unmount();
});

test('a message takes the staged files: it uploads them and posts', async () => {
    answerPostsWith(200, [{ ...media, name: 'photo.png' }]);
    const { room, unmount } = await renderRoom();
    let outcome: SendOutcome | undefined;
    await act(async () => {
        outcome = await room().handleSendMessage('hello', staged);
    });
    expect(outcome).toBe('sent');
    expect(posts).toHaveLength(2);
    await unmount();
});

test('a file picked from Drive is copied into the room when the message goes, under the name it got there', async () => {
    const copied = { ...report, id: 'copy-1', name: 'report (2).pdf', parentId: 'media-1' };
    answerPostsWith(200, { copies: [copied], failed: [] });
    const { room, unmount } = await renderRoom();
    await act(async () => room().addDriveAttachments([report]));
    expect(posts).toEqual([]);
    expect(room().driveAttachments).toEqual([toAttachmentReference(doc), report]);

    await act(async () => room().handleSendMessage('hello'));
    expect(posts).toHaveLength(2);
    expect(posts[0]).toEndWith('/path/copy');
    expect(bodies[1]).toEqual({ content: 'hello', attachments: [toAttachmentReference(doc), 'report (2).pdf'] });
    await unmount();
});

test('a file picked from Drive and removed again never reaches the room', async () => {
    answerPostsWith(200);
    const { room, unmount } = await renderRoom();
    await act(async () => room().addDriveAttachments([report]));
    await act(async () => room().removeDriveAttachment(report));
    await act(async () => room().handleSendMessage('hello'));
    expect(bodies).toEqual([{ content: 'hello', attachments: [toAttachmentReference(doc)] }]);
    await unmount();
});

test('a file or a document picked again while it waits is there once, and goes away with one removal', async () => {
    answerPostsWith(200);
    const { room, unmount } = await renderRoom();
    await act(async () => room().addDriveAttachments([report]));
    await act(async () => room().addDriveAttachments([doc, report]));
    expect(room().driveAttachments).toEqual([toAttachmentReference(doc), report]);
    await act(async () => room().removeDriveAttachment(report));
    expect(room().driveAttachments).toEqual([toAttachmentReference(doc)]);
    await unmount();
});

test('a picked file that fails to copy stops the message and waits again', async () => {
    answerPostsWith(503);
    const { room, unmount } = await renderRoom();
    await act(async () => room().addDriveAttachments([report]));
    expect(await sendRejects(room())).toBe(true);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toEndWith('/path/copy');
    expect(room().driveAttachments).toEqual([toAttachmentReference(doc), report]);
    expect(room().disabled).toBe(false);
    expect(toasts).toHaveLength(1);
    await unmount();
});

// The files a send puts in the chat: photo.png is uploaded as up-1, slow.png as up-2, and report.pdf copied as copy-1.
const landing = (name: string, id: string) => ({ status: 200, body: JSON.stringify([{ ...media, id, name }]) });
const slow = new File(['x'], 'slow.png', { type: 'image/png' });
const REFUSED = { status: 200, body: { failed: [{ id: 'up-1', message: 'Cannot change the inside of a document' }] } };

// Answers a copy and a post with the status given, and collects the ids each delete asks for.
function answerSend(post: number, remove: { status: number; body: unknown } | 'unreachable' = REFUSED, copy = 200) {
    heldUploads.set('photo.png', Promise.resolve(landing('photo.png', 'up-1')));
    const deleted: unknown[] = [];
    globalThis.fetch = Object.assign(
        async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = input instanceof Request ? input.url : String(input);
            if (url.endsWith('/path/delete')) {
                deleted.push(JSON.parse(String(init?.body)));
                if (remove === 'unreachable') throw new TypeError('Failed to fetch');
                return Response.json(remove.body, { status: remove.status });
            }
            if (url.endsWith('/path/copy')) {
                return Response.json({ copies: [{ ...report, id: 'copy-1' }], failed: [] }, { status: copy });
            }
            return Response.json({ id: 'message-1' }, { status: init?.method === 'POST' ? post : 503 });
        },
        { preconnect: realFetch.preconnect },
    );
    return deleted;
}

test.each<[string, { status: number; body: unknown } | 'unreachable']>([
    ['done', { status: 200, body: { failed: [] } }],
    ['refused', REFUSED],
    ['failed', { status: 503, body: {} }],
    ['unreachable', 'unreachable'],
])(
    'a post that fails deletes the files it put in the chat, and only the post is told: delete %s',
    async (_, remove) => {
        const deleted = answerSend(503, remove);
        const { room, unmount } = await renderRoom();
        await act(async () => room().addDriveAttachments([report]));
        expect(await sendRejects(room(), staged)).toBe(true);
        expect(deleted.length).toBe(1);
        expect(deleted).toEqual([{ ids: expect.arrayContaining(['up-1', 'copy-1']) }]);
        expect(room().driveAttachments).toEqual([toAttachmentReference(doc), report]);
        expect(room().disabled).toBe(false);
        expect(toasts).toEqual(['Service unavailable (503)']);
        await unmount();
    },
);

test('a file that fails to land deletes the others, one that lands after the failure too', async () => {
    const deleted = answerSend(200, REFUSED, 503);
    const { promise, resolve } = Promise.withResolvers<typeof uploadAnswer>();
    heldUploads.set('slow.png', promise);
    const { room, unmount } = await renderRoom();
    await act(async () => room().addDriveAttachments([report]));
    const sent: { rejected?: boolean } = {};
    await act(async () => {
        room()
            .handleSendMessage('hello', [...staged, slow])
            .catch(() => {
                sent.rejected = true;
            });
    });
    await waitUntil(() => toasts.length > 0, 'the copy to fail');
    expect(deleted).toEqual([]);

    await act(async () => resolve(landing('slow.png', 'up-2')));
    await waitUntil(() => sent.rejected === true, 'the send to fail');
    expect(deleted).toEqual([{ ids: ['up-1', 'up-2'] }]);
    expect(toasts).toHaveLength(1);
    await unmount();
});

test('a send that succeeds deletes nothing', async () => {
    const deleted = answerSend(200);
    const { room, unmount } = await renderRoom();
    await act(async () => room().handleSendMessage('hello', staged));
    expect(deleted).toEqual([]);
    await unmount();
});

test('a post that fails asks for no delete when it brought no file, or in the thread of a document', async () => {
    const deleted = answerSend(503);
    const chat = await renderRoom();
    expect(await sendRejects(chat.room())).toBe(true);
    await chat.unmount();
    const thread = await renderRoom('doc-1');
    expect(await sendRejects(thread.room(), staged)).toBe(true);
    expect(deleted).toEqual([]);
    await thread.unmount();
});

test('the composer is disabled until the media folder is known', async () => {
    answerPostsWith(200);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const seen: { room?: ReturnType<typeof useChatRoom> } = {};
    const { unmount } = await renderHook(() => {
        seen.room = useChatRoom('owner-1', 'm1', 'chat-1');
        return null;
    }, queryClient);
    expect(seen.room?.disabled).toBe(true);
    await act(async () => {
        queryClient.setQueryData(driveKeys.folder('owner-1', 'm1', 'chat-1'), [media]);
        await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(seen.room?.disabled).toBe(false);
    await unmount();
});

test('the room lists only people who can read it, so a share that only writes is never offered', async () => {
    const { room, unmount } = await renderRoom();
    expect(room().roomMembers.map((member) => member.ref)).toEqual([BOB, JAN]);
    await unmount();
});

test('a whisper or an emote goes out as the text the box wrote, its person a token', async () => {
    answerPostsWith(200);
    const { room, unmount } = await renderRoom();
    await act(async () => room().handleSendMessage(`/wave ${formatMention(JAN)}`));
    await act(async () => room().handleSendMessage(`/whisper ${formatMention(BOB)} see you at noon`));
    expect(bodies).toEqual([
        { content: `/wave ${formatMention(JAN)}`, attachments: [toAttachmentReference(doc)] },
        { content: `/whisper ${formatMention(BOB)} see you at noon` },
    ]);
    await unmount();
});

const posted = (id: string, over: Partial<ChatMessage> = {}): ChatMessage => ({
    id,
    author: BOB,
    type: 'message',
    content: id,
    attachments: null,
    whisperTo: null,
    replyTo: null,
    editedAt: null,
    createdAt: new Date(0),
    ...over,
});
// Sends a /reply once the room shows these messages, oldest first, and gives the body it posts.
async function replyIn({ room, queryClient }: Awaited<ReturnType<typeof renderRoom>>, messages: ChatMessage[]) {
    await act(async () => {
        queryClient.setQueryData(chatKeys.messages('owner-1', 'm1', 'chat-1'), {
            pages: [messages],
            pageParams: [undefined],
        });
    });
    await waitUntil(() => room().messages.length === messages.length, 'the messages');
    await act(async () => room().handleSendMessage('/reply ok'));
    return bodies.at(-1);
}

test('a /reply goes to whoever whispered last, also after a reply to somebody else', async () => {
    answerPostsWith(200);
    const chat = await renderRoom();
    const fromBob = posted('from-bob', { type: 'whisper', whisperTo: ADA });
    const fromJan = posted('from-jan', { type: 'whisper', whisperTo: ADA, author: JAN });
    expect(await replyIn(chat, [fromBob])).toMatchObject({ content: 'ok', type: 'whisper', whisperTo: BOB });
    expect(await replyIn(chat, [fromBob, fromJan])).toMatchObject({ content: 'ok', type: 'whisper', whisperTo: JAN });
    await chat.unmount();
});

test('a /reply says nobody whispered only once the messages are there', async () => {
    answerPostsWith(200);
    const { room, queryClient, unmount } = await renderRoom();
    await waitUntil(() => room().messagesError !== null, 'the messages to fail');
    await act(async () => room().handleSendMessage('/reply ok'));
    expect(room().messages.at(-1)?.content).toBe("The messages aren't loaded yet.");
    await act(async () =>
        queryClient.setQueryData(chatKeys.messages('owner-1', 'm1', 'chat-1'), {
            pages: [[]],
            pageParams: [undefined],
        }),
    );
    await waitUntil(() => room().messagesError === null, 'the messages');
    await act(async () => room().handleSendMessage('/reply ok'));
    expect(room().messages.at(-1)?.content).toBe('No one has whispered to you yet.');
    expect(posts).toEqual([]);
    await unmount();
});

test('a /reply passes over a newer whisper that was not to the viewer', async () => {
    answerPostsWith(200);
    const chat = await renderRoom();
    const reply = await replyIn(chat, [
        posted('from-jan', { type: 'whisper', whisperTo: ADA, author: JAN }),
        posted('my-own', { type: 'whisper', whisperTo: BOB, author: ADA }),
        // The server names no reader in a whisper between two others.
        posted('between-others', { type: 'whisper' }),
    ]);
    expect(reply).toMatchObject({ content: 'ok', type: 'whisper', whisperTo: JAN });
    await chat.unmount();
});

// A full page, so there may be an older one. Its oldest message is the cursor to the next.
const page = (name: string, ...last: ChatMessage[]): ChatMessage[] => [
    ...Array.from({ length: MESSAGE_PAGE_SIZE - last.length }, (_, i) => posted(`${name}-${i}`)),
    ...last,
];
const NOT_FOUND = 'No message in this chat has this file.';

// A room whose newest page is loaded, or still being read when none is given. Each page is answered, or refused with a status, as the test says.
async function renderPagedRoom(newest?: ChatMessage[], containerPathId?: string, updatedAt?: number) {
    const asked: {
        before: string | null;
        limit: number;
        answer: (body: ChatMessage[], status?: number) => Promise<void>;
    }[] = [];
    globalThis.fetch = Object.assign(
        (input: RequestInfo | URL) => {
            const url = new URL(input instanceof Request ? input.url : String(input));
            if (!url.pathname.endsWith('/messages')) return Promise.resolve(Response.json([], { status: 503 }));
            const { promise, resolve } = Promise.withResolvers<Response>();
            const answer = (body: ChatMessage[], status = 200) =>
                act(async () => resolve(Response.json(body, { status })));
            asked.push({
                before: url.searchParams.get('before'),
                limit: Number(url.searchParams.get('limit')),
                answer,
            });
            return promise;
        },
        { preconnect: realFetch.preconnect },
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    if (newest) {
        queryClient.setQueryData(
            chatKeys.messages('owner-1', 'm1', 'chat-1'),
            {
                pages: [newest],
                pageParams: [undefined],
            },
            { updatedAt },
        );
    }
    const seen: { room?: ReturnType<typeof useChatRoom> } = {};
    const { unmount } = await renderHook(() => {
        seen.room = useChatRoom('owner-1', 'm1', 'chat-1', containerPathId);
        return null;
    }, queryClient);
    const find = async (fileName: string) => {
        const found: { id?: string | null } = {};
        await act(async () => {
            seen.room?.findMessageOf(fileName).then((id) => {
                found.id = id;
            });
        });
        return found;
    };
    const room = () => {
        if (!seen.room) throw new Error('the room never rendered');
        return seen.room;
    };
    return { asked, find, room, queryClient, unmount };
}

// A thread opens on its card, right above its oldest reply, so a gap there would be in view before any scroll.
const threadPage = (name: string) => Array.from({ length: 200 }, (_, i) => posted(`${name}-${i}`));

test('a comment thread reads 200 replies at once, and the older ones by itself', async () => {
    const { asked, room, unmount } = await renderPagedRoom(undefined, 'doc-1');
    await asked[0].answer(threadPage('new'));
    await waitUntil(() => asked.length === 2, 'the read of the older replies');
    await asked[1].answer([posted('first'), posted('second')]);
    await waitUntil(() => room().messages[0]?.id === 'first', 'the older replies');
    expect(asked.map(({ before, limit }) => ({ before, limit }))).toEqual([
        { before: null, limit: 200 },
        { before: 'new-0', limit: 200 },
    ]);
    expect(
        room()
            .messages.map(({ id }) => id)
            .slice(0, 3),
    ).toEqual(['first', 'second', 'new-0']);
    expect(room().messages).toHaveLength(202);
    await unmount();
});

test('a thread opened again reloads first, and then asks for its older replies', async () => {
    const { asked, unmount } = await renderPagedRoom(threadPage('stale'), 'doc-1', 1);
    await waitUntil(() => asked.length > 0, 'the reload');
    await asked[0].answer(threadPage('fresh'));
    await waitUntil(() => asked.length > 1, 'the read of the older replies');
    expect(asked.map(({ before }) => before)).toEqual([null, 'fresh-0']);
    await unmount();
});

test('older replies that fail to load wait for the next read, and are not asked for again and again', async () => {
    const { asked, queryClient, unmount } = await renderPagedRoom(undefined, 'doc-1');
    await asked[0].answer(threadPage('new'));
    await waitUntil(() => asked.length === 2, 'the read of the older replies');
    await asked[1].answer([], 500);
    await act(async () => void queryClient.invalidateQueries());
    await waitUntil(() => asked.some(({ before }, i) => i > 0 && before === null), 'the reload');
    expect(asked.map(({ before }) => before)).toEqual([null, 'new-0', null]);
    await asked[2].answer(threadPage('fresh'));
    await waitUntil(() => asked.length === 4, 'the older replies asked for after the reload');
    expect(asked[3].before).toBe('fresh-0');
    await unmount();
});

// A deleted message leaves the room by a reload. A scroll up that canceled it kept the message on screen, and asked for
// the page before one that may be gone.
test('a scroll up while the room reloads keeps the reload', async () => {
    const { asked, room, queryClient, unmount } = await renderPagedRoom(page('new', posted('deleted')));
    await act(async () => {
        handleChatSSEvent(
            {
                type: SSEventType.CHAT_MESSAGE_DELETED,
                chat: { ownerId: 'owner-1', mountId: 'm1', chatId: 'chat-1' },
            },
            queryClient,
        );
        room().fetchOlderMessages();
    });
    expect(asked.map(({ before }) => before)).toEqual([null]);
    await asked[0].answer(page('fresh'));
    await waitUntil(() => room().messages[0]?.id === 'fresh-0', 'the reloaded room');
    expect(room().messages.map(({ id }) => id)).not.toContain('deleted');

    await act(async () => room().fetchOlderMessages());
    expect(asked.map(({ before }) => before)).toEqual([null, 'fresh-0']);
    await unmount();
});

test('the message of a file is the newest that names it, without a read when it is at hand', async () => {
    const { asked, find, unmount } = await renderPagedRoom(
        page(
            'new',
            posted('older', { attachments: ['plan.pdf'] }),
            posted('newer', { attachments: ['photo.png', 'plan.pdf'] }),
        ),
    );
    expect(await find('plan.pdf')).toEqual({ id: 'newer' });
    expect(asked).toHaveLength(0);
    await unmount();
});

test('the message of an older file is looked for page by page, and no further than its own', async () => {
    const { asked, find, unmount } = await renderPagedRoom(page('new'));
    const found = await find('plan.pdf');
    await asked[0].answer(page('mid'));
    await waitUntil(() => asked.length === 2, 'the read of the oldest page');
    await asked[1].answer(page('old', posted('hit', { attachments: ['plan.pdf'] })));
    await waitUntil(() => found.id !== undefined, 'the search to end');
    expect(asked.map(({ before }) => before)).toEqual(['new-0', 'mid-0']);
    expect(found).toEqual({ id: 'hit' });
    expect(toasts).toEqual([]);
    await unmount();
});

test('a file no message names says so once every page is read', async () => {
    const { asked, find, unmount } = await renderPagedRoom(page('new'));
    const found = await find('plan.pdf');
    expect(toasts).toEqual([]);
    await asked[0].answer([posted('first')]);
    await waitUntil(() => found.id !== undefined, 'the search to end');
    expect(found).toEqual({ id: null });
    expect(toasts).toEqual([NOT_FOUND]);
    await unmount();
});

test('a search in a room that still loads waits for its messages', async () => {
    const { asked, find, unmount } = await renderPagedRoom();
    const found = await find('plan.pdf');
    await asked[0].answer([posted('hit', { attachments: ['plan.pdf'] })]);
    await waitUntil(() => found.id !== undefined, 'the search to end');
    expect(found).toEqual({ id: 'hit' });
    expect(asked).toHaveLength(1);
    expect(toasts).toEqual([]);
    await unmount();
});

test('a page that fails to load stops the search and says why, once', async () => {
    const { asked, find, unmount } = await renderPagedRoom(page('new'));
    const found = await find('plan.pdf');
    await asked[0].answer([], 503);
    await waitUntil(() => found.id !== undefined, 'the search to end');
    expect(found).toEqual({ id: null });
    expect(asked).toHaveLength(1);
    expect(toasts).toEqual(['Service unavailable (503)']);
    await unmount();
});

test('a search stops, silently, when the user leaves the room', async () => {
    const { asked, find, unmount } = await renderPagedRoom(page('new'));
    const found = await find('plan.pdf');
    await unmount();
    await asked[0].answer(page('mid', posted('hit', { attachments: ['plan.pdf'] })));
    await waitUntil(() => found.id !== undefined, 'the search to end');
    expect(found).toEqual({ id: null });
    expect(asked).toHaveLength(1);
    expect(toasts).toEqual([]);
});

test('a search stops, silently, when the user asks for another file', async () => {
    const { asked, find, unmount } = await renderPagedRoom(page('new'));
    const first = await find('plan.pdf');
    const second = await find('photo.png');
    await asked[0].answer(page('mid', posted('hit', { attachments: ['plan.pdf', 'photo.png'] })));
    await waitUntil(() => first.id !== undefined && second.id !== undefined, 'both searches to end');
    expect([first, second]).toEqual([{ id: null }, { id: 'hit' }]);
    expect(asked).toHaveLength(1);
    expect(toasts).toEqual([]);
    await unmount();
});
