// The query keys of the address book and its labels, and the invalidations that name what each change makes stale. The
// contact and label hooks call them for a change of this tab, and the event stream when a device, an import or another
// tab changed the book.

import type { QueryClient } from '@tanstack/react-query';
import { cancelLoaded } from '../../bulk';
import { oncePerBurst } from '../../debounce-per-owner';
import { invalidateHomeSize } from '../../home';

export const contactKeys = {
    all: ['contacts'] as const,
    owner: (ownerId: string) => [...contactKeys.all, ownerId] as const,
    lists: (ownerId: string) => [...contactKeys.owner(ownerId), 'list'] as const,
    me: (ownerId: string) => [...contactKeys.owner(ownerId), 'me'] as const,
};

export const labelKeys = {
    all: ['labels'] as const,
    owner: (ownerId: string) => [...labelKeys.all, ownerId] as const,
    lists: (ownerId: string) => [...labelKeys.owner(ownerId), 'list'] as const,
};

// The whole of a contact change: the list every surface reads, the user's own card, since any card can claim the
// self-link, and the home size contacts count against. A card saved from a form refetches through it at once, since
// the user waits to see that one card.
export function invalidateContactList(queryClient: QueryClient, ownerId: string): void {
    queryClient.invalidateQueries({ queryKey: contactKeys.lists(ownerId) });
    queryClient.invalidateQueries({ queryKey: contactKeys.me(ownerId) });
    invalidateHomeSize(queryClient, ownerId);
}

// A shown book's fetch on its way may have read before the change, so it is cancelled. A first load is waited for
// instead, or a device syncing card after card would never let it land.
export const invalidateContactsChanged = oncePerBurst(
    (queryClient, ownerId) => {
        const lists = contactKeys.lists(ownerId);
        const firstLoads = queryClient
            .getQueryCache()
            .findAll({ queryKey: lists, predicate: (query) => query.state.data === undefined })
            .map((query) => query.promise?.catch(() => undefined));
        void Promise.all([cancelLoaded(queryClient, [lists]), ...firstLoads]).then(() =>
            invalidateContactList(queryClient, ownerId),
        );
    },
    { heldBy: contactKeys.owner },
);

export function invalidateLabelCreated(queryClient: QueryClient, ownerId: string): void {
    queryClient.invalidateQueries({ queryKey: labelKeys.lists(ownerId) });
}

// A rename or a delete rewrites every member card, so the cards refetch too, through the held debounce: at once, the
// list would bring back the rows a bulk delete still waiting for its answer took out.
export function invalidateLabelChanged(queryClient: QueryClient, ownerId: string): void {
    queryClient.invalidateQueries({ queryKey: labelKeys.lists(ownerId) });
    invalidateContactsChanged(queryClient, ownerId);
}
