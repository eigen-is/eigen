// The mail app's queries and mutations for messages: the paged mailbox list, one message, and the move, delete and
// flag changes, each of which takes a whole selection in one request. A change patches the cached lists at once, and
// when the server answers, the lists refetch through the same debounce as the stream's events.

import type { InfiniteData, QueryClient, UseInfiniteQueryResult } from '@tanstack/react-query';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getMailComposeUrl, mailApi } from '@workspace/lib/api';
import { useAuth } from '@workspace/lib/auth';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import type { BulkResult } from '@workspace/lib/types/bulk';
import type { Email, EmailSummary } from '@workspace/lib/types/mail';
import { useMemo } from 'react';
import { AppError, onMutationError } from '../../api-error';
import { emailKeys, invalidateMailChanged } from './keys';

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
        queryFn: async ({ pageParam }: { pageParam: PageCursor | undefined }): Promise<EmailSummary[]> => {
            const q = { limit: MAIL_PAGE_SIZE, ...pageParam };
            // The route segment already spells the mailbox as the server reads it, and lowercasing it would lose a
            // custom folder's case.
            const response = await mailApi({ ownerId }).mailbox({ mailboxPath }).get({ query: q });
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
    return { ...query, emails };
}

export function useEmail(messageId: string | undefined) {
    const { user } = useAuth();
    const ownerId = user?.id || '';

    return useQuery({
        queryKey: emailKeys.detail(ownerId, messageId || ''),
        queryFn: async () => {
            if (!messageId) return null;
            const response = await mailApi({ ownerId }).message({ id: messageId }).get();
            if (response.error) throw new AppError(response);
            return response.data;
        },
        enabled: !!messageId && !!ownerId,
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
                queryFn: async () => {
                    const response = await mailApi({ ownerId }).message({ id: messageId }).get();
                    if (response.error) throw new AppError(response);
                    return response.data;
                },
                staleTime: Infinity,
            });
        } catch {
            return null;
        }
    };
}

// A move, a delete for good and a flag change each take any number of messages in one request. Each patches the
// cached lists before it sends, and once the server answers, right or wrong, every list refetches from it. The
// messages the server could not change come back with that refetch, and one toast counts them.
export function useMoveEmails() {
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const ownerId = user?.id || '';

    return useMutation({
        mutationKey: emailKeys.owner(ownerId),
        mutationFn: async ({ ids, mailbox }: { ids: readonly string[]; mailbox: string }) => {
            const response = await mailApi({ ownerId }).message.move.put({ ids: [...ids], mailbox });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onMutate: ({ ids }) => patchEmailsInLists(queryClient, ownerId, ids, 'remove'),
        onSuccess: reportFailed('moved'),
        onSettled: () => invalidateMailChanged(queryClient, ownerId),
        onError: onMutationError,
    });
}

export function useDeleteEmails() {
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const ownerId = user?.id || '';

    return useMutation({
        mutationKey: emailKeys.owner(ownerId),
        mutationFn: async ({ ids }: { ids: readonly string[] }) => {
            const response = await mailApi({ ownerId }).message.delete.post({ ids: [...ids] });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onMutate: ({ ids }) => patchEmailsInLists(queryClient, ownerId, ids, 'remove'),
        onSuccess: reportFailed('deleted'),
        onSettled: () => invalidateMailChanged(queryClient, ownerId),
        onError: onMutationError,
    });
}

export function useSetEmailFlags() {
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const ownerId = user?.id || '';

    return useMutation({
        mutationKey: emailKeys.owner(ownerId),
        mutationFn: async ({ ids, ...flags }: { ids: readonly string[]; read?: boolean; flagged?: boolean }) => {
            const response = await mailApi({ ownerId }).message.flags.put({ ids: [...ids], ...flags });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onMutate: ({ ids, read, flagged }) =>
            patchEmailsInLists(queryClient, ownerId, ids, (e) => ({
                ...e,
                isRead: read ?? e.isRead,
                isFlagged: flagged ?? e.isFlagged,
            })),
        onSuccess: reportFailed('changed'),
        onSettled: () => invalidateMailChanged(queryClient, ownerId),
        onError: onMutationError,
    });
}

export function useOpenWriteEmailTo(): (addresses: string | readonly string[]) => void {
    // Several addresses join into one comma-separated `to` field, which the composer splits back into recipients.
    return (addresses) => {
        const to = typeof addresses === 'string' ? addresses : addresses.join(', ');
        window.location.href = getMailComposeUrl(to);
    };
}

function reportFailed(done: string) {
    return ({ failed }: BulkResult, { ids }: { ids: readonly string[] }) => {
        if (failed.length === 0) return;
        const what = ids.length === 1 ? 'The message' : `${failed.length} of ${ids.length} messages`;
        onMutationError(new Error(`${what} couldn't be ${done}`));
    };
}

type EmailListPatch = ((email: EmailSummary) => EmailSummary) | 'remove';

// One pass over every loaded page of every list, since a message may sit in any of them. A page that lands after the
// patch would undo it, so the fetches with data are cancelled first; a list on its first load keeps loading, since a
// cancelled first load never restarts. A page or list that doesn't change keeps its reference, so nothing renders again.
async function patchEmailsInLists(
    queryClient: QueryClient,
    ownerId: string,
    ids: readonly string[],
    patch: EmailListPatch,
): Promise<void> {
    const lists = { queryKey: emailKeys.lists(ownerId) };
    await queryClient.cancelQueries({ ...lists, predicate: (query) => query.state.data !== undefined });
    const wanted = new Set(ids);
    queryClient.setQueriesData<InfiniteData<EmailSummary[]>>(lists, (data) => {
        if (!data) return undefined;
        let changed = false;
        const pages = data.pages.map((page) => {
            if (!page.some((e) => wanted.has(e.id))) return page;
            changed = true;
            return patch === 'remove'
                ? page.filter((e) => !wanted.has(e.id))
                : page.map((e) => (wanted.has(e.id) ? patch(e) : e));
        });
        return changed ? { ...data, pages } : undefined;
    });
}
