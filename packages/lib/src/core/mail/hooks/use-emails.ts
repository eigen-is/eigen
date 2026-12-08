// The mail app's queries and mutations for messages: the paged mailbox list, one message, and the move, delete and
// flag changes, each of which takes a whole selection in one request. A change patches the cached messages at once,
// and its answer feeds the same refetch as the stream's events: the counts and search soon, the lists once quiet when
// the change failed, its patch emptied a list's last page, or a list fetch may have read before it.

import type { InfiniteData, QueryClient, UseInfiniteQueryResult } from '@tanstack/react-query';
import { skipToken, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getMailComposeUrl, mailApi } from '@workspace/lib/api';
import { useAuth } from '@workspace/lib/auth';
import { cancelLoaded, inTurns, reportFailed } from '@workspace/lib/bulk';
import { MAX_BULK_MESSAGE_IDS } from '@workspace/lib/constants/mail';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import type { Email, EmailFlags, EmailSummary } from '@workspace/lib/types/mail';
import { useCallback, useMemo } from 'react';
import { AppError, onMutationError } from '../../api-error';
import { searchKeys } from '../../search';
import type { EmailPatch } from './keys';
import { emailKeys, invalidateEmailDetails, invalidateMailChanged, patchEmails, removeEmailDetails } from './keys';

const MAIL_PAGE_SIZE = 200;
const MESSAGES = { one: 'The message', many: 'messages' };

type PageCursor = { beforeReceivedAt: number; beforeId: string };

// The server sorts by received time and then id, newest first, so a page's cursor is its oldest message's received
// time in epoch milliseconds together with its id.
export function useEmails(
    mailboxPath: string,
): UseInfiniteQueryResult<InfiniteData<EmailSummary[]>> & { emails: EmailSummary[] } {
    const { user } = useAuth();
    const ownerId = user?.id ?? '';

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
    const ownerId = user?.id ?? '';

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
    const ownerId = user?.id ?? '';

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
// cached messages before it sends. Once it is answered, a moved message's open copy refetches and a deleted one's is
// dropped. A change that failed, wholly or for some messages, reconciles every list with the server when the changes
// go quiet, which brings those messages back, and one toast counts them. So does one that emptied a list's last page,
// which would read as the list's end.
export function useMoveEmails() {
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const ownerId = user?.id ?? '';

    return useMutation({
        mutationKey: emailKeys.owner(ownerId),
        mutationFn: ({ ids, mailbox }: { ids: readonly string[]; mailbox: string }) =>
            inTurns(ids, MAX_BULK_MESSAGE_IDS, async (turn) => {
                const response = await mailApi({ ownerId }).message.move.put({ ids: turn, mailbox });
                if (response.error) throw new AppError(response);
                return response.data;
            }),
        onMutate: ({ ids }) => cancelListsAndPatch(queryClient, ownerId, ids, 'remove'),
        onSuccess: reportFailed(MESSAGES, 'moved'),
        onSettled: (result, _error, { ids }, emptied) => {
            invalidateEmailDetails(queryClient, ownerId, ids);
            invalidateMailChanged(queryClient, ownerId, emptied || !result || result.failed.length > 0);
        },
        onError: onMutationError,
    });
}

export function useDeleteEmails() {
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const ownerId = user?.id ?? '';

    return useMutation({
        mutationKey: emailKeys.owner(ownerId),
        mutationFn: ({ ids }: { ids: readonly string[] }) =>
            inTurns(ids, MAX_BULK_MESSAGE_IDS, async (turn) => {
                const response = await mailApi({ ownerId }).message.delete.post({ ids: turn });
                if (response.error) throw new AppError(response);
                return response.data;
            }),
        onMutate: ({ ids }) => cancelListsAndPatch(queryClient, ownerId, ids, 'remove'),
        onSuccess: reportFailed(MESSAGES, 'deleted'),
        onSettled: (result, _error, { ids }, emptied) => {
            removeEmailDetails(queryClient, ownerId, ids);
            invalidateMailChanged(queryClient, ownerId, emptied || !result || result.failed.length > 0);
        },
        onError: onMutationError,
    });
}

// A flag shows on the row, so the open message refetches only when the change failed: its patch may be wrong.
export function useSetEmailFlags() {
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const ownerId = user?.id ?? '';

    return useMutation({
        mutationKey: emailKeys.owner(ownerId),
        mutationFn: ({ ids, ...flags }: { ids: readonly string[]; read?: boolean; flagged?: boolean }) =>
            inTurns(ids, MAX_BULK_MESSAGE_IDS, async (turn) => {
                const response = await mailApi({ ownerId }).message.flags.put({ ids: turn, ...flags });
                if (response.error) throw new AppError(response);
                return response.data;
            }),
        onMutate: (change) => cancelListsAndPatch(queryClient, ownerId, change.ids, flagsPatch(change)),
        onSuccess: (result, change) => {
            reportFailed(MESSAGES, 'changed')(result, change);
            if (result.failed.length > 0) invalidateEmailDetails(queryClient, ownerId, change.ids);
        },
        onSettled: (result) => invalidateMailChanged(queryClient, ownerId, !result || result.failed.length > 0),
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

function flagsPatch({ read, flagged }: { read?: boolean; flagged?: boolean }): Partial<EmailFlags> {
    return { ...(read !== undefined && { isRead: read }), ...(flagged !== undefined && { isFlagged: flagged }) };
}

// A page or search answer may hold any message, so both are cleared before the patch. The refetch is asked first, so a
// list fetch the cancel stops, such as a reconcile, still counts as one that may have read before the change. Says
// whether the patch emptied a list's last page.
async function cancelListsAndPatch(
    queryClient: QueryClient,
    ownerId: string,
    ids: readonly string[],
    patch: EmailPatch,
): Promise<boolean> {
    invalidateMailChanged(queryClient, ownerId);
    await cancelLoaded(queryClient, [emailKeys.lists(ownerId), searchKeys.owner(ownerId)]);
    return patchEmails(queryClient, ownerId, ids, patch);
}
