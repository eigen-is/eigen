// A read, a dismiss and a read-all show in the bell's list and badge before the server answers, and the bell refetches
// once the change is answered, so a refused change comes back from the server with one error toast.
import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import { notificationKeys } from '../../../../core/notification/hooks/keys';
import type { Notification } from '../../../../types/notification';
import { renderHook } from '../../../render-hook';
import { installTransferHarness, OWNER, toasts } from '../../../transfer-harness';

installTransferHarness();

const { act } = await import('react');
const {
    useDismissNotification,
    useMarkAllNotificationsRead,
    useMarkNotificationRead,
    useNotifications,
    useUnreadNotificationCount,
} = await import('../../../../core/notification/hooks/use-notifications');

function row(id: string, read = false): Notification {
    return {
        id,
        type: 'chat-message',
        actor: null,
        title: 't',
        body: null,
        tag: id,
        read,
        createdAt: new Date(0),
        details: null,
    };
}

// The server's rows, and the change requests waiting for the test to answer them.
const server = {
    rows: [] as Notification[],
    waiting: [] as ((status: number) => void)[],
    listRequests: 0,
};

const realFetch = globalThis.fetch;
beforeEach(() => {
    jest.useFakeTimers();
    server.rows = [row('a'), row('b'), row('c', true)];
    server.waiting.length = 0;
    server.listRequests = 0;
    toasts.length = 0;
    globalThis.fetch = Object.assign(
        async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = input instanceof Request ? input.url : String(input);
            const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
            if (url.endsWith('/unread-count'))
                return Response.json({ count: server.rows.filter((n) => !n.read).length });
            if (method === 'GET') {
                server.listRequests++;
                return Response.json(server.rows);
            }
            return new Promise<Response>((resolve) =>
                server.waiting.push((status) =>
                    resolve(
                        status === 200 ? Response.json({ success: true }) : Response.json({ error: 'No' }, { status }),
                    ),
                ),
            );
        },
        { preconnect: realFetch.preconnect },
    );
});
afterEach(() => {
    jest.useRealTimers();
    globalThis.fetch = realFetch;
});

// Runs the timers due within `ms` and lets the fetches they start answer.
async function advance(ms: number): Promise<void> {
    await act(async () => {
        jest.advanceTimersByTime(ms);
        for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
    });
}

// An open bell, loaded with the server's rows, and the three changes.
async function openBell() {
    const queryClient = new QueryClient();
    queryClient.setQueryData(notificationKeys.list(OWNER), server.rows);
    queryClient.setQueryData(notificationKeys.unreadCount(OWNER), 2);
    const { latest, unmount } = await renderHook(() => {
        useNotifications(OWNER);
        useUnreadNotificationCount(OWNER);
        return {
            read: useMarkNotificationRead(OWNER),
            dismiss: useDismissNotification(OWNER),
            readAll: useMarkAllNotificationsRead(OWNER),
        };
    }, queryClient);
    const bell = () => ({
        rows: queryClient
            .getQueryData<Notification[]>(notificationKeys.list(OWNER))
            ?.map((n) => `${n.id}${n.read ? '' : '*'}`),
        count: queryClient.getQueryData<number>(notificationKeys.unreadCount(OWNER)),
    });
    const listWrites = () => queryClient.getQueryState(notificationKeys.list(OWNER))?.dataUpdateCount;
    return { ...latest, bell, listWrites, unmount };
}

async function answer(status: number): Promise<void> {
    await act(async () => {
        for (const resolve of server.waiting.splice(0)) resolve(status);
    });
    await advance(1000);
}

test('a read shows in the list and the badge before the server answers', async () => {
    const { read, bell, unmount } = await openBell();
    await act(async () => read.mutate('a'));
    await advance(0);
    expect(bell()).toEqual({ rows: ['a', 'b*', 'c'], count: 1 });
    server.rows = [row('a', true), row('b'), row('c', true)];
    await answer(200);
    expect(bell()).toEqual({ rows: ['a', 'b*', 'c'], count: 1 });
    expect(server.listRequests).toBe(1);
    await unmount();
});

test('a read of a read row leaves the list and the badge alone', async () => {
    const { read, bell, listWrites, unmount } = await openBell();
    await act(async () => read.mutate('c'));
    await advance(0);
    expect(bell()).toEqual({ rows: ['a*', 'b*', 'c'], count: 2 });
    expect(listWrites()).toBe(1);
    await answer(200);
    await unmount();
});

test('a dismiss takes the row out and the badge down before the server answers', async () => {
    const { dismiss, bell, unmount } = await openBell();
    await act(async () => dismiss.mutate('b'));
    await advance(0);
    expect(bell()).toEqual({ rows: ['a*', 'c'], count: 1 });
    await answer(200);
    await unmount();
});

test('a read-all reads every row and empties the badge before the server answers', async () => {
    const { readAll, bell, unmount } = await openBell();
    await act(async () => readAll.mutate());
    await advance(0);
    expect(bell()).toEqual({ rows: ['a', 'b', 'c'], count: 0 });
    await answer(200);
    await unmount();
});

test('a refused read comes back unread from the server with one error', async () => {
    const { read, bell, unmount } = await openBell();
    await act(async () => read.mutate('a'));
    await advance(0);
    await answer(500);
    expect(bell()).toEqual({ rows: ['a*', 'b*', 'c'], count: 2 });
    expect(toasts.length).toBe(1);
    await unmount();
});

test('a second read on its way holds the refetch until it is answered', async () => {
    const { read, bell, unmount } = await openBell();
    await act(async () => read.mutate('a'));
    await advance(0);
    server.rows = [row('a', true), row('b'), row('c', true)];
    await act(async () => {
        for (const resolve of server.waiting.splice(0)) resolve(200);
    });
    await act(async () => read.mutate('b'));
    await advance(1000);
    expect(server.listRequests).toBe(0);
    expect(bell()).toEqual({ rows: ['a', 'b', 'c'], count: 0 });
    server.rows = [row('a', true), row('b', true), row('c', true)];
    await answer(200);
    expect(server.listRequests).toBe(1);
    expect(bell()).toEqual({ rows: ['a', 'b', 'c'], count: 0 });
    await unmount();
});
