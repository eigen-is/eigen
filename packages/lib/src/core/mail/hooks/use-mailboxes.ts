// The mailbox list beside the mail app's message list: the standard six and any folder a mail client made, each with
// its counts, and the inbox's count of an account in the account switcher. Every mail change refetches a list through
// the same debounce as the message lists.

import { queryOptions, useQuery } from '@tanstack/react-query';
import { mailApi } from '@workspace/lib/api';
import { isStandardMailbox, MAILBOX_INBOX } from '@workspace/lib/constants/mailboxes';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import { AppError } from '../../api-error';
import { useMailAccount } from '../mail-account';
import { mailboxKeys } from './keys';

export function useMailboxes() {
    const { ownerId } = useMailAccount();
    return useQuery(mailboxesQuery(ownerId));
}

// An account's unread count, undefined until it is known.
export function useInboxUnread(ownerId: string): number | undefined {
    const { data } = useQuery({
        ...mailboxesQuery(ownerId),
        select: (mailboxes) => mailboxes.find((mailbox) => mailbox.path === MAILBOX_INBOX)?.unread,
    });
    return data;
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
        // A folder outside the standard six has no file watcher: each listing reconciles it server-side.
        refetchInterval: (query) =>
            query.state.data?.some((mailbox) => !isStandardMailbox(mailbox.path)) ? STALE_TIME.ONE_MINUTE : false,
        retry: 1,
        enabled: !!ownerId,
    });
}
