// The mail app's queries and mutations for messages: the paged mailbox list, one message, and the move, delete and
// flag changes, each of which takes a whole selection in one request. A change patches the cached messages at once,
// and its answer feeds the same refetch as the stream's events: the counts and search soon, the lists once quiet when
// the change failed or a list fetch may have read before it.

import type { InfiniteData, QueryClient, UseInfiniteQueryResult } from '@tanstack/react-query';
import {
    CancelledError,
    skipToken,
    useInfiniteQuery,
    useMutation,
    useQuery,
    useQueryClient,
} from '@tanstack/react-query';
import { getMailComposeUrl, mailApi } from '@workspace/lib/api';
import { cancelLoaded, inTurns, reportFailed } from '@workspace/lib/bulk';
import { MAIL_PAGE_SIZE } from '@workspace/lib/constants/mail';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import type { Email, EmailFlags, EmailSummary, MailboxPage, MailPageCursor } from '@workspace/lib/types/mail';
import { useCallback, useMemo } from 'react';
import { AppError, isRefusal, onMutationError } from '../../api-error';
import { searchKeys } from '../../search';
import { useMailAccount } from '../mail-account';
import type { EmailPatch } from './keys';
import { emailKeys, invalidateEmailDetails, invalidateMailChanged, patchEmails, removeEmailDetails } from './keys';

const MESSAGES = { one: 'The message', many: 'messages' };

export function useEmails(
    mailboxPath: string,
): UseInfiniteQueryResult<InfiniteData<MailboxPage>> & { emails: readonly EmailSummary[] } {
    const { ownerId } = useMailAccount();

    const query = useInfiniteQuery({
        queryKey: emailKeys.list(ownerId, mailboxPath),
        // The signal also ends a cancelled refetch's walk over the loaded pages.
        queryFn: async ({ pageParam, signal }: { pageParam: MailPageCursor | undefined; signal: AbortSignal }) => {
            const q = { limit: MAIL_PAGE_SIZE, ...pageParam };
            // The route segment already spells the mailbox as the server reads it, and lowercasing it would lose a
            // custom folder's case.
            const response = await mailApi({ ownerId }).mailbox({ mailboxPath }).get({ query: q, fetch: { signal } });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        initialPageParam: undefined,
        getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
        staleTime: STALE_TIME.ONE_MINUTE,
        retry: 1,
        enabled: !!ownerId,
    });

    const emails = useMemo(() => query.data?.pages.flatMap((page) => page.emails) ?? [], [query.data]);
    // A refetch reloads every loaded page, and a load-more that cancelled it would leave the older pages stale.
    const { fetchNextPage } = query;
    const loadMore = useCallback(() => fetchNextPage({ cancelRefetch: false }), [fetchNextPage]);
    return { ...query, emails, fetchNextPage: loadMore };
}

export function useEmail(messageId: string | undefined) {
    const { ownerId } = useMailAccount();

    return useQuery({
        queryKey: emailKeys.detail(ownerId, messageId ?? ''),
        // The signal ends the server's work on a message its reader left.
        queryFn: messageId ? ({ signal }) => fetchEmail(ownerId, messageId, signal) : skipToken,
        enabled: !!ownerId,
        staleTime: Infinity,
        retry: (failures, error) => failures < 1 && !isRefusal(error),
    });
}

// For reply and forward, which need the body. A message that fails to load is toasted and reads as none. It shares the
// open message's fetch, which a reader who leaves cancels: that reads as none too, and is no error.
export function useEmailById(): (messageId: string) => Promise<Email | null> {
    const queryClient = useQueryClient();
    const { ownerId } = useMailAccount();

    return async (messageId: string): Promise<Email | null> => {
        if (!ownerId) return null;
        try {
            const email = await queryClient.fetchQuery({
                queryKey: emailKeys.detail(ownerId, messageId),
                queryFn: () => fetchEmail(ownerId, messageId),
                staleTime: Infinity,
            });
            // A closed draft keeps no copy, or its composer would open on it after a colleague saved.
            if (email.isDraft) removeEmailDetails(queryClient, ownerId, [messageId]);
            return email;
        } catch (error) {
            if (!(error instanceof CancelledError)) onMutationError(error);
            return null;
        }
    };
}

// A change that failed, wholly or for some messages, reconciles the lists once the changes go quiet, which brings those
// messages back, and one toast counts them.
export function useMoveEmails() {
    const queryClient = useQueryClient();
    const { ownerId } = useMailAccount();

    return useMutation({
        mutationKey: emailKeys.owner(ownerId),
        mutationFn: ({ ids, mailbox }: { ids: readonly string[]; mailbox: string }) =>
            inTurns(ids, async (turn) => {
                const response = await mailApi({ ownerId }).message.move.put({ ids: turn, mailbox });
                if (response.error) throw new AppError(response);
                return response.data;
            }),
        onMutate: ({ ids, mailbox }) => cancelListsAndPatch(queryClient, ownerId, ids, { moveTo: mailbox }),
        onSuccess: reportFailed(MESSAGES, 'moved'),
        onSettled: (result, _error, { ids }) => {
            invalidateEmailDetails(queryClient, ownerId, ids);
            invalidateMailChanged(queryClient, ownerId, !result || result.failed.length > 0);
        },
        onError: onMutationError,
    });
}

export function useDeleteEmails() {
    const queryClient = useQueryClient();
    const { ownerId } = useMailAccount();

    return useMutation({
        mutationKey: emailKeys.owner(ownerId),
        mutationFn: ({ ids }: { ids: readonly string[] }) =>
            inTurns(ids, async (turn) => {
                const response = await mailApi({ ownerId }).message.delete.post({ ids: turn });
                if (response.error) throw new AppError(response);
                return response.data;
            }),
        onMutate: ({ ids }) => cancelListsAndPatch(queryClient, ownerId, ids, 'remove'),
        onSuccess: reportFailed(MESSAGES, 'deleted'),
        onSettled: (result, _error, { ids }) => {
            removeEmailDetails(queryClient, ownerId, ids);
            invalidateMailChanged(queryClient, ownerId, !result || result.failed.length > 0);
        },
        onError: onMutationError,
    });
}

// A flag shows on the row, so the open message refetches only when the change failed: its patch may be wrong.
export function useSetEmailFlags() {
    const queryClient = useQueryClient();
    const { ownerId } = useMailAccount();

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
    const { ownerId } = useMailAccount();

    // Several addresses join into one comma-separated `to` field, which the composer splits back into recipients.
    return (addresses) => {
        const to = typeof addresses === 'string' ? addresses : addresses.join(', ');
        window.location.href = getMailComposeUrl(ownerId, to);
    };
}

async function fetchEmail(ownerId: string, messageId: string, signal?: AbortSignal): Promise<Email> {
    const response = await mailApi({ ownerId }).message({ id: messageId }).get({ fetch: { signal } });
    if (response.error) throw new AppError(response);
    return response.data;
}

function flagsPatch({ read, flagged }: { read?: boolean; flagged?: boolean }): Partial<EmailFlags> {
    return { ...(read !== undefined && { isRead: read }), ...(flagged !== undefined && { isFlagged: flagged }) };
}

// A page or search answer may hold any message, so both are cleared before the patch. The refetch is asked first, so a
// list fetch the cancel stops, such as a reconcile, still counts as one that may have read before the change.
async function cancelListsAndPatch(
    queryClient: QueryClient,
    ownerId: string,
    ids: readonly string[],
    patch: EmailPatch,
): Promise<void> {
    invalidateMailChanged(queryClient, ownerId);
    await cancelLoaded(queryClient, [emailKeys.lists(ownerId), searchKeys.owner(ownerId)]);
    patchEmails(queryClient, ownerId, ids, patch);
}
