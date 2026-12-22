// Asks the server's search for the mail and files that hold what was typed, for one owner. Mail's search box and the
// command palette's mail and file sources use it, and both ask here whether there is anything to search for.

import { useQuery } from '@tanstack/react-query';
import { searchApi } from '@workspace/lib/api';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import type { SearchQuery } from '@workspace/lib/types/search';
import { AppError } from '../../api-error';
import { searchKeys } from './keys';

type UseSearchQueryOptions = SearchQuery & { enabled?: boolean };

// A filter without a word, such as a lone `from:`, is a search too.
export function isSearchQueryEnabled(opts: UseSearchQueryOptions): boolean {
    const hasFilter =
        !!opts.from || !!opts.to || opts.after !== undefined || opts.before !== undefined || !!opts.hasAttachment;
    return opts.enabled !== false && !!opts.ownerId && (opts.q.length > 0 || hasFilter);
}

export function useSearchQuery(opts: UseSearchQueryOptions) {
    return useQuery({
        queryKey: searchKeys.query(opts),
        queryFn: async ({ signal }) => {
            const response = await searchApi({ ownerId: opts.ownerId }).get({
                query: {
                    q: opts.q,
                    sources: opts.sources?.join(','),
                    mailbox: opts.mailbox,
                    from: opts.from,
                    to: opts.to,
                    after: opts.after,
                    before: opts.before,
                    hasAttachment: opts.hasAttachment,
                    limit: opts.limit,
                    teams: opts.teams,
                },
                fetch: { signal },
            });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        enabled: isSearchQueryEnabled(opts),
        staleTime: STALE_TIME.THIRTY_SECONDS,
    });
}
