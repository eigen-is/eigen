// The bell's rows, as the viewer reads them once the bell is open: chat text names each token by the name the lookup
// gives it. It says there are none only once the list has arrived, and shows a loader while it hasn't.
import { afterAll, expect, mock, test } from 'bun:test';
import type { Notification } from '@workspace/lib/types/notification';
import type { Reference } from '@workspace/lib/types/owner';
import { formatMention } from '@workspace/lib/validation';
import { installHappyDom } from '../../../happy-dom';
import { testRef } from '../../../reference';
import { renderInDocument } from '../../../render-in-document';

installHappyDom();

const ME = testRef('me'.padEnd(32, '0'));
const BOB = testRef('bob'.padEnd(32, '0'));
const names: Record<string, string> = { [BOB]: 'Bob Jones' };
const notifications: Notification[] = [];
let listLoads = false;
// Every person the bell asked the lookup for.
const lookedUp = new Set<Reference>();

// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => ({ user: { id: ME }, isAuthenticated: true }),
    useMyReference: () => ME,
}));
const realNotification = { ...(await import('@workspace/lib/notification')) };
const idle = { mutate: () => {} };
mock.module('@workspace/lib/notification', () => ({
    ...realNotification,
    useUnreadNotificationCount: () => ({ data: notifications.length }),
    useNotifications: () => ({ data: listLoads ? undefined : notifications, isPending: listLoads }),
    useMarkAllNotificationsRead: () => idle,
    useMarkNotificationRead: () => idle,
    useDismissNotification: () => idle,
}));
const realPublic = { ...(await import('@workspace/lib/public')) };
mock.module('@workspace/lib/public', () => ({
    ...realPublic,
    usePeople: (refs: readonly Reference[]) => {
        for (const ref of refs) lookedUp.add(ref);
        return Object.fromEntries(refs.map((ref) => [ref, { displayName: names[ref] ?? '', resolvedEmail: '' }]));
    },
    usePerson: () => ({ kind: 'member', displayName: '', resolvedEmail: '', avatarSrc: '', isLoading: false }),
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/notification', () => realNotification);
    mock.module('@workspace/lib/public', () => realPublic);
});

const { act, createElement } = await import('react');
const { NotificationBell } = await import('../../../../components/layout/app/notification-bell');

function notice(overrides: Partial<Notification>): Notification {
    return {
        id: crypto.randomUUID(),
        type: 'chat-message',
        actor: null,
        title: 'New message',
        body: null,
        tag: null,
        read: false,
        createdAt: new Date(),
        details: null,
        ...overrides,
    };
}

async function openBell(shown: Notification[]) {
    notifications.splice(0, notifications.length, ...shown);
    const { container, unmount } = await renderInDocument(createElement(NotificationBell));
    const trigger = container.querySelector('button');
    if (!trigger) throw new Error('the bell rendered no button');
    await act(async () => {
        trigger.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    return { text: document.body.textContent ?? '', cleanup: unmount };
}

test('a chat row names a token by the name the lookup gives', async () => {
    const { text, cleanup } = await openBell([notice({ body: `hi ${formatMention(BOB)}` })]);
    expect(text).toContain('hi @Bob Jones');
    await cleanup();
});

test('the bell looks up the people of chat text only, so a mail that quotes a token looks up nobody', async () => {
    const CAROL = testRef('carol'.padEnd(32, '0'));
    lookedUp.clear();
    const quoted = `Re: ${formatMention(CAROL)}`;
    const { text, cleanup } = await openBell([notice({ type: 'mail', title: 'New mail', body: quoted })]);
    expect(text).toContain(quoted);
    expect([...lookedUp]).toEqual([]);
    await cleanup();
});

test('an unread row shows the unread dot in the app color, and a read one shows none', async () => {
    const { cleanup } = await openBell([notice({ title: 'Unread' }), notice({ title: 'Read', read: true })]);
    const dots = document.querySelectorAll('[class*="bg-(--app-current-color)"]');
    expect(dots).toHaveLength(1);
    expect(dots[0]?.closest('.app-gutter-x')?.textContent).toContain('Unread');
    await cleanup();
});

test('the bell says there are no notifications only once the list has arrived', async () => {
    listLoads = true;
    const loading = await openBell([]);
    const loaders = document.querySelectorAll('.eigen-late').length;
    await loading.cleanup();
    listLoads = false;
    expect(loading.text).not.toContain('No notifications');
    expect(loaders).toBe(1);
    const arrived = await openBell([]);
    expect(arrived.text).toContain('No notifications');
    expect(document.querySelectorAll('.eigen-late')).toHaveLength(0);
    await arrived.cleanup();
});
