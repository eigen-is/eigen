import { afterEach, describe, expect, jest, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import { invalidateNotificationsSoon, notificationKeys } from '../../../../core/notification/hooks/keys';
import { chatActivityTag, chatMentionTag, commentAssignedTag } from '../../../../core/notification/tags';
import type { Notification } from '../../../../types/notification';
import { referenceOf } from '../../../../types/owner';
import { installHappyDom } from '../../../happy-dom';
import { renderHook } from '../../../render-hook';

installHappyDom();

const { act } = await import('react');
const { useAutoMarkChatRead, useUnreadCommentChatNames } = await import('../../../../core/chat/hooks/use-chat-unread');

const realFetch = globalThis.fetch;
afterEach(() => {
    jest.useRealTimers();
    globalThis.fetch = realFetch;
    setVisibility('visible');
});

function setVisibility(value: 'visible' | 'hidden') {
    Object.defineProperty(document, 'visibilityState', { value, configurable: true });
    document.dispatchEvent(new window.Event('visibilitychange'));
}

const USER = 'user-1';
const BOARD = { ownerId: USER, mountId: 'm1', pathId: 'board-1' };
const ME = referenceOf({ id: 'Me00123456789abcdefABCDEFghijklm', email: 'me@example.com', isGuest: false });

function row(type: string, tag: string, read = false): Notification {
    return {
        id: tag,
        type,
        actor: null,
        title: 't',
        body: null,
        tag,
        read,
        createdAt: new Date(),
        details: null,
    };
}

async function unreadNamesFor(rows: Notification[], containerPathId = BOARD.pathId) {
    const queryClient = new QueryClient();
    queryClient.setQueryData(notificationKeys.list(USER), rows);
    const { latest, unmount } = await renderHook(() => useUnreadCommentChatNames(USER, containerPathId), queryClient);
    await unmount();
    return [...latest].sort();
}

describe('useUnreadCommentChatNames', () => {
    test('names each card of the container that holds an unread reply, mention or assignment', async () => {
        const names = await unreadNamesFor([
            row('comment-reply', chatActivityTag({ ...BOARD, chatName: 'a.eigenchat' })),
            row('mention-comment', chatMentionTag({ ...BOARD, chatName: 'b.eigenchat' }, ME)),
            row('assigned', commentAssignedTag({ ...BOARD, chatName: 'c.eigenchat' })),
        ]);
        expect(names).toEqual(['a.eigenchat', 'b.eigenchat', 'c.eigenchat']);
    });

    test('leaves out read rows, other containers and standalone chats', async () => {
        const names = await unreadNamesFor([
            row('comment-reply', chatActivityTag({ ...BOARD, chatName: 'read.eigenchat' }), true),
            row('comment-reply', chatActivityTag({ ...BOARD, pathId: 'other-doc', chatName: 'x.eigenchat' })),
            row('chat-message', chatActivityTag(BOARD)),
            row('file-event', `file-event:${BOARD.pathId}`),
        ]);
        expect(names).toEqual([]);
    });

    test('opening a card clears its own dot and leaves the other cards alone', async () => {
        // The read PATCH answers OK, so only the hook's own cache update decides the result.
        globalThis.fetch = Object.assign(async () => Response.json({ success: true }), {
            preconnect: realFetch.preconnect,
        });
        const queryClient = new QueryClient();
        queryClient.setQueryData(notificationKeys.list(USER), [
            row('comment-reply', chatActivityTag({ ...BOARD, chatName: 'open.eigenchat' })),
            row('mention-comment', chatMentionTag({ ...BOARD, chatName: 'open.eigenchat' }, ME)),
            row('comment-reply', chatActivityTag({ ...BOARD, chatName: 'other.eigenchat' })),
        ]);
        const { unmount } = await renderHook(
            () => useAutoMarkChatRead(USER, BOARD.pathId, 'open.eigenchat'),
            queryClient,
        );
        await unmount();
        const { latest, unmount: unmountNames } = await renderHook(
            () => useUnreadCommentChatNames(USER, BOARD.pathId),
            queryClient,
        );
        await unmountNames();
        expect([...latest]).toEqual(['other.eigenchat']);
    });
});

describe('useAutoMarkChatRead', () => {
    test('opening a chat with 30 unread rows reads each and refetches the bell once', async () => {
        jest.useFakeTimers();
        const asked = { reads: 0, lists: 0 };
        globalThis.fetch = Object.assign(
            async (input: RequestInfo | URL, init?: RequestInit) => {
                const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
                if (method === 'GET') asked.lists++;
                else asked.reads++;
                return Response.json(method === 'GET' ? [] : { success: true });
            },
            { preconnect: realFetch.preconnect },
        );
        const queryClient = new QueryClient();
        const rows = Array.from({ length: 30 }, (_, i) => ({
            ...row('chat-message', chatActivityTag(BOARD)),
            id: `n${i}`,
        }));
        queryClient.setQueryData(notificationKeys.list(USER), rows);
        queryClient.setQueryData(notificationKeys.unreadCount(USER), 30);
        const { unmount } = await renderHook(() => useAutoMarkChatRead(USER, BOARD.pathId), queryClient);
        expect(queryClient.getQueryData(notificationKeys.unreadCount(USER))).toBe(0);
        await act(async () => {
            jest.advanceTimersByTime(1000);
            for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
        });
        expect(asked).toEqual({ reads: 30, lists: 1 });
        await unmount();
    });

    // A bell read before the reads land would show the rows unread again.
    test('a bell refetch asked while the reads are on their way waits for them', async () => {
        jest.useFakeTimers();
        const answer = Promise.withResolvers<void>();
        let lists = 0;
        globalThis.fetch = Object.assign(
            async (input: RequestInfo | URL, init?: RequestInit) => {
                const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
                if (method === 'GET') {
                    lists++;
                    return Response.json([]);
                }
                await answer.promise;
                return Response.json({ success: true });
            },
            { preconnect: realFetch.preconnect },
        );
        const queryClient = new QueryClient();
        queryClient.setQueryData(notificationKeys.list(USER), [row('chat-message', chatActivityTag(BOARD))]);
        const { unmount } = await renderHook(() => useAutoMarkChatRead(USER, BOARD.pathId), queryClient);
        const settle = async () => {
            for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
        };
        const advance = () =>
            act(async () => {
                await settle();
                jest.advanceTimersByTime(1000);
                await settle();
            });
        invalidateNotificationsSoon(queryClient, USER);
        await advance();
        expect(lists).toBe(0);
        answer.resolve();
        await advance();
        expect(lists).toBe(1);
        await unmount();
    });

    test('a message that arrives in a hidden tab stays unread until the tab is visible again', async () => {
        jest.useFakeTimers();
        let reads = 0;
        globalThis.fetch = Object.assign(
            async () => {
                reads++;
                return Response.json({ success: true });
            },
            { preconnect: realFetch.preconnect },
        );
        const queryClient = new QueryClient();
        queryClient.setQueryData(notificationKeys.list(USER), []);
        const { unmount } = await renderHook(() => useAutoMarkChatRead(USER, BOARD.pathId), queryClient);
        const settle = async () => {
            for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
        };
        const isRead = () => queryClient.getQueryData<Notification[]>(notificationKeys.list(USER))?.[0]?.read;

        await act(async () => {
            setVisibility('hidden');
            queryClient.setQueryData(notificationKeys.list(USER), [row('chat-message', chatActivityTag(BOARD))]);
            jest.advanceTimersByTime(0);
            await settle();
        });
        expect(isRead()).toBe(false);
        expect(reads).toBe(0);

        await act(async () => {
            setVisibility('visible');
            await settle();
        });
        expect(isRead()).toBe(true);
        expect(reads).toBe(1);
        await unmount();
    });

    test('a chat closed while the tab is hidden stays unread when the tab is visible again', async () => {
        jest.useFakeTimers();
        let reads = 0;
        globalThis.fetch = Object.assign(
            async () => {
                reads++;
                return Response.json({ success: true });
            },
            { preconnect: realFetch.preconnect },
        );
        const queryClient = new QueryClient();
        queryClient.setQueryData(notificationKeys.list(USER), [row('chat-message', chatActivityTag(BOARD))]);
        setVisibility('hidden');
        const { unmount } = await renderHook(() => useAutoMarkChatRead(USER, BOARD.pathId), queryClient);
        await unmount();
        setVisibility('visible');
        for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
        expect(reads).toBe(0);
    });
});
