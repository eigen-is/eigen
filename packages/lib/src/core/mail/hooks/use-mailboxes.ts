// The mailbox list beside the mail app's message list: the standard six and any folder a mail client made, each with
// its counts, and the inbox's count of each account in the account switcher. Every mail change refetches a list through
// the same debounce as the message lists.

import type { UseQueryResult } from '@tanstack/react-query';
import { queryOptions, useIsFetching, useQueries, useQuery } from '@tanstack/react-query';
import { mailApi } from '@workspace/lib/api';
import { isStandardMailbox, MAILBOX_INBOX } from '@workspace/lib/constants/mailboxes';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import type { MaildirMailbox } from '@workspace/lib/types/mail';
import { AppError } from '../../api-error';
import type { MailAccount } from '../mail-account';
import { useMailAccount } from '../mail-account';
import { emailKeys, mailboxKeys } from './keys';

export function useMailboxes() {
    const { ownerId } = useMailAccount();
    return useQuery(mailboxesQuery(ownerId));
}

// Each account's unread count, in the order given, undefined until it is known. The accounts that are not on screen
// wait until the one that is has loaded its folders and messages.
export function useInboxUnread(accounts: readonly MailAccount[]): readonly (number | undefined)[] {
    const { ownerId } = useMailAccount();
    const { isPending } = useMailboxes();
    const isListing = useIsFetching({ queryKey: emailKeys.lists(ownerId) }) > 0;
    const loaded = !isPending && !isListing;

    return useQueries({
        queries: accounts.map((account) => ({
            ...mailboxesQuery(account.ownerId),
            enabled: loaded || account.ownerId === ownerId,
        })),
        combine: unreadCounts,
    });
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

// Outside the hook, so useQueries combines again only when a result changes.
function unreadCounts(results: readonly UseQueryResult<MaildirMailbox[]>[]): (number | undefined)[] {
    return results.map(({ data }) => data?.find((mailbox) => mailbox.path === MAILBOX_INBOX)?.unread);
}
