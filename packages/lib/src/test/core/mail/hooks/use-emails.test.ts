// An optimistic read must survive every order in which the inbox list and the write can land. A fake server holds
// each message's read flag, pages the inbox, answers a list request with the flags as they stood when it was sent, and
// answers a read only when the test commits and acknowledges it, sending the tab the event a stored change sends. Every
// script ends with all requests answered and checks that the cached row says what the server says. A change asks for
// no list page, however deep the list, unless a list fetch on its way may have read before it or the server refused
// some of it: then the list reconciles once the changes go quiet and the change is answered. A list a change emptied
// still pages on from the server's cursor, so a select-all shows the rows after it. A read sets the search
// hit and the open message, and never asks for the open message. A move of more messages than a request takes goes in
// turns. A refused move puts the rows back with one error, as does the part of one the server could not move. A move
// into Spam shows there when Spam, loaded before the move, opens again, and takes no row away that was there already.
// A delete for good of the open message never asks for it again. A load-more while the list refetches joins that
// refetch, a cancelled refetch asks for no further page, and a search answer on its way when a move patches the results
// doesn't bring the moved row back. A folder whose name holds a `#` or `?` is asked for whole.
import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';
import type { InfiniteData } from '@tanstack/react-query';
import { QueryClient } from '@tanstack/react-query';
import { MAX_BULK_IDS } from '@workspace/lib/constants/bulk';
import type { EmailSummary, MailboxPage } from '@workspace/lib/types/mail';
import type { SearchResponse } from '@workspace/lib/types/search';
import type { SSEventMailChanged } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import { BURST_MAX_WAIT_MS } from '../../../../core/debounce-per-owner';
import { emailKeys } from '../../../../core/mail/hooks/keys';
import { searchKeys } from '../../../../core/search';
import { renderHook } from '../../../render-hook';
import { installTransferHarness, OWNER, toasts } from '../../../transfer-harness';

installTransferHarness();

const { act } = await import('react');
const { useDeleteEmails, useEmail, useEmailById, useEmails, useMoveEmails, useSetEmailFlags } = await import(
    '../../../../core/mail/hooks/use-emails'
);
const { handleMailSSEvent } = await import('../../../../core/mail/sse-handlers');

// Received `second` seconds into the epoch, so the server lists the greater second first.
function summary(id: string, second = 0): EmailSummary {
    return {
        id,
        subject: 'Hello',
        fromShort: 'Bob',
        fromAddress: 'bob@example.com',
        toShort: 'Me',
        toAddress: 'me@example.com',
        recipientsAll: 'me@example.com',
        textShort: '',
        date: new Date(0),
        receivedAt: new Date(second * 1000),
        isRead: false,
        isFlagged: false,
        isDraft: false,
        isReplied: false,
        hasAttachments: false,
        mailbox: 'INBOX',
        size: 1,
    };
}

// The hook's page size.
const PAGE_SIZE = 200;
const FIRST = summary('msg-1', 2);
const SECOND = summary('msg-2', 1);
const LATE = summary('msg-3', 3);
const INBOX = emailKeys.list(OWNER, 'inbox');
const JUNK = emailKeys.list(OWNER, 'junk');

type Write = { ids: string[]; commit: () => void; ack: () => void; fail: () => void };

// The server's flags, moves and inbox, the tab its events go to, the list requests waiting for an answer, the reads
// waiting to be stored or answered, and every request but a list's.
const server = {
    tab: undefined as QueryClient | undefined,
    read: new Map<string, boolean>(),
    inJunk: new Set<string>(),
    inbox: [FIRST, SECOND],
    refuseMoves: false,
    // What opening a message answers instead of it, and the signal of the last one left without an answer.
    refuseOpen: undefined as { status: number; message: string } | undefined,
    holdOpen: false,
    openSignal: undefined as AbortSignal | null | undefined,
    // Messages whose file the server can't move, which a move answers as failed.
    stuck: new Set<string>(),
    waitingLists: [] as (() => void)[],
    listRequests: 0,
    writes: [] as Write[],
    requests: [] as string[],
    // How many ids each move named.
    moveSizes: [] as number[],
};

const realFetch = globalThis.fetch;
beforeEach(() => {
    jest.useFakeTimers();
});
afterEach(() => {
    jest.useRealTimers();
    globalThis.fetch = realFetch;
    server.tab = undefined;
    server.read.clear();
    server.inJunk.clear();
    server.inbox = [FIRST, SECOND];
    server.refuseMoves = false;
    server.refuseOpen = undefined;
    server.holdOpen = false;
    server.openSignal = undefined;
    server.stuck.clear();
    server.waitingLists.length = 0;
    server.listRequests = 0;
    server.writes.length = 0;
    server.requests.length = 0;
    server.moveSizes.length = 0;
    toasts.length = 0;
});

function installServer(): void {
    globalThis.fetch = Object.assign(
        async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = input instanceof Request ? input.url : String(input);
            const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
            const list = url.match(/\/mailbox\/(inbox|junk)/)?.[1];
            if (method === 'GET' && list) {
                server.listRequests++;
                const query = new URL(url).searchParams;
                const rows = server.inbox
                    .filter((e) => server.inJunk.has(e.id) === (list === 'junk'))
                    .map((e) => ({ ...e, isRead: server.read.get(e.id) ?? false }));
                // Past the cursor's row by its place, not by its id, since that row may have left the list.
                const beforeId = query.get('beforeId');
                const beforeAt = Number(query.get('beforeReceivedAt'));
                const passed = (e: EmailSummary) =>
                    e.receivedAt.getTime() < beforeAt ||
                    (e.receivedAt.getTime() === beforeAt && e.id < (beforeId ?? ''));
                const found = beforeId === null ? 0 : rows.findIndex(passed);
                const after = found < 0 ? rows.length : found;
                const limit = Number(query.get('limit'));
                const emails = rows.slice(after, after + limit);
                const last = emails[limit - 1];
                const page: MailboxPage = {
                    emails,
                    nextCursor:
                        after + limit < rows.length
                            ? { beforeReceivedAt: last.receivedAt.getTime(), beforeId: last.id }
                            : null,
                };
                return new Promise<Response>((resolve) => server.waitingLists.push(() => resolve(Response.json(page))));
            }
            server.requests.push(`${method} ${new URL(url).pathname.replace(`/mail/${OWNER}`, '')}`);
            if (method === 'PUT' && url.endsWith('/message/move')) {
                if (server.refuseMoves) return Response.json({ message: 'refused' }, { status: 500 });
                const { ids }: { ids: string[] } = JSON.parse(String(init?.body));
                server.moveSizes.push(ids.length);
                // A message already there is neither moved nor failed, and sends no event.
                const moving = ids.filter((id) => !server.stuck.has(id) && !server.inJunk.has(id));
                for (const id of moving) server.inJunk.add(id);
                for (const e of server.inbox.filter((e) => moving.includes(e.id))) {
                    tell(SSEventType.MAIL_MOVED, { ...e, mailbox: 'Junk', isRead: server.read.get(e.id) ?? false });
                }
                const failed = ids.filter((id) => server.stuck.has(id)).map((id) => ({ id, message: 'stuck' }));
                return Response.json({ failed });
            }
            if (method === 'POST' && url.endsWith('/message/delete')) {
                const { ids }: { ids: string[] } = JSON.parse(String(init?.body));
                server.inbox = server.inbox.filter((e) => !ids.includes(e.id));
                for (const messageId of ids) {
                    if (server.tab) {
                        handleMailSSEvent({ type: SSEventType.MAIL_DELETED, ownerId: OWNER, messageId }, server.tab);
                    }
                }
                return Response.json({ failed: [] });
            }
            const opened = server.inbox.find((e) => url.endsWith(`/message/${e.id}`));
            if (method === 'GET' && opened) {
                server.openSignal = init?.signal;
                if (server.holdOpen) return new Promise<Response>(() => {});
                if (server.refuseOpen) return new Response(server.refuseOpen.message, server.refuseOpen);
                return Response.json(opened);
            }
            if (method === 'PUT' && url.endsWith('/message/flags')) {
                const { ids, read }: { ids: string[]; read: boolean } = JSON.parse(String(init?.body));
                return new Promise<Response>((resolve) =>
                    server.writes.push({
                        ids,
                        commit: () => {
                            for (const id of ids) server.read.set(id, read);
                            for (const e of server.inbox.filter((e) => ids.includes(e.id))) {
                                tell(SSEventType.MAIL_FLAGS_CHANGED, { ...e, isRead: read });
                            }
                        },
                        ack: () => resolve(Response.json({ failed: [] })),
                        fail: () => resolve(Response.json({ message: 'refused' }, { status: 500 })),
                    }),
                );
            }
            return Response.json(null, { status: 404 });
        },
        { preconnect: realFetch.preconnect },
    );
}

// The event the server sends the tab once it has stored a change, as the stream delivers it.
function tell(type: SSEventMailChanged['type'], email: EmailSummary): void {
    if (!server.tab) return;
    handleMailSSEvent({ type, ownerId: OWNER, email }, server.tab);
}

// Lets the fetches, the mutation's steps and React's renders run to rest.
async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) {
        await act(async () => {
            jest.advanceTimersByTime(0);
            await new Promise((resolve) => setImmediate(resolve));
        });
    }
}

// Past every wait of the refetch a change feeds, the lists' reconcile once the changes go quiet included.
async function afterTheRefetchWaits(): Promise<void> {
    await settle();
    await act(async () => {
        jest.advanceTimersByTime(BURST_MAX_WAIT_MS);
    });
    await settle();
}

async function answerLists(): Promise<void> {
    const waiting = server.waitingLists.splice(0);
    for (const answer of waiting) answer();
    await settle();
}

// Answers every list request, including the ones an answer starts, until none is left.
async function answerAllLists(): Promise<void> {
    while (server.waitingLists.length > 0) await answerLists();
}

function nextWrite(): Write {
    const write = server.writes.shift();
    if (!write) throw new Error('no read is waiting');
    return write;
}

async function storeAndAnswer(write: Write): Promise<void> {
    write.commit();
    write.ack();
    await afterTheRefetchWaits();
}

function cachedIds(queryClient: QueryClient, key: readonly unknown[]): string[] | undefined {
    return queryClient
        .getQueryData<InfiniteData<MailboxPage>>(key)
        ?.pages.flatMap((page) => page.emails)
        .map((e) => e.id);
}

// Whether the inbox's last loaded page names a page after it, which the list's paging reads.
function goesOn(queryClient: QueryClient): boolean {
    return !!queryClient.getQueryData<InfiniteData<MailboxPage>>(INBOX)?.pages.at(-1)?.nextCursor;
}

// The ids of the server's inbox from `start` up to `end`, in the order it pages them.
function inboxIds(start: number, end?: number): string[] {
    return server.inbox.slice(start, end).map((e) => e.id);
}

function cachedIsRead(queryClient: QueryClient, id: string): boolean | undefined {
    const data = queryClient.getQueryData<InfiniteData<MailboxPage>>(INBOX);
    return data?.pages.flatMap((page) => page.emails).find((e) => e.id === id)?.isRead;
}

function arrive(queryClient: QueryClient, email: EmailSummary): void {
    handleMailSSEvent({ type: SSEventType.MAIL_RECEIVED, ownerId: OWNER, email }, queryClient);
}

async function openMessage() {
    installServer();
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    server.tab = queryClient;
    const { latest, unmount } = await renderHook(
        () => ({ open: useEmail(FIRST.id), remove: useDeleteEmails(), getById: useEmailById() }),
        queryClient,
    );
    await settle();
    return { queryClient, latest, unmount };
}

async function openInbox() {
    installServer();
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    server.tab = queryClient;
    const { latest, unmount } = await renderHook(
        () => ({ list: useEmails('inbox'), flags: useSetEmailFlags(), move: useMoveEmails() }),
        queryClient,
    );
    await settle();
    const markRead = async (email: EmailSummary, isRead = true) => {
        latest.flags.mutate({ ids: [email.id], read: isRead });
        await settle();
    };
    const move = async (ids: string[], mailbox: string) => {
        latest.move.mutate({ ids, mailbox });
        await afterTheRefetchWaits();
    };
    const loadMore = async () => {
        await act(async () => {
            void latest.list.fetchNextPage();
        });
        await answerLists();
    };
    return { queryClient, latest, loadMore, markRead, move, unmount };
}

describe('a mail read on a list still loading', () => {
    test('the first page, answered before the write is stored, does not leave the row unread', async () => {
        const { queryClient, markRead, unmount } = await openInbox();
        await markRead(FIRST);

        await answerLists();
        await storeAndAnswer(nextWrite());
        await answerAllLists();

        expect(cachedIsRead(queryClient, FIRST.id)).toBe(true);
        await unmount();
    });

    test('a page still on its way when the write is answered does not leave the row unread', async () => {
        const { queryClient, markRead, unmount } = await openInbox();
        await markRead(FIRST);

        await storeAndAnswer(nextWrite());
        await answerAllLists();

        expect(cachedIsRead(queryClient, FIRST.id)).toBe(true);
        await unmount();
    });

    test('the list is never left without data while the write waits', async () => {
        const { queryClient, markRead, unmount } = await openInbox();
        await markRead(FIRST);

        await answerLists();

        expect(queryClient.getQueryData(INBOX)).toBeDefined();
        expect(cachedIsRead(queryClient, FIRST.id)).toBe(false);
        await unmount();
    });
});

describe('a mail read on a loaded list', () => {
    test('a refetch answered while the write waits does not leave the row unread', async () => {
        const { queryClient, markRead, unmount } = await openInbox();
        await answerLists();
        await markRead(FIRST);

        // Stands in for an SSE event, such as new mail arriving, that refetches the list during the write.
        void queryClient.invalidateQueries({ queryKey: INBOX });
        await settle();
        await answerLists();
        expect(cachedIsRead(queryClient, FIRST.id)).toBe(false);

        await storeAndAnswer(nextWrite());
        await answerAllLists();

        expect(cachedIsRead(queryClient, FIRST.id)).toBe(true);
        await unmount();
    });

    test('a refetch sent before the write and answered after it does not leave the row unread', async () => {
        const { queryClient, markRead, unmount } = await openInbox();
        await answerLists();
        await markRead(FIRST);

        void queryClient.invalidateQueries({ queryKey: INBOX });
        await settle();
        await storeAndAnswer(nextWrite());
        await answerAllLists();

        expect(cachedIsRead(queryClient, FIRST.id)).toBe(true);
        await unmount();
    });

    test('marking read sends one flags request and asks for no list', async () => {
        const { queryClient, markRead, unmount } = await openInbox();
        await answerLists();
        const before = server.listRequests;

        await markRead(FIRST);
        await storeAndAnswer(nextWrite());
        await answerAllLists();

        expect(server.listRequests).toBe(before);
        expect(server.requests).toEqual(['PUT /message/flags']);
        expect(cachedIsRead(queryClient, FIRST.id)).toBe(true);
        await unmount();
    });

    test('opening an unread message on a list 20 pages deep asks for no list page, long after the quiet', async () => {
        server.inbox = Array.from({ length: 20 * PAGE_SIZE }, (_, i) => summary(`deep-${i}`, -i));
        const { queryClient, loadMore, markRead, unmount } = await openInbox();
        await answerLists();
        for (let page = 1; page < 20; page++) await loadMore();
        expect(queryClient.getQueryData<InfiniteData<MailboxPage>>(INBOX)?.pages).toHaveLength(20);
        const before = server.listRequests;

        await markRead(server.inbox[0]);
        await storeAndAnswer(nextWrite());
        await afterTheRefetchWaits();
        await afterTheRefetchWaits();

        expect(server.listRequests).toBe(before);
        expect(cachedIsRead(queryClient, server.inbox[0].id)).toBe(true);
        await unmount();
    });

    test('marking read sets the search hit and the open message too, and fetches neither again', async () => {
        const { queryClient, markRead, unmount } = await openInbox();
        await answerLists();
        const search = searchKeys.query({ ownerId: OWNER, q: 'hello' });
        queryClient.setQueryData<SearchResponse>(search, { mail: [FIRST], file: [] });
        queryClient.setQueryData(emailKeys.detail(OWNER, FIRST.id), FIRST);

        await markRead(FIRST);

        expect(queryClient.getQueryData<SearchResponse>(search)?.mail[0].isRead).toBe(true);
        expect(queryClient.getQueryData<EmailSummary>(emailKeys.detail(OWNER, FIRST.id))?.isRead).toBe(true);
        await storeAndAnswer(nextWrite());
        await answerAllLists();
        expect(server.requests).toEqual(['PUT /message/flags']);
        expect(queryClient.getQueryState(emailKeys.detail(OWNER, FIRST.id))?.isInvalidated).toBe(false);
        await unmount();
    });

    test("another row's refused read does not undo this row's read", async () => {
        const { queryClient, markRead, unmount } = await openInbox();
        await answerLists();
        await markRead(FIRST);
        await markRead(SECOND);
        const first = nextWrite();
        const second = nextWrite();

        first.fail();
        await settle();
        await storeAndAnswer(second);
        await answerAllLists();

        expect(cachedIsRead(queryClient, FIRST.id)).toBe(false);
        expect(cachedIsRead(queryClient, SECOND.id)).toBe(true);
        await unmount();
    });

    test('two reads answered one after the other both stay read', async () => {
        const { queryClient, markRead, unmount } = await openInbox();
        await answerLists();
        await markRead(FIRST);
        await markRead(SECOND);
        const first = nextWrite();
        const second = nextWrite();

        await storeAndAnswer(first);
        await answerLists();
        expect(cachedIsRead(queryClient, SECOND.id)).toBe(true);

        await storeAndAnswer(second);
        await answerAllLists();
        expect(cachedIsRead(queryClient, FIRST.id)).toBe(true);
        expect(cachedIsRead(queryClient, SECOND.id)).toBe(true);
        await unmount();
    });

    test('read then unread on one row ends unread', async () => {
        const { queryClient, markRead, unmount } = await openInbox();
        await answerLists();
        await markRead(FIRST);
        await markRead({ ...FIRST, isRead: true }, false);

        await storeAndAnswer(nextWrite());
        await storeAndAnswer(nextWrite());
        await answerAllLists();

        expect(cachedIsRead(queryClient, FIRST.id)).toBe(false);
        await unmount();
    });
});

describe('mail that arrives', () => {
    test('while the list loads its first page shows once that load is done', async () => {
        const { queryClient, unmount } = await openInbox();
        server.inbox = [LATE, FIRST, SECOND];

        arrive(queryClient, LATE);
        await afterTheRefetchWaits();
        await answerAllLists();

        expect(cachedIds(queryClient, INBOX)).toEqual([LATE.id, FIRST.id, SECOND.id]);
        await unmount();
    });

    test('while a load-more is on its way reconciles the list once, when the changes go quiet', async () => {
        server.inbox = Array.from({ length: 3 * PAGE_SIZE }, (_, i) => summary(`deep-${i}`, -i));
        const { queryClient, latest, unmount } = await openInbox();
        await answerLists();
        await act(async () => {
            void latest.list.fetchNextPage();
        });
        await settle();

        const late = summary('late', 1);
        server.inbox = [late, ...server.inbox];
        arrive(queryClient, late);
        await answerLists();
        const before = server.listRequests;
        await afterTheRefetchWaits();
        await answerAllLists();
        await afterTheRefetchWaits();
        await answerAllLists();

        // One walk over the two loaded pages.
        expect(server.listRequests).toBe(before + 2);
        expect(cachedIds(queryClient, INBOX)?.[0]).toBe(late.id);
        await unmount();
    });

    test('while a load-more is on its way reconciles again when a change of this tab cancels that reconcile', async () => {
        server.inbox = Array.from({ length: 3 * PAGE_SIZE }, (_, i) => summary(`deep-${i}`, -i));
        const { queryClient, latest, markRead, unmount } = await openInbox();
        await answerLists();
        await act(async () => {
            void latest.list.fetchNextPage();
        });
        await settle();
        arrive(queryClient, server.inbox[0]);
        await answerLists();
        await afterTheRefetchWaits();
        expect(server.waitingLists).toHaveLength(1);
        const before = server.listRequests;

        await markRead(server.inbox[0]);
        await storeAndAnswer(nextWrite());
        await answerAllLists();
        await afterTheRefetchWaits();
        await answerAllLists();

        expect(server.listRequests).toBe(before + 2);
        await unmount();
    });

    test('while a refetch and a change of this tab are on their way reconciles once the change is answered', async () => {
        const { queryClient, markRead, unmount } = await openInbox();
        await answerLists();
        await markRead(FIRST);
        void queryClient.invalidateQueries({ queryKey: INBOX });
        await settle();
        const before = server.listRequests;

        // The refetch read before the mail arrived, and lands after its row.
        server.inbox = [LATE, FIRST, SECOND];
        arrive(queryClient, LATE);
        await answerLists();
        expect(cachedIds(queryClient, INBOX)).toEqual([FIRST.id, SECOND.id]);
        await afterTheRefetchWaits();
        expect(server.listRequests).toBe(before);

        await storeAndAnswer(nextWrite());
        await answerAllLists();
        expect(server.listRequests).toBe(before + 1);
        expect(cachedIds(queryClient, INBOX)).toEqual([LATE.id, FIRST.id, SECOND.id]);
        await unmount();
    });
});

describe('a message that opens', () => {
    test('is no longer asked for once its reader leaves', async () => {
        server.holdOpen = true;
        const { unmount } = await openMessage();
        expect(server.openSignal?.aborted).toBe(false);
        await unmount();
        expect(server.openSignal?.aborted).toBe(true);
    });

    test.each([
        [503, 2],
        [422, 1],
    ])('answered with a %i is asked for %i times', async (status, requests) => {
        server.refuseOpen = { status, message: 'No' };
        const { queryClient, unmount } = await openMessage();
        await afterTheRefetchWaits();
        expect(server.requests).toHaveLength(requests);
        expect(queryClient.getQueryState(emailKeys.detail(OWNER, FIRST.id))?.error?.message).toBe('No');
        await unmount();
    });

    test('says why when a reply or a forward cannot read it', async () => {
        server.refuseOpen = { status: 503, message: 'Busy' };
        const { latest, unmount } = await openMessage();
        await afterTheRefetchWaits();
        expect(await latest.getById(FIRST.id)).toBeNull();
        expect(toasts).toEqual(['error: Busy']);
        await unmount();
    });

    test('a reply to a message its reader left before it loaded shows no error', async () => {
        server.holdOpen = true;
        const { latest, unmount } = await openMessage();
        const replied = latest.getById(FIRST.id);
        await unmount();
        expect(await replied).toBeNull();
        expect(toasts).toEqual([]);
    });
});

describe('a delete for good of the open message', () => {
    test('never asks the server for the message again', async () => {
        const { latest, unmount } = await openMessage();

        await act(async () => {
            await latest.remove.mutateAsync({ ids: [FIRST.id] });
        });
        await afterTheRefetchWaits();

        expect(server.requests).toEqual([`GET /message/${FIRST.id}`, 'POST /message/delete']);
        await unmount();
    });

    test('never asks for it again when its event comes before the answer', async () => {
        const { queryClient, latest, unmount } = await openMessage();

        await act(async () => {
            const answered = latest.remove.mutateAsync({ ids: [FIRST.id] });
            handleMailSSEvent({ type: SSEventType.MAIL_DELETED, ownerId: OWNER, messageId: FIRST.id }, queryClient);
            await answered;
        });
        await afterTheRefetchWaits();

        expect(server.requests).toEqual([`GET /message/${FIRST.id}`, 'POST /message/delete']);
        await unmount();
    });
});

describe('a list that refetches', () => {
    test('a load-more on its way joins the refetch, so the list ends as the server has it', async () => {
        const { queryClient, latest, unmount } = await openInbox();
        await answerLists();
        server.inbox = [LATE, FIRST, SECOND];

        void queryClient.invalidateQueries({ queryKey: INBOX });
        await settle();
        await act(async () => {
            void latest.list.fetchNextPage();
        });
        await answerAllLists();

        expect(cachedIds(queryClient, INBOX)).toEqual([LATE.id, FIRST.id, SECOND.id]);
        await unmount();
    });

    test('asks for no further page once it is cancelled', async () => {
        const { queryClient, latest, unmount } = await openInbox();
        await answerLists();
        await act(async () => {
            void latest.list.fetchNextPage();
        });
        await answerAllLists();

        void queryClient.invalidateQueries({ queryKey: INBOX });
        await settle();
        const before = server.listRequests;
        await act(() => queryClient.cancelQueries({ queryKey: INBOX }));
        await answerAllLists();

        expect(server.listRequests).toBe(before);
        await unmount();
    });
});

describe('a search answer on its way when a move patches the results', () => {
    test('does not bring the moved row back', async () => {
        const { queryClient, latest, unmount } = await openInbox();
        await answerLists();
        const search = searchKeys.query({ ownerId: OWNER, q: 'hello' });
        queryClient.setQueryData<SearchResponse>(search, { mail: [FIRST, SECOND], file: [] });
        let answer = (_: SearchResponse) => {};
        const queryFn = () => new Promise<SearchResponse>((resolve) => (answer = resolve));
        queryClient.fetchQuery({ queryKey: search, queryFn, staleTime: 0 }).catch(() => {});

        latest.move.mutate({ ids: [FIRST.id], mailbox: 'Junk' });
        await settle();
        answer({ mail: [FIRST, SECOND], file: [] });
        await settle();

        expect(queryClient.getQueryData<SearchResponse>(search)?.mail.map((e) => e.id)).toEqual([SECOND.id]);
        await unmount();
    });
});

describe('a move of every loaded row', () => {
    test("is one request, and the list it empties loads the server's remaining rows", async () => {
        server.inbox = Array.from({ length: 3 * PAGE_SIZE + 50 }, (_, i) => summary(`deep-${i}`, -i));
        const { queryClient, loadMore, move, unmount } = await openInbox();
        await answerLists();
        await loadMore();
        await loadMore();
        const before = server.listRequests;

        await move(inboxIds(0, 3 * PAGE_SIZE), 'Junk');
        await answerAllLists();
        expect(server.listRequests).toBe(before);
        expect(cachedIds(queryClient, INBOX)).toEqual([]);
        expect(goesOn(queryClient)).toBe(true);
        await loadMore();

        expect(server.requests).toEqual(['PUT /message/move']);
        expect(server.listRequests).toBe(before + 1);
        expect(cachedIds(queryClient, INBOX)).toEqual(inboxIds(3 * PAGE_SIZE));
        expect(goesOn(queryClient)).toBe(false);
        await unmount();
    });

    test('a refused one puts the rows back as the server has them and says so once', async () => {
        const { queryClient, move, unmount } = await openInbox();
        await answerLists();
        server.refuseMoves = true;

        await move([FIRST.id, SECOND.id], 'Junk');
        await answerAllLists();

        expect(cachedIds(queryClient, INBOX)).toEqual([FIRST.id, SECOND.id]);
        expect(toasts).toEqual(['error: refused']);
        await unmount();
    });

    test('one the server moves only in part brings back the rest and counts them once', async () => {
        const { queryClient, move, unmount } = await openInbox();
        await answerLists();
        server.stuck.add(SECOND.id);

        const before = server.listRequests;
        await move([FIRST.id, SECOND.id], 'Junk');
        await answerAllLists();
        await afterTheRefetchWaits();

        expect(server.listRequests).toBe(before + 1);
        expect(cachedIds(queryClient, INBOX)).toEqual([SECOND.id]);
        expect(toasts).toEqual(["error: 1 of 2 messages couldn't be moved: stuck"]);
        await unmount();
    });
});

describe('a move of part of the loaded rows', () => {
    test('that empties only the last loaded page asks for no list, and leaves a list that loads more', async () => {
        server.inbox = Array.from({ length: 4 * PAGE_SIZE }, (_, i) => summary(`deep-${i}`, -i));
        const { queryClient, loadMore, move, unmount } = await openInbox();
        await answerLists();
        await loadMore();
        const before = server.listRequests;

        await move(inboxIds(PAGE_SIZE, 2 * PAGE_SIZE), 'Junk');
        await answerAllLists();
        await afterTheRefetchWaits();
        expect(server.listRequests).toBe(before);
        expect(goesOn(queryClient)).toBe(true);
        await loadMore();

        expect(cachedIds(queryClient, INBOX)).toEqual([
            ...inboxIds(0, PAGE_SIZE),
            ...inboxIds(2 * PAGE_SIZE, 3 * PAGE_SIZE),
        ]);
        await unmount();
    });

    test('that leaves rows on the last loaded page asks for no list, even when it empties a page before it', async () => {
        server.inbox = Array.from({ length: 3 * PAGE_SIZE }, (_, i) => summary(`deep-${i}`, -i));
        const { queryClient, loadMore, move, unmount } = await openInbox();
        await answerLists();
        await loadMore();
        const before = server.listRequests;

        await move(inboxIds(0, PAGE_SIZE + 10), 'Junk');
        await answerAllLists();
        await afterTheRefetchWaits();

        expect(server.listRequests).toBe(before);
        expect(cachedIds(queryClient, INBOX)).toEqual(inboxIds(PAGE_SIZE + 10, 2 * PAGE_SIZE));
        await unmount();
    });
});

describe('a move of more messages than one request takes', () => {
    test('goes in turns of the cap, with one patch and no list refetch', async () => {
        const { queryClient, move, unmount } = await openInbox();
        await answerLists();
        const before = server.listRequests;
        const ids = [FIRST.id, ...Array.from({ length: MAX_BULK_IDS }, (_, i) => `gone-${i}`)];

        await move(ids, 'Junk');
        await answerAllLists();

        expect(server.moveSizes).toEqual([MAX_BULK_IDS, 1]);
        expect(server.listRequests).toBe(before);
        expect(cachedIds(queryClient, INBOX)).toEqual([SECOND.id]);
        await unmount();
    });
});

describe('a move of one row', () => {
    test('refetches the moved message, and leaves another open message and its previews alone', async () => {
        const { queryClient, move, unmount } = await openInbox();
        await answerLists();
        const moved = emailKeys.detail(OWNER, FIRST.id);
        const other = emailKeys.detail(OWNER, SECOND.id);
        const preview = emailKeys.textPreview(OWNER, SECOND.id, 0);
        queryClient.setQueryData(moved, FIRST);
        queryClient.setQueryData(other, SECOND);
        queryClient.setQueryData(preview, { body: '<p>part</p>', mode: 'plaintext' });

        await move([FIRST.id], 'Junk');
        await answerAllLists();

        expect(queryClient.getQueryState(moved)?.isInvalidated).toBe(true);
        expect(queryClient.getQueryState(other)?.isInvalidated).toBe(false);
        expect(queryClient.getQueryState(preview)?.isInvalidated).toBe(false);
        await unmount();
    });
});

describe('a move of messages of which some are in the target already', () => {
    test('takes only the others out of their list and the search', async () => {
        const { queryClient, move, unmount } = await openInbox();
        const inSpam = { ...SECOND, mailbox: 'Junk' };
        server.inJunk.add(SECOND.id);
        await answerLists();
        queryClient.setQueryData(JUNK, { pages: [{ emails: [inSpam], nextCursor: null }], pageParams: [undefined] });
        const search = searchKeys.query({ ownerId: OWNER, q: 'hello' });
        queryClient.setQueryData<SearchResponse>(search, { mail: [FIRST, inSpam], file: [] });

        await move([FIRST.id, SECOND.id], 'Junk');

        expect(cachedIds(queryClient, INBOX)).toEqual([]);
        expect(cachedIds(queryClient, JUNK)).toEqual([FIRST.id, SECOND.id]);
        expect(queryClient.getQueryData<SearchResponse>(search)?.mail.map((e) => e.id)).toEqual([SECOND.id]);
        await unmount();
    });
});

describe('a move into Spam', () => {
    test('shows in Spam when Spam, loaded before the move, opens again', async () => {
        installServer();
        const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
        server.tab = queryClient;
        const spamBefore = await renderHook(() => useEmails('junk'), queryClient);
        await answerAllLists();
        await spamBefore.unmount();

        const inbox = await renderHook(() => useMoveEmails(), queryClient);
        await act(async () => {
            await inbox.latest.mutateAsync({ ids: [FIRST.id], mailbox: 'Junk' });
        });
        await afterTheRefetchWaits();
        await inbox.unmount();

        const spam = await renderHook(() => useEmails('junk'), queryClient);
        await answerAllLists();
        expect(cachedIds(queryClient, JUNK)).toEqual([FIRST.id]);
        await spam.unmount();
    });
});

describe('the list of a folder whose name a URL would cut', () => {
    test.each([
        ['Taxes#2', '/mailbox/Taxes%232'],
        ['Q?A', '/mailbox/Q%3FA'],
        ['100%', '/mailbox/100%25'],
    ])('%p is asked for whole', async (mailbox, path) => {
        installServer();
        const queryClient = new QueryClient();
        const { unmount } = await renderHook(() => useEmails(mailbox), queryClient);
        await settle();
        expect(server.requests).toEqual([`GET ${path}`]);
        await unmount();
    });
});
