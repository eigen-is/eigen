// The mailbox list beside the mail app's message list: the standard six and any folder a person or a mail client made,
// each with its counts, and what the account switcher shows of other accounts' inboxes. Every mail change refetches a
// list through the same debounce as the message lists. Also making, renaming and deleting a folder; a make or a delete
// settles once the refetched list holds the change.

import type { MutationState } from '@tanstack/react-query';
import {
    queryOptions,
    useMutation,
    useMutationState,
    useQueries,
    useQuery,
    useQueryClient,
} from '@tanstack/react-query';
import { mailApi } from '@workspace/lib/api';
import { isInFolder, isStandardMailbox, MAILBOX_INBOX, mailboxUrlSegment } from '@workspace/lib/constants/mailboxes';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import type { MaildirMailbox } from '@workspace/lib/types/mail';
import { useMemo } from 'react';
import { AppError, onMutationError } from '../../api-error';
import type { MailAccount } from '../mail-account';
import { useMailAccount } from '../mail-account';
import { invalidateMailboxesChanged, mailboxKeys } from './keys';

export function useMailboxes() {
    const { ownerId } = useMailAccount();
    return useQuery({
        ...mailboxesQuery(ownerId),
        // A folder outside the standard six has no file watcher: each listing reconciles it server-side.
        refetchInterval: (query) =>
            query.state.data?.some((mailbox) => !isStandardMailbox(mailbox.path)) ? STALE_TIME.ONE_MINUTE : false,
    });
}

// An account's unread count, undefined until it is known.
export function useInboxUnread(ownerId: string): number | undefined {
    const { data } = useQuery({
        ...mailboxesQuery(ownerId),
        select: inboxUnread,
    });
    return data;
}

// Whether the inbox of an account other than the one on screen has unread mail.
export function useUnreadElsewhere(accounts: readonly MailAccount[]): boolean {
    const { ownerId } = useMailAccount();
    return useQueries({
        queries: accounts
            .filter((account) => account.ownerId !== ownerId)
            .map((account) => mailboxesQuery(account.ownerId)),
        combine: (results) => results.some(({ data }) => data !== undefined && !!inboxUnread(data)),
    });
}

export function useCreateMailbox() {
    const queryClient = useQueryClient();
    const { ownerId } = useMailAccount();
    return useMutation({
        mutationFn: async ({ name }: { name: string }) => {
            const response = await mailApi({ ownerId }).mailboxes.post({ name });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: () => invalidateMailboxesChanged(queryClient, ownerId),
        onError: onNameError,
    });
}

// `mailbox` is the folder's dot path, which the route reads as it stands. It settles as the server answers, without
// waiting for the list, so a tab on the folder follows it before a list without the old name arrives.
export function useRenameMailbox() {
    const queryClient = useQueryClient();
    const { ownerId } = useMailAccount();
    return useMutation({
        mutationFn: async ({ mailbox, name }: { mailbox: string; name: string }) => {
            const response = await mailApi({ ownerId })
                .mailbox({ mailboxPath: mailboxUrlSegment(mailbox) })
                .put({ name });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: () => {
            void invalidateMailboxesChanged(queryClient, ownerId);
        },
        onError: onNameError,
    });
}

export function useDeleteMailbox() {
    const queryClient = useQueryClient();
    const { ownerId } = useMailAccount();
    return useMutation({
        mutationKey: mailboxKeys.deletes(ownerId),
        mutationFn: async ({ mailbox }: { mailbox: string }) => {
            const response = await mailApi({ ownerId })
                .mailbox({ mailboxPath: mailboxUrlSegment(mailbox) })
                .delete();
            if (response.error) throw new AppError(response);
        },
        onSuccess: () => invalidateMailboxesChanged(queryClient, ownerId),
        onError: onMutationError,
    });
}

// The folders whose delete is on its way, which can take minutes for a large one: they empty before they go.
export function useMailboxesBeingDeleted(): ReadonlySet<string> {
    const { ownerId } = useMailAccount();
    const deletes = useMutationState<MutationState<void, Error, { mailbox: string }>>({
        filters: { mutationKey: mailboxKeys.deletes(ownerId), status: 'pending' },
    });
    return useMemo(() => new Set(deletes.flatMap((state) => state.variables?.mailbox ?? [])), [deletes]);
}

// A folder's delete takes its subfolders along.
export function isMailboxBeingDeleted(mailbox: string, beingDeleted: ReadonlySet<string>): boolean {
    return [...beingDeleted].some((folder) => isInFolder(mailbox, folder));
}

// A taken name (409) or one the server refuses (400) is about the name, so the form shows it under the field.
export function isMailboxNameRefusal(error: unknown): error is AppError {
    return error instanceof AppError && (error.status === 409 || error.status === 400);
}

function onNameError(error: Error): void {
    if (!isMailboxNameRefusal(error)) onMutationError(error);
}

function inboxUnread(mailboxes: readonly MaildirMailbox[]): number | undefined {
    return mailboxes.find((mailbox) => mailbox.path === MAILBOX_INBOX)?.unread;
}

function mailboxesQuery(ownerId: string) {
    return queryOptions({
        queryKey: mailboxKeys.lists(ownerId),
        queryFn: async ({ signal }) => {
            const response = await mailApi({ ownerId }).mailboxes.get({ fetch: { signal } });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        staleTime: STALE_TIME.ONE_MINUTE,
        retry: 1,
        enabled: !!ownerId,
    });
}
