// A send clears the drive attachments waiting beside the composer at once. Pinned here: a post that fails puts them
// back and still rejects, so the composer restores its own text, and a post that succeeds leaves them gone. A local
// command, such as /help, posts and uploads nothing, leaves them waiting and tells the composer to keep its files. A
// file picked from Drive is copied into the room only by the send, so one removed again never gets there. The
// composer can't send until the room's media folder is known, so no staged file is ever skipped. A whisper or an emote
// goes out as the text the box wrote, its person a mention token, for the server to parse.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import type { DrivePath } from '../../../../types/drive';
import { DRIVE_MIME_DOC } from '../../../../types/drive';
import type { EffectiveMember } from '../../../../types/drive-access';
import { toAttachmentReference } from '../../../../types/drive-reference';
import type { Reference } from '../../../../types/owner';
import { parseReference } from '../../../../types/owner';
import type { Person } from '../../../../types/public';
import { formatMention } from '../../../../validation';
import { installHappyDom } from '../../../happy-dom';
import { renderHook } from '../../../render-hook';

installHappyDom();

const realAuthContextModule = await import('../../../../core/auth/auth-context');
mock.module('../../../../core/auth/auth-context', () => ({
    useAuth: () => ({ user: { id: 'ada00000000000000000000000000000', email: 'ada@example.com', role: 'user' } }),
}));
const realSonnerModule = { ...(await import('sonner')) };
const toasts: string[] = [];
mock.module('sonner', () => ({ toast: { error: (message: string) => toasts.push(message) } }));
afterAll(() => {
    mock.module('../../../../core/auth/auth-context', () => realAuthContextModule);
    mock.module('sonner', () => realSonnerModule);
});

const { act } = await import('react');
const { driveKeys } = await import('../../../../core/drive/hooks/keys');
const { publicUserKeys } = await import('../../../../core/public/hooks/keys');
const { useChatRoom } = await import('../../../../core/chat/hooks/use-chat-room');

const realFetch = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = realFetch;
    toasts.length = 0;
    posts.length = 0;
    bodies.length = 0;
});

function ref(value: string): Reference {
    const parsed = parseReference(value);
    if (!parsed) throw new Error(`${value} is no reference`);
    return parsed.ref;
}

// A member of the room and a guest on it, each with the address the lookup gives, and a share that only writes.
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

    public send() {
        posts.push(this.url);
        this.status = uploadAnswer.status;
        this.responseText = uploadAnswer.body;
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

async function renderRoom() {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(driveKeys.folder('owner-1', 'm1', 'chat-1'), [media]);
    queryClient.setQueryData(driveKeys.effectiveMembers('owner-1', 'm1', 'chat-1'), MEMBERS);
    for (const member of MEMBERS) queryClient.setQueryData(publicUserKeys.person(member.ref, true), LOOKUP[member.ref]);
    const seen: { room?: ReturnType<typeof useChatRoom> } = {};
    const { unmount } = await renderHook(() => {
        seen.room = useChatRoom('owner-1', 'm1', 'chat-1');
        return null;
    }, queryClient);
    const room = () => {
        if (!seen.room) throw new Error('the hook never rendered');
        return seen.room;
    };
    await act(async () => room().addDriveAttachments([doc]));
    return { room, unmount };
}

test('a post that fails puts the drive attachments back, rejects, and toasts once', async () => {
    answerPostsWith(503);
    const { room, unmount } = await renderRoom();
    expect(room().driveAttachments).toEqual([toAttachmentReference(doc)]);

    let rejected = false;
    await act(async () => {
        await room()
            .handleSendMessage('hello')
            .catch(() => {
                rejected = true;
            });
    });
    expect(rejected).toBe(true);
    expect(room().driveAttachments).toEqual([toAttachmentReference(doc)]);
    expect(toasts).toHaveLength(1);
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

test.each([
    '/help',
    '/whoami',
    '/nosuchcommand',
    '/inspect <@ada@example.com>',
    '/invite not-an-email',
    '/reply hello',
])('%s posts and uploads nothing, leaves the attachments waiting and keeps the staged files', async (command) => {
    answerPostsWith(200);
    const { room, unmount } = await renderRoom();
    let filesTaken: boolean | undefined;
    await act(async () => {
        filesTaken = await room().handleSendMessage(command, staged);
    });
    expect(posts).toEqual([]);
    expect(filesTaken).toBe(false);
    expect(room().driveAttachments).toEqual([toAttachmentReference(doc)]);
    expect(room().messages.at(-1)?.type).toBe('system');
    await unmount();
});

test('an /invite that reaches the server uploads nothing and leaves the attachments waiting', async () => {
    answerPostsWith(200, { alreadyHasAccess: false });
    const { room, unmount } = await renderRoom();
    let filesTaken: boolean | undefined;
    await act(async () => {
        filesTaken = await room().handleSendMessage('/invite bob@example.com', staged);
    });
    expect(posts).toHaveLength(1);
    expect(posts[0]).toEndWith('/invite');
    expect(filesTaken).toBe(false);
    expect(room().driveAttachments).toEqual([toAttachmentReference(doc)]);
    expect(room().messages.at(-1)?.content).toBe('You invited bob@example.com.');
    await unmount();
});

test('a message takes the staged files: it uploads them and posts', async () => {
    answerPostsWith(200, [{ ...media, name: 'photo.png' }]);
    const { room, unmount } = await renderRoom();
    let filesTaken: boolean | undefined;
    await act(async () => {
        filesTaken = await room().handleSendMessage('hello', staged);
    });
    expect(filesTaken).toBe(true);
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

test('a picked file that fails to copy stops the message and waits again', async () => {
    answerPostsWith(503);
    const { room, unmount } = await renderRoom();
    await act(async () => room().addDriveAttachments([report]));
    let rejected = false;
    await act(async () => {
        await room()
            .handleSendMessage('hello')
            .catch(() => {
                rejected = true;
            });
    });
    expect(rejected).toBe(true);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toEndWith('/path/copy');
    expect(room().driveAttachments).toEqual([toAttachmentReference(doc), report]);
    expect(room().disabled).toBe(false);
    expect(toasts).toHaveLength(1);
    await unmount();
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
