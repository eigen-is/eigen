// The cache keys of the searches, such as mail and files by owner, a document's comments and the help center, and the
// call that drops an owner's results once a change could alter them.

import type { QueryClient } from '@tanstack/react-query';
import type { SearchQuery } from '@workspace/lib/types/search';

export const searchKeys = {
    all: ['search'] as const,
    owner: (ownerId: string) => [...searchKeys.all, ownerId] as const,
    query: ({ ownerId, ...search }: SearchQuery) => [...searchKeys.owner(ownerId), 'q', search] as const,
    // docKey names the open document's own owner, who on a shared document is not the person searching.
    docComments: (docKey: string, q: string) => [...searchKeys.all, 'doc-comments', docKey, q] as const,
};

// The help center is the same for everyone, so its keys hold no owner.
export const helpSearchKeys = {
    all: ['help-search'] as const,
    query: (q: string) => [...helpSearchKeys.all, q] as const,
};

export function invalidateSearchOwner(queryClient: QueryClient, ownerId: string): void {
    queryClient.invalidateQueries({ queryKey: searchKeys.owner(ownerId) });
}
