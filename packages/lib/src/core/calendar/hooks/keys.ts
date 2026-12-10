// The calendar query keys, each scoped to an owner, and the invalidators that mutations and the SSE
// handler call after a change. A change to a calendar refetches the owner's calendar list. A change to an
// event refetches every event range of that owner, and a write to an event that is no series is patched into
// the cached ranges first.

import type { QueryClient } from '@tanstack/react-query';
import type { CalendarEvent, CalendarEventOccurrence } from '@workspace/lib/types/calendar';
import { cancelAndPatch, isBulkChanging } from '../../bulk';
import { oncePerBurst } from '../../debounce-per-owner';
import { invalidateHomeSize } from '../../home';
import { occurrenceDateToString } from '../calendar-utils';

export const calendarKeys = {
    all: ['calendar'] as const,
    owner: (ownerId: string) => [...calendarKeys.all, ownerId] as const,
    calendars: (ownerId: string) => [...calendarKeys.owner(ownerId), 'calendars'] as const,
    calendarList: (ownerId: string) => [...calendarKeys.calendars(ownerId), 'list'] as const,
    events: (ownerId: string) => [...calendarKeys.owner(ownerId), 'events'] as const,
    eventRange: (ownerId: string, from: number, to: number) => [...calendarKeys.events(ownerId), { from, to }] as const,
    calendarEvents: (ownerId: string, calendarId: string, from: number, to: number) =>
        [
            ...calendarKeys.events(ownerId),
            calendarId,
            {
                from,
                to,
            },
        ] as const,
    event: (ownerId: string, calendarId: string, id: string) =>
        [...calendarKeys.events(ownerId), calendarId, id] as const,
    sharedCalendars: (ownerId: string) => [...calendarKeys.owner(ownerId), 'shared'] as const,
    accessAll: (ownerId: string) => [...calendarKeys.owner(ownerId), 'access'] as const,
    access: (ownerId: string, calendarId: string) => [...calendarKeys.accessAll(ownerId), calendarId] as const,
};

export function invalidateCalendarList(queryClient: QueryClient, ownerId: string): void {
    queryClient.invalidateQueries({ queryKey: calendarKeys.calendarList(ownerId) });
}

export function invalidateCalendarDeleted(queryClient: QueryClient, ownerId: string): void {
    invalidateCalendarList(queryClient, ownerId);
    invalidateEventList(queryClient, ownerId);
}

// A moved event stales every range query, and its `.ics` bytes count against the Home's storage budget. The promise
// settles once the shown ranges have refetched.
export function invalidateEventList(queryClient: QueryClient, ownerId: string): Promise<void> {
    invalidateHomeSize(queryClient, ownerId);
    return queryClient.invalidateQueries({ queryKey: calendarKeys.events(ownerId) });
}

// The stream's echoes and this tab's patched writes share this debounce, so a write and its echo refetch once, and a
// whole-file import's burst refetches every few seconds. A write still on its way holds it: a range read before the
// write lands would undo its patch, and its own settle asks again.
export const invalidateEventsSoon = oncePerBurst((queryClient, ownerId) => {
    if (isBulkChanging(queryClient, calendarKeys.events(ownerId))) return;
    void invalidateEventList(queryClient, ownerId);
});

// A change to one event that is no series, into every range that shows it and its stored row, or out of the ranges.
// The answer of a write is a change too, which gives the next write its etag.
export function patchSingleEvent(
    queryClient: QueryClient,
    ownerId: string,
    id: string,
    change: Partial<CalendarEvent> | 'remove',
): Promise<void> {
    return cancelAndPatch<CalendarEventOccurrence[] | CalendarEvent>(
        queryClient,
        { queryKey: calendarKeys.events(ownerId) },
        (data) => {
            if (!Array.isArray(data)) return change !== 'remove' && data.id === id ? { ...data, ...change } : undefined;
            if (!data.some((e) => e.id === id)) return undefined;
            if (change === 'remove') return data.filter((e) => e.id !== id);
            return data.map((e) => {
                if (e.id !== id) return e;
                const next = { ...e, ...change };
                return { ...next, occurrenceDate: occurrenceDateToString(next.startTime) };
            });
        },
    );
}

export function invalidateSharedCalendarUpdated(queryClient: QueryClient, ownerId: string): void {
    queryClient.invalidateQueries({ queryKey: calendarKeys.sharedCalendars(ownerId) });
}

// A calendar shared with the owner, or no longer shared, changes both the shared list and the events shown.
export function invalidateSharedCalendars(queryClient: QueryClient, ownerId: string): void {
    queryClient.invalidateQueries({ queryKey: calendarKeys.sharedCalendars(ownerId) });
    queryClient.invalidateQueries({ queryKey: calendarKeys.events(ownerId) });
}

export function invalidateCalendarAccess(queryClient: QueryClient, ownerId: string): void {
    queryClient.invalidateQueries({ queryKey: calendarKeys.accessAll(ownerId) });
}
