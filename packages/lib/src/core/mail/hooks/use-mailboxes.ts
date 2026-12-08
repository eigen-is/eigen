// The mailbox list beside the mail app's message list: the standard six and any folder a mail client made, each with
// its counts. Every mail change refetches it through the same debounce as the message lists.

import { useQuery } from '@tanstack/react-query';
import { mailApi } from '@workspace/lib/api';
import { useAuth } from '@workspace/lib/auth';
import { isStandardMailbox } from '@workspace/lib/constants/mailboxes';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import { AppError } from '../../api-error';
import { useHasMailbox, usePublicConfig } from '../../public';
import { mailboxKeys } from './keys';

// Off until the config says this user has a mailbox here: the route still mounts (a bookmark lands there) and would
// otherwise fetch and retry a mailbox list no backend serves.
export function useMailboxes() {
    const { user } = useAuth();
    const ownerId = user?.id || '';
    // useHasMailbox reads a pending config as yes, and a server that keeps no mailbox for them must never be asked.
    const { data: config } = usePublicConfig();
    const hasMailbox = useHasMailbox();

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
        enabled: !!config && hasMailbox && !!ownerId,
    });
}
