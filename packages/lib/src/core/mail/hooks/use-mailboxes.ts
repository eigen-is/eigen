// The mailbox list beside the mail app's message list: the standard six and any folder a mail client made, each with
// its counts. Every mail change refetches it through the same debounce as the message lists.

import { useQuery } from '@tanstack/react-query';
import { mailApi } from '@workspace/lib/api';
import { useAuth } from '@workspace/lib/auth';
import { isStandardMailbox } from '@workspace/lib/constants/mailboxes';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import { AppError } from '../../api-error';
import { mailboxKeys } from './keys';

export function useMailboxes() {
    const { user } = useAuth();
    const ownerId = user?.id ?? '';

    return useQuery({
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
