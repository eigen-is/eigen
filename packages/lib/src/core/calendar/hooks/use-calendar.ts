// The Calendar app's queries and mutations: the owner's calendars and events, the calendars shared with them,
// RSVPs and free/busy. A mutation refetches what it changed through the calendar keys' invalidators; an update or a
// delete of an event that is no series shows in the cached ranges first. A failure toasts through onMutationError, except that an
// event write refused for its stale etag reloads the events and says so. Helpers such as useCalendarOptions list the
// owner's own calendars and the shared ones they may write to, for a picker.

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
    RecurrenceScope,
    RsvpStatus,
    SharedCalendar,
    UpdateCalendarInput,
    UpdateEventInput,
    UpdateSharedCalendarInput,
} from '@workspace/lib/types/calendar';
import { parseReference } from '@workspace/lib/types/owner';
import { useCallback, useMemo } from 'react';
import { toast } from 'sonner';
import { AppError, onEtagWriteError, onMutationError } from '../../api-error';
import { cancelLoaded } from '../../bulk';
import { usePeople } from '../../public';
import { formatFreeBusyTitle, isSeriesOccurrence, occurrenceDateToString, writableShares } from '../calendar-utils';
import {
    calendarKeys,
    invalidateCalendarDeleted,
    invalidateCalendarList,
    invalidateEventList,
    invalidateEventsSoon,
    invalidateSharedCalendarUpdated,
    patchSingleEvent,
} from './keys';

// An event write echoes the etag its dialog holds, and a 412 means the event changed elsewhere first. A dialog may have
// nothing typed, such as a delete's, so the toast promises nothing about typing.
const STALE_WRITE_TOAST = 'This event changed elsewhere. Check it and try again.';

function onEventWriteError(queryClient: QueryClient, ownerId: string) {
    return (error: unknown) =>
        onEtagWriteError(error, STALE_WRITE_TOAST, () => invalidateEventList(queryClient, ownerId));
}

// An event that is no series takes its write's answer into the cached ranges, and a range read on its way is cancelled
// so it can't land over that answer; the write's mutation key holds the stream's refetch until it settles. A series
// write moves occurrences a patch can't work out, so it refetches before it settles instead, and so does an event no
// range holds.
async function cancelIfSingle(queryClient: QueryClient, ownerId: string, id: string): Promise<{ single: boolean }> {
    const copies = queryClient
        .getQueriesData<CalendarEventOccurrence[] | CalendarEvent>({ queryKey: calendarKeys.events(ownerId) })
        .flatMap(([, data]) => (Array.isArray(data) ? data.filter((e) => e.id === id) : []));
    if (copies.length === 0 || copies.some(isSeriesOccurrence)) return { single: false };
    await cancelLoaded(queryClient, [calendarKeys.events(ownerId)]);
    return { single: true };
}

// An update or a delete also shows before it is answered.
async function patchIfSingle(
    queryClient: QueryClient,
    ownerId: string,
    id: string,
    change: Partial<CalendarEvent> | 'remove',
): Promise<{ single: boolean }> {
    const write = await cancelIfSingle(queryClient, ownerId, id);
    if (write.single) patchSingleEvent(queryClient, ownerId, id, change);
    return write;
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
            return response.data;
        },
        staleTime: STALE_TIME.TWO_MINUTES,
        enabled: !!ownerId && from > 0 && to > 0,
    });
}

// A range read answers occurrences; only the stored row says where the series itself starts.
export function eventQueryConfig(ownerId: string, calendarId: string, id: string) {
    return {
        queryKey: calendarKeys.event(ownerId, calendarId, id),
        queryFn: async (): Promise<CalendarEvent> => {
            const response = await calendarApi({ ownerId }).calendars({ calId: calendarId }).events({ id }).get();
            if (response.error) throw new AppError(response);
            return response.data;
        },
        staleTime: STALE_TIME.TWO_MINUTES,
    };
}

// `id` is null while nothing needs the stored row.
export function useEvent(ownerId: string, calendarId: string, id: string | null) {
    const config = eventQueryConfig(ownerId, calendarId, id ?? '');
    return useQuery({ ...config, queryFn: id ? config.queryFn : skipToken });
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
        mutationKey: calendarKeys.events(ownerId),
        mutationFn: async ({ calendarId, id, ...data }: UpdateEventInput) => {
            const response = await calendarApi({ ownerId }).calendars({ calId: calendarId }).events({ id }).put(data);
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onMutate: (input) => (input.rrule ? { single: false } : patchIfSingle(queryClient, ownerId, input.id, input)),
        onSuccess: (saved, _input, write) =>
            write?.single
                ? patchSingleEvent(queryClient, ownerId, saved.id, saved)
                : invalidateEventList(queryClient, ownerId),
        onSettled: () => invalidateEventsSoon(queryClient, ownerId),
        onError: onEventWriteError(queryClient, ownerId),
    });
}

export function useDeleteEvent(ownerId: string) {
    const queryClient = useQueryClient();

    return useMutation({
        mutationKey: calendarKeys.events(ownerId),
        mutationFn: async ({ calendarId, id, etag }: Pick<UpdateEventInput, 'id' | 'calendarId' | 'etag'>) => {
            const response = await calendarApi({ ownerId })
                .calendars({ calId: calendarId })
                .events({ id })
                .delete({}, { query: { etag } });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onMutate: ({ id }) => patchIfSingle(queryClient, ownerId, id, 'remove'),
        onSuccess: async (_answer, _input, write) => {
            if (!write?.single) await invalidateEventList(queryClient, ownerId);
        },
        onSettled: () => invalidateEventsSoon(queryClient, ownerId),
        onError: onEventWriteError(queryClient, ownerId),
    });
}

export function useMoveEvent(ownerId: string) {
    const queryClient = useQueryClient();

    return useMutation({
        mutationKey: calendarKeys.events(ownerId),
        mutationFn: async ({
            calendarId,
            id,
            targetCalendarId,
            etag,
        }: {
            calendarId: string;
            id: string;
            targetCalendarId: string;
            etag: string;
        }): Promise<CalendarEvent> => {
            const response = await calendarApi({ ownerId })
                .calendars({ calId: calendarId })
                .events({ id })
                .move.put({ targetCalendarId, etag });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        // A move shows only once answered: a failed one must leave the event in its calendar, or a retry before the
        // refetch would see no calendar to move to.
        onMutate: ({ id }) => cancelIfSingle(queryClient, ownerId, id),
        onSuccess: (moved, _input, write) =>
            write?.single
                ? patchSingleEvent(queryClient, ownerId, moved.id, moved)
                : invalidateEventList(queryClient, ownerId),
        onSettled: () => invalidateEventsSoon(queryClient, ownerId),
        onError: onEventWriteError(queryClient, ownerId),
    });
}

// A form that can see it is behind before it writes anything gets the same answer as the server's 412.
export function useRefuseStaleEvent(ownerId: string): () => void {
    const queryClient = useQueryClient();

    return () => {
        invalidateEventList(queryClient, ownerId);
        toast.error(STALE_WRITE_TOAST);
    };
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

export function useAllSharedCalendarEvents(
    sharedCalendars: readonly SharedCalendar[],
    from: number,
    to: number,
): { data: CalendarEventOccurrence[]; isLoading: boolean } {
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
                return response.data.map((item): CalendarEventOccurrence => {
                    if ('etag' in item) return item;
                    return {
                        id: '',
                        calendarId: sc.calendarId,
                        uid: '',
                        uri: '',
                        title: item.allDay ? 'Busy' : formatFreeBusyTitle(item.endTime),
                        description: null,
                        location: null,
                        startTime: item.startTime,
                        endTime: item.endTime,
                        allDay: item.allDay,
                        rrule: null,
                        timezone: null,
                        parentEventId: null,
                        recurrenceDate: null,
                        status: item.status,
                        sequence: 0,
                        etag: '',
                        data: null,
                        createByUserId: null,
                        invitation: false,
                        createdAt: new Date(0),
                        updatedAt: new Date(0),
                        occurrenceDate: occurrenceDateToString(item.startTime),
                    };
                });
            },
            staleTime: STALE_TIME.TWO_MINUTES,
            enabled: from > 0 && to > 0,
        })),
    });

    const allEvents = results.flatMap((r) => r.data || []);
    const isLoading = results.some((r) => r.isLoading);

    return { data: allEvents, isLoading };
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
            remove,
        }: {
            calendarId: string;
            eventId: string;
            status: RsvpStatus;
            scope?: RecurrenceScope;
            recurrenceDate?: string;
            remove?: boolean;
        }) => {
            const response = await calendarApi({ ownerId })
                .calendars({ calId: calendarId })
                .events({ id: eventId })
                .rsvp.put({ status, scope, recurrenceDate, remove });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: () => invalidateEventList(queryClient, ownerId),
        onError: onMutationError,
    });
}
