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
    isPrivate: boolean,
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
        private: isPrivate,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
    };
}

// An event row, the resource it was projected from, whether that file calls it private and, for an override, its series'
// rule and data: what every read of a stored event starts from.
export type JoinedEvent = {
    events: typeof schema.events.$inferSelect;
    resources: { uri: string; etag: string };
    private: boolean;
    series: { rrule: string | null; data: EventData | null } | null;
};

// An event is the owner's own while its organizer's stamp names them, and one with no organizer is everyone's own. On a
// team the invitation link decides, as the team's own events name the team or the member who first gave them guests.
export function toEvent(row: JoinedEvent, ownerId: string): CalendarEvent {
    const data = row.series ? row.series.data : row.events.data;
    const team = parseOwnerId(ownerId).type === 'team';
    const invitation = !!data?.organizer && (team ? !!data.organizerEventId : data.organizer.ref !== ownerId);
    return dbEventToCalendarEvent(row.events, row.resources, invitation, row.private);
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
