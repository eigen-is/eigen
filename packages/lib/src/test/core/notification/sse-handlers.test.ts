import { afterAll, afterEach, expect, jest, mock, test } from 'bun:test';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import type { ExternalToast } from 'sonner';
import { getDriveShareUrl } from '../../../core/api';
import { contactKeys } from '../../../core/contacts/hooks/keys';
import { notificationKeys } from '../../../core/notification/hooks/keys';
import { chatActivityTag, chatMentionTag, commentAssignedTag, driveNotOpenTag } from '../../../core/notification/tags';
import { publicUserKeys } from '../../../core/public/hooks/keys';
import { DRIVE_MIME_CHAT, DRIVE_MIME_DOC } from '../../../types/drive';
import type { NotificationType } from '../../../types/notification';
import { referenceOf } from '../../../types/owner';
import type { Person } from '../../../types/public';
import { SSEventType } from '../../../types/sse';
import { formatMention } from '../../../validation';
import { installHappyDom } from '../../happy-dom';

const window = installHappyDom();
const START_URL = window.location.href;

// The toast is what this file is about, so sonner is swapped for a recorder.
const realSonnerModule = { ...(await import('sonner')) };
const toasts: { title: string; description: ExternalToast['description']; action?: ExternalToast['action'] }[] = [];
mock.module('sonner', () => ({
    toast: (title: string, { description, action }: ExternalToast) => toasts.push({ title, description, action }),
}));
afterAll(() => {
    mock.module('sonner', () => realSonnerModule);
});
afterEach(() => {
    toasts.length = 0;
    jest.useRealTimers();
    window.happyDOM.setURL(START_URL);
    setVisibility('visible');
});

const { handleNotificationSSEvent } = await import('../../../core/notification/sse-handlers');

const OWNER = 'me';

// An open bell list that counts each fetch of it.
async function openBell(queryClient: QueryClient) {
    const fetched = { count: 0 };
    const observer = new QueryObserver(queryClient, {
        queryKey: notificationKeys.list(OWNER),
        queryFn: async () => {
            fetched.count++;
            return [];
        },
    });
    const unsubscribe = observer.subscribe(() => {});
    await advance(0);
    return { fetched, unsubscribe };
}

// Runs the timers due within `ms` and lets the fetches they start answer.
async function advance(ms: number): Promise<void> {
    jest.advanceTimersByTime(ms);
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
}

function setVisibility(value: 'visible' | 'hidden') {
    Object.defineProperty(document, 'visibilityState', { value, configurable: true });
}

const BOB = referenceOf({ id: 'Bob0123456789abcdefABCDEFghijklm', email: 'bob@eigen.is', isGuest: false });

test('a chat toast names a token as the lookup’s cache knows the person', () => {
    const queryClient = new QueryClient();
    const bob: Person = { kind: 'member', name: 'Bob Jones', email: 'bob@eigen.is', avatar: '' };
    queryClient.setQueryData(publicUserKeys.person(BOB, true), bob);
    handleNotificationSSEvent(
        {
            type: SSEventType.NOTIFICATION_CREATED,
            title: 'New message',
            body: `hi ${formatMention(BOB)}`,
            notificationType: 'chat-message',
        },
        queryClient,
        'me',
    );
    expect(toasts).toEqual([{ title: 'New message', description: 'hi @Bob Jones' }]);
});

test('a chat toast names an outside address by the viewer’s card for it, as the bell does', () => {
    const queryClient = new QueryClient();
    const jan = referenceOf({ id: 'guest', email: 'jan@other.org', isGuest: true });
    const person: Person = { kind: 'email', email: 'jan@other.org', memberDomain: false };
    queryClient.setQueryData(publicUserKeys.person(jan, true), person);
    queryClient.setQueryData(contactKeys.lists('me'), [
        { id: 'c1', firstName: 'Jan', lastName: 'Card', email: ['jan@other.org'], etag: 'e1' },
    ]);
    handleNotificationSSEvent(
        {
            type: SSEventType.NOTIFICATION_CREATED,
            title: 'New message',
            body: `hi ${formatMention(jan)}`,
            notificationType: 'chat-message',
        },
        queryClient,
        'me',
    );
    expect(toasts).toEqual([{ title: 'New message', description: 'hi @Jan Card' }]);
});

test('a burst of read changes refetches the bell once', async () => {
    jest.useFakeTimers();
    const queryClient = new QueryClient();
    const { fetched, unsubscribe } = await openBell(queryClient);
    for (let i = 0; i < 30; i++)
        handleNotificationSSEvent({ type: SSEventType.NOTIFICATION_CHANGED }, queryClient, OWNER);
    await advance(1000);
    expect(fetched.count).toBe(2);
    unsubscribe();
});

test('a burst of new notifications toasts each and refetches the bell once', async () => {
    jest.useFakeTimers();
    const queryClient = new QueryClient();
    const { fetched, unsubscribe } = await openBell(queryClient);
    for (const title of ['One', 'Two', 'Three']) {
        handleNotificationSSEvent(
            { type: SSEventType.NOTIFICATION_CREATED, title, notificationType: 'chat-message' },
            queryClient,
            OWNER,
        );
    }
    await advance(1000);
    expect(toasts.map((t) => t.title)).toEqual(['One', 'Two', 'Three']);
    expect(fetched.count).toBe(2);
    unsubscribe();
});

const at = { ownerId: 'alice', mountId: 'm1' };
const room = { ...at, pathId: 'room-1' };
const thread = { ...at, pathId: 'doc-1', chatName: 'comment-1.eigenchat' };
const roomUrl = getDriveShareUrl({ ...at, id: 'room-1', name: 'Team', type: 'chat', mimeType: DRIVE_MIME_CHAT });
const docUrl = (chat?: string) =>
    getDriveShareUrl({ ...at, id: 'doc-1', name: 'Plan', type: 'doc', mimeType: DRIVE_MIME_DOC }, { chat });
const threadUrl = docUrl(thread.chatName);

// The titles the notification toasts while the tab shows `url`.
function toastsAt(url: string, notificationType: NotificationType, tag: string, queryClient = new QueryClient()) {
    toasts.length = 0;
    window.happyDOM.setURL(url);
    handleNotificationSSEvent(
        { type: SSEventType.NOTIFICATION_CREATED, title: 'New', notificationType, tag },
        queryClient,
        OWNER,
    );
    return toasts.map((t) => t.title);
}

test.each<[string, string, NotificationType, string]>([
    ['a message in the open room', roomUrl, 'chat-message', chatActivityTag(room)],
    ['a mention in the open room', roomUrl, 'mention-chat', chatMentionTag(room, BOB)],
    ['a reply in the open comment thread', threadUrl, 'comment-reply', chatActivityTag(thread)],
    ['a mention in the open comment thread', threadUrl, 'mention-comment', chatMentionTag(thread, BOB)],
])('%s refetches the bell without a toast', async (_, url, type, tag) => {
    jest.useFakeTimers();
    const queryClient = new QueryClient();
    const { fetched, unsubscribe } = await openBell(queryClient);
    expect(toastsAt(url, type, tag, queryClient)).toEqual([]);
    await advance(1000);
    expect(fetched.count).toBe(2);
    unsubscribe();
});

test.each<[string, string, NotificationType, string]>([
    ['a message in another room', roomUrl, 'chat-message', chatActivityTag({ ...room, pathId: 'room-2' })],
    [
        'a reply in another thread of the open document',
        threadUrl,
        'comment-reply',
        chatActivityTag({ ...thread, chatName: 'comment-2.eigenchat' }),
    ],
    ['a reply in the open document with no thread open', docUrl(), 'comment-reply', chatActivityTag(thread)],
    [
        'a reply in the thread of the same name in a copy',
        threadUrl,
        'comment-reply',
        chatActivityTag({ ...thread, pathId: 'doc-2' }),
    ],
    ['an assignment of the open comment', threadUrl, 'assigned', commentAssignedTag(thread)],
])('%s toasts', (_, url, type, tag) => {
    expect(toastsAt(url, type, tag)).toEqual(['New']);
});

test('the open room toasts while its tab is hidden', () => {
    setVisibility('hidden');
    expect(toastsAt(roomUrl, 'chat-message', chatActivityTag(room))).toEqual(['New']);
});

test('a comment thread toasts again once another one opens or it closes', () => {
    const tag = chatActivityTag(thread);
    expect(toastsAt(threadUrl, 'comment-reply', tag)).toEqual([]);
    expect(toastsAt(docUrl('comment-2.eigenchat'), 'comment-reply', tag)).toEqual(['New']);
    expect(toastsAt(threadUrl, 'comment-reply', tag)).toEqual([]);
    expect(toastsAt(docUrl(), 'comment-reply', tag)).toEqual(['New']);
});

test('an admin alert offers View when Admin has a page for it', () => {
    const show = (tag: string) =>
        handleNotificationSSEvent(
            { type: SSEventType.NOTIFICATION_CREATED, title: 'Alert', notificationType: 'admin-alert', tag },
            new QueryClient(),
            OWNER,
        );
    show(driveNotOpenTag('Bob0123456789abcdefABCDEFghijklm', 'm1'));
    show('mail-queue-backlog');
    expect(toasts.map((shown) => shown.action !== undefined)).toEqual([true, false]);
});
