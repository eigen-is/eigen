// Asks the server's search for the mail and files that hold what was typed, for one owner. Mail's search box and the
// command palette's mail and file sources use it, and both ask here whether there is anything to search for.

import { useQuery } from '@tanstack/react-query';
import { searchApi } from '@workspace/lib/api';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import type { SearchQuery } from '@workspace/lib/types/search';
import { AppError } from '../../api-error';
import { searchKeys } from './keys';

type UseSearchQueryOptions = SearchQuery & { enabled?: boolean };

// One letter starts a word in nearly every message, so it costs the server the most and finds the least. A filter
// without a word, such as a lone `from:`, is a search too.
export function isSearchQueryEnabled(opts: UseSearchQueryOptions): boolean {
    const hasFilter =
        !!opts.from || !!opts.to || opts.after !== undefined || opts.before !== undefined || !!opts.hasAttachment;
    return opts.enabled !== false && !!opts.ownerId && (opts.q.length > 1 || hasFilter);
}

export function useSearchQuery({ enabled, ...search }: UseSearchQueryOptions) {
    return useQuery({
        queryKey: searchKeys.query(search),
        queryFn: async ({ signal }) => {
            const { ownerId, sources, ...query } = search;
            const response = await searchApi({ ownerId }).get({
                query: { ...query, sources: sources?.join(',') },
                fetch: { signal },
            });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        enabled: isSearchQueryEnabled({ ...search, enabled }),
        staleTime: STALE_TIME.THIRTY_SECONDS,
    });
}
