// Handles the contact and label events from the stream. Any card change refetches the owner's whole
// contact list, once per burst and never while this tab's own bulk change waits for its answer. A label
// change refetches the labels, and a rename or delete refetches the cards too.

import type { QueryClient } from '@tanstack/react-query';
import type { SSEvent } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import { invalidateContactsChanged, invalidateLabelChanged, invalidateLabelCreated } from './hooks/keys';

export function handleContactsSSEvent(event: SSEvent, queryClient: QueryClient, userId: string): void {
    switch (event.type) {
        case SSEventType.CONTACT_CREATED:
        case SSEventType.CONTACT_UPDATED:
        case SSEventType.CONTACT_DELETED:
        // The batched event stands for a burst of the three above, so it invalidates exactly what they do.
        case SSEventType.CONTACTS_CHANGED:
            invalidateContactsChanged(queryClient, userId);
            break;

        case SSEventType.LABEL_CREATED:
            invalidateLabelCreated(queryClient, userId);
            break;

        case SSEventType.LABEL_UPDATED:
        case SSEventType.LABEL_DELETED:
            invalidateLabelChanged(queryClient, userId);
            break;
    }
}
