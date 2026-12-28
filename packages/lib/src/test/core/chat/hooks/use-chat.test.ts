import { afterEach, describe, expect, test } from 'bun:test';
import type { InfiniteData } from '@tanstack/react-query';
import { QueryClient } from '@tanstack/react-query';
import { EIGEN_DOC_TYPE_INFO } from '@workspace/lib/types/drive';
import { SSEventType } from '@workspace/lib/types/sse';
import { chatKeys } from '../../../../core/chat/hooks/keys';
import { handleChatSSEvent } from '../../../../core/chat/sse-handlers';
import { driveKeys } from '../../../../core/drive/hooks/keys';
import { homeKeys } from '../../../../core/home/hooks/keys';
import type { ChatMessage } from '../../../../types/chat';
import type { DrivePath } from '../../../../types/drive';
import { parseReference } from '../../../../types/owner';
import { renderHook } from '../../../render-hook';
import { installTransferHarness, OWNER as USER } from '../../../transfer-harness';
import { waitUntil } from '../../../wait-until';

installTransferHarness();

// Team ids as the server makes them, so each owner id is a reference.
const [X, A, B, Z] = ['x', 'a', 'b', 'z'].map((letter) => letter.repeat(32));

const { useAllChats, useChatSections, useMessages, usePostMessage } = await import(
    '../../../../core/chat/hooks/use-chat'
);
const { act } = await import('react');

function chat(id: string, ownerId: string): DrivePath {
    return { id, ownerId } as DrivePath;
}

// The sections useChatSections builds from a cached chat list and team list.
async function groupChatsBySection(chats: DrivePath[], teams: { id: string; name: string }[]) {
    const queryClient = new QueryClient();
    queryClient.setQueryData(driveKeys.mimeAll(EIGEN_DOC_TYPE_INFO.chat.urlSlug), chats);
    queryClient.setQueryData(homeKeys.myTeams(USER), teams);
    const { latest, unmount } = await renderHook(() => useChatSections(), queryClient);
    await unmount();
    const { personal, teams: teamSections } = latest;
    return { personal, teams: teamSections };
}

describe('useChatSections', () => {
    test('separates personal chats from team chats, preserving order', async () => {
        const result = await groupChatsBySection(
            [chat('a', USER), chat('b', `team_${X}`), chat('c', USER)],
            [{ id: X, name: 'Team X' }],
        );
        expect(result.personal.map((c) => c.id)).toEqual(['a', 'c']);
        expect(result.teams).toEqual([{ id: X, name: 'Team X', chats: [chat('b', `team_${X}`)] }]);
    });

    test('chats shared by other users (foreign non-team owner) land in personal, never dropped', async () => {
        const result = await groupChatsBySection(
            [chat('own', USER), chat('shared', 'user-2'), chat('t', `team_${X}`)],
            [{ id: X, name: 'Team X' }],
        );
        expect(result.personal.map((c) => c.id)).toEqual(['own', 'shared']);
        expect(result.teams[0].chats.map((c) => c.id)).toEqual(['t']);
    });

    test('groups team chats by owner in useMyTeams order, not chat order', async () => {
        const result = await groupChatsBySection(
            [chat('b1', `team_${B}`), chat('a1', `team_${A}`), chat('b2', `team_${B}`)],
            [
                { id: A, name: 'Team A' },
                { id: B, name: 'Team B' },
            ],
        );
        expect(result.teams.map((t) => t.id)).toEqual([A, B]);
        expect(result.teams[0].chats.map((c) => c.id)).toEqual(['a1']);
        expect(result.teams[1].chats.map((c) => c.id)).toEqual(['b1', 'b2']);
    });

    test('omits teams that have no chats', async () => {
        const result = await groupChatsBySection(
            [chat('a', `team_${A}`)],
            [
                { id: A, name: 'Team A' },
                { id: Z, name: 'Team Z' },
            ],
        );
        expect(result.teams.map((t) => t.id)).toEqual([A]);
    });

    test('a chat list that fails to load hands on why, also to the list the start page opens from', async () => {
        const realFetch = globalThis.fetch;
        globalThis.fetch = Object.assign(async () => Response.json({ message: 'Server busy' }, { status: 503 }), {
            preconnect: realFetch.preconnect,
        });
        const queryClient = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
        queryClient.setQueryData(homeKeys.myTeams(USER), []);
        const seen: { sections?: Error | null; all?: Error | null } = {};
        const { unmount } = await renderHook(() => {
            seen.sections = useChatSections().error;
            seen.all = useAllChats().error;
        }, queryClient);
        await waitUntil(() => !!seen.sections, 'the chat list to fail');
        expect(seen.sections?.message).toBe('Server busy');
        expect(seen.all?.message).toBe('Server busy');
        await unmount();
        globalThis.fetch = realFetch;
    });

    test('empty input yields empty sections', async () => {
        expect(await groupChatsBySection([], [])).toEqual({ personal: [], teams: [] });
    });
});

// A message posted or echoed costs one read of what came after the newest loaded message, however many pages are
// loaded. The room falls back to reloading them when that read can't stand for the rest: a full page back, an anchor
// the server no longer knows, or nothing loaded to anchor on.
describe('a new message in an open room', () => {
    const room = { ownerId: 'owner-1', mountId: 'm1', chatId: 'chat-1' };
    const key = chatKeys.messages(room.ownerId, room.mountId, room.chatId);
    const realFetch = globalThis.fetch;
    afterEach(() => {
        globalThis.fetch = realFetch;
    });

    const bob = parseReference('bob00000000000000000000000000000')?.ref;

    function message(n: number): ChatMessage {
        if (!bob) throw new Error('bob is no reference');
        return {
            id: `m${String(n).padStart(3, '0')}`,
            author: bob,
            type: 'message',
            content: `message ${n}`,
            attachments: null,
            whisperTo: null,
            replyTo: null,
            editedAt: null,
            createdAt: new Date(n * 1000),
        };
    }

    // The messages route over a list in sending order; a post first stores what `beforePost` holds, then its own.
    function serve(count: number) {
        const stored = Array.from({ length: count }, (_, n) => message(n));
        const reads: URLSearchParams[] = [];
        const beforePost: ChatMessage[] = [];
        let forgotten = '';
        let afterBreaks = false;
        let olderPageHeld: Promise<void> | undefined;
        globalThis.fetch = Object.assign(
            async (input: RequestInfo | URL, init?: RequestInit) => {
                const url = new URL(input instanceof Request ? input.url : String(input));
                const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
                if (method === 'POST') {
                    stored.push(...beforePost.splice(0));
                    stored.push(message(stored.length));
                    return Response.json(stored.at(-1));
                }
                const query = url.searchParams;
                reads.push(query);
                const limit = Number(query.get('limit'));
                const after = query.get('after');
                const before = query.get('before');
                if (after) {
                    if (afterBreaks) return brokenReply();
                    const at = stored.findIndex((m) => m.id === after);
                    if (at < 0 || after === forgotten)
                        return Response.json({ message: 'Message not found' }, { status: 404 });
                    return Response.json(stored.slice(at + 1, at + 1 + limit));
                }
                if (before) await olderPageHeld;
                const end = before ? stored.findIndex((m) => m.id === before) : stored.length;
                return Response.json(stored.slice(Math.max(0, end - limit), end));
            },
            { preconnect: realFetch.preconnect },
        );
        return {
            stored,
            reads,
            beforePost,
            forget: (id: string) => {
                forgotten = id;
            },
            breakAfterReads: () => {
                afterBreaks = true;
            },
            holdOlderPages: (until: Promise<void>) => {
                olderPageHeld = until;
            },
        };
    }

    // A reply whose connection drops halfway through the body, which makes the read throw rather than answer an error.
    function brokenReply(): Response {
        const body = new ReadableStream({
            start(controller) {
                controller.enqueue(new TextEncoder().encode('[{"id":'));
                controller.error(new TypeError('network connection lost'));
            },
        });
        return new Response(body, { headers: { 'content-type': 'application/json' } });
    }

    async function openRoom(pages: number) {
        const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        const seen: { now?: { messages: ReturnType<typeof useMessages>; post: ReturnType<typeof usePostMessage> } } =
            {};
        const { unmount } = await renderHook(() => {
            seen.now = {
                messages: useMessages(room.ownerId, room.mountId, room.chatId),
                post: usePostMessage(room.ownerId, room.mountId, room.chatId),
            };
            return null;
        }, queryClient);
        const hook = () => {
            if (!seen.now) throw new Error('the hook never rendered');
            return seen.now;
        };
        const loaded = () => queryClient.getQueryData<InfiniteData<ChatMessage[]>>(key)?.pages ?? [];
        await waitUntil(() => hook().messages.isSuccess, 'the first page');
        for (let page = 1; page < pages; page++) {
            await act(async () => {
                await hook().messages.fetchNextPage();
            });
        }
        expect(loaded()).toHaveLength(pages);
        const ids = () =>
            loaded()
                .toReversed()
                .flat()
                .map((m) => m.id);
        return { queryClient, hook, loaded, ids, unmount };
    }

    function echo(queryClient: QueryClient): void {
        handleChatSSEvent({ type: SSEventType.CHAT_MESSAGE_POSTED, chat: room }, queryClient);
    }

    test("another member's message reads only what came after, once, with three pages loaded", async () => {
        const server = serve(150);
        const { queryClient, ids, loaded, unmount } = await openRoom(3);
        const olderPages = loaded().slice(1);
        server.reads.length = 0;
        server.stored.push(message(150));

        echo(queryClient);
        await waitUntil(() => ids().at(-1) === 'm150', 'the new message');

        expect(server.reads.map((query) => query.get('after'))).toEqual(['m149']);
        expect(ids()).toEqual(server.stored.map((m) => m.id));
        expect(loaded().slice(1)).toEqual(olderPages);
        await unmount();
    });

    test("the sender's post reads what came after too, so a message posted just before its own is kept", async () => {
        const server = serve(100);
        const { hook, ids, unmount } = await openRoom(2);
        server.reads.length = 0;
        server.beforePost.push(message(100));

        await act(async () => {
            await hook().post.mutateAsync({ content: 'mine' });
        });

        expect(server.reads.map((query) => query.get('after'))).toEqual(['m099']);
        expect(ids().slice(-2)).toEqual(['m100', 'm101']);
        await unmount();
    });

    test('a message in a room no one shows marks it stale, with no read', async () => {
        const server = serve(60);
        const { queryClient, unmount } = await openRoom(1);
        await unmount();
        server.reads.length = 0;

        echo(queryClient);
        await act(() => new Promise((resolve) => setTimeout(resolve, 10)));

        expect(server.reads).toEqual([]);
        expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
    });

    // The sender's tab reads once for its post and once for its echo, and both may leave from the same anchor.
    test('two reads from the same anchor add each message once', async () => {
        const server = serve(60);
        const { queryClient, ids, unmount } = await openRoom(2);
        server.reads.length = 0;
        server.stored.push(message(60));

        echo(queryClient);
        echo(queryClient);
        await waitUntil(() => server.reads.length === 2 && ids().at(-1) === 'm060', 'both reads');
        await act(() => new Promise((resolve) => setTimeout(resolve, 10)));

        expect(server.reads.map((query) => query.get('after'))).toEqual(['m059', 'm059']);
        expect(ids()).toEqual(server.stored.map((m) => m.id));
        await unmount();
    });

    // That read took the pages as they were when it left, so it would write over the appended message as it lands.
    test('a message that comes in while an older page loads is kept', async () => {
        const server = serve(150);
        const { queryClient, hook, ids, unmount } = await openRoom(2);
        let release = () => {};
        server.holdOlderPages(new Promise((resolve) => (release = resolve)));
        const scrolling = hook().messages.fetchNextPage();
        server.stored.push(message(150));

        echo(queryClient);
        await waitUntil(() => server.reads.some((query) => query.get('after') === 'm149'), 'the read after');
        release();
        await act(async () => {
            await scrolling;
        });
        await waitUntil(() => ids().at(-1) === 'm150' && !hook().messages.isFetching, 'the new message');
        await act(() => new Promise((resolve) => setTimeout(resolve, 10)));

        expect(ids().at(-1)).toBe('m150');
        await unmount();
    });

    test('a full page back reloads every loaded page instead', async () => {
        const server = serve(100);
        const { queryClient, ids, unmount } = await openRoom(2);
        server.reads.length = 0;
        for (let n = 100; n < 150; n++) server.stored.push(message(n));

        echo(queryClient);
        await waitUntil(() => ids().at(-1) === 'm149', 'the reload');

        expect(server.reads.map((query) => query.get('after'))).toEqual(['m099', null, null]);
        expect(ids()).toEqual(server.stored.slice(50).map((m) => m.id));
        await unmount();
    });

    test('an anchor the server no longer knows reloads every loaded page instead', async () => {
        const server = serve(100);
        const { queryClient, ids, unmount } = await openRoom(2);
        server.reads.length = 0;
        server.forget('m099');
        server.stored.push(message(100));

        echo(queryClient);
        await waitUntil(() => ids().at(-1) === 'm100', 'the reload');

        expect(server.reads.map((query) => query.get('after'))).toEqual(['m099', null, null]);
        await unmount();
    });

    test('an empty room reloads, having no message to read after', async () => {
        const server = serve(0);
        const { queryClient, ids, unmount } = await openRoom(1);
        server.reads.length = 0;
        server.stored.push(message(0));

        echo(queryClient);
        await waitUntil(() => ids().at(-1) === 'm000', 'the reload');

        expect(server.reads.map((query) => query.get('after'))).toEqual([null]);
        await unmount();
    });

    // The post was stored, so a failed read after it must not report it as failed and invite a resend.
    test("a read after the sender's post that throws still settles the post, and reloads the room", async () => {
        const server = serve(60);
        const { hook, ids, unmount } = await openRoom(2);
        server.reads.length = 0;
        server.breakAfterReads();

        await act(async () => {
            await hook().post.mutateAsync({ content: 'mine' });
        });
        await waitUntil(() => ids().at(-1) === 'm060' && hook().post.isSuccess, 'the reload and a settled post');

        expect(hook().post.isError).toBe(false);
        expect(server.reads.map((query) => query.get('after'))).toEqual(['m059', null, null]);
        await unmount();
    });

    test('a read after an echo that throws reloads the room, with no unhandled rejection', async () => {
        const server = serve(60);
        const { queryClient, ids, unmount } = await openRoom(2);
        const rejections: unknown[] = [];
        const onRejection = (reason: unknown) => rejections.push(reason);
        process.on('unhandledRejection', onRejection);
        try {
            server.reads.length = 0;
            server.breakAfterReads();
            server.stored.push(message(60));

            echo(queryClient);
            await waitUntil(() => ids().at(-1) === 'm060', 'the reload');
            await act(() => new Promise((resolve) => setTimeout(resolve, 10)));

            expect(rejections).toEqual([]);
            expect(server.reads.map((query) => query.get('after'))).toEqual(['m059', null, null]);
        } finally {
            process.off('unhandledRejection', onRejection);
        }
        await unmount();
    });
});
