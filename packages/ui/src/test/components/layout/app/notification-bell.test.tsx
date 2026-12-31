// The bell's rows, as the viewer reads them once the bell is open: chat text names each token by the name the lookup
// gives it. It says there are none only once the list has arrived, shows a loader while it hasn't, and what
// failed and why when it can't. Its label never stands over the open list.
import { afterAll, expect, mock, test } from 'bun:test';
import { present } from '@workspace/lib/test/present';
import { testRef } from '@workspace/lib/test/reference';
import type { Notification } from '@workspace/lib/types/notification';
import type { Reference } from '@workspace/lib/types/owner';
import { formatMention } from '@workspace/lib/validation';
import { installHappyDom } from '../../../happy-dom';
import { nextTask, pressKeyAtFocus } from '../../../pointer-press';
import { pressKey } from '../../../press-key';
import { readAloud } from '../../../read-aloud';
import { renderInDocument } from '../../../render-in-document';

installHappyDom();

const ME = testRef('me'.padEnd(32, '0'));
const BOB = testRef('bob'.padEnd(32, '0'));
const names: Record<string, string> = { [BOB]: 'Bob Jones' };
const notifications: Notification[] = [];
let listLoads = false;
// Why the list's last fetch failed, and whether an earlier one brought it.
let listError: Error | null = null;
let listHeld = true;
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
    useNotifications: () => ({
        data: listLoads || !listHeld ? undefined : notifications,
        isPending: listLoads,
        error: listError,
    }),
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

test('an unread row shows the unread dot in the app color and says so, and a read one does neither', async () => {
    const { cleanup } = await openBell([notice({ title: 'Lunch?' }), notice({ title: 'Budget', read: true })]);
    const dots = document.querySelectorAll('[class*="bg-(--app-current-color)"]');
    expect(dots).toHaveLength(1);
    const row = (title: string) =>
        present(
            [...document.querySelectorAll('.app-gutter-x')].find((r) => r.textContent?.includes(title)),
            title,
        );
    expect(row('Lunch?').contains(dots[0])).toBe(true);
    expect(readAloud(row('Lunch?'))[0]).toBe('Unread');
    expect(readAloud(row('Budget'))).not.toContain('Unread');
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

test('a list that failed to load says so in the bell, and a failed refetch keeps the rows', async () => {
    listError = new Error('Server error (500)');
    listHeld = false;
    const failed = await openBell([]);
    await failed.cleanup();
    listHeld = true;
    const refetch = await openBell([notice({ title: 'Shared with you' })]);
    await refetch.cleanup();
    listError = null;
    expect(failed.text).toContain(
        'Encountering the null vector: a rendezvous with nothing at all.Could not load notifications. Server error (500)',
    );
    expect(failed.text).not.toContain('No notifications');
    expect(refetch.text).toContain('Shared with you');
    expect(refetch.text).not.toContain('Could not load');
});

test('the label shows on hover and focus, never while the list is open or as it gives the focus back', async () => {
    notifications.splice(0, notifications.length, notice({ title: 'One' }), notice({ title: 'Two' }));
    const { container } = await renderInDocument(createElement(NotificationBell));
    const bell = container.querySelector('button');
    if (!bell) throw new Error('the bell rendered no button');
    const label = () => document.querySelector('[data-slot="tooltip-content"]')?.firstChild?.textContent;
    const point = async (type: string) => {
        await act(async () => {
            bell.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'mouse' }));
        });
        await nextTask();
    };

    await point('pointermove');
    expect(label()).toBe('Notifications');
    await point('pointerout');
    await act(async () => bell.focus());
    expect(label()).toBe('Notifications');
    expect(bell.getAttribute('aria-label')).toBe('Notifications, 2 unread');

    await act(async () => pressKey(bell, 'Enter'));
    await nextTask();
    expect(document.querySelectorAll('[data-slot="popover-content"]')).toHaveLength(1);
    expect(label()).toBeUndefined();
    await point('pointermove');
    expect(label()).toBeUndefined();
    await point('pointerout');

    await pressKeyAtFocus('Escape');
    await nextTask();
    expect(document.querySelectorAll('[data-slot="popover-content"]')).toHaveLength(0);
    expect(document.activeElement === bell).toBe(true);
    expect(label()).toBeUndefined();
});
