// The query keys of mail's messages and mailboxes, the invalidations that name what each change makes stale or drops,
// and the patches that write a change into every cached copy of a message: this tab's own before it is sent, and
// another's from the row its event carries. The mail hooks call them for a change of this tab, and the event stream
// when another tab, a mail app or a sync changed mail.

import type { InfiniteData, Query, QueryClient } from '@tanstack/react-query';
import { hashKey } from '@tanstack/react-query';
import { mailboxRouteSegment } from '@workspace/lib/constants/mailboxes';
import type { Email, EmailFlags, EmailSummary, MailboxPage, MailPageCursor } from '@workspace/lib/types/mail';
import type { SearchResponse } from '@workspace/lib/types/search';
import { isEqual, pick } from 'es-toolkit';
import { patchCached } from '../../bulk';
import { debouncePerOwner, oncePerBurst } from '../../debounce-per-owner';
import { invalidateSearchOwner, searchKeys } from '../../search';

// Longer than the gaps inside a sync's burst of events and between the reads of someone opening one message after
// another, so the reconcile waits for the end of either.
const LIST_RECONCILE_QUIET_MS = 2000;

const FLAGS = ['isRead', 'isFlagged', 'isDraft', 'isReplied'] as const satisfies readonly (keyof EmailFlags)[];

export const emailKeys = {
    all: ['emails'] as const,
    owner: (ownerId: string) => [...emailKeys.all, ownerId] as const,
    lists: (ownerId: string) => [...emailKeys.owner(ownerId), 'list'] as const,
    // Through `mailboxRouteSegment`, so a canonical-case SSE event ('Sent', 'INBOX') and the sidebar URL it
    // belongs to (/sent, /inbox) land on the one key.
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
    // A folder delete's mutation key, never the message writes' key, which holds every list refetch until it settles.
    deletes: (ownerId: string) => [...mailboxKeys.owner(ownerId), 'delete'] as const,
};

// The counts and the search refetch once per burst. The patches keep the lists current, so they reconcile only when a
// list fetch on its way may have read before the change, or when the caller asks, as a failed change does.
export function invalidateMailChanged(queryClient: QueryClient, ownerId: string, reconcile = false): void {
    refetchCountsSoon(queryClient, ownerId);
    if (reconcile || queryClient.isFetching({ queryKey: emailKeys.lists(ownerId) }) > 0) {
        reconcileListsWhenQuiet(queryClient, ownerId);
    }
}

const refetchCountsSoon = oncePerBurst(
    (queryClient, ownerId) => {
        queryClient.invalidateQueries({ queryKey: mailboxKeys.lists(ownerId) });
        invalidateSearchOwner(queryClient, ownerId);
    },
    { heldBy: emailKeys.owner },
);

const reconcileListsWhenQuiet = debouncePerOwner(reconcileLists, LIST_RECONCILE_QUIET_MS, { heldBy: emailKeys.owner });

// For a batch whose event names no message: nothing is patched, so the lists and the open message are asked again too.
export function invalidateMailAccount(queryClient: QueryClient, ownerId: string): void {
    refetchCountsSoon(queryClient, ownerId);
    refetchMessagesSoon(queryClient, ownerId);
}

const refetchMessagesSoon = oncePerBurst(
    (queryClient, ownerId) => {
        reconcileLists(queryClient, ownerId);
        queryClient.invalidateQueries({ queryKey: emailKeys.details(ownerId) });
    },
    { heldBy: emailKeys.owner },
);

// A folder made, renamed or deleted. The folder list is asked for at once and the promise ends once it is in, so a
// write can wait to show its folder; the lists and the open message follow as for any account-wide change.
export function invalidateMailboxesChanged(queryClient: QueryClient, ownerId: string): Promise<void> {
    invalidateMailAccount(queryClient, ownerId);
    return queryClient.invalidateQueries({ queryKey: mailboxKeys.lists(ownerId) });
}

// A list fetch on its way may have read before a change, so it is cancelled and asked again, a first load too.
function reconcileLists(queryClient: QueryClient, ownerId: string): void {
    const queryKey = emailKeys.lists(ownerId);
    void queryClient.cancelQueries({ queryKey }).then(() => queryClient.invalidateQueries({ queryKey }));
}

// Only the messages a change named, previews included, so an open message and the previews of others stay.
export function invalidateEmailDetails(queryClient: QueryClient, ownerId: string, ids: readonly string[]): void {
    queryClient.invalidateQueries(detailsOf(ownerId, ids));
}

// For a deleted message and a closed draft. The previews go too, or an id seen again would show the parts it had. A
// copy on screen stays until it closes: TanStack fetches a removed query on screen again, and the server answers 404.
export function removeEmailDetails(queryClient: QueryClient, ownerId: string, ids: readonly string[]): void {
    queryClient.removeQueries({ ...detailsOf(ownerId, ids), type: 'inactive' });
}

// A delete takes the messages out of every list, and a move those that aren't in its target yet; a flag change sets them
// on each copy.
export type EmailPatch = 'remove' | { moveTo: string } | Partial<EmailFlags>;

// One pass over every list, search and open message, since a message may sit in any of them. What doesn't change keeps
// its reference, so nothing renders again.
export function patchEmails(
    queryClient: QueryClient,
    ownerId: string,
    ids: readonly string[],
    patch: EmailPatch,
): void {
    const named = new Set<unknown>(ids);
    const patchRow = <T extends EmailSummary>(e: T): T | undefined => {
        if (!named.has(e.id)) return e;
        if (patch === 'remove') return undefined;
        if ('moveTo' in patch) return e.mailbox === patch.moveTo ? e : undefined;
        return withFlags(e, patch);
    };
    const patchRows = <T extends EmailSummary>(rows: readonly T[]): T[] | undefined => {
        const next = rows.flatMap((e) => patchRow(e) ?? []);
        return next.length < rows.length || next.some((e, i) => e !== rows[i]) ? next : undefined;
    };
    patchCached<InfiniteData<MailboxPage>>(queryClient, { queryKey: emailKeys.lists(ownerId) }, (data) => {
        const pages = data.pages.map((page) => {
            const emails = patchRows(page.emails);
            return emails ? { ...page, emails } : page;
        });
        return pages.every((page, i) => page === data.pages[i]) ? undefined : { ...data, pages };
    });
    patchCached<SearchResponse>(queryClient, { queryKey: searchKeys.owner(ownerId) }, (data) => {
        const mail = patchRows(data.mail);
        return mail && { ...data, mail };
    });
    if (patch !== 'remove' && !('moveTo' in patch)) patchDetailFlags(queryClient, ownerId, ids, patch);
}

// A message as it is after a change elsewhere, from the stream. It leaves every other list and takes its place in its
// own; a search hit takes it in place, and the cached message its flags. One that became a draft, or stopped being one,
// is asked for again instead: only the server knows whether its body may open in the composer.
export function upsertEmail(queryClient: QueryClient, ownerId: string, row: EmailSummary): void {
    const own = hashKey(emailKeys.list(ownerId, row.mailbox));
    patchCached<InfiniteData<MailboxPage>>(queryClient, { queryKey: emailKeys.lists(ownerId) }, (data, query) =>
        query.queryHash === own ? placeRow(data, row) : withoutRow(data, row.id),
    );
    patchCached<SearchResponse>(queryClient, { queryKey: searchKeys.owner(ownerId) }, (data) => {
        const hit = data.mail.findIndex((e) => e.id === row.id);
        if (hit < 0 || isEqual(data.mail[hit], row)) return undefined;
        return { ...data, mail: data.mail.with(hit, row) };
    });
    patchDetailFlags(queryClient, ownerId, [row.id], pick(row, ['isRead', 'isFlagged', 'isReplied']));
    const open = queryClient.getQueryData<Email>(emailKeys.detail(ownerId, row.id));
    if (open && open.isDraft !== row.isDraft) invalidateEmailDetails(queryClient, ownerId, [row.id]);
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
    patchCached<Email>(queryClient, { queryKey: emailKeys.details(ownerId), predicate: isDetail }, (email) => {
        const next = withFlags(email, flags);
        return next === email ? undefined : next;
    });
}

function withoutRow(data: InfiniteData<MailboxPage>, id: string): InfiniteData<MailboxPage> | undefined {
    const pages = data.pages.map((page) =>
        page.emails.some((e) => e.id === id) ? { ...page, emails: page.emails.filter((e) => e.id !== id) } : page,
    );
    return pages.some((page, i) => page !== data.pages[i]) ? { ...data, pages } : undefined;
}

// A row whose place in the order holds is replaced where it is. Any other goes on the page whose cursor it doesn't pass,
// at its place in the server's order, and leaves a list that goes on past it.
function placeRow(data: InfiniteData<MailboxPage>, row: EmailSummary): InfiniteData<MailboxPage> | undefined {
    const current = data.pages.flatMap((page) => page.emails).find((e) => e.id === row.id);
    if (current && isEqual(current, row)) return undefined;
    if (current?.receivedAt.getTime() === row.receivedAt.getTime()) {
        const at = (page: MailboxPage) => page.emails.indexOf(current);
        const pages = data.pages.map((page) =>
            at(page) < 0 ? page : { ...page, emails: page.emails.with(at(page), row) },
        );
        return { ...data, pages };
    }
    const left = withoutRow(data, row.id) ?? data;
    const page = left.pages.findIndex(({ nextCursor }) => !nextCursor || !passes(row, nextCursor));
    if (page < 0) return current ? left : undefined;
    const { emails } = left.pages[page];
    const at = emails.findIndex((e) => sortsBefore(row, e));
    const placed = { ...left.pages[page], emails: emails.toSpliced(at < 0 ? emails.length : at, 0, row) };
    return { ...left, pages: left.pages.with(page, placed) };
}

// The server's order: newest received first, then the greater id.
function sortsBefore(a: EmailSummary, b: EmailSummary): boolean {
    const newer = a.receivedAt.getTime() - b.receivedAt.getTime();
    return newer > 0 || (newer === 0 && a.id > b.id);
}

// Whether a row sorts after the last row of the page this cursor ends, so it belongs to a later page.
function passes(row: EmailSummary, cursor: MailPageCursor): boolean {
    const time = row.receivedAt.getTime();
    return time < cursor.beforeReceivedAt || (time === cursor.beforeReceivedAt && row.id < cursor.beforeId);
}

function detailsOf(ownerId: string, ids: readonly string[]) {
    const at = emailKeys.details(ownerId).length;
    const named = new Set<unknown>(ids);
    return { queryKey: emailKeys.details(ownerId), predicate: (query: Query) => named.has(query.queryKey[at]) };
}

function withFlags<T extends EmailSummary>(email: T, flags: Partial<EmailFlags>): T {
    const next = { ...email, ...flags };
    return FLAGS.every((flag) => next[flag] === email[flag]) ? email : next;
}
