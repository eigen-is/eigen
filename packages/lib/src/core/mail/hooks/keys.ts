// The query keys of mail's messages and mailboxes, the invalidations that name what each change makes stale or drops,
// and the patch that writes a change into every cached copy of a message. The mail hooks call them for a change of this tab,
// and the event stream when another tab, a mail app or a sync changed mail.

import type { InfiniteData, Query, QueryClient } from '@tanstack/react-query';
import { MAILBOX_DRAFTS, mailboxRouteSegment } from '@workspace/lib/constants/mailboxes';
import type { Email, EmailFlags, EmailSummary } from '@workspace/lib/types/mail';
import type { SearchResponse } from '@workspace/lib/types/search';
import { debouncePerOwner } from '../../debounce-per-owner';
import { invalidateHomeSize } from '../../home';
import { invalidateSearchOwner, searchKeys } from '../../search';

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

export function invalidateMailboxes(queryClient: QueryClient, ownerId: string): void {
    queryClient.invalidateQueries({ queryKey: mailboxKeys.lists(ownerId) });
}

// Received mail spans mailboxes, so every list of the owner goes stale, which costs nothing extra: only a list on
// screen refetches. Its bytes count toward the home's size.
export function invalidateMailReceived(queryClient: QueryClient, ownerId: string): void {
    queryClient.invalidateQueries({ queryKey: emailKeys.lists(ownerId) });
    invalidateHomeSize(queryClient, ownerId);
    invalidateSearchOwner(queryClient, ownerId);
}

// An imported message lands unread, so the unread counts refresh too.
export function invalidateMailImported(queryClient: QueryClient, ownerId: string): void {
    invalidateMailReceived(queryClient, ownerId);
    invalidateMailboxes(queryClient, ownerId);
}

// Every change of this tab's and the stream's events share this debounce, so a thousand-message change refetches each
// list once. A change still running here holds it, since its own answer comes next.
export const invalidateMailChanged = debouncePerOwner(
    (queryClient, ownerId) => {
        if (queryClient.isMutating({ mutationKey: emailKeys.owner(ownerId) }) > 0) return;
        invalidateMailboxes(queryClient, ownerId);
        invalidateSearchOwner(queryClient, ownerId);
        // A refetch of a list on its first load would join that load, which may have read before the change.
        const lists = { queryKey: emailKeys.lists(ownerId) };
        void queryClient.cancelQueries(lists).then(() => queryClient.invalidateQueries(lists));
    },
    250,
    1500,
);

export function invalidateDraftUpdated(queryClient: QueryClient, ownerId: string, messageId: string): void {
    queryClient.invalidateQueries({ queryKey: emailKeys.list(ownerId, MAILBOX_DRAFTS) });
    queryClient.invalidateQueries({ queryKey: emailKeys.detail(ownerId, messageId) });
}

// Only the messages a change named, previews included, so an open message and the previews of others stay.
export function invalidateEmailDetails(queryClient: QueryClient, ownerId: string, ids: readonly string[]): void {
    const at = emailKeys.details(ownerId).length;
    const named = new Set<unknown>(ids);
    queryClient.invalidateQueries({
        queryKey: emailKeys.details(ownerId),
        predicate: (query) => named.has(query.queryKey[at]),
    });
}

// A deleted message's previews go with it, or an id seen again would show the parts it had. A copy on screen stays
// until it closes: TanStack fetches a removed query on screen again, and the server answers 404.
export function removeEmailDetails(queryClient: QueryClient, ownerId: string, ids: readonly string[]): void {
    const at = emailKeys.details(ownerId).length;
    const named = new Set<unknown>(ids);
    queryClient.removeQueries({
        queryKey: emailKeys.details(ownerId),
        type: 'inactive',
        predicate: (query) => named.has(query.queryKey[at]),
    });
}

// A move or delete takes the messages out of every list; a flag change sets them on each copy.
export type EmailPatch = 'remove' | Partial<EmailFlags>;

// One pass over every loaded page of every list and the search results, since a message may sit in any of them, and
// for a flag change over the open messages too. What doesn't change keeps its reference, so nothing renders again, and
// a query that doesn't change isn't set: TanStack marks set data fresh, which would drop a reload that was due.
export function patchEmails(
    queryClient: QueryClient,
    ownerId: string,
    ids: readonly string[],
    patch: EmailPatch,
): void {
    const named = new Set<unknown>(ids);
    const patchRows = <T extends EmailSummary>(rows: T[]): T[] => {
        if (!rows.some((e) => named.has(e.id))) return rows;
        if (patch === 'remove') return rows.filter((e) => !named.has(e.id));
        const next = rows.map((e) => (named.has(e.id) ? withFlags(e, patch) : e));
        return next.some((e, i) => e !== rows[i]) ? next : rows;
    };
    queryClient.setQueriesData<InfiniteData<EmailSummary[]>>({ queryKey: emailKeys.lists(ownerId) }, (data) => {
        if (!data) return undefined;
        const pages = data.pages.map(patchRows);
        return pages.some((page, i) => page !== data.pages[i]) ? { ...data, pages } : undefined;
    });
    queryClient.setQueriesData<SearchResponse>({ queryKey: searchKeys.owner(ownerId) }, (data) => {
        if (!data) return undefined;
        const mail = patchRows(data.mail);
        return mail === data.mail ? undefined : { ...data, mail };
    });
    if (patch === 'remove') return;

    const at = emailKeys.details(ownerId).length;
    const isDetail = (query: Query) => query.queryKey.length === at + 1 && named.has(query.queryKey[at]);
    queryClient.setQueriesData<Email | null>({ queryKey: emailKeys.details(ownerId), predicate: isDetail }, (email) => {
        if (!email) return undefined;
        const next = withFlags(email, patch);
        return next === email ? undefined : next;
    });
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
