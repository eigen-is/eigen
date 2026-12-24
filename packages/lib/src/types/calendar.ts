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

export const CALENDAR_SHARE_PERMISSIONS = ['write', 'read', 'free-busy'] as const;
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

// Who may read an event's details, from its CLASS or its series', and whether it takes up time, from its TRANSP. Only
// the values Eigen acts on: the stored iCalendar text keeps any other, such as CONFIDENTIAL, which reads as private.
export const EVENT_VISIBILITIES = ['public', 'private'] as const;
export type EventVisibility = (typeof EVENT_VISIBILITIES)[number];
export const EVENT_AVAILABILITIES = ['busy', 'free'] as const;
export type EventAvailability = (typeof EVENT_AVAILABILITIES)[number];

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
    visibility: EventVisibility;
    availability: EventAvailability;
    sequence: number;
    etag: string;
    data: EventData | null;
    createByUserId: Reference | null;
    // Someone else organizes it, so the owner may only answer it: its organizer's stamp is not the owner, judged on
    // the series for an override.
    invitation: boolean;
    // How many guests of an invitation `data` leaves out, there only on an event the web app reads.
    remainingAttendees?: number;
    createdAt: Date;
    updatedAt: Date;
};

// `rrule` is the series' rule on every date, also on an edited one, whose stored event holds none.
export type CalendarEventOccurrence = CalendarEvent & {
    // The occurrence's key in its series, a YYYY-MM-DD day that stays when the occurrence moves.
    occurrenceDate: string;
};

// An event as a range read answers it: once, with every date the range holds of it. Each date lasts as long as the event.
export type EventInRange = CalendarEvent & {
    dates: Pick<CalendarEventOccurrence, 'startTime' | 'occurrenceDate'>[];
};

// Which occurrences of a series a change or an answer applies to.
export const RECURRENCE_SCOPES = ['this', 'this-and-following', 'all'] as const;
export type RecurrenceScope = (typeof RECURRENCE_SCOPES)[number];

// Which dates of a series a write changes: `occurrence` is the key of the date the user opened. Without them it
// changes the whole series.
export type SeriesScope = { scope?: RecurrenceScope; occurrence?: string };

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
    visibility?: EventVisibility;
    availability?: EventAvailability;
    data?: EventData | null;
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
    visibility?: EventVisibility;
    availability?: EventAvailability;
    data?: EventData | null;
};

// What a save changes on the date the user opened, which the server measures against that date.
export type EventChanges = Omit<UpdateEventInput, 'calendarId' | 'id' | 'etag'>;

// A move of the whole series to a calendar of `targetOwnerId`, by default the event's own owner, with what changed.
export type MoveEventInput = UpdateEventInput & {
    occurrence?: string;
    targetCalendarId: string;
    targetOwnerId?: string;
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
