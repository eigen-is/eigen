// The query keys of calls, under the owner whose Home keeps the Meeting, like every domain's. Only what a page looks at
// from outside a call is a query: the page of the call itself asks on a clock of its own.

import type { MeetingRef } from '@workspace/lib/types/call';

export const callKeys = {
    all: ['calls'] as const,
    owner: (ownerId: string) => [...callKeys.all, ownerId] as const,
    live: ({ ownerId, meetingId }: MeetingRef) => [...callKeys.owner(ownerId), 'live', meetingId] as const,
};
