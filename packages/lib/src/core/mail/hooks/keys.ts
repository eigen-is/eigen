// The query keys of mail's messages and mailboxes, the invalidations that name what each change makes stale or drops,
// and the patches that write a change into every cached copy of a message: this tab's own before it is sent, and
// another's from the row its event carries. The mail hooks call them for a change of this tab, and the event stream
// when another tab, a mail app or a sync changed mail.

import type { InfiniteData, Query, QueryClient } from '@tanstack/react-query';
import { hashKey } from '@tanstack/react-query';
import { mailboxRouteSegment } from '@workspace/lib/constants/mailboxes';
import type { Email, EmailFlags, EmailSummary } from '@workspace/lib/types/mail';
import type { SearchResponse } from '@workspace/lib/types/search';
import { isEqual } from 'es-toolkit';
import { BURST_MAX_WAIT_MS, debouncePerOwner } from '../../debounce-per-owner';
import { invalidateSearchOwner, searchKeys } from '../../search';

// Longer than the gaps inside a sync's burst of events and between the reads of someone opening one message after
// another, so the reconcile waits for the end of either.
const LIST_RECONCILE_QUIET_MS = 2000;

export const emailKeys = {
    all: ['emails'] as const,
    owner: (ownerId: string) => [...emailKeys.all, ownerId] as const,
    lists: (ownerId: string) => [...emailKeys.owner(ownerId), 'list'] as const,
    // Through `mailboxRouteSegment`, so a canonical-case SSE event ('Sent', 'INBOX') and the sidebar URL it
    // belongs to (/box/sent, /box/inbox) land on the one key.
    list: (ownerId: string, mailbox: string) =>
        [...emailKeys.lists(ownerId), { mailbox: mailboxRouteSegment(mailbox) }] as const,
    details: (ownerId: string) => [...emailKeys.owner(ownerId), 'detail'] as const,
    detail: (ownerId: string, id: string) => [...emailKeys.details(ownerId), id] as const,
    // One attachment's server-rendered preview: the part index identifies it inside the message. Under
    // detail(), so a deleted message and a rewritten draft evict the previews of the parts they had.
    previews: (ownerId: string, messageId: string) =>
        [...emailKeys.detail(ownerId, messageId), 'attachment-preview'] as const,
    textPreview: (ownerId: string, messageId: string, index: number) =>
        [...emailKeys.previews(ownerId, messageId), 'text', index] as const,
    vcardPreview: (ownerId: string, messageId: string, index: number) =>
        [...emailKeys.previews(ownerId, messageId), 'vcard', index] as const,
    emlPreview: (ownerId: string, messageId: string, index: number) =>
        [...emailKeys.previews(ownerId, messageId), 'eml', index] as const,
    icsPreview: (ownerId: string, messageId: string, index: number) =>
        [...emailKeys.previews(ownerId, messageId), 'ics', index] as const,
};

export const mailboxKeys = {
    all: ['mailboxes'] as const,
    owner: (ownerId: string) => [...mailboxKeys.all, ownerId] as const,
    lists: (ownerId: string) => [...mailboxKeys.owner(ownerId), 'list'] as const,
};

// Every change of this tab and every event of the stream. The folder counts and the search are one request each, so
// they refetch once per burst and keep up with a long sync. The patches keep the lists current, so a list refetches
// only to heal one: when a list fetch on its way may have read before the change, or when the caller can't trust the
// cache to page on, such as after a failed change or a patch that emptied a list's last page.
export function invalidateMailChanged(queryClient: QueryClient, ownerId: string, reconcile = false): void {
    refetchCountsSoon(queryClient, ownerId);
    if (reconcile || queryClient.isFetching({ queryKey: emailKeys.lists(ownerId) }) > 0) {
        reconcileListsWhenQuiet(queryClient, ownerId);
    }
}

// A change of this tab still on its way holds both, since a page read before its write would bring its rows back. Its
// answer asks for the counts again, and a reconcile waits for it.
const isChanging = (queryClient: QueryClient, ownerId: string) =>
    queryClient.isMutating({ mutationKey: emailKeys.owner(ownerId) }) > 0;

const refetchCountsSoon = debouncePerOwner(
    (queryClient, ownerId) => {
        if (isChanging(queryClient, ownerId)) return;
        queryClient.invalidateQueries({ queryKey: mailboxKeys.lists(ownerId) });
        invalidateSearchOwner(queryClient, ownerId);
    },
    250,
    BURST_MAX_WAIT_MS,
);

// A list fetch on its way may have read before a change, so it is cancelled and asked again, a first load too: a refetch
// that waits for quiet can't keep one from ever landing.
const reconcileListsWhenQuiet = debouncePerOwner((queryClient, ownerId) => {
    if (isChanging(queryClient, ownerId)) {
        reconcileListsWhenQuiet(queryClient, ownerId);
        return;
    }
    const queryKey = emailKeys.lists(ownerId);
    void queryClient.cancelQueries({ queryKey }).then(() => queryClient.invalidateQueries({ queryKey }));
}, LIST_RECONCILE_QUIET_MS);

// Only the messages a change named, previews included, so an open message and the previews of others stay.
export function invalidateEmailDetails(queryClient: QueryClient, ownerId: string, ids: readonly string[]): void {
    queryClient.invalidateQueries(detailsOf(ownerId, ids));
}

// A deleted message's previews go with it, or an id seen again would show the parts it had. A copy on screen stays
// until it closes: TanStack fetches a removed query on screen again, and the server answers 404.
export function removeEmailDetails(queryClient: QueryClient, ownerId: string, ids: readonly string[]): void {
    queryClient.removeQueries({ ...detailsOf(ownerId, ids), type: 'inactive' });
}

// A move or delete takes the messages out of every list; a flag change sets them on each copy.
export type EmailPatch = 'remove' | Partial<EmailFlags>;

// One pass over every loaded page of every list and the search results, since a message may sit in any of them, and
// for a flag change over the open messages too. What doesn't change keeps its reference, so nothing renders again, and
// a query that doesn't change isn't set: TanStack marks set data fresh, which would drop a reload that was due. Says
// whether it emptied a list's last page.
export function patchEmails(
    queryClient: QueryClient,
    ownerId: string,
    ids: readonly string[],
    patch: EmailPatch,
): boolean {
    const named = new Set<unknown>(ids);
    const patchRows = <T extends EmailSummary>(rows: T[]): T[] => {
        if (!rows.some((e) => named.has(e.id))) return rows;
        if (patch === 'remove') return rows.filter((e) => !named.has(e.id));
        const next = rows.map((e) => (named.has(e.id) ? withFlags(e, patch) : e));
        return next.some((e, i) => e !== rows[i]) ? next : rows;
    };
    let emptied = false;
    queryClient.setQueriesData<InfiniteData<EmailSummary[]>>({ queryKey: emailKeys.lists(ownerId) }, (data) => {
        if (!data) return undefined;
        const pages = data.pages.map(patchRows);
        if (pages.every((page, i) => page === data.pages[i])) return undefined;
        const next = { ...data, pages };
        emptied ||= emptiesLastPage(data, next);
        return next;
    });
    queryClient.setQueriesData<SearchResponse>({ queryKey: searchKeys.owner(ownerId) }, (data) => {
        if (!data) return undefined;
        const mail = patchRows(data.mail);
        return mail === data.mail ? undefined : { ...data, mail };
    });
    if (patch !== 'remove') patchDetailFlags(queryClient, ownerId, ids, patch);
    return emptied;
}

// A message as it is after a change elsewhere, from the stream. It leaves every other list, and its own takes it at
// its place in the server's order, but only among the loaded rows or at the end of a list that ended, so every page
// still ends where the server's would. A search hit takes it in place, and the cached message its flags. Says whether
// it emptied a list's last page.
export function upsertEmail(queryClient: QueryClient, ownerId: string, row: EmailSummary): boolean {
    const own = hashKey(emailKeys.list(ownerId, row.mailbox));
    let emptied = false;
    for (const query of queryClient.getQueryCache().findAll({ queryKey: emailKeys.lists(ownerId) })) {
        queryClient.setQueryData<InfiniteData<EmailSummary[]>>(query.queryKey, (data) => {
            const next = data && (query.queryHash === own ? placeRow(data, row) : withoutRow(data, row.id));
            emptied ||= emptiesLastPage(data, next);
            return next;
        });
    }
    queryClient.setQueriesData<SearchResponse>({ queryKey: searchKeys.owner(ownerId) }, (data) => {
        const hit = data?.mail.findIndex((e) => e.id === row.id) ?? -1;
        if (!data || hit < 0 || isEqual(data.mail[hit], row)) return undefined;
        return { ...data, mail: data.mail.with(hit, row) };
    });
    const { isRead, isFlagged, isDraft, isReplied } = row;
    patchDetailFlags(queryClient, ownerId, [row.id], { isRead, isFlagged, isDraft, isReplied });
    return emptied;
}

// The list's paging reads an empty last page as its end, so a patch that empties one hides the server's next page.
// The server's own empty page had no rows to lose.
function emptiesLastPage(
    data: InfiniteData<EmailSummary[]> | undefined,
    next: InfiniteData<EmailSummary[]> | undefined,
): boolean {
    return data?.pages.at(-1)?.length !== 0 && next?.pages.at(-1)?.length === 0;
}

function patchDetailFlags(
    queryClient: QueryClient,
    ownerId: string,
    ids: readonly string[],
    flags: Partial<EmailFlags>,
): void {
    const at = emailKeys.details(ownerId).length;
    const named = new Set<unknown>(ids);
    const isDetail = (query: Query) => query.queryKey.length === at + 1 && named.has(query.queryKey[at]);
    queryClient.setQueriesData<Email>({ queryKey: emailKeys.details(ownerId), predicate: isDetail }, (email) => {
        if (!email) return undefined;
        const next = withFlags(email, flags);
        return next === email ? undefined : next;
    });
}

function withoutRow(data: InfiniteData<EmailSummary[]>, id: string): InfiniteData<EmailSummary[]> | undefined {
    const pages = data.pages.map((page) => (page.some((e) => e.id === id) ? page.filter((e) => e.id !== id) : page));
    return pages.some((page, i) => page !== data.pages[i]) ? { ...data, pages } : undefined;
}

// Only an empty last page ends a list, as the list's own paging reads it.
function placeRow(data: InfiniteData<EmailSummary[]>, row: EmailSummary): InfiniteData<EmailSummary[]> | undefined {
    const current = data.pages.flat().find((e) => e.id === row.id);
    if (current && isEqual(current, row)) return undefined;
    const pages = [...(withoutRow(data, row.id) ?? data).pages];
    const isOlder = (e: EmailSummary) => sortsBefore(row, e);
    let page = pages.findIndex((rows) => rows.some(isOlder));
    if (page < 0) {
        if (pages.at(-1)?.length !== 0) return current ? { ...data, pages } : undefined;
        page = Math.max(0, pages.length - 2);
    }
    const at = pages[page].findIndex(isOlder);
    pages[page] = at < 0 ? [...pages[page], row] : pages[page].toSpliced(at, 0, row);
    return { ...data, pages };
}

// The server's order: newest received first, then the greater id.
function sortsBefore(a: EmailSummary, b: EmailSummary): boolean {
    const newer = a.receivedAt.getTime() - b.receivedAt.getTime();
    return newer > 0 || (newer === 0 && a.id > b.id);
}

function detailsOf(ownerId: string, ids: readonly string[]) {
    const at = emailKeys.details(ownerId).length;
    const named = new Set<unknown>(ids);
    return { queryKey: emailKeys.details(ownerId), predicate: (query: Query) => named.has(query.queryKey[at]) };
}

function withFlags<T extends EmailSummary>(email: T, flags: Partial<EmailFlags>): T {
    const next = { ...email, ...flags };
    const same =
        next.isRead === email.isRead &&
        next.isFlagged === email.isFlagged &&
        next.isDraft === email.isDraft &&
        next.isReplied === email.isReplied;
    return same ? email : next;
}
