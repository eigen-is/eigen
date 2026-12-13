// A mail event carries the changed message's row, so the tab writes it into its cached lists, search hits and open
// message, and fetches no list page for it: a sync or a bulk change can send many of them. The folder counts and
// the search refetch once per burst, and at least every 5 s during a long one. A moved message refetches only its own
// open copy, and a deleted one leaves every list and takes its part previews with it. A stream that empties the loaded
// rows leaves a list that still pages on to the server's next rows, and the echo of this tab's own change sets nothing.
// An event reaches the caches of the account it names, such as a team's, and no other's. The event of a whole
// account names no message: its lists, counts, search and open message are asked again once per burst, a
// stream of them that never pauses still refetches, and never while this tab's own write is on its way.
import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';
import type { InfiniteData } from '@tanstack/react-query';
import { InfiniteQueryObserver, MutationObserver, QueryClient, QueryObserver } from '@tanstack/react-query';
import { MAILBOX_ARCHIVE, MAILBOX_INBOX } from '@workspace/lib/constants/mailboxes';
import type { EmailSummary, MailboxPage, MailPageCursor } from '@workspace/lib/types/mail';
import type { SearchResponse } from '@workspace/lib/types/search';
import type { SSEventMailChanged } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import { BURST_MAX_WAIT_MS } from '../../../core/debounce-per-owner';
import { homeKeys } from '../../../core/home';
import { emailKeys, mailboxKeys, patchEmails } from '../../../core/mail/hooks/keys';
import { handleMailSSEvent } from '../../../core/mail/sse-handlers';
import { searchKeys } from '../../../core/search';
import { mailRow } from '../../mail-row';

const OWNER = 'owner-1';
const TEAM = 'team_1';
const INBOX = emailKeys.list(OWNER, MAILBOX_INBOX);
const PAGE_SIZE = 200;
const PAGES = 20;

beforeEach(() => {
    jest.useFakeTimers();
});
afterEach(() => {
    jest.useRealTimers();
});

// Runs the timers due within `ms` and lets the fetches they start answer.
async function advance(ms: number): Promise<void> {
    jest.advanceTimersByTime(ms);
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
}

function changed(
    queryClient: QueryClient,
    type: SSEventMailChanged['type'],
    email: EmailSummary,
    ownerId = OWNER,
): void {
    handleMailSSEvent({ type, ownerId, email }, queryClient);
}

// The inbox as the server pages it, newest first and one message a second apart.
const inboxRow = (n: number) =>
    mailRow(`inbox-${String(n).padStart(5, '0')}`, { receivedAt: new Date((1e6 - n) * 1000) });

// An open inbox with its first `loaded` pages, counting each page the server is asked for from then on. The server
// leaves out the messages in `gone`.
async function openInbox(queryClient: QueryClient, loaded = PAGES) {
    const asked = { pages: 0 };
    const gone = new Set<string>();
    const observer = new InfiniteQueryObserver<
        MailboxPage,
        Error,
        InfiniteData<MailboxPage>,
        readonly unknown[],
        MailPageCursor | undefined
    >(queryClient, {
        queryKey: INBOX,
        queryFn: async ({ pageParam }) => {
            asked.pages++;
            const rows = Array.from({ length: PAGES * PAGE_SIZE }, (_, i) => inboxRow(i)).filter(
                (e) => !gone.has(e.id),
            );
            const start = pageParam ? rows.findIndex((e) => e.id === pageParam.beforeId) + 1 : 0;
            const emails = rows.slice(start, start + PAGE_SIZE);
            const last = emails[PAGE_SIZE - 1];
            const nextCursor =
                start + PAGE_SIZE < rows.length
                    ? { beforeReceivedAt: last.receivedAt.getTime(), beforeId: last.id }
                    : null;
            return { emails, nextCursor };
        },
        initialPageParam: undefined,
        getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
        staleTime: 60_000,
    });
    const close = observer.subscribe(() => {});
    await advance(0);
    for (let page = 1; page < loaded; page++) {
        void observer.fetchNextPage();
        await advance(0);
    }
    asked.pages = 0;
    return { asked, gone, observer, close };
}

function counting(queryClient: QueryClient, key: readonly unknown[]): { count: number } {
    const counted = { count: 0 };
    const invalidate = queryClient.invalidateQueries.bind(queryClient);
    queryClient.invalidateQueries = (filters) => {
        if (JSON.stringify(filters?.queryKey) === JSON.stringify(key)) counted.count++;
        return invalidate(filters);
    };
    return counted;
}

function listIds(queryClient: QueryClient, key: readonly unknown[] = INBOX): string[] {
    return (
        queryClient
            .getQueryData<InfiniteData<MailboxPage>>(key)
            ?.pages.flatMap((page) => page.emails)
            .map((e) => e.id) ?? []
    );
}

describe('a steady stream of mail changes', () => {
    test('fetches no list page, during it or after, and refetches the counts every 5 s', async () => {
        const queryClient = new QueryClient();
        const { asked, close } = await openInbox(queryClient);
        const counts = counting(queryClient, mailboxKeys.lists(OWNER));

        // Thirty seconds of a mail app at work: a message filed into the inbox, one filed out, one read, every 200 ms.
        for (let tick = 0; tick < 150; tick++) {
            changed(queryClient, SSEventType.MAIL_MOVED, { ...inboxRow(tick), mailbox: MAILBOX_ARCHIVE });
            const arrived = mailRow(`new-${tick}`, { receivedAt: new Date(2e9 + tick * 1000) });
            changed(queryClient, SSEventType.MAIL_MOVED, arrived);
            changed(queryClient, SSEventType.MAIL_FLAGS_CHANGED, { ...inboxRow(1000 + tick), isRead: true });
            await advance(200);
        }

        expect(counts.count).toBeGreaterThanOrEqual(5);
        expect(counts.count).toBeLessThanOrEqual(7);
        expect(listIds(queryClient).slice(0, 2)).toEqual(['new-149', 'new-148']);
        expect(listIds(queryClient)).not.toContain(inboxRow(0).id);

        await advance(BURST_MAX_WAIT_MS);
        expect(asked.pages).toBe(0);
        close();
    });
});

describe('a stream that empties the loaded rows', () => {
    test('asks for no page by itself, and leaves a list that loads the next one', async () => {
        const queryClient = new QueryClient();
        const { asked, gone, observer, close } = await openInbox(queryClient, 1);

        for (let n = 0; n < PAGE_SIZE; n++) {
            gone.add(inboxRow(n).id);
            handleMailSSEvent(
                { type: SSEventType.MAIL_DELETED, ownerId: OWNER, messageId: inboxRow(n).id },
                queryClient,
            );
        }
        expect(listIds(queryClient)).toEqual([]);
        await advance(BURST_MAX_WAIT_MS);
        expect(asked.pages).toBe(0);

        expect(observer.getCurrentResult().hasNextPage).toBe(true);
        void observer.fetchNextPage();
        await advance(0);
        expect(asked.pages).toBe(1);
        expect(listIds(queryClient)[0]).toBe(inboxRow(PAGE_SIZE).id);
        close();
    });
});

describe('an event with a row', () => {
    test('of a flag change sets the list row, the search hit and the cached message, and fetches none', () => {
        const queryClient = new QueryClient();
        const row = mailRow('msg-1');
        const search = searchKeys.query({ ownerId: OWNER, q: 'hello' });
        const pages = [{ emails: [row], nextCursor: null }];
        queryClient.setQueryData<InfiniteData<MailboxPage>>(INBOX, { pages, pageParams: [undefined] });
        queryClient.setQueryData<SearchResponse>(search, { mail: [row], file: [] });
        queryClient.setQueryData(emailKeys.detail(OWNER, row.id), row);

        changed(queryClient, SSEventType.MAIL_FLAGS_CHANGED, { ...row, isRead: true });

        expect(queryClient.getQueryData<InfiniteData<MailboxPage>>(INBOX)?.pages[0].emails[0].isRead).toBe(true);
        expect(queryClient.getQueryData<SearchResponse>(search)?.mail[0].isRead).toBe(true);
        expect(queryClient.getQueryData<EmailSummary>(emailKeys.detail(OWNER, row.id))?.isRead).toBe(true);
        expect(queryClient.getQueryState(emailKeys.detail(OWNER, row.id))?.isInvalidated).toBe(false);
    });

    test('of a move refetches the moved message, not the previews of another', () => {
        const queryClient = new QueryClient();
        const moved = emailKeys.detail(OWNER, 'msg-1');
        const other = emailKeys.textPreview(OWNER, 'msg-2', 0);
        queryClient.setQueryData(moved, mailRow('msg-1'));
        queryClient.setQueryData(other, { body: '<p>part</p>', mode: 'plaintext' });

        changed(queryClient, SSEventType.MAIL_MOVED, mailRow('msg-1', { mailbox: MAILBOX_ARCHIVE }));

        expect(queryClient.getQueryState(moved)?.isInvalidated).toBe(true);
        expect(queryClient.getQueryState(other)?.isInvalidated).toBe(false);
    });

    test('of an open message read elsewhere does not fetch it again', async () => {
        const queryClient = new QueryClient();
        let fetches = 0;
        const observer = new QueryObserver(queryClient, {
            queryKey: emailKeys.detail(OWNER, 'msg-1'),
            queryFn: async () => {
                fetches++;
                return mailRow('msg-1');
            },
            staleTime: Infinity,
        });
        const close = observer.subscribe(() => {});
        await advance(0);

        changed(queryClient, SSEventType.MAIL_FLAGS_CHANGED, mailRow('msg-1', { isRead: true }));
        await advance(BURST_MAX_WAIT_MS);

        expect(fetches).toBe(1);
        expect(observer.getCurrentResult().data?.isRead).toBe(true);
        close();
    });
});

describe("an echo of this tab's own flag change", () => {
    // A select-all "mark read" of thousands of rows gets one event back for each, and each must cost nothing.
    test.each([OWNER, TEAM])('sets nothing in %s: the list keeps its data and tells nobody', (ownerId) => {
        const queryClient = new QueryClient();
        const inbox = emailKeys.list(ownerId, MAILBOX_INBOX);
        const ids = ['msg-1', 'msg-2'];
        const pages = [{ emails: ids.map((id) => mailRow(id)), nextCursor: null }];
        queryClient.setQueryData<InfiniteData<MailboxPage>>(inbox, { pages, pageParams: [undefined] });
        patchEmails(queryClient, ownerId, ids, { isRead: true });
        const patched = queryClient.getQueryData(inbox);
        let notified = 0;
        const stop = queryClient.getQueryCache().subscribe((event) => {
            if (event.type === 'updated' && event.action.type === 'success') notified++;
        });

        for (const id of ids) {
            changed(queryClient, SSEventType.MAIL_FLAGS_CHANGED, mailRow(id, { isRead: true }), ownerId);
        }

        expect(queryClient.getQueryData(inbox)).toBe(patched);
        expect(notified).toBe(0);
        stop();
    });
});

describe('an event that patches a query due for a reload', () => {
    // What a reconnect or a reconcile does to a list nobody shows: mark it, fetch nothing.
    test('leaves a list marked stale stale', async () => {
        const queryClient = new QueryClient();
        const archive = emailKeys.list(OWNER, MAILBOX_ARCHIVE);
        const pages = [{ emails: [mailRow('b', { mailbox: MAILBOX_ARCHIVE })], nextCursor: null }];
        queryClient.setQueryData<InfiniteData<MailboxPage>>(archive, { pages, pageParams: [undefined] });
        await queryClient.invalidateQueries();
        const updatedAt = queryClient.getQueryState(archive)?.dataUpdatedAt;

        changed(queryClient, SSEventType.MAIL_MOVED, mailRow('n', { mailbox: MAILBOX_ARCHIVE }));

        expect(listIds(queryClient, archive)).toEqual(['n', 'b']);
        expect(queryClient.getQueryState(archive)?.isInvalidated).toBe(true);
        expect(queryClient.getQueryState(archive)?.dataUpdatedAt).toBe(updatedAt);
    });

    test('leaves a closed message a move marked stale stale after a later flag change', () => {
        const queryClient = new QueryClient();
        const detail = emailKeys.detail(OWNER, 'msg-1');
        queryClient.setQueryData(detail, mailRow('msg-1'));
        changed(queryClient, SSEventType.MAIL_MOVED, mailRow('msg-1', { mailbox: MAILBOX_ARCHIVE }));

        changed(
            queryClient,
            SSEventType.MAIL_FLAGS_CHANGED,
            mailRow('msg-1', { mailbox: MAILBOX_ARCHIVE, isRead: true }),
        );

        expect(queryClient.getQueryData<EmailSummary>(detail)?.isRead).toBe(true);
        expect(queryClient.getQueryState(detail)?.isInvalidated).toBe(true);
    });

    test('leaves a search marked stale stale', async () => {
        const queryClient = new QueryClient();
        const search = searchKeys.query({ ownerId: OWNER, q: 'hello' });
        queryClient.setQueryData<SearchResponse>(search, { mail: [mailRow('msg-1')], file: [] });
        await queryClient.invalidateQueries();

        changed(queryClient, SSEventType.MAIL_FLAGS_CHANGED, mailRow('msg-1', { isRead: true }));

        expect(queryClient.getQueryData<SearchResponse>(search)?.mail[0].isRead).toBe(true);
        expect(queryClient.getQueryState(search)?.isInvalidated).toBe(true);
    });
});

describe('a delete', () => {
    test('takes the message out of every list and the search results', () => {
        const queryClient = new QueryClient();
        const row = mailRow('msg-1');
        const search = searchKeys.query({ ownerId: OWNER, q: 'hello' });
        const pages = [{ emails: [row, mailRow('msg-2')], nextCursor: null }];
        queryClient.setQueryData<InfiniteData<MailboxPage>>(INBOX, { pages, pageParams: [undefined] });
        queryClient.setQueryData<SearchResponse>(search, { mail: [row], file: [] });

        handleMailSSEvent({ type: SSEventType.MAIL_DELETED, ownerId: OWNER, messageId: row.id }, queryClient);

        expect(listIds(queryClient)).toEqual(['msg-2']);
        expect(queryClient.getQueryData<SearchResponse>(search)?.mail).toEqual([]);
    });

    // A part preview is the message's own cache: a reopened id must not show the part the deleted message had.
    test('takes its part previews with it', () => {
        const queryClient = new QueryClient();
        const key = emailKeys.textPreview(OWNER, 'msg-1', 0);
        queryClient.setQueryData(key, { body: '<p>old</p>', mode: 'plaintext' });

        handleMailSSEvent({ type: SSEventType.MAIL_DELETED, ownerId: OWNER, messageId: 'msg-1' }, queryClient);

        expect(queryClient.getQueryData(key)).toBeUndefined();
    });
});

describe('an event of a team mailbox', () => {
    test("sets the team's caches and refetches its counts, and leaves the user's own", async () => {
        const queryClient = new QueryClient();
        const teamInbox = emailKeys.list(TEAM, MAILBOX_INBOX);
        for (const key of [INBOX, teamInbox]) {
            const pages = [{ emails: [mailRow('msg-1')], nextCursor: null }];
            queryClient.setQueryData<InfiniteData<MailboxPage>>(key, { pages, pageParams: [undefined] });
        }
        const keys = [mailboxKeys.lists(OWNER), homeKeys.size(OWNER), mailboxKeys.lists(TEAM)];
        for (const key of keys) queryClient.setQueryData(key, []);

        changed(queryClient, SSEventType.MAIL_RECEIVED, mailRow('msg-2'), TEAM);
        handleMailSSEvent({ type: SSEventType.MAIL_DELETED, ownerId: TEAM, messageId: 'msg-1' }, queryClient);
        await advance(BURST_MAX_WAIT_MS);

        expect(listIds(queryClient, teamInbox)).toEqual(['msg-2']);
        expect(listIds(queryClient)).toEqual(['msg-1']);
        expect(keys.map((key) => queryClient.getQueryState(key)?.isInvalidated)).toEqual([false, false, true]);
    });
});

describe('an event of a whole account', () => {
    const accountChanged = (queryClient: QueryClient) =>
        handleMailSSEvent({ type: SSEventType.MAIL_ACCOUNT_CHANGED, ownerId: OWNER }, queryClient);

    test('refetches each loaded page once, the counts, the search, the home size and the open message', async () => {
        const queryClient = new QueryClient();
        const { asked, gone, close } = await openInbox(queryClient, 3);
        const keys = [
            mailboxKeys.lists(OWNER),
            searchKeys.query({ ownerId: OWNER, q: 'hello' }),
            homeKeys.size(OWNER),
            emailKeys.detail(OWNER, 'msg-1'),
        ];
        for (const key of keys) queryClient.setQueryData(key, []);
        gone.add(inboxRow(0).id);

        for (let i = 0; i < 4; i++) accountChanged(queryClient);
        await advance(BURST_MAX_WAIT_MS);

        expect(asked.pages).toBe(3);
        expect(listIds(queryClient)).not.toContain(inboxRow(0).id);
        expect(keys.map((key) => queryClient.getQueryState(key)?.isInvalidated)).toEqual([true, true, true, true]);
        close();
    });

    // An undone move of a large batch puts its rows back only through this refetch.
    test('refetches the lists as soon as the burst is over', async () => {
        const queryClient = new QueryClient();
        const { asked, close } = await openInbox(queryClient, 1);
        accountChanged(queryClient);
        await advance(300);
        expect(asked.pages).toBe(1);
        close();
    });

    test('that keeps coming still refetches the lists, no more often than its longest wait', async () => {
        const queryClient = new QueryClient();
        const { asked, close } = await openInbox(queryClient, 1);

        for (let waited = 0; waited < 3 * BURST_MAX_WAIT_MS; waited += 100) {
            accountChanged(queryClient);
            await advance(100);
        }

        expect(asked.pages).toBeGreaterThanOrEqual(2);
        expect(asked.pages).toBeLessThanOrEqual(3);
        close();
    });

    test("refetches nothing while this tab's own write waits for its answer, and once it is answered", async () => {
        const queryClient = new QueryClient();
        const { asked, close } = await openInbox(queryClient, 1);
        let answer = () => {};
        const write = new MutationObserver(queryClient, {
            mutationKey: emailKeys.owner(OWNER),
            mutationFn: () => new Promise<void>((resolve) => (answer = resolve)),
        });
        void write.mutate();
        accountChanged(queryClient);
        await advance(2 * BURST_MAX_WAIT_MS);
        expect(asked.pages).toBe(0);

        answer();
        await advance(0);
        await advance(BURST_MAX_WAIT_MS);
        expect(asked.pages).toBe(1);
        close();
    });

    test('keeps a deleted message that is open on screen', async () => {
        const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        let deleted = false;
        const observer = new QueryObserver(queryClient, {
            queryKey: emailKeys.detail(OWNER, 'msg-1'),
            queryFn: async () => {
                if (deleted) throw new Error('404');
                return mailRow('msg-1');
            },
            staleTime: Infinity,
        });
        const close = observer.subscribe(() => {});
        await advance(0);

        deleted = true;
        accountChanged(queryClient);
        await advance(BURST_MAX_WAIT_MS);

        expect(observer.getCurrentResult()).toMatchObject({ isError: true, data: { id: 'msg-1' } });
        close();
    });
});
