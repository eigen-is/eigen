// The shapes the calendar routes answer with, made from stored rows: an event, with whether it is an invitation for the
// Home it is stored in, a calendar and a calendar someone shared. Every read of the store passes its rows through here.

import type { CalendarEvent, CalendarItem, EventData, SharedCalendar } from '@workspace/lib/types/calendar';
import { parseOwnerId } from '@workspace/lib/types/owner';
import type * as schema from './schema';

// The name and the hash live on the resource, so a projected row reads them there instead of keeping a copy that can drift.
function dbEventToCalendarEvent(
    row: typeof schema.events.$inferSelect,
    resource: { uri: string; etag: string },
    invitation: boolean,
): CalendarEvent {
    return {
        id: row.id,
        calendarId: row.calendarId,
        uid: row.uid,
        uri: resource.uri,
        title: row.title,
        description: row.description ?? null,
        location: row.location ?? null,
        startTime: row.startTime,
        endTime: row.endTime,
        allDay: row.allDay,
        rrule: row.rrule ?? null,
        timezone: row.timezone ?? null,
        parentEventId: row.parentEventId ?? null,
        recurrenceDate: row.recurrenceDate ?? null,
        status: row.status,
        sequence: row.sequence,
        etag: resource.etag,
        data: row.data ?? null,
        createByUserId: row.createByUserId ?? null,
        invitation,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
    };
}

// An event row, the resource it was projected from and, for an override, its series' data: what every read of a
// stored event answers with.
export type JoinedEvent = {
    events: typeof schema.events.$inferSelect;
    resources: { uri: string; etag: string };
    series: { id: string; data: EventData | null } | null;
};

// `ownerId` is the Home the event is stored in.
export function toEvent(row: JoinedEvent, ownerId: string): CalendarEvent {
    const judged = row.series ? row.series.data : row.events.data;
    return dbEventToCalendarEvent(row.events, row.resources, isInvitation(judged, ownerId));
}

// An event is the owner's own while its organizer's stamp names them, and one with no organizer is everyone's own. A
// team names no person, so there the invitation link decides: an event a member organized carries the member's stamp.
function isInvitation(data: EventData | null, ownerId: string): boolean {
    if (!data?.organizer) return false;
    if (parseOwnerId(ownerId).type === 'team') return !!data.organizerEventId;
    return data.organizer.ref !== ownerId;
}

export function dbCalendarToCalendarItem(row: typeof schema.calendars.$inferSelect): CalendarItem {
    return {
        id: row.id,
        name: row.name,
        color: row.color,
        isDefault: row.isDefault,
        visible: row.visible,
        ctag: row.ctag,
        shares: row.shares ?? null,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
    };
}

export function dbRowToSharedCalendar(row: typeof schema.sharedCalendars.$inferSelect): SharedCalendar {
    return {
        id: row.id,
        ownerUserId: row.ownerUserId,
        calendarId: row.calendarId,
        calendarName: row.calendarName,
        calendarColor: row.calendarColor,
        permission: row.permission,
        color: row.color ?? null,
        visible: row.visible,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
    };
}
