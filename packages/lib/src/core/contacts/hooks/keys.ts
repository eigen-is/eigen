// The query keys of the address book and its labels, and the invalidations that name what each change makes stale. The
// contact and label hooks call them for a change of this tab, and the event stream when a device, an import or another
// tab changed the book.

import type { QueryClient } from '@tanstack/react-query';
import { cancelLoaded } from '../../bulk';
import { BURST_MAX_WAIT_MS, debouncePerOwner } from '../../debounce-per-owner';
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

// A bulk change of this tab and the stream's card events share this debounce, so a burst refetches the book once. A
// change of this tab still on its way holds it, since its own answer comes next. The book's fetch in flight may have
// read before the change: a shown book's is cancelled, but a first load is waited for and then asked again, or a
// device syncing card after card would never let it end.
export const invalidateContactsChanged = debouncePerOwner(
    (queryClient, ownerId) => {
        if (queryClient.isMutating({ mutationKey: contactKeys.owner(ownerId) }) > 0) return;
        const lists = contactKeys.lists(ownerId);
        const firstLoads = queryClient
            .getQueryCache()
            .findAll({ queryKey: lists, predicate: (query) => query.state.data === undefined })
            .map((query) => query.promise?.catch(() => undefined));
        void Promise.all([cancelLoaded(queryClient, [lists]), ...firstLoads]).then(() =>
            invalidateContactList(queryClient, ownerId),
        );
    },
    250,
    BURST_MAX_WAIT_MS,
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
