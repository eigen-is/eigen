import { afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { seriesEditFromOccurrence } from '@workspace/lib/calendar/calendar-utils';
import type {
    CalendarEvent,
    CalendarEventOccurrence,
    CalendarItem,
    FreeBusyBlock,
    SharedCalendar,
} from '@workspace/lib/types/calendar';
import type { Notification } from '@workspace/lib/types/notification';
import * as schema from '../../lib/calendar/schema';
import { getHome } from '../../lib/home';
import { clearHomeRestoring, markHomeRestoring } from '../../lib/home/get-home';
import { drainHomeDeliveries } from '../../lib/home/home-relay';
import { parseIcs } from '../../lib/ical';
import * as mailer from '../../lib/mailer/mailer';
import {
    CALENDAR_TEST_ROOT,
    defaultCalendarId,
    makeCalendar,
    putResource,
    receiveMailed,
    resourceTextOf,
    storedBytes,
    storedEvents,
    vevent,
} from '../calendar-test-helpers';
import { vcal } from '../ics-test-helpers';
import { testRef } from '../reference-test-helpers';
import type { TestContext, TestUser } from '../setup';
import {
    assertJson,
    call,
    createTestGuest,
    eventually,
    findOrFail,
    freshUser,
    getTestContext,
    present,
} from '../setup';

let ctx: TestContext;
let alice: TestUser;
let bob: TestUser;
let charlie: TestUser;

beforeAll(async () => {
    ctx = await getTestContext();
    alice = ctx.alice.user;
    bob = ctx.bob.user;
    charlie = ctx.charlie.user;
});

// Wednesday 12 March 2025: the day, and the hour most events below are on.
const DAY = Date.parse('2025-03-12T00:00:00Z') / 1000;
const ONE_HOUR = {
    startTime: new Date('2025-03-12T10:00:00Z'),
    endTime: new Date('2025-03-12T11:00:00Z'),
    allDay: false,
};
const later = (time: Date, ms: number) => new Date(time.getTime() + ms);

const calendarsUrl = (owner: TestUser) => `/calendar/${owner.id}/calendars`;
const eventsUrl = (owner: TestUser, calendarId: string) => `${calendarsUrl(owner)}/${calendarId}/events`;

const calendarsOf = async (owner: TestUser) =>
    assertJson<CalendarItem[]>(await call(owner, 'GET', calendarsUrl(owner)));

const newCalendar = async (owner: TestUser, name: string) =>
    assertJson<CalendarItem>(await call(owner, 'POST', calendarsUrl(owner), { name, color: '#34a853' }));

const newEvent = async (owner: TestUser, calendarId: string, fields: object) =>
    assertJson<CalendarEvent>(await call(owner, 'POST', eventsUrl(owner, calendarId), { ...ONE_HOUR, ...fields }));

const shareWith = async (owner: TestUser, calendarId: string, shares: object[]) =>
    assertJson<CalendarItem>(await call(owner, 'PUT', `${calendarsUrl(owner)}/${calendarId}`, { shares }));

// The occurrences of one calendar in the days from DAY on.
const occurrencesIn = async (owner: TestUser, calendarId: string, days: number) =>
    assertJson<CalendarEventOccurrence[]>(
        await call(owner, 'GET', `${calendarsUrl(owner)}/${calendarId}/event-range/${DAY}/${DAY + days * 86400}`),
    );

const sharedWith = async (reader: TestUser) =>
    assertJson<SharedCalendar[]>(await call(reader, 'GET', `/calendar/${reader.id}/shared`));

describe('Calendar', () => {
    describe('Calendar CRUD', () => {
        test('a new user has one calendar, the default one under their own name', async () => {
            const owner = await freshUser('Calendar Owner');
            const calendars = await calendarsOf(owner);
            expect(calendars.map((c) => [c.name, c.isDefault])).toEqual([['Calendar Owner', true]]);
        });

        test('create calendar', async () => {
            const cal = await newCalendar(alice, 'Work');
            expect(cal.name).toBe('Work');
            expect(cal.color).toBe('#34a853');
            expect(cal.isDefault).toBe(false);
            expect((await calendarsOf(alice)).filter((c) => c.id === cal.id)).toEqual([cal]);
        });

        test('update calendar name and color', async () => {
            const work = await newCalendar(alice, 'Work');
            const { shares } = await shareWith(alice, work.id, [{ targetId: bob.id, permission: 'read' }]);
            expect(shares).toHaveLength(1);
            const res = await call(alice, 'PUT', `${calendarsUrl(alice)}/${work.id}`, {
                name: 'Work Projects',
                color: '#4285f4',
            });
            const updated = await assertJson<CalendarItem>(res);
            expect(updated.name).toBe('Work Projects');
            expect(updated.color).toBe('#4285f4');
            // The request names no shares, so it takes nobody's access away.
            expect(updated.shares).toEqual(shares);
        });

        test('delete non-default calendar succeeds', async () => {
            const work = await newCalendar(alice, 'Work');
            const res = await call(alice, 'DELETE', `${calendarsUrl(alice)}/${work.id}`);
            expect(res.status).toBe(200);
            expect((await calendarsOf(alice)).map((c) => c.id)).not.toContain(work.id);
        });

        test('delete default calendar fails', async () => {
            const personal = findOrFail(await calendarsOf(alice), (c) => c.isDefault);
            const res = await call(alice, 'DELETE', `${calendarsUrl(alice)}/${personal.id}`);
            expect(res.status).toBe(400);
            expect((await calendarsOf(alice)).map((c) => c.id)).toContain(personal.id);
        });

        const createCalendarRequest = (body: object) => call(alice, 'POST', calendarsUrl(alice), body);

        // Apple writes the eight-digit form, so a calendar takes three, six or eight digits in either case.
        test.each(['javascript:alert(1)', '#abcd', '#aabbccd', 'aabbcc', 'rgb(1, 2, 3)'])(
            'the color %p is refused',
            async (color) => {
                const name = `Odd ${crypto.randomUUID()}`;
                const res = await createCalendarRequest({ name, color });
                expect(res.status).toBe(400);
                expect((await calendarsOf(alice)).map((c) => c.name)).not.toContain(name);
            },
        );

        test.each(['#ABC', '#aabbcc', '#AABBCCDD'])('the color %p is taken', async (color) => {
            const created = await assertJson<CalendarItem>(await createCalendarRequest({ name: 'Hex', color }));
            expect(created.color).toBe(color);
        });

        test('a 3 000-character name is refused', async () => {
            const name = 'x'.repeat(3000);
            const res = await createCalendarRequest({ name, color: '#34a853' });
            expect(res.status).toBe(422);
            expect((await calendarsOf(alice)).filter((c) => c.name.startsWith('xxx'))).toEqual([]);
        });

        test('a calendar created without a color gets the default one', async () => {
            const created = await assertJson<CalendarItem>(await createCalendarRequest({ name: 'No Color' }));
            expect(created.color).toBe('#4285f4');
        });

        test('an update refuses a bad color and a bad name, and keeps the stored ones', async () => {
            const created = await newCalendar(alice, 'Bounded');
            const update = (body: object) => call(alice, 'PUT', `${calendarsUrl(alice)}/${created.id}`, body);

            expect((await update({ color: 'javascript:alert(1)' })).status).toBe(400);
            expect((await update({ name: 'y'.repeat(3000) })).status).toBe(422);
            // Apple writes the eight-digit form; it stays valid.
            expect((await update({ color: '#34a85380' })).status).toBe(200);

            const stored = findOrFail(await calendarsOf(alice), (c) => c.id === created.id);
            expect(stored.name).toBe('Bounded');
            expect(stored.color).toBe('#34a85380');
        });
    });

    describe('Event CRUD', () => {
        let calendarId: string;

        beforeAll(async () => {
            calendarId = (await newCalendar(alice, 'Event CRUD')).id;
        });

        test('create event with all fields', async () => {
            const event = await newEvent(alice, calendarId, {
                title: 'Team Standup',
                description: 'Daily sync',
                location: 'Room A',
                data: { reminders: [{ type: 'notification', minutes: 10 }] },
            });
            expect(event.title).toBe('Team Standup');
            expect(event.description).toBe('Daily sync');
            expect(event.location).toBe('Room A');
            expect(event.startTime).toEqual(ONE_HOUR.startTime);
            expect(event.endTime).toEqual(ONE_HOUR.endTime);
            expect(event.allDay).toBe(false);
            expect(event.status).toBe('confirmed');
            expect(event.uid).toMatch(/^[0-9a-f-]{36}$/);
            expect(event.uri).toMatch(/^[0-9a-f-]{36}\.ics$/);
            expect(event.data?.reminders).toEqual([{ type: 'notification', minutes: 10 }]);
        });

        test('create event with minimal fields', async () => {
            const event = await newEvent(alice, calendarId, { title: 'Lunch' });
            expect(event.title).toBe('Lunch');
            expect(event.description).toBeNull();
            expect(event.location).toBeNull();
            expect(event.status).toBe('confirmed');
        });

        test('update event partially', async () => {
            const created = await newEvent(alice, calendarId, {
                title: 'Team Standup',
                description: 'Daily sync',
                location: 'Room A',
            });
            const res = await call(alice, 'PUT', `${eventsUrl(alice, calendarId)}/${created.id}`, {
                title: 'Team Standup (updated)',
                location: 'Room B',
            });
            const event = await assertJson<CalendarEvent>(res);
            expect(event.title).toBe('Team Standup (updated)');
            expect(event.location).toBe('Room B');
            expect(event.description).toBe('Daily sync');
        });

        test('updating with the current etag succeeds, a stale one is rejected with 412', async () => {
            const loaded = await newEvent(alice, calendarId, { title: 'Loaded' });
            const url = `${eventsUrl(alice, calendarId)}/${loaded.id}`;
            const put = (body: object): Promise<Response> => call(alice, 'PUT', url, body);

            const first = await assertJson<CalendarEvent>(await put({ title: 'Fresh', etag: loaded.etag }));
            expect(first.title).toBe('Fresh');

            const second = await put({ title: 'Loser', etag: loaded.etag });
            expect(second.status).toBe(412);
            const stored = await assertJson<CalendarEvent>(await call(alice, 'GET', url));
            expect(stored.title).toBe('Fresh');
            expect(stored.etag).toBe(first.etag);

            const unconditional = await assertJson<CalendarEvent>(await put({ title: 'No precondition' }));
            expect(unconditional.title).toBe('No precondition');
        });

        test('delete event', async () => {
            const created = await newEvent(alice, calendarId, { title: 'To Delete' });
            const drawn = async () => {
                const range = `/calendar/${alice.id}/event-range/${DAY}/${DAY + 86400}`;
                const events = await assertJson<CalendarEventOccurrence[]>(await call(alice, 'GET', range));
                return events.some((e) => e.id === created.id);
            };
            expect(await drawn()).toBe(true);

            const res = await call(alice, 'DELETE', `${eventsUrl(alice, calendarId)}/${created.id}`);
            expect(res.status).toBe(200);
            expect(await drawn()).toBe(false);
        });
    });

    describe('RRULE storage and round-trip', () => {
        let calendarId: string;

        beforeAll(async () => {
            calendarId = (await newCalendar(alice, 'Rules')).id;
        });

        // ical.js owns the serialization, so the parts of a rule round-trip by meaning, not by order.
        test.each([
            'FREQ=WEEKLY;BYDAY=WE',
            'FREQ=MONTHLY;BYMONTHDAY=15;COUNT=12',
            'FREQ=DAILY;INTERVAL=3',
            'FREQ=MONTHLY;BYDAY=FR;BYSETPOS=-1',
            'FREQ=WEEKLY;BYDAY=MO;BYHOUR=9;BYMINUTE=30',
        ])('the rule %s comes back as it went in', async (rrule) => {
            const event = await newEvent(alice, calendarId, { title: 'Ruled', rrule });
            expect(event.rrule?.split(';').sort()).toEqual(rrule.split(';').sort());
        });

        test('non-recurring event has null rrule', async () => {
            const event = await newEvent(alice, calendarId, { title: 'One-off Meeting' });
            expect(event.rrule).toBeNull();
        });
    });

    describe('Recurrence expansion', () => {
        let calendarId: string;

        beforeAll(async () => {
            calendarId = (await newCalendar(alice, 'Expansion')).id;
            await newEvent(alice, calendarId, { title: 'Weekly Sync', rrule: 'FREQ=WEEKLY;BYDAY=WE' });
        });

        test('weekly recurring event expands in range', async () => {
            const events = await occurrencesIn(alice, calendarId, 28);
            expect(events.map((e) => [e.title, e.occurrenceDate])).toEqual([
                ['Weekly Sync', '2025-03-12'],
                ['Weekly Sync', '2025-03-19'],
                ['Weekly Sync', '2025-03-26'],
                ['Weekly Sync', '2025-04-02'],
            ]);
        });

        test('events outside range are excluded', async () => {
            const res = await call(alice, 'GET', `${calendarsUrl(alice)}/${calendarId}/event-range/1/100`);
            expect(await assertJson<CalendarEventOccurrence[]>(res)).toEqual([]);
        });
    });

    describe('Recurrence exceptions', () => {
        // A calendar of its own with one weekly series, and the four occurrences it draws.
        async function weeklySeries() {
            const calendarId = (await newCalendar(alice, 'Exceptions')).id;
            const series = await newEvent(alice, calendarId, { title: 'Weekly Sync', rrule: 'FREQ=WEEKLY' });
            const occurrences = await occurrencesIn(alice, calendarId, 28);
            expect(occurrences.map((e) => e.occurrenceDate)).toEqual([
                '2025-03-12',
                '2025-03-19',
                '2025-03-26',
                '2025-04-02',
            ]);
            return { calendarId, series, occurrences };
        }

        test('cancel a single occurrence', async () => {
            const { calendarId, series, occurrences } = await weeklySeries();
            await newEvent(alice, calendarId, {
                title: 'Weekly Sync',
                startTime: occurrences[1].startTime,
                endTime: occurrences[1].endTime,
                parentEventId: series.id,
                recurrenceDate: '2025-03-19',
                status: 'cancelled',
            });
            const after = await occurrencesIn(alice, calendarId, 28);
            expect(after.map((e) => e.occurrenceDate)).toEqual(['2025-03-12', '2025-03-26', '2025-04-02']);
        });

        test('modify a single occurrence', async () => {
            const { calendarId, series, occurrences } = await weeklySeries();
            await newEvent(alice, calendarId, {
                title: 'Weekly Sync (moved)',
                startTime: later(occurrences[0].startTime, 3600_000),
                endTime: later(occurrences[0].endTime, 3600_000),
                parentEventId: series.id,
                recurrenceDate: '2025-03-12',
            });
            const after = await occurrencesIn(alice, calendarId, 28);
            expect(after.map((e) => [e.title, e.startTime.toISOString()]).sort()).toEqual([
                ['Weekly Sync (moved)', '2025-03-12T11:00:00.000Z'],
                ['Weekly Sync', '2025-03-19T10:00:00.000Z'],
                ['Weekly Sync', '2025-03-26T10:00:00.000Z'],
                ['Weekly Sync', '2025-04-02T10:00:00.000Z'],
            ]);
        });

        test('cancelling a modified exception hides it instead of resurfacing original', async () => {
            const { calendarId, series, occurrences } = await weeklySeries();
            const exception = await newEvent(alice, calendarId, {
                title: 'Weekly Sync (modified)',
                startTime: later(occurrences[0].startTime, 1800_000),
                endTime: later(occurrences[0].endTime, 1800_000),
                parentEventId: series.id,
                recurrenceDate: '2025-03-12',
            });
            // What "delete this event" sends for an occurrence that was modified before.
            const res = await call(alice, 'PUT', `${eventsUrl(alice, calendarId)}/${exception.id}`, {
                status: 'cancelled',
            });
            expect(res.status).toBe(200);
            const after = await occurrencesIn(alice, calendarId, 28);
            expect(after.map((e) => e.occurrenceDate)).toEqual(['2025-03-19', '2025-03-26', '2025-04-02']);
        });
    });

    describe('This and following operations', () => {
        test('delete this and following: truncate RRULE with UNTIL removes future occurrences', async () => {
            const calendarId = (await newCalendar(alice, 'Truncated')).id;
            const series = await newEvent(alice, calendarId, { title: 'Daily Standup', rrule: 'FREQ=DAILY' });
            expect(await occurrencesIn(alice, calendarId, 14)).toHaveLength(14);

            // Deleted from 17 March on, so the rule ends with the day before it.
            const res = await call(alice, 'PUT', `${eventsUrl(alice, calendarId)}/${series.id}`, {
                rrule: 'FREQ=DAILY;UNTIL=20250316T235959Z',
            });
            expect(res.status).toBe(200);
            const after = await occurrencesIn(alice, calendarId, 14);
            expect(after.map((e) => e.occurrenceDate)).toEqual([
                '2025-03-12',
                '2025-03-13',
                '2025-03-14',
                '2025-03-15',
                '2025-03-16',
            ]);
        });

        test('edit this and following: truncate parent + create new series', async () => {
            const calendarId = (await newCalendar(alice, 'Split')).id;
            const rrule = 'FREQ=WEEKLY;BYDAY=WE';
            const series = await newEvent(alice, calendarId, { title: 'Weekly Review', rrule });
            expect(await occurrencesIn(alice, calendarId, 42)).toHaveLength(6);

            // Edited from 26 March on: the old series ends the day before, and a new one starts an hour later.
            const res = await call(alice, 'PUT', `${eventsUrl(alice, calendarId)}/${series.id}`, {
                rrule: `${rrule};UNTIL=20250325T235959Z`,
            });
            expect(res.status).toBe(200);
            await newEvent(alice, calendarId, {
                title: 'Weekly Review (updated)',
                startTime: new Date('2025-03-26T11:00:00Z'),
                endTime: new Date('2025-03-26T12:00:00Z'),
                rrule,
            });

            const after = await occurrencesIn(alice, calendarId, 42);
            const startsOf = (title: string) =>
                after.filter((e) => e.title === title).map((e) => e.startTime.toISOString());
            expect(startsOf('Weekly Review')).toEqual(['2025-03-12T10:00:00.000Z', '2025-03-19T10:00:00.000Z']);
            expect(startsOf('Weekly Review (updated)')).toEqual([
                '2025-03-26T11:00:00.000Z',
                '2025-04-02T11:00:00.000Z',
                '2025-04-09T11:00:00.000Z',
                '2025-04-16T11:00:00.000Z',
            ]);
        });
    });

    describe('Sharing', () => {
        // A calendar of Alice with one event, shared as `shares` says.
        async function sharedCalendar(...shares: { targetId: string; permission: string }[]) {
            const calendarId = (await newCalendar(alice, 'Shared Cal')).id;
            const event = await newEvent(alice, calendarId, { title: 'Shared Event' });
            await shareWith(alice, calendarId, shares);
            return { calendarId, event, eventUrl: `${eventsUrl(alice, calendarId)}/${event.id}` };
        }
        const grant = (user: TestUser, permission: string) => ({ targetId: user.email, permission });

        const readRange = (reader: TestUser, calendarId: string) =>
            call(reader, 'GET', `${calendarsUrl(alice)}/${calendarId}/event-range/${DAY}/${DAY + 86400}`);

        const createAs = (writer: TestUser, calendarId: string) =>
            call(writer, 'POST', eventsUrl(alice, calendarId), { ...ONE_HOUR, title: 'Bob Event' });

        test('Bob sees shared calendar in shared list', async () => {
            const { calendarId } = await sharedCalendar(grant(bob, 'read'));
            const found = findOrFail(await sharedWith(bob), (s) => s.calendarId === calendarId);
            expect(found.calendarName).toBe('Shared Cal');
            expect(found.permission).toBe('read');
        });

        test("an update to Bob's entry changes only the fields he sent", async () => {
            const { calendarId } = await sharedCalendar(grant(bob, 'read'));
            const entry = findOrFail(await sharedWith(bob), (s) => s.calendarId === calendarId);
            const put = (id: string, body: object) => call(bob, 'PUT', `/calendar/${bob.id}/shared/${id}`, body);

            const colored = await assertJson<SharedCalendar>(await put(entry.id, { color: '#34a853' }));
            expect(colored.color).toBe('#34a853');
            expect(colored.visible).toBe(entry.visible);
            const hidden = await assertJson<SharedCalendar>(await put(entry.id, { visible: false }));
            expect(hidden.color).toBe('#34a853');
            expect(hidden.visible).toBe(false);
            const reset = await assertJson<SharedCalendar>(await put(entry.id, { color: null, visible: true }));
            expect(reset.color).toBeNull();
            expect(reset.visible).toBe(true);
            expect((await put(crypto.randomUUID(), { visible: true })).status).toBe(404);
        });

        test('Bob takes one shared calendar off his list, and nobody else can', async () => {
            const gone = await sharedCalendar(grant(bob, 'read'));
            const kept = await sharedCalendar(grant(bob, 'read'));
            const listed = async () => (await sharedWith(bob)).map((s) => s.calendarId);
            const { id } = findOrFail(await sharedWith(bob), (s) => s.calendarId === gone.calendarId);
            const guest = await createTestGuest('Calendar Guest');

            for (const [who, owner, message] of [
                [charlie, bob, 'ownerId does not match'],
                [guest, bob, 'Guests cannot access'],
                [guest, guest, 'Guests cannot access'],
            ] as const) {
                const refused = await call(who, 'DELETE', `/calendar/${owner.id}/shared/${id}`);
                expect(refused.status).toBe(403);
                expect(await refused.text()).toContain(message);
            }
            expect(await listed()).toEqual(expect.arrayContaining([gone.calendarId, kept.calendarId]));

            expect((await call(bob, 'DELETE', `/calendar/${bob.id}/shared/${id}`)).status).toBe(200);
            const after = await listed();
            expect(after).not.toContain(gone.calendarId);
            expect(after).toContain(kept.calendarId);
        });

        test('only somebody who may write a calendar sees who else it is shared with', async () => {
            const { calendarId } = await sharedCalendar(grant(bob, 'write'), grant(charlie, 'read'));
            const accessOf = async (user: TestUser) =>
                assertJson(await call(user, 'GET', `${calendarsUrl(alice)}/${calendarId}/access`));
            const shares = [
                { targetId: testRef(bob.id), permission: 'write' },
                { targetId: testRef(charlie.id), permission: 'read' },
            ];
            expect(await accessOf(alice)).toEqual({ ownerUserId: alice.id, shares });
            expect(await accessOf(bob)).toEqual({ ownerUserId: alice.id, shares });
            expect(await accessOf(charlie)).toEqual({ ownerUserId: alice.id, shares: [] });
        });

        const notificationsOf = async (user: TestUser) =>
            assertJson<Notification[]>(await call(user, 'GET', `/notifications/${user.id}`));

        test('Bob gets a calendar-share notification with the actor display name', async () => {
            const { calendarId } = await sharedCalendar(grant(bob, 'read'));
            const tag = `calendar-share:${calendarId}:${alice.id}`;
            const shared = findOrFail(await notificationsOf(bob), (n) => n.tag === tag);
            expect(shared.title).toBe(`${alice.name} shared a calendar`);
            expect(shared.actor).toBe(testRef(alice.id));
            expect(shared.body).toBe('Shared Cal');
        });

        test('a share change tells Bob again only when it raises his access', async () => {
            const cal = await newCalendar(alice, 'Reshared Cal');
            const bobsRow = async () =>
                findOrFail(await notificationsOf(bob), (n) => n.tag === `calendar-share:${cal.id}:${alice.id}`);

            await shareWith(alice, cal.id, [grant(bob, 'read')]);
            const marked = await call(bob, 'PATCH', `/notifications/${bob.id}/${(await bobsRow()).id}/read`);
            expect(marked.status).toBe(200);

            await shareWith(alice, cal.id, [grant(bob, 'read'), grant(charlie, 'read')]);
            expect((await bobsRow()).read).toBe(true);

            await shareWith(alice, cal.id, [grant(bob, 'write')]);
            expect((await bobsRow()).read).toBe(false);
        });

        test('a share notice with no actor names nobody', async () => {
            const bobHome = await getHome(bob.id);
            const calendarId = crypto.randomUUID();
            const persist = spyOn(bobHome.notifications, 'persist');
            try {
                await bobHome.calendar.receiveShare(alice.id, calendarId, 'Actorless Cal', 'read');
                await bobHome.calendar.removeShare(alice.id, calendarId);
                const notices = persist.mock.calls.map((call) => call[0]).filter((n) => n.body === 'Actorless Cal');
                expect(notices.map((n) => n.title)).toEqual(['Calendar shared with you', 'Access removed']);
            } finally {
                persist.mockRestore();
            }
        });

        test('Bob can read events from shared calendar', async () => {
            const { calendarId, event } = await sharedCalendar(grant(bob, 'read'));
            const events = await assertJson<CalendarEventOccurrence[]>(await readRange(bob, calendarId));
            expect(events.map((e) => [e.id, e.title])).toEqual([[event.id, 'Shared Event']]);
        });

        test('Bob cannot write to read-only shared calendar', async () => {
            const { calendarId } = await sharedCalendar(grant(bob, 'read'));
            expect((await createAs(bob, calendarId)).status).toBe(403);
        });

        test('Charlie has no access to shared calendar', async () => {
            const { calendarId } = await sharedCalendar(grant(bob, 'read'));
            expect((await readRange(charlie, calendarId)).status).toBe(403);
        });

        test('upgrade Bob to write permission', async () => {
            const { calendarId } = await sharedCalendar(grant(bob, 'read'));
            await shareWith(alice, calendarId, [grant(bob, 'write')]);
            expect((await assertJson<CalendarEvent>(await createAs(bob, calendarId))).title).toBe('Bob Event');
        });

        test('Bob can update event on shared calendar with write permission', async () => {
            const { eventUrl } = await sharedCalendar(grant(bob, 'write'));
            const updated = await assertJson<CalendarEvent>(
                await call(bob, 'PUT', eventUrl, { title: 'Bob Event Updated' }),
            );
            expect(updated.title).toBe('Bob Event Updated');
        });

        test('Bob can delete event on shared calendar with write permission', async () => {
            const { eventUrl } = await sharedCalendar(grant(bob, 'write'));
            expect((await call(bob, 'DELETE', eventUrl)).status).toBe(200);
            expect((await call(alice, 'GET', eventUrl)).status).toBe(404);
        });

        test('read-only user cannot update or delete shared events', async () => {
            const { eventUrl } = await sharedCalendar(grant(bob, 'write'), grant(charlie, 'read'));
            expect((await call(charlie, 'PUT', eventUrl, { title: 'Hacked' })).status).toBe(403);
            expect((await call(charlie, 'DELETE', eventUrl)).status).toBe(403);
            const stored = await assertJson<CalendarEvent>(await call(alice, 'GET', eventUrl));
            expect(stored.title).toBe('Shared Event');
        });

        test('created event has createByUserId set', async () => {
            const { calendarId } = await sharedCalendar(grant(bob, 'write'));
            const event = await assertJson<CalendarEvent>(await createAs(bob, calendarId));
            expect(event.createByUserId).toBe(testRef(bob.id));
        });

        test('free-busy permission returns only time blocks', async () => {
            const { calendarId } = await sharedCalendar(grant(bob, 'write'), grant(charlie, 'free-busy'));
            const blocks = await assertJson<FreeBusyBlock[]>(await readRange(charlie, calendarId));
            expect(blocks).toEqual([{ ...ONE_HOUR, status: 'confirmed' }]);
        });

        test('free-busy permission hides a cancelled event and refuses to open any', async () => {
            const { calendarId, eventUrl } = await sharedCalendar(grant(charlie, 'free-busy'));
            await newEvent(alice, calendarId, { title: 'Called off', status: 'cancelled' });
            const own = await assertJson<CalendarEventOccurrence[]>(await readRange(alice, calendarId));
            expect(own.map((e) => e.status).sort()).toEqual(['cancelled', 'confirmed']);
            const blocks = await assertJson<FreeBusyBlock[]>(await readRange(charlie, calendarId));
            expect(blocks.map((b) => b.status)).toEqual(['confirmed']);

            const opened = await call(charlie, 'GET', eventUrl);
            expect(opened.status).toBe(403);
            expect(await opened.text()).toContain('Read permission required');
        });

        test('unshare removes from Bob shared list', async () => {
            const { calendarId } = await sharedCalendar(grant(bob, 'read'));
            const listed = async () => (await sharedWith(bob)).some((s) => s.calendarId === calendarId);
            expect(await listed()).toBe(true);
            await shareWith(alice, calendarId, []);
            expect(await listed()).toBe(false);
        });

        test('deleting a shared calendar removes it from Bob and tells him', async () => {
            const name = `Deleted ${crypto.randomUUID()}`;
            const cal = await newCalendar(alice, name);
            await shareWith(alice, cal.id, [grant(bob, 'write')]);
            expect(findOrFail(await sharedWith(bob), (s) => s.calendarId === cal.id).permission).toBe('write');

            expect((await call(alice, 'DELETE', `${calendarsUrl(alice)}/${cal.id}`)).status).toBe(200);

            expect((await sharedWith(bob)).find((s) => s.calendarId === cal.id)).toBeUndefined();
            const removed = findOrFail(
                await notificationsOf(bob),
                (n) => n.type === 'calendar-unshare' && n.body === name,
            );
            expect(removed.title).toBe(`${alice.name} removed your access`);
        });

        test('an unshare that never reached Bob leaves his list at the next sync Alice answers', async () => {
            const { calendarId } = await sharedCalendar(grant(bob, 'read'));
            const listed = async () => (await sharedWith(bob)).some((s) => s.calendarId === calendarId);
            expect(await listed()).toBe(true);

            const bobHome = await getHome(bob.id);
            const lost = spyOn(bobHome.calendar, 'removeShare').mockRejectedValue(new Error('lost'));
            const errors = spyOn(console, 'error').mockImplementation(() => {});
            try {
                await shareWith(alice, calendarId, []);
                await drainHomeDeliveries();
                expect(lost).toHaveBeenCalledTimes(1);

                // A sync that Alice's home gives no answer to keeps the entry.
                markHomeRestoring(alice.id);
                try {
                    expect(await listed()).toBe(true);
                } finally {
                    clearHomeRestoring(alice.id);
                }
            } finally {
                lost.mockRestore();
                errors.mockRestore();
            }

            expect(await listed()).toBe(false);
        });
    });

    describe('A write share on one calendar', () => {
        let sharedCalId: string;
        let privateCalId: string;

        beforeAll(async () => {
            sharedCalId = (await newCalendar(alice, 'Bob writes here')).id;
            await shareWith(alice, sharedCalId, [{ targetId: bob.email, permission: 'write' }]);
            privateCalId = (await newCalendar(alice, 'Bob has no access')).id;
        });

        const readAsAlice = async (id: string) =>
            assertJson<CalendarEvent>(await call(alice, 'GET', `${eventsUrl(alice, privateCalId)}/${id}`));

        test('cannot update an event living in another calendar', async () => {
            const { id } = await newEvent(alice, privateCalId, { title: 'Alice Private Event' });
            const res = await call(bob, 'PUT', `${eventsUrl(alice, sharedCalId)}/${id}`, { title: 'Hijacked' });
            expect(res.status).toBe(404);
            expect((await readAsAlice(id)).title).toBe('Alice Private Event');
        });

        test('cannot delete an event living in another calendar', async () => {
            const { id } = await newEvent(alice, privateCalId, { title: 'Alice Private Event' });
            const res = await call(bob, 'DELETE', `${eventsUrl(alice, sharedCalId)}/${id}`);
            expect(res.status).toBe(404);
            expect((await readAsAlice(id)).title).toBe('Alice Private Event');
        });

        test('leaves the owner free to edit the event in its own calendar', async () => {
            const { id } = await newEvent(alice, privateCalId, { title: 'Alice Private Event' });
            const res = await call(alice, 'PUT', `${eventsUrl(alice, privateCalId)}/${id}`, { title: 'Edited' });
            expect((await assertJson<CalendarEvent>(res)).title).toBe('Edited');
        });
    });

    test('Bob calendars are separate from Alice', async () => {
        const aliceIds = (await calendarsOf(alice)).map((c) => c.id);
        const bobIds = (await calendarsOf(bob)).map((c) => c.id);
        expect(aliceIds.filter((id) => bobIds.includes(id))).toEqual([]);
    });

    describe('A range read over all calendars of the owner', () => {
        let defaultId: string;

        beforeAll(async () => {
            defaultId = findOrFail(await calendarsOf(bob), (c) => c.isDefault).id;
        });

        const rangeOf = async (fromIso: string, toIso: string) => {
            const [from, to] = [fromIso, toIso].map((iso) => Math.floor(Date.parse(iso) / 1000));
            const res = await call(bob, 'GET', `/calendar/${bob.id}/event-range/${from}/${to}`);
            return assertJson<CalendarEventOccurrence[]>(res);
        };
        const march = () => rangeOf('2026-03-01T00:00:00Z', '2026-03-31T23:59:59Z');

        test('a timed event is keyed by the date it starts on', async () => {
            const created = await newEvent(bob, defaultId, {
                title: 'Morning Meeting',
                startTime: '2026-03-10T09:00:00Z',
                endTime: '2026-03-10T10:00:00Z',
                description: null,
                location: null,
                rrule: null,
            });
            expect(created.title).toBe('Morning Meeting');

            const found = findOrFail(await march(), (e) => e.id === created.id);
            expect(found.occurrenceDate).toBe('2026-03-10');
            expect(found.title).toBe('Morning Meeting');
        });

        // An all-day event runs from midnight UTC to a later midnight UTC.
        test('an all-day event is keyed by its day', async () => {
            const created = await newEvent(bob, defaultId, {
                title: 'All Day Conference',
                startTime: '2026-03-15T00:00:00Z',
                endTime: '2026-03-16T00:00:00Z',
                allDay: true,
            });
            const found = findOrFail(await march(), (e) => e.id === created.id);
            expect(found.occurrenceDate).toBe('2026-03-15');
            expect(found.allDay).toBe(true);
        });

        test('an all-day event of several days is keyed by its first day', async () => {
            const created = await newEvent(bob, defaultId, {
                title: '3-Day Retreat',
                startTime: '2026-03-20T00:00:00Z',
                endTime: '2026-03-23T00:00:00Z',
                allDay: true,
            });
            const found = (await march()).filter((e) => e.id === created.id);
            expect(found.map((e) => e.occurrenceDate)).toEqual(['2026-03-20']);
        });

        test('an event over midnight at the end of a month is in both months, and in no other', async () => {
            const created = await newEvent(bob, defaultId, {
                title: 'Late Night Event',
                startTime: '2026-03-31T23:00:00Z',
                endTime: '2026-04-01T00:30:00Z',
            });
            const holds = (events: CalendarEventOccurrence[]) => events.some((e) => e.id === created.id);
            expect(holds(await march())).toBe(true);
            expect(holds(await rangeOf('2026-04-01T00:00:00Z', '2026-04-30T23:59:59Z'))).toBe(true);
            expect(holds(await rangeOf('2026-01-01T00:00:00Z', '2026-01-31T23:59:59Z'))).toBe(false);
        });

        test('a weekly series draws every week of the range, each as long as the first', async () => {
            const created = await newEvent(bob, defaultId, {
                title: 'Weekly Standup Bob',
                startTime: '2026-04-06T14:00:00Z',
                endTime: '2026-04-06T15:00:00Z',
                rrule: 'FREQ=WEEKLY;BYDAY=MO',
            });
            const standups = (await rangeOf('2026-04-01T00:00:00Z', '2026-04-30T23:59:59Z')).filter(
                (e) => e.uid === created.uid,
            );
            expect(standups.map((e) => [e.occurrenceDate, e.startTime.toISOString(), e.endTime.toISOString()])).toEqual(
                ['2026-04-06', '2026-04-13', '2026-04-20', '2026-04-27'].map((date) => [
                    date,
                    `${date}T14:00:00.000Z`,
                    `${date}T15:00:00.000Z`,
                ]),
            );
        });

        test('a daily series with a COUNT stops after that many', async () => {
            const created = await newEvent(bob, defaultId, {
                title: 'Sprint Countdown',
                startTime: '2026-05-01T10:00:00Z',
                endTime: '2026-05-01T11:00:00Z',
                rrule: 'FREQ=DAILY;COUNT=5',
            });
            const countdowns = (await rangeOf('2026-05-01T00:00:00Z', '2026-05-31T23:59:59Z')).filter(
                (e) => e.uid === created.uid,
            );
            expect(countdowns.map((e) => e.occurrenceDate)).toEqual([
                '2026-05-01',
                '2026-05-02',
                '2026-05-03',
                '2026-05-04',
                '2026-05-05',
            ]);
        });

        test('takes the events of each calendar, where a range read of one calendar takes only its own', async () => {
            const side = await newCalendar(bob, 'Side Project');
            const meeting = { startTime: '2026-03-12T15:00:00Z', endTime: '2026-03-12T16:00:00Z' };
            const own = await newEvent(bob, side.id, { title: 'Side Project Meeting', ...meeting });
            const other = await newEvent(bob, defaultId, { title: 'Default Meeting', ...meeting });

            const [from, to] = [Date.UTC(2026, 2, 1) / 1000, Date.UTC(2026, 3, 1) / 1000];
            const sideRes = await call(bob, 'GET', `${calendarsUrl(bob)}/${side.id}/event-range/${from}/${to}`);
            const sideEvents = await assertJson<CalendarEventOccurrence[]>(sideRes);
            expect(sideEvents.map((e) => [e.id, e.title])).toEqual([[own.id, 'Side Project Meeting']]);

            const all = (await march()).map((e) => e.id);
            expect(all).toContain(own.id);
            expect(all).toContain(other.id);
        });
    });

    describe('What a recurrence rule is refused for', () => {
        let calendarId: string;

        beforeAll(async () => {
            calendarId = (await newCalendar(alice, 'Refused rules')).id;
        });

        const create = (fields: object) =>
            call(alice, 'POST', eventsUrl(alice, calendarId), { ...ONE_HOUR, title: 'Ruled', ...fields });
        const update = (id: string, fields: object) =>
            call(alice, 'PUT', `${eventsUrl(alice, calendarId)}/${id}`, fields);

        test.each(['INVALID_RRULE_STRING', ';;;not-a-rule;;;'])('a create with the unparseable %p', async (rrule) => {
            expect((await create({ rrule })).status).toBe(400);
        });

        test('an update to an unparseable rule', async () => {
            const event = await newEvent(alice, calendarId, { title: 'Single' });
            expect((await update(event.id, { rrule: 'NOT_VALID_AT_ALL' })).status).toBe(400);
        });

        // Expanding one costs a step per second, minute or hour of the window.
        test.each(['FREQ=SECONDLY', 'FREQ=MINUTELY;INTERVAL=5', 'FREQ=HOURLY'])(
            'a create with the sub-daily %s',
            async (rrule) => {
                expect((await create({ rrule })).status).toBe(400);
            },
        );

        test('an update to a sub-daily rule', async () => {
            const event = await newEvent(alice, calendarId, { title: 'Single' });
            expect((await update(event.id, { rrule: 'FREQ=SECONDLY' })).status).toBe(400);
        });

        test('a create firing more than 24 times a day in daily words', async () => {
            const hours = Array.from({ length: 24 }, (_, i) => i).join(',');
            expect((await create({ rrule: `FREQ=DAILY;BYHOUR=${hours};BYMINUTE=0,30` })).status).toBe(400);
        });

        // rrule walks from the start to the window, so a start far from any year people use costs seconds.
        const FAR_PAST = { startTime: '1000-01-01T09:00:00Z', endTime: '1000-01-01T10:00:00Z' };
        const FAR_FUTURE = { startTime: '9999-01-01T09:00:00Z', endTime: '9999-01-01T10:00:00Z' };

        test.each([
            ['1000', FAR_PAST],
            ['9999', FAR_FUTURE],
        ])('a create of a series that starts in the year %s', async (_year, times) => {
            expect((await create({ ...times, rrule: 'FREQ=DAILY' })).status).toBe(400);
        });

        test('an update that moves the start of a series far away', async () => {
            const event = await newEvent(alice, calendarId, { title: 'Series', rrule: 'FREQ=DAILY;COUNT=5' });
            expect((await update(event.id, FAR_PAST)).status).toBe(400);
        });

        test('an update that makes a far-away single event repeat, which may stand there alone', async () => {
            const event = await newEvent(alice, calendarId, { title: 'Ancient single event', ...FAR_PAST });
            expect((await update(event.id, { rrule: 'FREQ=DAILY' })).status).toBe(400);
        });
    });

    test.each([
        ['a date no year holds', 'FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30'],
        ['a position rrule refuses', 'FREQ=MONTHLY;BYDAY=MO;BYSETPOS=0'],
    ])('a create with %s keeps the event, without its repeats', async (_name, rrule) => {
        const calendarId = (await newCalendar(alice, 'Never fires')).id;
        expect((await newEvent(alice, calendarId, { title: 'Kept', rrule })).rrule).toBeNull();
    });

    describe('The occurrence date of an override', () => {
        // `Date.parse` reads the last three as 2 March, 1 March and 1 January, so each would write a second
        // RECURRENCE-ID for that day.
        test.each(['garbage', '2026-03-19T04:00:00.000Z', '2026-02-30', '2026-03', '2026'])(
            'create exception on %s returns 400',
            async (recurrenceDate) => {
                const calendarId = (await newCalendar(alice, 'Keyed')).id;
                const series = await newEvent(alice, calendarId, { title: 'Series', rrule: 'FREQ=WEEKLY' });
                const res = await call(alice, 'POST', eventsUrl(alice, calendarId), {
                    ...ONE_HOUR,
                    title: 'Exception key format',
                    parentEventId: series.id,
                    recurrenceDate,
                });
                expect(res.status).toBe(400);
                expect(await res.text()).toBe('Invalid occurrence date');
            },
        );
    });

    describe('The bounds on what one range read expands', () => {
        const rangeIn = async (calendarId: string, fromIso: string, toIso: string) => {
            const [from, to] = [fromIso, toIso].map((iso) => Math.floor(Date.parse(iso) / 1000));
            const res = await call(alice, 'GET', `${calendarsUrl(alice)}/${calendarId}/event-range/${from}/${to}`);
            return assertJson<CalendarEventOccurrence[]>(res);
        };

        test('leave every occurrence of a weekly year', async () => {
            const calendarId = (await newCalendar(alice, 'Weekly year')).id;
            await newEvent(alice, calendarId, {
                title: 'Every Monday',
                startTime: '2027-01-04T09:00:00Z',
                endTime: '2027-01-04T10:00:00Z',
                rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=52',
            });
            const weekly = await rangeIn(calendarId, '2027-01-01T00:00:00Z', '2027-12-31T23:59:59Z');
            expect(weekly).toHaveLength(52);
            expect(weekly[51].occurrenceDate).toBe('2027-12-27');
        });

        test('cut a daily series without an end after five years', async () => {
            const calendarId = (await newCalendar(alice, 'Eight years')).id;
            await newEvent(alice, calendarId, {
                title: 'Every day',
                startTime: '2030-01-01T09:00:00Z',
                endTime: '2030-01-01T10:00:00Z',
                rrule: 'FREQ=DAILY',
            });
            const daily = await rangeIn(calendarId, '2030-01-01T00:00:00Z', '2038-01-01T00:00:00Z');
            // Five years of 366 days each, the first and the last day included.
            expect([daily.length, daily.at(-1)?.occurrenceDate]).toEqual([1831, '2035-01-05']);
        });
    });
});

describe('Calendar invite email to Eigen user', () => {
    let calendarId: string;

    beforeAll(async () => {
        calendarId = (await newCalendar(alice, 'Invite mails')).id;
    });

    async function setToggle(value: boolean) {
        const res = await call(alice, 'PUT', '/settings/server', {
            notifications: { email: { userOnCalendarInvite: value } },
        });
        expect(res.status).toBe(200);
    }

    // The server settings outlive the file, so the toggle goes back to its default after each test.
    afterEach(() => setToggle(true));

    // The mails Bob gets once he holds his copy of an event he is invited to. The mail and the copy are two halves of
    // one fan-out, so by then a mail that was going to be sent has been.
    async function mailsToBob(toggle: boolean): Promise<string[]> {
        await setToggle(toggle);
        const sent = spyOn(mailer, 'sendMail').mockResolvedValue(true);
        sent.mockClear();
        try {
            const { uid } = await newEvent(alice, calendarId, {
                title: 'Invited',
                data: { attendees: [{ email: bob.email, name: bob.name, status: 'pending', role: 'required' }] },
            });
            const { calendar } = await getHome(bob.id);
            await eventually(async () => (await calendar.getEventsByUid(uid))[0], "the invitation in Bob's calendar");
            await drainHomeDeliveries();
            return sent.mock.calls
                .map(([mail]) => mail)
                .filter((mail) => mail.to.some((to) => to.address === bob.email))
                .map((mail) => mail.subject);
        } finally {
            sent.mockRestore();
        }
    }

    test('emails Eigen attendee when toggle on', async () => {
        expect(await mailsToBob(true)).toEqual(['Invitation: Invited']);
    });

    test('does not email Eigen attendee when toggle off', async () => {
        expect(await mailsToBob(false)).toEqual([]);
    });
});

// An override without the series timezone is written in UTC, and keys on another wall-clock day than its series.
describe("An answer to part of a series keeps the series' timezone", () => {
    const NY = 'America/New_York';

    // A daily series at 23:00 in New York that Bob is invited to, in his own default calendar.
    async function bobsCopy() {
        const calendarId = (await newCalendar(alice, 'New York')).id;
        const { uid } = await newEvent(alice, calendarId, {
            title: 'Late series',
            startTime: '2026-03-02T04:00:00Z',
            endTime: '2026-03-02T04:50:00Z',
            rrule: 'FREQ=DAILY;COUNT=5',
            timezone: NY,
            data: { attendees: [{ email: bob.email, status: 'pending', role: 'required' }] },
        });
        const { calendar } = await getHome(bob.id);
        const linked = await eventually(
            async () => (await calendar.getEventsByUid(uid))[0],
            "the series to reach Bob's calendar",
        );
        expect(linked.timezone).toBe(NY);
        const answer = async (body: object) =>
            assertJson(await call(bob, 'PUT', `${eventsUrl(bob, linked.calendarId)}/${linked.id}/rsvp`, body));
        return { answer, stored: () => storedEvents(calendar, linked.calendarId).filter((e) => e.uid === uid) };
    }

    test('an RSVP for one occurrence, and one that changes it', async () => {
        const { answer, stored } = await bobsCopy();
        for (const status of ['accepted', 'tentative']) {
            await answer({ status, scope: 'this', recurrenceDate: '2026-03-03' });
            const overrides = stored().filter((e) => e.parentEventId);
            expect(overrides.map((e) => [e.recurrenceDate, e.timezone, e.data?.attendees?.[0].status])).toEqual([
                ['2026-03-03', NY, status],
            ]);
        }
    });

    test('a decline of this and the following ones', async () => {
        const { answer, stored } = await bobsCopy();
        await answer({ status: 'declined', scope: 'this-and-following', remove: true, recurrenceDate: '2026-03-04' });
        const [series] = stored();
        expect(series.timezone).toBe(NY);
        expect(series.rrule).toContain('UNTIL=');
    });
});

// A move re-homes the stored resource: the event keeps its id and every field, its overrides come along, and no guest
// or organizer hears of a delete.
describe('Event move across calendars', () => {
    let sourceCalId: string;
    let targetCalId: string;

    beforeAll(async () => {
        sourceCalId = (await newCalendar(alice, 'Move Source')).id;
        targetCalId = (await newCalendar(alice, 'Move Target')).id;
    });

    const moveUrl = (calId: string, id: string) => `${eventsUrl(alice, calId)}/${id}/move`;
    const moveToTarget = async (calId: string, id: string) =>
        assertJson<CalendarEvent>(await call(alice, 'PUT', moveUrl(calId, id), { targetCalendarId: targetCalId }));

    // The titles one calendar draws of one resource, 28 days from DAY on.
    const drawn = async (calId: string, uid: string) =>
        (await occurrencesIn(alice, calId, 28)).filter((e) => e.uid === uid).map((e) => e.title);

    test('re-homes the event preserving timezone, attendees, reminders and recurrence (same id)', async () => {
        const created = await newEvent(alice, sourceCalId, {
            title: 'Movable Rich',
            timezone: 'America/New_York',
            rrule: 'FREQ=WEEKLY;BYDAY=WE;COUNT=3',
            data: {
                attendees: [{ email: 'guest@example.com', name: 'Guest', status: 'pending', role: 'required' }],
                reminders: [{ type: 'notification', minutes: 15 }],
            },
        });

        const moved = await moveToTarget(sourceCalId, created.id);
        expect(moved.id).toBe(created.id);
        expect(moved.calendarId).toBe(targetCalId);
        expect(moved.timezone).toBe('America/New_York');
        expect(moved.rrule?.split(';').sort()).toEqual(['BYDAY=WE', 'COUNT=3', 'FREQ=WEEKLY']);
        expect(moved.data?.attendees?.map((a) => a.email)).toEqual(['guest@example.com']);
        expect(moved.data?.reminders).toEqual([{ type: 'notification', minutes: 15 }]);

        expect(await drawn(targetCalId, created.uid)).toEqual(['Movable Rich', 'Movable Rich', 'Movable Rich']);
        expect(await drawn(sourceCalId, created.uid)).toEqual([]);
    });

    test('brings recurrence-exception children along and leaves no orphan rows in the source', async () => {
        const parent = await newEvent(alice, sourceCalId, { title: 'Movable Series', rrule: 'FREQ=WEEKLY;COUNT=3' });
        const exception = await newEvent(alice, sourceCalId, {
            title: 'Movable Series (modified)',
            parentEventId: parent.id,
            recurrenceDate: '2025-03-12',
        });
        expect(await drawn(sourceCalId, parent.uid)).toHaveLength(3);

        await moveToTarget(sourceCalId, parent.id);

        const { calendar } = await getHome(alice.id);
        const rowsIn = (calId: string) => storedEvents(calendar, calId).filter((e) => e.uid === parent.uid);
        expect(rowsIn(sourceCalId)).toEqual([]);
        expect(new Map(rowsIn(targetCalId).map((e) => [e.id, e.parentEventId]))).toEqual(
            new Map([
                [parent.id, null],
                [exception.id, parent.id],
            ]),
        );

        expect((await drawn(targetCalId, parent.uid)).sort()).toEqual([
            'Movable Series',
            'Movable Series',
            'Movable Series (modified)',
        ]);
        expect(await drawn(sourceCalId, parent.uid)).toEqual([]);
    });

    test('moving a linked (invited) event does not send an iMIP decline', async () => {
        // A copy that came by mail answers by mail, so the decline path would be a sendMail.
        const { calendar } = await getHome(alice.id);
        const seedLinked = async (title: string, organizer: string) => {
            const uid = `${crypto.randomUUID()}@external.com`;
            const body = vcal([
                'BEGIN:VEVENT',
                `UID:${uid}`,
                'DTSTART:20261102T090000Z',
                'DTEND:20261102T100000Z',
                `SUMMARY:${title}`,
                `ORGANIZER;CN=Org:mailto:${organizer}`,
                `ATTENDEE;PARTSTAT=ACCEPTED:mailto:${alice.email}`,
                'END:VEVENT',
            ]);
            await receiveMailed(calendar, parseIcs(body).events[0], organizer);
            return present((await calendar.getEventsByUid(uid))[0], `the copy of ${title}`);
        };
        const linked = await seedLinked('Invited Movable', 'org@example.com');
        // Deleting a linked copy DOES decline, so it is the control the move's silence is measured against.
        const control = await seedLinked('Invited Control', 'control@example.com');

        const sent = spyOn(mailer, 'sendMail').mockResolvedValue(true);
        sent.mockClear();
        try {
            const moved = await moveToTarget(linked.calendarId, linked.id);
            expect(moved.calendarId).toBe(targetCalId);
            expect(moved.data?.organizer?.email).toBe('org@example.com');

            const removed = await call(alice, 'DELETE', `${eventsUrl(alice, control.calendarId)}/${control.id}`);
            expect(removed.status).toBe(200);
            const mailsTo = (address: string) =>
                sent.mock.calls.filter(([mail]) => mail.to.some((to) => to.address === address));
            await eventually(
                async () => mailsTo('control@example.com').length || undefined,
                "the control delete's decline",
            );
            expect(mailsTo('org@example.com')).toEqual([]);
        } finally {
            sent.mockRestore();
        }
    });

    test('move A→B→A clears the source tombstone: a pre-move sync lists the uri once as 200, never as 404', async () => {
        const { id, uri } = await newEvent(alice, sourceCalId, { title: 'Round Trip' });
        const { calendar } = await getHome(alice.id);
        // The client's sync token on the source, captured before the event ever leaves.
        const { ctag } = present(await calendar.getCalendarById(sourceCalId), 'the source calendar');

        await calendar.moveEvent(sourceCalId, id, targetCalId);
        expect((await calendar.getDeletedResourcesSince(sourceCalId, ctag)).map((d) => d.uri)).toEqual([uri]);
        await calendar.moveEvent(targetCalId, id, sourceCalId);

        expect((await calendar.getChangedResourcesSince(sourceCalId, ctag)).map((r) => r.uri)).toEqual([uri]);
        expect(await calendar.getDeletedResourcesSince(sourceCalId, ctag)).toEqual([]);
    });

    test('rejects an event that does not live in the given source calendar', async () => {
        const created = await newEvent(alice, targetCalId, { title: 'Lives In Target' });
        const res = await call(alice, 'PUT', moveUrl(sourceCalId, created.id), { targetCalendarId: targetCalId });
        expect(res.status).toBe(404);
    });

    test('rejects a move to a non-existent target calendar', async () => {
        const created = await newEvent(alice, sourceCalId, { title: 'For Bad Target' });
        const res = await call(alice, 'PUT', moveUrl(sourceCalId, created.id), {
            targetCalendarId: 'no-such-calendar',
        });
        expect(res.status).toBe(404);
        expect(await drawn(sourceCalId, created.uid)).toEqual(['For Bad Target']);
    });

    test('refuses a sharee who may write the source but only read the target', async () => {
        const writable = (await newCalendar(alice, 'Bob Writes')).id;
        await shareWith(alice, writable, [{ targetId: bob.email, permission: 'write' }]);
        const readable = (await newCalendar(alice, 'Bob Reads')).id;
        await shareWith(alice, readable, [{ targetId: bob.email, permission: 'read' }]);
        const event = await newEvent(alice, writable, { title: 'Stays Put' });

        const res = await call(bob, 'PUT', moveUrl(writable, event.id), { targetCalendarId: readable });
        expect({ status: res.status, message: await res.text() }).toEqual({
            status: 403,
            message: 'Write permission required',
        });

        expect((await occurrencesIn(alice, writable, 1)).map((e) => e.id)).toEqual([event.id]);
        expect(await occurrencesIn(alice, readable, 1)).toEqual([]);
    });
});

describe('The times of an event', () => {
    let calId: string;

    beforeAll(async () => {
        calId = (await newCalendar(alice, 'Intervals')).id;
    });

    test.each([
        ['a timed event', '2026-09-01T10:00:00Z', '2026-09-01T09:00:00Z', false],
        ['an all-day event', '2026-09-16T00:00:00Z', '2026-09-15T00:00:00Z', true],
    ])('a create of %s that ends before it starts is refused', async (_what, startTime, endTime, allDay) => {
        const res = await call(alice, 'POST', eventsUrl(alice, calId), {
            title: 'Reversed',
            startTime,
            endTime,
            allDay,
        });
        expect(res.status).toBe(400);
    });

    test('an update that drags the end before the start is refused', async () => {
        const created = await newEvent(alice, calId, { title: 'Draggable' });
        const url = `${eventsUrl(alice, calId)}/${created.id}`;
        expect((await call(alice, 'PUT', url, { endTime: later(ONE_HOUR.startTime, -3600_000) })).status).toBe(400);
        const stored = await assertJson<CalendarEvent>(await call(alice, 'GET', url));
        expect(stored.endTime).toEqual(ONE_HOUR.endTime);
    });

    // RFC 5545 § 3.6.1 allows it, and clients write it.
    test('an event that ends as it starts is taken', async () => {
        const event = await newEvent(alice, calId, { title: 'Instant', endTime: ONE_HOUR.startTime });
        expect([event.startTime, event.endTime]).toEqual([ONE_HOUR.startTime, ONE_HOUR.startTime]);
    });
});

// RFC 4791 § 9.9: a time range names the instances of the recurrence set with its overrides applied, so an
// occurrence someone moved answers in the window it landed in and not in the one it left.
describe('Occurrence moved to another window', () => {
    let calId: string;

    beforeAll(async () => {
        calId = (await newCalendar(alice, 'Relocated')).id;
        const series = await newEvent(alice, calId, {
            title: 'Relocating Series',
            startTime: '2026-06-01T09:00:00Z',
            endTime: '2026-06-01T10:00:00Z',
            rrule: 'FREQ=WEEKLY;COUNT=4',
        });
        await newEvent(alice, calId, {
            title: 'Relocated Occurrence',
            startTime: '2026-07-10T09:00:00Z',
            endTime: '2026-07-10T10:00:00Z',
            parentEventId: series.id,
            recurrenceDate: '2026-06-08',
        });
    });

    // Title, start and occurrence date of what one day draws.
    async function day(date: string) {
        const from = Date.parse(`${date}T00:00:00Z`) / 1000;
        const res = await call(alice, 'GET', `${calendarsUrl(alice)}/${calId}/event-range/${from}/${from + 86400}`);
        const events = await assertJson<CalendarEventOccurrence[]>(res);
        return events.map((e) => [e.title, e.startTime.toISOString(), e.occurrenceDate]);
    }

    test('the window it left draws neither the moved occurrence nor the original', async () => {
        expect(await day('2026-06-08')).toEqual([]);
    });

    test('the window it moved into draws it, keyed by the occurrence it replaces', async () => {
        expect(await day('2026-07-10')).toEqual([['Relocated Occurrence', '2026-07-10T09:00:00.000Z', '2026-06-08']]);
    });

    test('the untouched occurrences of the series still answer', async () => {
        expect(await day('2026-06-01')).toEqual([['Relocating Series', '2026-06-01T09:00:00.000Z', '2026-06-01']]);
    });
});

// What the calendar app's edit dialog sends when the user says "all events in series" from an occurrence it
// already overrode: a PUT to the master carrying the override's own fields, `rrule: null` among them.
test('a series-wide edit with a null rrule leaves the series recurring, and reaches every occurrence', async () => {
    const calId = (await newCalendar(alice, 'Null rule')).id;
    const series = await newEvent(alice, calId, { title: 'Weekly Sync', rrule: 'FREQ=WEEKLY;COUNT=4' });
    const moved = { title: 'Moved Sync', startTime: '2025-03-19T12:00:00Z', endTime: '2025-03-19T13:00:00Z' };
    await newEvent(alice, calId, { ...moved, rrule: null, parentEventId: series.id, recurrenceDate: '2025-03-19' });

    const updated = await assertJson<CalendarEvent>(
        await call(alice, 'PUT', `${eventsUrl(alice, calId)}/${series.id}`, { ...moved, allDay: false, rrule: null }),
    );
    expect(updated.rrule).toBe('FREQ=WEEKLY;COUNT=4');

    const occurrences = await occurrencesIn(alice, calId, 60);
    expect(occurrences.map((e) => [e.title, e.startTime.toISOString()])).toEqual([
        ['Moved Sync', '2025-03-19T12:00:00.000Z'],
        ['Moved Sync', '2025-03-26T12:00:00.000Z'],
        ['Moved Sync', '2025-04-02T12:00:00.000Z'],
        ['Moved Sync', '2025-04-09T12:00:00.000Z'],
    ]);
});

// The edit dialog opens on the occurrence the user clicked, so "all events in series" has to apply what changed
// in it relative to the series: the master shifts by the dialog's own delta and keeps the date it started on.
describe('A series-wide edit from a later occurrence', () => {
    const DATES = ['2025-03-12', '2025-03-19', '2025-03-26', '2025-04-02', '2025-04-09'];

    async function createSeries(title: string) {
        const calId = (await newCalendar(alice, 'Series edits')).id;
        const series = await newEvent(alice, calId, { title, rrule: 'FREQ=WEEKLY;COUNT=5', timezone: 'UTC' });
        return { calId, series, seriesUrl: `${eventsUrl(alice, calId)}/${series.id}` };
    }

    // The fields the dialog opens on the clicked occurrence with.
    type SeriesEdit = Parameters<typeof seriesEditFromOccurrence>[0];

    function opened(occurrence: CalendarEventOccurrence): SeriesEdit {
        return {
            title: occurrence.title,
            description: occurrence.description,
            location: occurrence.location,
            allDay: occurrence.allDay,
            startTime: occurrence.startTime,
            endTime: occurrence.endTime,
        };
    }

    // What the dialog saves when the user drags the clicked occurrence one hour later: it reads the master first.
    async function saveAnHourLater(seriesUrl: string, clicked: CalendarEventOccurrence, fields: object) {
        const { startTime, endTime } = await assertJson<CalendarEvent>(await call(alice, 'GET', seriesUrl));
        const patch = seriesEditFromOccurrence(
            opened(clicked),
            { startTime, endTime },
            {
                ...opened(clicked),
                startTime: later(clicked.startTime, 3600_000),
                endTime: later(clicked.endTime, 3600_000),
            },
        );
        return assertJson<CalendarEvent>(await call(alice, 'PUT', seriesUrl, { ...fields, timezone: 'UTC', ...patch }));
    }

    test('a new time of day on a plain occurrence moves every occurrence, the first one included', async () => {
        const { calId, seriesUrl } = await createSeries('Team Weekly');
        const clicked = findOrFail(await occurrencesIn(alice, calId, 60), (e) => e.occurrenceDate === '2025-03-26');

        const updated = await saveAnHourLater(seriesUrl, clicked, { rrule: clicked.rrule });

        expect(updated.startTime.toISOString()).toBe('2025-03-12T11:00:00.000Z');
        const after = await occurrencesIn(alice, calId, 60);
        expect(after.map((e) => e.startTime.toISOString())).toEqual(DATES.map((date) => `${date}T11:00:00.000Z`));
    });

    test('an overridden occurrence pushes its new time, and not its own title, onto the series', async () => {
        const { calId, series, seriesUrl } = await createSeries('Weekly Standup');
        await newEvent(alice, calId, {
            title: 'Solo Edited',
            startTime: '2025-03-26T10:00:00Z',
            endTime: '2025-03-26T11:00:00Z',
            parentEventId: series.id,
            recurrenceDate: '2025-03-26',
        });
        const clicked = findOrFail(await occurrencesIn(alice, calId, 60), (e) => e.title === 'Solo Edited');

        // An override carries no rule of its own, so the dialog sends none back.
        const updated = await saveAnHourLater(seriesUrl, clicked, {});

        expect(updated.startTime.toISOString()).toBe('2025-03-12T11:00:00.000Z');
        expect(updated.title).toBe('Weekly Standup');
        const after = await occurrencesIn(alice, calId, 60);
        expect(after.map((e) => [e.occurrenceDate, e.title, e.startTime.toISOString()]).sort()).toEqual(
            DATES.map((date) =>
                date === '2025-03-26'
                    ? [date, 'Solo Edited', `${date}T11:00:00.000Z`]
                    : [date, 'Weekly Standup', `${date}T11:00:00.000Z`],
            ),
        );
    });
});

describe('the calendar byte counter', () => {
    beforeAll(() => {
        rmSync(CALENDAR_TEST_ROOT, { recursive: true, force: true });
    });

    test('two concurrent attendee updates keep both answers, and the byte counter stays exact', async () => {
        const harness = await makeCalendar();
        const calendarId = await defaultCalendarId(harness);
        const created = await harness.instance.createEvent(calendarId, {
            title: 'Standup',
            startTime: new Date('2026-04-01T10:00:00Z'),
            endTime: new Date('2026-04-01T11:00:00Z'),
            allDay: false,
            data: {
                attendees: [
                    { email: 'one@test.local', status: 'pending', role: 'required' },
                    { email: 'two@test.local', status: 'pending', role: 'required' },
                ],
            },
        });

        await Promise.all([
            harness.instance.receiveAttendeeStatus(created.id, { email: 'one@test.local' }, 'accepted'),
            harness.instance.receiveAttendeeStatus(created.id, { email: 'two@test.local' }, 'declined'),
        ]);

        const stored = storedEvents(harness.instance, calendarId)[0];
        expect(stored.data?.attendees?.map((a) => a.status).sort()).toEqual(['accepted', 'declined']);
        expect(await harness.instance.size()).toBe(storedBytes(harness.instance));
    });

    test('the byte counter follows the blobs through a write, a replace and a delete', async () => {
        const harness = await makeCalendar();
        const calendarId = await defaultCalendarId(harness);

        await putResource(harness.instance, calendarId, 'counted.ics', vcal(vevent('counted@eigen', 'Counted')));
        expect(await harness.instance.size()).toBe(storedBytes(harness.instance));

        await putResource(
            harness.instance,
            calendarId,
            'counted.ics',
            vcal(vevent('counted@eigen', 'Counted', ['DESCRIPTION:Much longer than it was'])),
        );
        expect(await harness.instance.size()).toBe(storedBytes(harness.instance));

        await harness.instance.deleteResource(calendarId, 'counted.ics', { ifMatch: null });
        expect(await harness.instance.size()).toBe(0);
    });

    test('a reopened Home seeds its counter from the blobs it holds', async () => {
        const harness = await makeCalendar();
        const calendarId = await defaultCalendarId(harness);
        await putResource(harness.instance, calendarId, 'seeded.ics', vcal(vevent('seeded@eigen', 'Seeded')));
        const before = await harness.instance.size();

        const restarted = await harness.reopen();
        try {
            expect(await restarted.instance.size()).toBe(before);
            expect(await resourceTextOf(restarted.instance, calendarId, 'seeded.ics')).toContain('SUMMARY:Seeded');
        } finally {
            await restarted.close();
        }
    });

    test('deleting a calendar takes its blobs off the byte counter and its tombstones with it', async () => {
        const harness = await makeCalendar();
        const calendar = harness.instance;
        const scratch = (await calendar.createCalendar({ name: 'Scratch', color: '#2563eb' })).id;
        await putResource(calendar, scratch, 'a.ics', vcal(vevent('cal-delete-a@eigen', 'A')));
        await putResource(calendar, scratch, 'b.ics', vcal(vevent('cal-delete-b@eigen', 'B')));
        expect(await calendar.listResources(scratch)).toHaveLength(2);
        expect(await calendar.size()).toBe(storedBytes(calendar));
        await calendar.deleteResource(scratch, 'b.ics', { ifMatch: null });

        await calendar.deleteCalendar(scratch);

        expect(await calendar.size()).toBe(0);
        expect(storedBytes(calendar)).toBe(0);
        // The resources and their event rows went with the row, by cascade.
        expect(calendar.db.select().from(schema.events).all()).toEqual([]);
        // No cascade reaches a tombstone, so a calendar recreated at this id would inherit its 404s.
        expect(calendar.db.select().from(schema.resourceTombstones).all()).toEqual([]);
    });
});

// The etag names the whole resource, so a stale one refuses any write to it, and a caller who sends none writes as before.
describe('A stale etag on a delete, a move or a new override', () => {
    let calId: string;
    let otherCalId: string;

    beforeAll(async () => {
        calId = (await newCalendar(alice, 'Etag source')).id;
        otherCalId = (await newCalendar(alice, 'Etag target')).id;
        for (const id of [calId, otherCalId]) {
            await shareWith(alice, id, [{ targetId: bob.email, permission: 'write' }]);
        }
    });

    const eventUrl = (id: string) => `${eventsUrl(alice, calId)}/${id}`;
    const newSeries = () => newEvent(alice, calId, { title: 'Original', rrule: 'FREQ=WEEKLY;COUNT=4' });
    const stored = async (id: string) => assertJson<CalendarEvent>(await call(alice, 'GET', eventUrl(id)));
    const move = (who: TestUser, id: string, etag: string) =>
        call(who, 'PUT', `${eventUrl(id)}/move`, { targetCalendarId: otherCalId, etag });
    // Another client's edit: the etag the first one loaded no longer holds.
    const editElsewhere = async (id: string) =>
        expect((await call(alice, 'PUT', eventUrl(id), { title: 'Edited elsewhere' })).status).toBe(200);
    const addOverride = (parentEventId: string, etag?: string) =>
        call(alice, 'POST', eventsUrl(alice, calId), {
            title: 'One occurrence',
            startTime: '2025-03-19T12:00:00Z',
            endTime: '2025-03-19T13:00:00Z',
            allDay: false,
            parentEventId,
            recurrenceDate: '2025-03-19',
            etag,
        });

    test('a delete with a stale etag is refused and leaves the event, a current one deletes it', async () => {
        const loaded = await newEvent(alice, calId, { title: 'Original' });
        await editElsewhere(loaded.id);

        const refused = await call(alice, 'DELETE', `${eventUrl(loaded.id)}?etag=${loaded.etag}`);
        expect(refused.status).toBe(412);
        const current = await stored(loaded.id);
        expect(current.title).toBe('Edited elsewhere');

        const deleted = await call(alice, 'DELETE', `${eventUrl(loaded.id)}?etag=${current.etag}`);
        expect(deleted.status).toBe(200);
        expect((await call(alice, 'GET', eventUrl(loaded.id))).status).toBe(404);
    });

    test('a delete with no etag still deletes, for a caller that loaded none', async () => {
        const loaded = await newEvent(alice, calId, { title: 'Original' });
        await editElsewhere(loaded.id);
        expect((await call(alice, 'DELETE', eventUrl(loaded.id))).status).toBe(200);
        expect((await call(alice, 'GET', eventUrl(loaded.id))).status).toBe(404);
    });

    test("a delete of an occurrence's override is judged against the resource it lives in", async () => {
        const series = await newSeries();
        const override = await assertJson<CalendarEvent>(await addOverride(series.id));
        await editElsewhere(series.id);

        const refused = await call(alice, 'DELETE', `${eventUrl(override.id)}?etag=${override.etag}`);
        expect(refused.status).toBe(412);
        expect((await stored(override.id)).status).toBe('confirmed');
    });

    test('a move with a stale etag is refused and leaves the event, a current one moves it', async () => {
        const loaded = await newEvent(alice, calId, { title: 'Original' });
        await editElsewhere(loaded.id);

        expect((await move(alice, loaded.id, loaded.etag)).status).toBe(412);
        const current = await stored(loaded.id);
        expect(current.calendarId).toBe(calId);

        const moved = await assertJson<CalendarEvent>(await move(alice, loaded.id, current.etag));
        expect(moved.calendarId).toBe(otherCalId);
    });

    test('the etag an update answers with passes the move that follows it', async () => {
        const loaded = await newEvent(alice, calId, { title: 'Original' });
        const updated = await assertJson<CalendarEvent>(
            await call(alice, 'PUT', eventUrl(loaded.id), { title: 'Saved first', etag: loaded.etag }),
        );
        const moved = await assertJson<CalendarEvent>(await move(alice, loaded.id, updated.etag));
        expect(moved.calendarId).toBe(otherCalId);
    });

    test('a new override is judged against its master, and it stales the etag it was written with', async () => {
        const series = await newSeries();
        await editElsewhere(series.id);
        const overrides = async () =>
            (await occurrencesIn(alice, calId, 28)).filter((o) => o.parentEventId === series.id).map((o) => o.id);

        expect((await addOverride(series.id, series.etag)).status).toBe(412);
        expect(await overrides()).toEqual([]);

        const current = await stored(series.id);
        const override = await assertJson<CalendarEvent>(await addOverride(series.id, current.etag));
        expect(override.parentEventId).toBe(series.id);
        expect(await overrides()).toEqual([override.id]);

        expect((await addOverride(series.id, current.etag)).status).toBe(412);
    });

    test('a new override with no etag still writes, for a caller that loaded none', async () => {
        const series = await newSeries();
        await editElsewhere(series.id);
        const override = await assertJson<CalendarEvent>(await addOverride(series.id));
        expect(override.parentEventId).toBe(series.id);
    });

    test("a share's writer crossing into the owner's home is judged the same way", async () => {
        const loaded = await newEvent(alice, calId, { title: 'Original' });
        await editElsewhere(loaded.id);

        const staleDelete = await call(bob, 'DELETE', `${eventUrl(loaded.id)}?etag=${loaded.etag}`);
        expect(staleDelete.status).toBe(412);
        expect((await move(bob, loaded.id, loaded.etag)).status).toBe(412);

        const current = await stored(loaded.id);
        expect((await call(bob, 'DELETE', `${eventUrl(loaded.id)}?etag=${current.etag}`)).status).toBe(200);
    });
});
