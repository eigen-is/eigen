// The routes of the calendar app: calendars, events, RSVP answers, sharing, and import and export. Each one finds the
// Calendar of the owner in the URL, checks that the caller may use it, and passes the work to it. A team has a
// calendar of its own too.

import { occurrencesOf } from '@workspace/lib/calendar/calendar-utils';
import { CALENDAR_NAME_MAX_LENGTH, EVENT_MAX_BYTES, ICS_MAX_BYTES } from '@workspace/lib/constants/calendar';
import type {
    CalendarEvent,
    CalendarItem,
    CalendarShare,
    EventInRange,
    FreeBusyBlock,
    SharedCalendar,
    SharedWithMeCalendar,
} from '@workspace/lib/types/calendar';
import { RECURRENCE_SCOPES } from '@workspace/lib/types/calendar';
import { ICS_CONTENT_TYPE, isIcsFile } from '@workspace/lib/types/file-kinds';
import type { ImportCountsResult } from '@workspace/lib/types/transfer';
import { truncateText } from '@workspace/lib/validation';
import { Elysia, t } from 'elysia';
import { requireNonGuest, requireSelf } from '../lib/auth/access';
import {
    checkCalendarAccess,
    resolveAdministeredCalendar,
    resolveCalendar,
    resolveListedCalendar,
    resolveTransferCalendar,
    routedCalendar,
    syncTeamCalendars,
} from '../lib/calendar/get-calendar';
import { shownEvent } from '../lib/calendar/mappers';
import { ApiError, ICS_IMPORT_MAX_EVENTS, NOT_A_CALENDAR_FILE } from '../lib/core';
import { contentDisposition, readBoundedBodyBytes } from '../lib/core/http';
import { readImportSourceBytes } from '../lib/drive';
import { callerOf } from '../lib/drive/acl';
import { getHome } from '../lib/home';
import { getMemberships } from '../lib/user';
import { calendarPersonOf, referenceOfUser } from '../lib/user/references';
import { betterAuth } from './auth';
import { importFromDriveSchema, integerParam, optionalEnum } from './shared-schemas';

// Field bounds in front of the event ceiling. TEXT is for the ids and keys Eigen mints. Anything a CalDAV PUT
// may store is capped at the ceiling itself, or an event a device wrote could not be edited here.
const TEXT = { maxLength: 512 };
const FREE_TEXT = { maxLength: EVENT_MAX_BYTES };
// An attendee or a reminder is one line of the file, and a file holds no more lines than it holds bytes.
const LINES = { maxItems: EVENT_MAX_BYTES };
const NAME = { maxLength: CALENDAR_NAME_MAX_LENGTH };
// The etag the client loaded, so a write it no longer applies to answers 412.
const LoadedEtag = t.Optional(t.String({ ...TEXT, minLength: 1 }));

const CalendarShareSchema = t.Object({
    targetId: t.String(TEXT),
    permission: t.Union([t.Literal('free-busy'), t.Literal('read'), t.Literal('write')]),
});

const CreateCalendarSchema = t.Object({
    name: t.String(NAME),
    color: t.Optional(t.String(TEXT)),
});

const UpdateCalendarSchema = t.Object({
    name: t.Optional(t.String(NAME)),
    color: t.Optional(t.String(TEXT)),
    visible: t.Optional(t.Boolean()),
    shares: t.Optional(t.Nullable(t.Array(CalendarShareSchema, { maxItems: 100 }))),
});

const ReminderSchema = t.Object({
    type: t.Union([t.Literal('notification'), t.Literal('email')]),
    minutes: t.Number(),
});

// A CAL-ADDRESS is a URI and a CN is free text, so both are the file's to spell however long. A `ref` is the member
// picked for the address, which the write checks.
const AttendeeSchema = t.Object({
    email: t.String(FREE_TEXT),
    name: t.Optional(t.String(FREE_TEXT)),
    ref: t.Optional(t.String(TEXT)),
    status: t.Union([t.Literal('pending'), t.Literal('accepted'), t.Literal('declined'), t.Literal('tentative')]),
    role: t.Union([t.Literal('required'), t.Literal('optional')]),
});

const EventStatusSchema = t.Union([t.Literal('confirmed'), t.Literal('tentative'), t.Literal('cancelled')]);

const EventDataSchema = t.Object({
    reminders: t.Optional(t.Array(ReminderSchema, LINES)),
    attendees: t.Optional(t.Array(AttendeeSchema, LINES)),
    url: t.Optional(t.String(FREE_TEXT)),
    color: t.Optional(t.String(TEXT)),
});

// Which dates of a series a write changes, from the date the user opened. Without them it changes the whole series.
const SeriesScopeSchema = { scope: optionalEnum(RECURRENCE_SCOPES), occurrence: t.Optional(t.String(TEXT)) };

const CreateEventSchema = t.Object({
    title: t.String(FREE_TEXT),
    startTime: t.Date(),
    endTime: t.Date(),
    allDay: t.Boolean(),
    description: t.Optional(t.Nullable(t.String(FREE_TEXT))),
    location: t.Optional(t.Nullable(t.String(FREE_TEXT))),
    rrule: t.Optional(t.Nullable(t.String(FREE_TEXT))),
    timezone: t.Optional(t.Nullable(t.String(TEXT))),
    data: t.Optional(t.Nullable(EventDataSchema)),
});

// What an update may change, and a move to another calendar too.
const EventFieldsSchema = {
    title: t.Optional(t.String(FREE_TEXT)),
    startTime: t.Optional(t.Date()),
    endTime: t.Optional(t.Date()),
    allDay: t.Optional(t.Boolean()),
    description: t.Optional(t.Nullable(t.String(FREE_TEXT))),
    location: t.Optional(t.Nullable(t.String(FREE_TEXT))),
    rrule: t.Optional(t.Nullable(t.String(FREE_TEXT))),
    timezone: t.Optional(t.Nullable(t.String(TEXT))),
    status: t.Optional(EventStatusSchema),
    data: t.Optional(t.Nullable(EventDataSchema)),
    etag: LoadedEtag,
};

const UpdateEventSchema = t.Object({ ...EventFieldsSchema, ...SeriesScopeSchema });

// A move takes the whole series, with the fields typed beside it measured from the date the user opened.
const MoveEventSchema = t.Object({
    ...EventFieldsSchema,
    occurrence: SeriesScopeSchema.occurrence,
    targetCalendarId: t.String(TEXT),
    targetOwnerId: t.Optional(t.String(TEXT)),
});

const UpdateSharedCalendarSchema = t.Object({
    color: t.Optional(t.Nullable(t.String(TEXT))),
    visible: t.Optional(t.Boolean()),
});

const ImportFromDriveIcsSchema = t.Object({
    ...importFromDriveSchema.properties,
    calendarId: t.String({ ...TEXT, minLength: 1 }),
});

const ImportQuerySchema = t.Object({ calendarId: t.String({ ...TEXT, minLength: 1 }) });

export const calendarRouter = new Elysia({ name: 'calendar' })
    .use(betterAuth)

    // --- Calendars ---
    .get(
        '/calendar/:ownerId/calendars',
        async ({ params, user }): Promise<CalendarItem[]> => {
            requireNonGuest(user);
            const calendar = await resolveListedCalendar(user, params.ownerId);
            return calendar.getCalendars();
        },
        { auth: true },
    )

    .post(
        '/calendar/:ownerId/calendars',
        async ({ params, body, user }): Promise<CalendarItem> => {
            requireNonGuest(user);
            const calendar = await resolveAdministeredCalendar(user, params.ownerId);
            return calendar.createCalendar(body);
        },
        { body: CreateCalendarSchema, auth: true },
    )

    .put(
        '/calendar/:ownerId/calendars/:calId',
        async ({ params, body, user }): Promise<CalendarItem> => {
            requireNonGuest(user);
            const calendar = await resolveAdministeredCalendar(user, params.ownerId);
            return await calendar.updateCalendar(params.calId, body);
        },
        { body: UpdateCalendarSchema, auth: true },
    )

    .delete(
        '/calendar/:ownerId/calendars/:calId',
        async ({ params, user }): Promise<void> => {
            requireNonGuest(user);
            const calendar = await resolveAdministeredCalendar(user, params.ownerId);
            await calendar.deleteCalendar(params.calId);
        },
        { auth: true },
    )

    // --- Events ---
    // Aggregates the owner's own calendars only: cross-user shared events come from the calId-scoped route below.
    .get(
        '/calendar/:ownerId/event-range/:from/:to',
        async ({ params, user }): Promise<EventInRange[]> => {
            requireNonGuest(user);
            const calendar = await resolveCalendar(user, params.ownerId);
            const events = await calendar.getEventsInRange(fromUnixSeconds(params.from), fromUnixSeconds(params.to));
            const viewer = calendarPersonOf(user);
            return events.map((event) => shownEvent(event, viewer));
        },
        {
            params: t.Object({ ownerId: t.String(), from: integerParam, to: integerParam }),
            auth: true,
        },
    )

    .get(
        '/calendar/:ownerId/calendars/:calId/event-range/:from/:to',
        // The explicit union annotation stabilizes the Eden type: a free-busy caller gets the redacted shape.
        async ({ params, user }): Promise<EventInRange[] | FreeBusyBlock[]> => {
            requireNonGuest(user);
            const { calendar, permission } = await checkCalendarAccess(user, params.ownerId, params.calId);
            const events = await calendar.getEventsInRange(
                fromUnixSeconds(params.from),
                fromUnixSeconds(params.to),
                params.calId,
            );
            if (permission === 'free-busy') {
                // A cancelled event's existence must not leak into a free/busy view.
                return occurrencesOf(events).flatMap((e): FreeBusyBlock[] =>
                    e.status === 'cancelled'
                        ? []
                        : [{ startTime: e.startTime, endTime: e.endTime, allDay: e.allDay, status: e.status }],
                );
            }
            const viewer = calendarPersonOf(user);
            return events.map((event) => shownEvent(event, viewer));
        },
        {
            params: t.Object({ ownerId: t.String(), calId: t.String(), from: integerParam, to: integerParam }),
            auth: true,
        },
    )

    // A series is edited from one occurrence, and only the master row carries the times the series really runs on.
    .get(
        '/calendar/:ownerId/calendars/:calId/events/:id',
        async ({ params, user }): Promise<CalendarEvent> => {
            requireNonGuest(user);
            const { calendar, permission } = await checkCalendarAccess(user, params.ownerId, params.calId);
            if (permission === 'free-busy') throw new ApiError(403, 'Read permission required');
            const event = await calendar.getEventById(params.calId, params.id);
            if (!event) throw new ApiError(404, 'Event not found');
            return shownEvent(event, calendarPersonOf(user));
        },
        { auth: true },
    )

    .post(
        '/calendar/:ownerId/calendars/:calId/events',
        async ({ params, body, user }): Promise<CalendarEvent> => {
            requireNonGuest(user);
            const { calendar, permission } = await checkCalendarAccess(user, params.ownerId, params.calId);
            if (permission !== 'write') throw new ApiError(403, 'Write permission required');
            return calendar.createEvent(params.calId, { ...body, createByUserId: referenceOfUser(user) }, user);
        },
        { body: CreateEventSchema, auth: true },
    )

    .put(
        '/calendar/:ownerId/calendars/:calId/events/:id',
        async ({ params, body, user }): Promise<CalendarEvent> => {
            requireNonGuest(user);
            const { calendar, permission } = await checkCalendarAccess(user, params.ownerId, params.calId);
            if (permission !== 'write') throw new ApiError(403, 'Write permission required');
            const { etag, ...input } = body;
            return calendar.updateEvent(params.calId, params.id, input, user, etag);
        },
        { body: UpdateEventSchema, auth: true },
    )

    .delete(
        '/calendar/:ownerId/calendars/:calId/events/:id',
        async ({ params, query, user }): Promise<void> => {
            requireNonGuest(user);
            const { calendar, permission } = await checkCalendarAccess(user, params.ownerId, params.calId);
            if (permission !== 'write') throw new ApiError(403, 'Write permission required');
            const { etag, ...at } = query;
            await calendar.deleteEvent(params.calId, params.id, user, etag, at);
        },
        { query: t.Object({ etag: LoadedEtag, ...SeriesScopeSchema }), auth: true },
    )

    // Within one Home the rows move, so the move keeps the organizer link and the data a client cannot send again, and
    // declines nothing. To another owner the series is copied there, and that owner's Home judges the mover's access.
    .put(
        '/calendar/:ownerId/calendars/:calId/events/:id/move',
        async ({ params, body, user }): Promise<CalendarEvent> => {
            requireNonGuest(user);
            const { targetCalendarId, targetOwnerId = params.ownerId, etag, ...input } = body;
            const { calendar, permission } = await checkCalendarAccess(user, params.ownerId, params.calId);
            if (permission !== 'write') throw new ApiError(403, 'Write permission required');
            if (targetOwnerId !== params.ownerId) {
                const to = { ownerId: targetOwnerId, calendarId: targetCalendarId };
                return calendar.moveToOwner(params.calId, params.id, to, input, user, etag);
            }
            const target = await checkCalendarAccess(user, params.ownerId, targetCalendarId);
            if (target.permission !== 'write') throw new ApiError(403, 'Write permission required');
            return calendar.moveEvent(params.calId, params.id, targetCalendarId, etag, input, user);
        },
        { body: MoveEventSchema, auth: true },
    )

    // --- RSVP ---
    .put(
        '/calendar/:ownerId/calendars/:calId/events/:id/rsvp',
        async ({ params, body, user }): Promise<{ success: boolean }> => {
            requireNonGuest(user);
            requireSelf(params.ownerId, user.id);
            const home = await getHome(user.id);
            await home.calendar.rsvp(params.id, user, body);
            return { success: true };
        },
        {
            body: t.Object({
                status: t.Union([t.Literal('accepted'), t.Literal('declined'), t.Literal('tentative')]),
                scope: optionalEnum(RECURRENCE_SCOPES),
                recurrenceDate: t.Optional(t.String(TEXT)),
            }),
            auth: true,
        },
    )

    .get(
        '/calendar/:ownerId/calendars/:calId/access',
        async ({ params, user }): Promise<{ ownerUserId: string; shares: CalendarShare[] }> => {
            requireNonGuest(user);
            const { calendar, permission } = await checkCalendarAccess(user, params.ownerId, params.calId);
            const item = await calendar.getCalendarById(params.calId);
            if (!item) throw new ApiError(404, 'Calendar not found');
            return { ownerUserId: params.ownerId, shares: permission === 'write' ? item.shares || [] : [] };
        },
        { auth: true },
    )

    // `:ownerId` is the queried calendar owner, not the caller, and the answer holds only the caller's own shares.
    .get(
        '/calendar/:ownerId/shared-with-me',
        async ({ params, user }): Promise<SharedWithMeCalendar[]> => {
            requireNonGuest(user);
            const memberships = await getMemberships(user.id);
            const calendar = await routedCalendar(params.ownerId);
            return (await calendar?.getSharedWith(callerOf(user, memberships))) ?? [];
        },
        { auth: true },
    )

    // --- Shared calendars ---
    .get(
        '/calendar/:ownerId/shared',
        async ({ params, user }): Promise<SharedCalendar[]> => {
            requireNonGuest(user);
            requireSelf(params.ownerId, user.id);
            return syncTeamCalendars(user);
        },
        { auth: true },
    )

    .put(
        '/calendar/:ownerId/shared/:id',
        async ({ params, body, user }): Promise<SharedCalendar> => {
            requireNonGuest(user);
            requireSelf(params.ownerId, user.id);
            const calendar = await resolveCalendar(user, user.id);
            return calendar.updateSharedCalendar(params.id, body);
        },
        { body: UpdateSharedCalendarSchema, auth: true },
    )

    .delete(
        '/calendar/:ownerId/shared/:id',
        async ({ params, user }): Promise<void> => {
            requireNonGuest(user);
            requireSelf(params.ownerId, user.id);
            const calendar = await resolveCalendar(user, user.id);
            await calendar.deleteSharedCalendar(params.id);
        },
        { auth: true },
    )

    // --- Export ---
    // Read access is enough: a team member exports the team home's calendar without a share of their own.
    .post(
        '/calendar/:ownerId/export',
        async ({ params, body, user, set }): Promise<string> => {
            requireNonGuest(user);
            const calendar = await resolveTransferCalendar(user, params.ownerId, body.calendarId, 'read');
            const text = await calendar.exportEvents(body.calendarId, body.ids);
            // The clamp keeps one absurd title out of the header. contentDisposition strips path and control
            // characters.
            const only = body.ids?.length === 1 ? await calendar.getEventById(body.calendarId, body.ids[0]) : null;
            const name = only?.title || (calendar.calendarRow(body.calendarId)?.name ?? '');
            set.headers['Content-Type'] = ICS_CONTENT_TYPE;
            set.headers['Content-Disposition'] = contentDisposition(
                'attachment',
                `${truncateText(name.trim(), 200) || 'calendar'}.ics`,
            );
            return text;
        },
        {
            // The same event ceiling the import side enforces: one selection can't outgrow one file.
            body: t.Object({
                calendarId: t.String({ ...TEXT, minLength: 1 }),
                ids: t.Optional(t.Array(t.String(TEXT), { maxItems: ICS_IMPORT_MAX_EVENTS })),
            }),
            auth: true,
        },
    )

    // --- Import ---
    .post(
        '/calendar/:ownerId/import',
        async ({ params, query, request, user, server }): Promise<ImportCountsResult> => {
            requireNonGuest(user);
            const calendar = await resolveTransferCalendar(user, params.ownerId, query.calendarId, 'write');
            // A thousand-event file writes a row apiece before this answers, longer than any server-wide idleTimeout.
            server?.timeout(request, 0);
            return await calendar.home.withHomeHeld(async () => {
                const bytes = await readBoundedBodyBytes(request, ICS_MAX_BYTES);
                return await calendar.importEvents(query.calendarId, bytes);
            });
        },
        { query: ImportQuerySchema, auth: true, parse: 'none' },
    )

    .post(
        '/calendar/:ownerId/import-from-drive',
        async ({ params, body, request, user, server }): Promise<ImportCountsResult> => {
            requireNonGuest(user);
            const calendar = await resolveTransferCalendar(user, params.ownerId, body.calendarId, 'write');
            // The same idle-timeout exemption as the raw import route: silent until the last event lands.
            server?.timeout(request, 0);
            return await calendar.home.withHomeHeld(async () => {
                const bytes = await readImportSourceBytes(user, body, {
                    accepts: isIcsFile,
                    rejection: NOT_A_CALENDAR_FILE,
                    maxBytes: ICS_MAX_BYTES,
                });
                return await calendar.importEvents(body.calendarId, bytes);
            });
        },
        {
            body: ImportFromDriveIcsSchema,
            auth: true,
        },
    );

function fromUnixSeconds(seconds: string): Date {
    return new Date(Number(seconds) * 1000);
}
