// The Calendar app's queries and mutations: the owner's calendars and events, the calendars shared with them,
// RSVPs and free/busy. A mutation refetches what it changed through the calendar keys' invalidators, and a
// failure toasts through onMutationError, except that an event write refused for its stale etag reloads the events
// and says so. Helpers such as useCalendarOptions list the owner's own calendars and the shared ones they may write
// to, for a picker.

import type { QueryClient } from '@tanstack/react-query';
import { skipToken, useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { calendarApi } from '@workspace/lib/api';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import type {
    CalendarEvent,
    CalendarEventOccurrence,
    CalendarItem,
    CalendarOption,
    CreateEventInput,
    EventInRange,
    MoveEventInput,
    RecurrenceScope,
    RsvpStatus,
    SeriesScope,
    SharedCalendar,
    UpdateCalendarInput,
    UpdateEventInput,
    UpdateSharedCalendarInput,
} from '@workspace/lib/types/calendar';
import { parseReference } from '@workspace/lib/types/owner';
import { useCallback, useMemo } from 'react';
import { AppError, isRefusal, onEtagWriteError, onMutationError } from '../../api-error';
import { usePeople } from '../../public';
import { formatFreeBusyTitle, occurrenceDateToString, occurrencesOf, writableShares } from '../calendar-utils';
import {
    calendarKeys,
    invalidateCalendarDeleted,
    invalidateCalendarList,
    invalidateEventList,
    invalidateSharedCalendarUpdated,
} from './keys';

// An event write echoes the etag its dialog holds, and a 412 means the event changed elsewhere first. A dialog may have
// nothing typed, such as a delete's, so the toast promises nothing about typing.
const STALE_WRITE_TOAST = 'This event changed elsewhere. Check it and try again.';

function onEventWriteError(queryClient: QueryClient, ownerId: string) {
    return (error: unknown) =>
        onEtagWriteError(error, STALE_WRITE_TOAST, () => invalidateEventList(queryClient, ownerId));
}

export function useCalendars(ownerId: string, enabled = true) {
    return useQuery({
        queryKey: calendarKeys.calendarList(ownerId),
        queryFn: async () => {
            const response = await calendarApi({ ownerId }).calendars.get();
            if (response.error) throw new AppError(response);
            return response.data;
        },
        staleTime: STALE_TIME.FIVE_MINUTES,
        enabled: enabled && !!ownerId,
    });
}

export function useCreateCalendar(ownerId: string) {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: async (data: { name: string; color: string }) => {
            const response = await calendarApi({ ownerId }).calendars.post(data);
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: () => invalidateCalendarList(queryClient, ownerId),
        onError: onMutationError,
    });
}

export function useUpdateCalendar(ownerId: string) {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: async ({ id, ...data }: UpdateCalendarInput) => {
            const response = await calendarApi({ ownerId }).calendars({ calId: id }).put(data);
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: () => invalidateCalendarList(queryClient, ownerId),
        onError: onMutationError,
    });
}

export function useDeleteCalendar(ownerId: string) {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: async (id: string) => {
            const response = await calendarApi({ ownerId }).calendars({ calId: id }).delete();
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: () => invalidateCalendarDeleted(queryClient, ownerId),
        onError: onMutationError,
    });
}

export function useEvents(ownerId: string, from: number, to: number) {
    return useQuery({
        queryKey: calendarKeys.eventRange(ownerId, from, to),
        queryFn: async (): Promise<CalendarEventOccurrence[]> => {
            const response = await calendarApi({ ownerId })
                ['event-range']({ from: String(from) })({ to: String(to) })
                .get();
            if (response.error) throw new AppError(response);
            return occurrencesOf(response.data);
        },
        staleTime: STALE_TIME.TWO_MINUTES,
        // Sharing would walk an event's guest list again for each of its dates, and after a change leave
        // each date a list of its own.
        structuralSharing: false,
        enabled: !!ownerId,
    });
}

// The lists hold occurrences; only the stored row holds what the series itself has, such as its guests. `id` is null
// while nothing needs it.
export function useEvent(ownerId: string, calendarId: string, id: string | null) {
    return useQuery({
        queryKey: calendarKeys.event(ownerId, calendarId, id ?? ''),
        queryFn: id
            ? async (): Promise<CalendarEvent> => {
                  const response = await calendarApi({ ownerId }).calendars({ calId: calendarId }).events({ id }).get();
                  if (response.error) throw new AppError(response);
                  return response.data;
              }
            : skipToken,
        staleTime: STALE_TIME.TWO_MINUTES,
    });
}

export function useCreateEvent(ownerId: string) {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: async ({ calendarId, ...eventData }: CreateEventInput) => {
            const response = await calendarApi({ ownerId }).calendars({ calId: calendarId }).events.post(eventData);
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: () => invalidateEventList(queryClient, ownerId),
        onError: onEventWriteError(queryClient, ownerId),
    });
}

export function useUpdateEvent(ownerId: string) {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: async ({ calendarId, id, ...data }: UpdateEventInput & SeriesScope) => {
            const response = await calendarApi({ ownerId }).calendars({ calId: calendarId }).events({ id }).put(data);
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: () => invalidateEventList(queryClient, ownerId),
        onError: onEventWriteError(queryClient, ownerId),
    });
}

export function useDeleteEvent(ownerId: string) {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: async ({
            calendarId,
            id,
            ...query
        }: Pick<UpdateEventInput, 'id' | 'calendarId' | 'etag'> & SeriesScope) => {
            const response = await calendarApi({ ownerId })
                .calendars({ calId: calendarId })
                .events({ id })
                .delete({}, { query });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: () => invalidateEventList(queryClient, ownerId),
        onError: onEventWriteError(queryClient, ownerId),
    });
}

// A move takes the whole series to another calendar, of this owner or another, with the fields changed beside it.
export function useMoveEvent(ownerId: string) {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: async ({ calendarId, id, ...body }: MoveEventInput) => {
            const response = await calendarApi({ ownerId })
                .calendars({ calId: calendarId })
                .events({ id })
                .move.put(body);
            if (response.error) throw new AppError(response);
            return response.data;
        },
        // The lists of both owners show it, and a save settles once they refetched.
        onSuccess: (_, { targetOwnerId = ownerId }) =>
            Promise.all([...new Set([ownerId, targetOwnerId])].map((owner) => invalidateEventList(queryClient, owner))),
        onError: onEventWriteError(queryClient, ownerId),
    });
}

export function useCalendarAccess(ownerId: string, calendarId: string, enabled = true) {
    return useQuery({
        queryKey: calendarKeys.access(ownerId, calendarId),
        queryFn: async () => {
            const response = await calendarApi({ ownerId }).calendars({ calId: calendarId }).access.get();
            if (response.error) throw new AppError(response);
            return response.data;
        },
        staleTime: STALE_TIME.FIVE_MINUTES,
        enabled: !!ownerId && !!calendarId && enabled,
    });
}

// The calendars whose events failed to load are in `failed`, so the ones that did load still show.
export function useAllSharedCalendarEvents(
    sharedCalendars: readonly SharedCalendar[],
    from: number,
    to: number,
): { data: CalendarEventOccurrence[]; isLoading: boolean; failed: SharedCalendar[] } {
    const visibleShared = sharedCalendars.filter((sc) => sc.visible);

    const results = useQueries({
        queries: visibleShared.map((sc) => ({
            queryKey: calendarKeys.calendarEvents(sc.ownerUserId, sc.calendarId, from, to),
            queryFn: async (): Promise<CalendarEventOccurrence[]> => {
                const response = await calendarApi({ ownerId: sc.ownerUserId })
                    .calendars({ calId: sc.calendarId })
                    ['event-range']({ from: String(from) })({ to: String(to) })
                    .get();
                if (response.error) throw new AppError(response);
                const events = response.data.map((item): EventInRange => {
                    if ('etag' in item) return item;
                    const { startTime, endTime } = item;
                    return {
                        id: '',
                        calendarId: sc.calendarId,
                        uid: '',
                        uri: '',
                        title: item.allDay ? 'Busy' : formatFreeBusyTitle(endTime),
                        description: null,
                        location: null,
                        startTime,
                        endTime,
                        allDay: item.allDay,
                        rrule: null,
                        timezone: null,
                        parentEventId: null,
                        recurrenceDate: null,
                        status: item.status,
                        visibility: 'private',
                        availability: 'busy',
                        sequence: 0,
                        etag: '',
                        data: null,
                        createByUserId: null,
                        invitation: false,
                        createdAt: new Date(0),
                        updatedAt: new Date(0),
                        dates: [{ startTime, occurrenceDate: occurrenceDateToString(startTime) }],
                    };
                });
                return occurrencesOf(events);
            },
            staleTime: STALE_TIME.TWO_MINUTES,
            structuralSharing: false,
        })),
    });

    const allEvents = results.flatMap((r) => r.data ?? []);
    const isLoading = results.some((r) => r.isLoading);
    // A calendar the server refuses is no failed load: it says so each time, and there is nothing to wait for.
    const failed = visibleShared.filter((_, i) => results[i].error && !results[i].data && !isRefusal(results[i].error));

    return { data: allEvents, isLoading, failed };
}

export function useSharedCalendars(ownerId: string, enabled = true) {
    return useQuery({
        queryKey: calendarKeys.sharedCalendars(ownerId),
        queryFn: async () => {
            const response = await calendarApi({ ownerId }).shared.get();
            if (response.error) throw new AppError(response);
            return response.data;
        },
        staleTime: STALE_TIME.FIVE_MINUTES,
        enabled: enabled && !!ownerId,
    });
}

// A team the viewer is not in still resolves to a name; an unresolved one keeps the calendar's name, never `team_<id>`.
export function useSharedCalendarLabel(sharedCalendars: readonly SharedCalendar[]): (sc: SharedCalendar) => string {
    const teamRefs = useMemo(
        () => [
            ...new Set(
                sharedCalendars.flatMap((sc) => {
                    const owner = parseReference(sc.ownerUserId);
                    return owner?.kind === 'team' ? [owner.ref] : [];
                }),
            ),
        ],
        [sharedCalendars],
    );
    const teams = usePeople(teamRefs);

    return useCallback(
        (sc: SharedCalendar) => {
            const team = teams[sc.ownerUserId];
            return team?.kind === 'team' ? team.displayName : sc.calendarName;
        },
        [teams],
    );
}

export function useCalendarOptions(
    ownerId: string,
    calendars: readonly CalendarItem[],
    sharedCalendars: readonly SharedCalendar[],
): CalendarOption[] {
    const label = useSharedCalendarLabel(sharedCalendars);

    return useMemo(() => {
        const own = calendars.map((c): CalendarOption => ({ id: c.id, name: c.name, color: c.color, ownerId }));
        const shared = writableShares(sharedCalendars).map(
            (sc): CalendarOption => ({
                id: sc.calendarId,
                name: label(sc),
                color: sc.color || sc.calendarColor,
                ownerId: sc.ownerUserId,
            }),
        );
        return [...own, ...shared];
    }, [calendars, sharedCalendars, ownerId, label]);
}

export function useUpdateSharedCalendar(ownerId: string) {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: async ({ id, ...data }: UpdateSharedCalendarInput) => {
            const response = await calendarApi({ ownerId }).shared({ id }).put(data);
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: () => invalidateSharedCalendarUpdated(queryClient, ownerId),
        onError: onMutationError,
    });
}

export function useDeleteSharedCalendar(ownerId: string) {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: async (id: string) => {
            const response = await calendarApi({ ownerId }).shared({ id }).delete();
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: () => invalidateSharedCalendarUpdated(queryClient, ownerId),
        onError: onMutationError,
    });
}

export function useRsvp(ownerId: string) {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({
            calendarId,
            eventId,
            status,
            scope,
            recurrenceDate,
        }: {
            calendarId: string;
            eventId: string;
            status: RsvpStatus;
            scope?: RecurrenceScope;
            recurrenceDate?: string;
        }) => {
            const response = await calendarApi({ ownerId })
                .calendars({ calId: calendarId })
                .events({ id: eventId })
                .rsvp.put({ status, scope, recurrenceDate });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: () => invalidateEventList(queryClient, ownerId),
        onError: onMutationError,
    });
}
