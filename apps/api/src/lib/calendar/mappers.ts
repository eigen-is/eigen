// The shapes the calendar routes answer with, made from stored rows: an event, with whether it is an invitation for the
// Home it is stored in, a calendar and a calendar someone shared. Every read of the store passes its rows through here.
// A route that reads events also shortens an invitation for the web app, since anyone can mail one with a megabyte of
// title or guests, while the rest of the server, such as CalDAV, reads it whole.

import { guestMatcher } from '@workspace/lib/calendar/calendar-utils';
import type {
    CalendarEvent,
    CalendarItem,
    CalendarPerson,
    EventData,
    SharedCalendar,
} from '@workspace/lib/types/calendar';
import { parseOwnerId } from '@workspace/lib/types/owner';
import { truncateText } from '@workspace/lib/validation';
import type * as schema from './schema';

// Where Google Calendar cuts both.
const INVITATION_TITLE_MAX_LENGTH = 1024;
const INVITATION_LOCATION_MAX_LENGTH = 1024;
const INVITATION_MAX_ATTENDEES = 500;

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
        visibility: row.visibility,
        availability: row.availability,
        sequence: row.sequence,
        etag: resource.etag,
        data: row.data ?? null,
        createByUserId: row.createByUserId ?? null,
        invitation,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
    };
}

// An event row, the resource it was projected from and, for an override, its series' rule and data: what every read of
// a stored event starts from.
export type JoinedEvent = {
    events: typeof schema.events.$inferSelect;
    resources: { uri: string; etag: string };
    series: { rrule: string | null; data: EventData | null } | null;
};

// An event is the owner's own while its organizer's stamp names them, and one with no organizer is everyone's own. On a
// team the invitation link decides, as the team's own events name the team or the member who first gave them guests.
export function toEvent(row: JoinedEvent, ownerId: string): CalendarEvent {
    const data = row.series ? row.series.data : row.events.data;
    const team = parseOwnerId(ownerId).type === 'team';
    const invitation = !!data?.organizer && (team ? !!data.organizerEventId : data.organizer.ref !== ownerId);
    return dbEventToCalendarEvent(row.events, row.resources, invitation);
}

// A save can't write an invitation's text or guests, so only an invitation is cut: what a save of the viewer's own event
// sends back must be whole. The viewer's line leads, since every date drawn looks for it, and the organizer's is kept,
// since a guest list draws them apart from the count of the others.
export function shownEvent<T extends CalendarEvent>(event: T, viewer: CalendarPerson): T {
    if (!event.invitation) return event;
    const guests = event.data?.attendees ?? [];
    const leading = new Set(
        [viewer, event.data?.organizer ?? {}].flatMap((person) => guests.find(guestMatcher(person)) ?? []),
    );
    const attendees = [...leading, ...guests.filter((guest) => !leading.has(guest))];
    return {
        ...event,
        title: truncateText(event.title, INVITATION_TITLE_MAX_LENGTH),
        location: event.location && truncateText(event.location, INVITATION_LOCATION_MAX_LENGTH),
        data: { ...event.data, attendees: attendees.slice(0, INVITATION_MAX_ATTENDEES) },
        remainingAttendees: Math.max(guests.length - INVITATION_MAX_ATTENDEES, 0),
    };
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
