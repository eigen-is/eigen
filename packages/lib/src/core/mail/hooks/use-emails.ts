// The mail app's queries and mutations for messages: the paged mailbox list, one message, and the move, delete and
// flag changes, each of which takes a whole selection in one request. A change patches the cached messages at once,
// and when the server answers, the lists refetch through the same debounce as the stream's events.

import type { InfiniteData, Query, QueryClient, UseInfiniteQueryResult } from '@tanstack/react-query';
import { skipToken, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getMailComposeUrl, mailApi } from '@workspace/lib/api';
import { useAuth } from '@workspace/lib/auth';
import { MAX_BULK_MESSAGE_IDS } from '@workspace/lib/constants/mail';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import type { BulkResult } from '@workspace/lib/types/bulk';
import type { Email, EmailFlags, EmailSummary } from '@workspace/lib/types/mail';
import { useCallback, useMemo } from 'react';
import { AppError, onMutationError } from '../../api-error';
import { searchKeys } from '../../search';
import type { EmailPatch } from './keys';
import { emailKeys, invalidateEmailDetails, invalidateMailChanged, patchEmails, removeEmailDetails } from './keys';

const MAIL_PAGE_SIZE = 200;

type PageCursor = { beforeReceivedAt: number; beforeId: string };

// The server sorts by received time and then id, newest first, so a page's cursor is its oldest message's received
// time in epoch milliseconds together with its id.
export function useEmails(
    mailboxPath: string,
): UseInfiniteQueryResult<InfiniteData<EmailSummary[]>> & { emails: EmailSummary[] } {
    const { user } = useAuth();
    const ownerId = user?.id || '';

    const query = useInfiniteQuery({
        queryKey: emailKeys.list(ownerId, mailboxPath),
        // The signal also ends a cancelled refetch's walk over the loaded pages.
        queryFn: async ({ pageParam, signal }: { pageParam: PageCursor | undefined; signal: AbortSignal }) => {
            const q = { limit: MAIL_PAGE_SIZE, ...pageParam };
            // The route segment already spells the mailbox as the server reads it, and lowercasing it would lose a
            // custom folder's case.
            const response = await mailApi({ ownerId }).mailbox({ mailboxPath }).get({ query: q, fetch: { signal } });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        initialPageParam: undefined,
        // Only an empty page ends the list: an optimistic move or delete shortens a full page, which a
        // short-page check would read as the last one.
        getNextPageParam: (lastPage): PageCursor | undefined => {
            if (lastPage.length === 0) return undefined;
            const oldest = lastPage[lastPage.length - 1];
            return { beforeReceivedAt: oldest.receivedAt.getTime(), beforeId: oldest.id };
        },
        staleTime: STALE_TIME.ONE_MINUTE,
        retry: 1,
        enabled: !!ownerId,
    });

    const emails = useMemo(() => query.data?.pages.flat() ?? [], [query.data]);
    // A refetch reloads every loaded page, and a load-more that cancelled it would leave the older pages stale.
    const { fetchNextPage } = query;
    const loadMore = useCallback(() => fetchNextPage({ cancelRefetch: false }), [fetchNextPage]);
    return { ...query, emails, fetchNextPage: loadMore };
}

export function useEmail(messageId: string | undefined) {
    const { user } = useAuth();
    const ownerId = user?.id || '';

    return useQuery({
        queryKey: emailKeys.detail(ownerId, messageId || ''),
        queryFn: messageId ? () => fetchEmail(ownerId, messageId) : skipToken,
        enabled: !!ownerId,
        staleTime: Infinity,
        retry: 1,
    });
}

// For reply and forward, which need the body. A message that fails to load reads as none.
export function useEmailById(): (messageId: string) => Promise<Email | null> {
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const ownerId = user?.id || '';

    return async (messageId: string): Promise<Email | null> => {
        if (!ownerId) return null;
        try {
            return await queryClient.fetchQuery({
                queryKey: emailKeys.detail(ownerId, messageId),
                queryFn: () => fetchEmail(ownerId, messageId),
                staleTime: Infinity,
            });
        } catch {
            return null;
        }
    };
}

// A move, a delete for good and a flag change each take any number of messages in one request, and each patches the
// cached messages before it sends. Once it is answered, right or wrong, every list refetches from the server, and a
// moved message's open copy too, while a deleted one's is dropped. The messages it could not change come back with
// that refetch, and one toast counts them.
export function useMoveEmails() {
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const ownerId = user?.id || '';

    return useMutation({
        mutationKey: emailKeys.owner(ownerId),
        mutationFn: ({ ids, mailbox }: { ids: readonly string[]; mailbox: string }) =>
            inTurns(ids, async (turn) => {
                const response = await mailApi({ ownerId }).message.move.put({ ids: turn, mailbox });
                if (response.error) throw new AppError(response);
                return response.data;
            }),
        onMutate: ({ ids }) => cancelListsAndPatch(queryClient, ownerId, ids, 'remove'),
        onSuccess: reportFailed('moved'),
        onSettled: (_result, _error, { ids }) => {
            invalidateEmailDetails(queryClient, ownerId, ids);
            invalidateMailChanged(queryClient, ownerId);
        },
        onError: onMutationError,
    });
}

export function useDeleteEmails() {
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const ownerId = user?.id || '';

    return useMutation({
        mutationKey: emailKeys.owner(ownerId),
        mutationFn: ({ ids }: { ids: readonly string[] }) =>
            inTurns(ids, async (turn) => {
                const response = await mailApi({ ownerId }).message.delete.post({ ids: turn });
                if (response.error) throw new AppError(response);
                return response.data;
            }),
        onMutate: ({ ids }) => cancelListsAndPatch(queryClient, ownerId, ids, 'remove'),
        onSuccess: reportFailed('deleted'),
        onSettled: (_result, _error, { ids }) => {
            removeEmailDetails(queryClient, ownerId, ids);
            invalidateMailChanged(queryClient, ownerId);
        },
        onError: onMutationError,
    });
}

// A flag shows on the row, so the open message refetches only when the change failed: its patch may be wrong.
export function useSetEmailFlags() {
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const ownerId = user?.id || '';

    return useMutation({
        mutationKey: emailKeys.owner(ownerId),
        mutationFn: ({ ids, ...flags }: { ids: readonly string[]; read?: boolean; flagged?: boolean }) =>
            inTurns(ids, async (turn) => {
                const response = await mailApi({ ownerId }).message.flags.put({ ids: turn, ...flags });
                if (response.error) throw new AppError(response);
                return response.data;
            }),
        onMutate: (change) => cancelListsAndPatch(queryClient, ownerId, change.ids, flagsPatch(change)),
        onSuccess: (result, change) => {
            reportFailed('changed')(result, change);
            if (result.failed.length > 0) invalidateEmailDetails(queryClient, ownerId, change.ids);
        },
        onSettled: () => invalidateMailChanged(queryClient, ownerId),
        onError: (error, { ids }) => {
            onMutationError(error);
            invalidateEmailDetails(queryClient, ownerId, ids);
        },
    });
}

export function useOpenWriteEmailTo(): (addresses: string | readonly string[]) => void {
    // Several addresses join into one comma-separated `to` field, which the composer splits back into recipients.
    return (addresses) => {
        const to = typeof addresses === 'string' ? addresses : addresses.join(', ');
        window.location.href = getMailComposeUrl(to);
    };
}

async function fetchEmail(ownerId: string, messageId: string): Promise<Email> {
    const response = await mailApi({ ownerId }).message({ id: messageId }).get();
    if (response.error) throw new AppError(response);
    return response.data;
}

// A request names at most MAX_BULK_MESSAGE_IDS messages, so a larger selection goes in turns, one after another.
async function inTurns(ids: readonly string[], send: (turn: string[]) => Promise<BulkResult>): Promise<BulkResult> {
    const failed: BulkResult['failed'] = [];
    for (let i = 0; i < ids.length; i += MAX_BULK_MESSAGE_IDS) {
        failed.push(...(await send(ids.slice(i, i + MAX_BULK_MESSAGE_IDS))).failed);
    }
    return { failed };
}

function reportFailed(done: string) {
    return ({ failed }: BulkResult, { ids }: { ids: readonly string[] }) => {
        if (failed.length === 0) return;
        const what = ids.length === 1 ? 'The message' : `${failed.length} of ${ids.length} messages`;
        onMutationError(new Error(`${what} couldn't be ${done}`));
    };
}

function flagsPatch({ read, flagged }: { read?: boolean; flagged?: boolean }): Partial<EmailFlags> {
    return { ...(read !== undefined && { isRead: read }), ...(flagged !== undefined && { isFlagged: flagged }) };
}

// A page or search answer that lands after the patch would undo it, so the fetches with data are cancelled first; a
// list on its first load keeps loading, since a cancelled first load never restarts.
async function cancelListsAndPatch(
    queryClient: QueryClient,
    ownerId: string,
    ids: readonly string[],
    patch: EmailPatch,
): Promise<void> {
    const predicate = (query: Query) => query.state.data !== undefined;
    await Promise.all([
        queryClient.cancelQueries({ queryKey: emailKeys.lists(ownerId), predicate }),
        queryClient.cancelQueries({ queryKey: searchKeys.owner(ownerId), predicate }),
    ]);
    patchEmails(queryClient, ownerId, ids, patch);
}
