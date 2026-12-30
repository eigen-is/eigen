// A Calendar over a temp home of its own, the way the calendar store tests build one, and the reads they assert
// with: a resource's stored bytes, its row, the projected events and the bytes the rows hold. The owner is a
// real row in the server's users database, since a write looks up the people it adds.

import { join } from 'node:path';
import { occurrencesOf } from '@workspace/lib/calendar/calendar-utils';
import { testRef } from '@workspace/lib/test/reference';
import type { CalendarEvent, CalendarEventOccurrence, CalendarItem, EventInRange } from '@workspace/lib/types/calendar';
import { and, eq, sql } from 'drizzle-orm';
import { user as userSchema } from '../../auth-schema';
import { getAuthDrizzleDb } from '../lib/auth/auth';
import { Calendar } from '../lib/calendar/calendar';
import * as schema from '../lib/calendar/schema';
import type { ParsedEvent } from '../lib/ical/ical-parse';
import type { TestHome } from './home-test-helpers';
import { openTestHome } from './home-test-helpers';
import type { TestUser } from './setup';
import { assertJson, call, ensureServer } from './setup';
import { TEST_DATA_DIR } from './test-env';
import { findOrFail, present } from './wait-test-helpers';

// `reopen()` on what it returns simulates a restart.
export async function makeCalendar(): Promise<TestHome<Calendar>> {
    await ensureServer();
    const id = crypto.randomUUID().replaceAll('-', '');
    const owner = { id, email: `me-${id}@test.local`, name: 'Ada Lovelace' };
    const now = new Date();
    getAuthDrizzleDb()
        .insert(userSchema)
        .values({ ...owner, emailVerified: true, createdAt: now, updatedAt: now })
        .run();
    return openTestHome((home) => new Calendar(home), join(TEST_DATA_DIR, 'calendar', `home-${id}`), owner);
}

// The stored bytes of a resource, which are the truth every calendar assertion reads.
export async function resourceTextOf(calendar: Calendar, calendarId: string, uri: string): Promise<string> {
    const resource = await calendar.getResource(calendarId, uri);
    if (!resource) throw new Error(`no resource stored at ${calendarId}/${uri}`);
    return new TextDecoder().decode(resource.bytes);
}

// Every row the projection holds for one calendar, overrides and cancelled occurrences included.
export const storedEvents = (calendar: Calendar, calendarId: string): CalendarEvent[] =>
    calendar.joinedEvents(eq(schema.events.calendarId, calendarId)).map((row) => calendar.toEvent(row));

// The occurrences the web app draws from a range route's answer.
export const drawnFrom = async (res: Response): Promise<CalendarEventOccurrence[]> =>
    occurrencesOf(await assertJson<EventInRange[]>(res));

// One VEVENT's lines, the body a store test PUTs.
export const vevent = (uid: string, summary: string, extra: string[] = []): string[] => [
    'BEGIN:VEVENT',
    `UID:${uid}`,
    'DTSTART:20260401T100000Z',
    'DTEND:20260401T110000Z',
    `SUMMARY:${summary}`,
    ...extra,
    'END:VEVENT',
];

// The route a calendar's events are listed, created and changed under.
export const eventsUrl = (user: TestUser, calendarId: string): string =>
    `/calendar/${user.id}/calendars/${calendarId}/events`;

// A DAV PUT carrying no precondition — the shortest way to store a resource.
export const putResource = (calendar: Calendar, calendarId: string, uri: string, body: string) =>
    calendar.putResource(calendarId, uri, body, { ifMatch: null, ifNoneMatch: null });

export async function defaultCalendarId(harness: TestHome<Calendar>): Promise<string> {
    return (await harness.instance.getCalendars())[0].id;
}

// The id of the default calendar of a person, or of a team they are in, read over the API.
export async function defaultCalendarOf(user: TestUser, ownerId = user.id): Promise<string> {
    const calendars = await assertJson<CalendarItem[]>(await call(user, 'GET', `/calendar/${ownerId}/calendars`));
    return findOrFail(calendars, (calendar) => calendar.isDefault).id;
}

export const resourceRowOf = (calendar: Calendar, calendarId: string, uri: string) =>
    present(
        calendar.db
            .select()
            .from(schema.resources)
            .where(and(eq(schema.resources.calendarId, calendarId), eq(schema.resources.uri, uri)))
            .get(),
        `the row of ${calendarId}/${uri}`,
    );

// The calendar's ctag, the counter a client's sync compares, read from its row.
export const ctagOf = (calendar: Calendar, calendarId: string): number =>
    present(calendar.calendarRow(calendarId), `the calendar ${calendarId}`).ctag;

// The bytes the rows really hold, which the running counter must agree with.
export const storedBytes = (calendar: Calendar): number =>
    present(
        calendar.db
            .select({ total: sql<number>`COALESCE(SUM(length(${schema.resources.ics})), 0)` })
            .from(schema.resources)
            .get(),
        'the sum of the stored bytes',
    ).total;

// A REQUEST as inbound mail hands it over: one event, linked by its verified sender and its UID alone.
export const receiveMailed = (calendar: Calendar, parsed: ParsedEvent, sender: string): Promise<void> =>
    calendar.receiveRequest([parsed], {
        organizerEmail: sender,
        organizerEventId: parsed.uid,
        organizerUserId: testRef(sender),
        createByUserId: testRef(sender),
    });
