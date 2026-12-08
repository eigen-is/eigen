// An optimistic read must survive every order in which the inbox list and the write can land. A fake server holds
// each message's read flag, answers a list request with the flags as they stood when it was sent, and answers a read
// only when the test commits and acknowledges it. Every script ends with all requests answered and checks that the
// cached row says what the server says. A read sets the search hit and the open message, then asks for the list once
// the changes go quiet, and never for the open message. A move of more messages than a request takes goes in turns. A move of every row is
// one request, its emptied list fills again from the server, and a refused one puts the rows back with one error, as
// does the part of one the server could not move. A move into Spam shows there when Spam, loaded before the move,
// opens again. Mail that arrives while the list loads shows once it loads, and waits while a change is on its way. A
// delete for good of the open message never asks for it again. A load-more while the list refetches joins that
// refetch, a cancelled refetch asks for no further page, and a search answer on its way when a move patches the
// results doesn't bring the moved row back.
import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';
import type { InfiniteData } from '@tanstack/react-query';
import { QueryClient } from '@tanstack/react-query';
import { MAX_BULK_MESSAGE_IDS } from '@workspace/lib/constants/mail';
import type { EmailSummary } from '@workspace/lib/types/mail';
import type { SearchResponse } from '@workspace/lib/types/search';
import { SSEventType } from '@workspace/lib/types/sse';
import { BURST_MAX_WAIT_MS } from '../../../../core/debounce-per-owner';
import { emailKeys } from '../../../../core/mail/hooks/keys';
import { searchKeys } from '../../../../core/search';
import { renderHook } from '../../../render-hook';
import { installTransferHarness, OWNER, toasts } from '../../../transfer-harness';

installTransferHarness();

const { act } = await import('react');
const { useDeleteEmails, useEmail, useEmails, useMoveEmails, useSetEmailFlags } = await import(
    '../../../../core/mail/hooks/use-emails'
);
const { handleMailSSEvent } = await import('../../../../core/mail/sse-handlers');

function summary(id: string): EmailSummary {
    return {
        id,
        filename: `${id}.eml`,
        subject: 'Hello',
        fromShort: 'Bob',
        fromAddress: 'bob@example.com',
        toShort: 'Me',
        toAddress: 'me@example.com',
        recipientsAll: 'me@example.com',
        textShort: '',
        date: new Date(0),
        receivedAt: new Date(0),
        isRead: false,
        isFlagged: false,
        isDraft: false,
        isReplied: false,
        hasAttachments: false,
        mailbox: 'INBOX',
        size: 1,
    };
}

const FIRST = summary('msg-1');
const SECOND = summary('msg-2');
const LATE = summary('msg-3');
const INBOX = emailKeys.list(OWNER, 'inbox');
const JUNK = emailKeys.list(OWNER, 'junk');

type Write = { ids: string[]; commit: () => void; ack: () => void; fail: () => void };

// The server's flags, moves and inbox, the list requests waiting for an answer, the reads waiting to be stored or
// answered, and every request but a list's.
const server = {
    read: new Map<string, boolean>(),
    inJunk: new Set<string>(),
    inbox: [FIRST, SECOND],
    refuseMoves: false,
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
    server.read.clear();
    server.inJunk.clear();
    server.inbox = [FIRST, SECOND];
    server.refuseMoves = false;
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
                const rows = server.inbox
                    .filter((e) => server.inJunk.has(e.id) === (list === 'junk'))
                    .map((e) => ({ ...e, isRead: server.read.get(e.id) ?? false }));
                return new Promise<Response>((resolve) => server.waitingLists.push(() => resolve(Response.json(rows))));
            }
            server.requests.push(`${method} ${new URL(url).pathname.replace(`/mail/${OWNER}`, '')}`);
            if (method === 'PUT' && url.endsWith('/message/move')) {
                if (server.refuseMoves) return Response.json({ message: 'refused' }, { status: 500 });
                const { ids }: { ids: string[] } = JSON.parse(String(init?.body));
                server.moveSizes.push(ids.length);
                for (const id of ids) if (!server.stuck.has(id)) server.inJunk.add(id);
                const failed = ids.filter((id) => server.stuck.has(id)).map((id) => ({ id, message: 'stuck' }));
                return Response.json({ failed });
            }
            if (method === 'POST' && url.endsWith('/message/delete')) {
                const { ids }: { ids: string[] } = JSON.parse(String(init?.body));
                server.inbox = server.inbox.filter((e) => !ids.includes(e.id));
                return Response.json({ failed: [] });
            }
            const opened = server.inbox.find((e) => url.endsWith(`/message/${e.id}`));
            if (method === 'GET' && opened) return Response.json(opened);
            if (method === 'PUT' && url.endsWith('/message/flags')) {
                const { ids, read }: { ids: string[]; read: boolean } = JSON.parse(String(init?.body));
                return new Promise<Response>((resolve) =>
                    server.writes.push({
                        ids,
                        commit: () => {
                            for (const id of ids) server.read.set(id, read);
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
        .getQueryData<InfiniteData<EmailSummary[]>>(key)
        ?.pages.flat()
        .map((e) => e.id);
}

function cachedIsRead(queryClient: QueryClient, id: string): boolean | undefined {
    const data = queryClient.getQueryData<InfiniteData<EmailSummary[]>>(INBOX);
    return data?.pages.flat().find((e) => e.id === id)?.isRead;
}

function arrive(queryClient: QueryClient, email: EmailSummary): void {
    const mail = { messageId: email.id, mailbox: email.mailbox, email };
    handleMailSSEvent({ type: SSEventType.MAIL_RECEIVED, mail }, queryClient, OWNER);
}

async function openMessage() {
    installServer();
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const { latest, unmount } = await renderHook(
        () => ({ open: useEmail(FIRST.id), remove: useDeleteEmails() }),
        queryClient,
    );
    await settle();
    return { queryClient, latest, unmount };
}

async function openInbox() {
    installServer();
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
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
    return { queryClient, latest, markRead, move, unmount };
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

    test('marking read sends one flags request and asks for the list once', async () => {
        const { queryClient, markRead, unmount } = await openInbox();
        await answerLists();
        const before = server.listRequests;

        await markRead(FIRST);
        await storeAndAnswer(nextWrite());
        await answerAllLists();

        expect(server.listRequests).toBe(before + 1);
        expect(server.requests).toEqual(['PUT /message/flags']);
        expect(cachedIsRead(queryClient, FIRST.id)).toBe(true);
        await unmount();
    });

    test('marking read asks for no list page until the changes go quiet, then once', async () => {
        const { queryClient, markRead, unmount } = await openInbox();
        await answerLists();
        const before = server.listRequests;

        await markRead(FIRST);
        const write = nextWrite();
        write.commit();
        write.ack();
        await settle();
        await act(async () => {
            jest.advanceTimersByTime(1000);
        });
        await settle();
        expect(server.listRequests).toBe(before);

        await afterTheRefetchWaits();
        await answerAllLists();
        expect(server.listRequests).toBe(before + 1);
        expect(cachedIsRead(queryClient, FIRST.id)).toBe(true);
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

    test('while a change of this tab is on its way waits for its answer', async () => {
        const { queryClient, markRead, unmount } = await openInbox();
        await answerLists();
        await markRead(FIRST);
        const before = server.listRequests;

        arrive(queryClient, LATE);
        await afterTheRefetchWaits();
        expect(server.listRequests).toBe(before);

        await storeAndAnswer(nextWrite());
        await answerAllLists();
        expect(server.listRequests).toBe(before + 1);
        await unmount();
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
            const mail = { messageId: FIRST.id, mailbox: FIRST.mailbox };
            handleMailSSEvent({ type: SSEventType.MAIL_DELETED, mail }, queryClient, OWNER);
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

describe('a move of every row', () => {
    test('is one request, asks for no message first, and the emptied list fills again from the server', async () => {
        const { queryClient, move, unmount } = await openInbox();
        await answerLists();
        // Mail that arrives while the move is on its way, beyond what the list had loaded.
        server.inbox = [LATE, FIRST, SECOND];

        await move([FIRST.id, SECOND.id], 'Junk');
        await answerAllLists();

        expect(server.requests).toEqual(['PUT /message/move']);
        expect(cachedIds(queryClient, INBOX)).toEqual([LATE.id]);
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

        await move([FIRST.id, SECOND.id], 'Junk');
        await answerAllLists();

        expect(cachedIds(queryClient, INBOX)).toEqual([SECOND.id]);
        expect(toasts).toEqual(["error: 1 of 2 messages couldn't be moved"]);
        await unmount();
    });
});

describe('a move of more messages than one request takes', () => {
    test('goes in turns of the cap, with one patch and one refetch', async () => {
        const { queryClient, move, unmount } = await openInbox();
        await answerLists();
        const before = server.listRequests;
        const ids = [FIRST.id, ...Array.from({ length: MAX_BULK_MESSAGE_IDS }, (_, i) => `gone-${i}`)];

        await move(ids, 'Junk');
        await answerAllLists();

        expect(server.moveSizes).toEqual([MAX_BULK_MESSAGE_IDS, 1]);
        expect(server.listRequests).toBe(before + 1);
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

describe('a move into Spam', () => {
    test('shows in Spam when Spam, loaded before the move, opens again', async () => {
        installServer();
        const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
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
