// Handles the calendar events from the stream. A change to a calendar refetches the calendar list, and the reader's
// list of shared calendars when it is another owner's, such as a team's. A change to an event refetches the event
// ranges of the owner the event names, and so does a new or changed share. A burst of event changes refetches once.

import type { QueryClient } from '@tanstack/react-query';
import type { SSEvent } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import { oncePerBurst } from '../debounce-per-owner';
import {
    invalidateCalendarAccess,
    invalidateCalendarDeleted,
    invalidateCalendarList,
    invalidateEventList,
    invalidateSharedCalendarUpdated,
} from './hooks/keys';

// Debounced for the burst a whole-file import sends, refetching every few seconds while a long one goes on. The
// writing tab's own onSuccess still refetches at once.
const invalidateEventsSoon = oncePerBurst(invalidateEventList);

export function handleCalendarSSEvent(event: SSEvent, queryClient: QueryClient, userId: string): void {
    switch (event.type) {
        case SSEventType.CALENDAR_CREATED:
        case SSEventType.CALENDAR_UPDATED:
            invalidateCalendarList(queryClient, event.ownerId);
            refreshSharedList(queryClient, event.ownerId, userId);
            break;

        case SSEventType.CALENDAR_DELETED:
            invalidateCalendarDeleted(queryClient, event.ownerId);
            refreshSharedList(queryClient, event.ownerId, userId);
            break;

        case SSEventType.CALENDAR_EVENT_CREATED:
        case SSEventType.CALENDAR_EVENT_UPDATED:
        case SSEventType.CALENDAR_EVENT_DELETED:
        // The batched event stands for a burst of the three above, so it invalidates exactly what they do.
        case SSEventType.CALENDAR_EVENTS_CHANGED:
            invalidateEventsSoon(queryClient, event.ownerId);
            break;

        case SSEventType.CALENDAR_SHARED:
        case SSEventType.CALENDAR_UNSHARED:
            invalidateSharedCalendarUpdated(queryClient, userId);
            invalidateCalendarAccess(queryClient, event.ownerId);
            // An unshared calendar takes its events along as it leaves the list, and a refetch of them would be refused.
            if (event.type === SSEventType.CALENDAR_SHARED) invalidateEventList(queryClient, event.ownerId);
            break;

        // An invitation event names the organizer's home, so these refetch the reader's own ranges.
        case SSEventType.CALENDAR_INVITE_RECEIVED:
        case SSEventType.CALENDAR_INVITE_UPDATED:
        case SSEventType.CALENDAR_INVITE_CANCELLED:
            invalidateEventsSoon(queryClient, userId);
            break;
    }
}

// A team's calendars show in the reader's shared list. Reading it asks every team's Home, so a change to the reader's
// own calendars leaves it alone.
function refreshSharedList(queryClient: QueryClient, ownerId: string, userId: string): void {
    if (ownerId !== userId) invalidateSharedCalendarUpdated(queryClient, userId);
}
