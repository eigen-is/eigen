// The mailbox list beside the mail app's message list: the standard six and any folder a mail client made, each with
// its counts, and what the account switcher shows of other accounts' inboxes. Every mail change refetches a list
// through the same debounce as the message lists.

import { queryOptions, useQueries, useQuery } from '@tanstack/react-query';
import { mailApi } from '@workspace/lib/api';
import { isStandardMailbox, MAILBOX_INBOX } from '@workspace/lib/constants/mailboxes';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import type { MaildirMailbox } from '@workspace/lib/types/mail';
import { AppError } from '../../api-error';
import type { MailAccount } from '../mail-account';
import { useMailAccount } from '../mail-account';
import { mailboxKeys } from './keys';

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
