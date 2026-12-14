// The calendar types the API and the Calendar app share: calendars, events and their occurrences, guests,
// reminders, sharing, the views a user picks from and the inputs that create or change them.

import type { Reference } from './owner';

export const IMIP_METHODS = ['REQUEST', 'REPLY', 'CANCEL'] as const;
export type ImipMethod = (typeof IMIP_METHODS)[number];

// The views a user picks from, in the order every picker lists them.
export const CALENDAR_VIEW_MODES = ['day', '3day', 'week', 'month', 'schedule'] as const;
export type CalendarViewMode = (typeof CALENDAR_VIEW_MODES)[number];

export type Reminder = {
    type: 'notification' | 'email';
    minutes: number;
};

// `ref` is the person behind the address, which only the server stamps on the line.
export type Attendee = {
    email: string;
    name?: string;
    status: 'pending' | 'accepted' | 'declined' | 'tentative';
    role: 'required' | 'optional';
    ref?: Reference;
};

// Who someone is to an event line: the person a stamped line must name, and the address a line with no stamp holds.
export type CalendarPerson = { ref?: Reference; email?: string };

// A guest's reply to an invitation: every status but the pending one before it.
export type RsvpStatus = Exclude<Attendee['status'], 'pending'>;

// `userId` is the organizer's Home, known only from the invitation link a guest's copy carries, and `ref` the person,
// as on an attendee, or the team that organizes its own event.
export type Organizer = { userId?: Reference; email: string; name?: string; ref?: Reference };

export type EventData = {
    reminders?: Reminder[];
    attendees?: Attendee[];
    organizer?: Organizer;
    organizerEventId?: string;
    url?: string;
    color?: string;
};

export const CALENDAR_SHARE_PERMISSIONS = ['free-busy', 'read', 'write'] as const;
type CalendarSharePermission = (typeof CALENDAR_SHARE_PERMISSIONS)[number];

// `targetId` names a member or a team; a calendar is never shared outside the server.
export type CalendarShare = {
    targetId: Reference;
    permission: CalendarSharePermission;
};

// A share as a save sends it: one read from the stored list goes back as it is, and an added one names a person the
// server checks, picked or typed.
export type CalendarShareInput = {
    targetId: string;
    permission: CalendarSharePermission;
};

// One of an owner's calendars as the caller sees it in that owner's list of calendars shared with them, with the
// strongest permission the caller holds on it.
export type SharedWithMeCalendar = {
    calendarId: string;
    name: string;
    color: string;
    permission: CalendarSharePermission;
};

export type CalendarItem = {
    id: string;
    name: string;
    color: string;
    isDefault: boolean;
    visible: boolean;
    ctag: number;
    shares: CalendarShare[] | null;
    createdAt: Date;
    updatedAt: Date;
};

// One calendar a viewer may write in, own or shared, with the home it lives in: two homes can hold an id
// apiece, so a chooser needs both to name a target.
export type CalendarOption = {
    id: string;
    name: string;
    color: string;
    ownerId: string;
};

export type CalendarEvent = {
    id: string;
    calendarId: string;
    uid: string;
    uri: string;
    title: string;
    description: string | null;
    location: string | null;
    startTime: Date;
    endTime: Date;
    allDay: boolean;
    rrule: string | null;
    timezone: string | null;
    parentEventId: string | null;
    recurrenceDate: string | null;
    status: 'confirmed' | 'tentative' | 'cancelled';
    sequence: number;
    etag: string;
    data: EventData | null;
    createByUserId: Reference | null;
    // Someone else organizes it, so the owner may only answer it: its organizer's stamp is not the owner, judged on
    // the series for an override.
    invitation: boolean;
    createdAt: Date;
    updatedAt: Date;
};

export type CalendarEventOccurrence = CalendarEvent & {
    // The occurrence's key in its series, a YYYY-MM-DD day that stays when the occurrence moves.
    occurrenceDate: string;
};

// Which occurrences of a series a change or an answer applies to.
export const RECURRENCE_SCOPES = ['this', 'this-and-following', 'all'] as const;
export type RecurrenceScope = (typeof RECURRENCE_SCOPES)[number];

// One occurrence's save at a scope: `edited` is the occurrence as the save leaves it, and `seriesData` the master's
// data when the save changes it.
export type SaveOccurrenceInput = {
    occurrence: CalendarEventOccurrence;
    scope: RecurrenceScope;
    edited: Pick<
        CalendarEvent,
        'title' | 'description' | 'location' | 'allDay' | 'startTime' | 'endTime' | 'rrule' | 'timezone' | 'data'
    >;
    seriesData?: EventData;
};

export type FreeBusyBlock = {
    startTime: Date;
    endTime: Date;
    allDay: boolean;
    status: 'confirmed' | 'tentative';
};

export type CreateEventInput = {
    calendarId: string;
    title: string;
    startTime: Date;
    endTime: Date;
    allDay: boolean;
    description?: string | null;
    location?: string | null;
    rrule?: string | null;
    timezone?: string | null;
    parentEventId?: string | null;
    recurrenceDate?: string | null;
    status?: 'confirmed' | 'tentative' | 'cancelled';
    data?: EventData | null;
    // The etag of the master an override is written into, as its dialog loaded it.
    etag?: string;
};

export type UpdateEventInput = {
    calendarId: string;
    id: string;
    etag: string;
    title?: string;
    startTime?: Date;
    endTime?: Date;
    allDay?: boolean;
    description?: string | null;
    location?: string | null;
    rrule?: string | null;
    timezone?: string | null;
    status?: 'confirmed' | 'tentative' | 'cancelled';
    data?: EventData | null;
};

export type UpdateCalendarInput = {
    id: string;
    name?: string;
    color?: string;
    visible?: boolean;
    shares?: CalendarShareInput[] | null;
};

export type UpdateSharedCalendarInput = {
    id: string;
    color?: string | null;
    visible?: boolean;
};

export type SharedCalendar = {
    id: string;
    ownerUserId: string;
    calendarId: string;
    calendarName: string;
    calendarColor: string;
    permission: CalendarSharePermission;
    color: string | null;
    visible: boolean;
    createdAt: Date;
    updatedAt: Date;
};
