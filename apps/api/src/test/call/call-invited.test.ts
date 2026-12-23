// The guests of a calendar event in its call: who walks in because the event lists them, on the whole series or on the
// date closest to now, through the calendar and calls routes with a stand-in for LiveKit.

import { Database } from 'bun:sqlite';
import { afterEach, beforeAll, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import type { CalendarEvent } from '@workspace/lib/types/calendar';
import type { CallAnswer, MeetingAccess } from '@workspace/lib/types/call';
import { eq, inArray, sql } from 'drizzle-orm';
import { session as sessionSchema, user as userSchema } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import { updateServerConfig } from '../../lib/config/server-config';
import { getHome } from '../../lib/home';
import * as mailer from '../../lib/mailer/mailer';
import { defaultCalendarOf, eventsUrl } from '../calendar-test-helpers';
import { davRequest } from '../dav-test-helpers';
import { vcal, veventOf } from '../ics-test-helpers';
import { installFakeLivekit } from '../livekit-test-helpers';
import type { TestUser } from '../setup';
import {
    app,
    assertJson,
    call,
    createTestGuest,
    createTestUser,
    ensureServer,
    freshAddress,
    freshIp,
    freshUser,
} from '../setup';

installFakeLivekit();

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const stamp = (time: number) => new Date(time).toISOString().replace(/[-:]|\.\d+/g, '');
const keyOf = (time: number) => new Date(time).toISOString().slice(0, 10);
// Tomorrow at nine, the first date of every weekly series below. The clock then never goes back more than 24 days, past
// which no timer reaches, and the Home of a later test would close at once.
const FIRST = Date.parse(`${keyOf(Date.now() + DAY)}T09:00:00Z`);
const date = (week: number) => keyOf(FIRST + week * 7 * DAY);

let anna: TestUser;
let tom: TestUser;
let gus: TestUser;
let url: string;

beforeAll(async () => {
    await ensureServer();
    spyOn(mailer, 'sendMail').mockResolvedValue(true);
    [anna, tom, gus] = await Promise.all([freshUser('Anna'), freshUser('Tom'), createTestGuest('Gus')]);
    // Their sessions outlive every moment the tests travel to.
    const theirs = inArray(sessionSchema.userId, [anna.id, gus.id]);
    getAuthDrizzleDb()
        .update(sessionSchema)
        .set({ expiresAt: new Date('2100-01-01') })
        .where(theirs)
        .run();
    url = eventsUrl(anna, await defaultCalendarOf(anna));
});

afterEach(() => {
    setSystemTime();
});

const guest = (user: Pick<TestUser, 'email'>, status = 'pending') => ({ email: user.email, status, role: 'required' });

async function eventWith(access: MeetingAccess, extra: object = {}): Promise<CalendarEvent> {
    const body = {
        title: 'Weekly',
        startTime: new Date(FIRST),
        endTime: new Date(FIRST + HOUR),
        allDay: false,
        timezone: 'UTC',
        call: { access },
        ...extra,
    };
    return assertJson<CalendarEvent>(await call(anna, 'POST', url, body));
}

const series = (access: MeetingAccess, extra: object = {}) => eventWith(access, { rrule: 'FREQ=WEEKLY', ...extra });

const save = async (event: CalendarEvent, body: object) =>
    assertJson<CalendarEvent>(await call(anna, 'PUT', `${url}/${event.id}`, body));

const ask = async (user: TestUser, { callId }: CalendarEvent, asked: object = {}): Promise<CallAnswer> =>
    assertJson(await call(user, 'POST', `/calls/${anna.id}/ask`, { meetingId: callId, join: true, ...asked }));

const answerTo = async (user: TestUser, event: CalendarEvent) => (await ask(user, event)).status;

// The event's file as a phone sends it, each VEVENT by its own lines.
async function saveOnPhone({ calendarId, uri, uid }: CalendarEvent, vevents: string[][]): Promise<void> {
    const put = await davRequest('PUT', `/dav/calendars/${anna.id}/${calendarId}/${uri}`, {
        email: anna.email,
        headers: { 'Content-Type': 'text/calendar' },
        body: vcal(...vevents.map((lines) => veventOf(uid, ['SUMMARY:Weekly', ...lines]))),
    });
    expect(put.status).toBe(204);
}

describe('A guest of the event walks in', () => {
    test('a colleague into a Restricted call, which they may start, and one who is not listed knocks', async () => {
        const event = await eventWith('restricted', { data: { attendees: [guest(tom, 'declined')] } });
        const other = await freshUser('Otto');
        expect(await ask(tom, event)).toMatchObject({ status: 'come-in', ownsMeeting: false });
        expect(await answerTo(other, event)).toBe('ask-first');
    });

    test.each(['trusted', 'restricted'] as const)(
        'a guest account into a %s call, once a colleague is in',
        async (access) => {
            const event = await eventWith(access, { data: { attendees: [guest({ email: gus.email.toUpperCase() })] } });
            const stranger = await createTestGuest('Stan');
            expect(await answerTo(gus, event)).toBe('not-started');
            expect(await answerTo(anna, event)).toBe('come-in');
            expect(await ask(gus, event)).toMatchObject({ status: 'come-in' });
            expect(await answerTo(stranger, event)).toBe('ask-first');
        },
    );

    test('a guest account asks no Home about a call that is not going on', async () => {
        const event = await eventWith('trusted', { data: { attendees: [guest(gus)] } });
        const { calls } = await getHome(anna.id);
        const read = spyOn(calls, 'getMeeting');
        try {
            expect(await answerTo(gus, event)).toBe('not-started');
            expect(read).not.toHaveBeenCalled();
        } finally {
            read.mockRestore();
        }
    });

    test('a visitor who types the name of a guest knocks', async () => {
        const event = await eventWith('trusted', { data: { attendees: [{ ...guest(gus), name: 'Gus' }] } });
        await ask(anna, event);
        const response = await app.handle(
            new Request(`http://localhost/calls/${anna.id}/ask`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Real-IP': freshIp() },
                body: JSON.stringify({
                    meetingId: event.callId,
                    join: true,
                    visitor: { key: crypto.randomUUID(), name: 'Gus' },
                }),
            }),
        );
        expect(await assertJson<CallAnswer>(response)).toEqual({ status: 'ask-first' });
    });

    // A phone writes the guest's line, so an address nobody holds yet lands on the event without a stamp.
    const listOnPhone = (event: CalendarEvent, email: string, organizer = anna.email) =>
        saveOnPhone(event, [
            [
                'DTSTART:20270104T090000Z',
                'DTEND:20270104T100000Z',
                `ORGANIZER:mailto:${organizer}`,
                `ATTENDEE:mailto:${email}`,
            ],
        ]);

    test('an address without a stamp brings in neither a colleague nor a guest on the own domain', async () => {
        const event = await eventWith('restricted');
        const address = freshAddress('new');
        await listOnPhone(event, address);
        const colleague = await createTestUser(address, 'testpassword123', 'Nina');
        await ask(anna, event);
        expect(await answerTo(colleague, event)).toBe('ask-first');

        // No sign-in makes a guest account here, but one stays when a domain becomes the server's own later.
        const proven = `${crypto.randomUUID()}.test`;
        await updateServerConfig({ memberDomains: { [proven]: true } });
        try {
            for (const own of [freshAddress('own'), `ina@${proven}`]) {
                await listOnPhone(event, own);
                const insider = await createTestGuest('Ina');
                getAuthDrizzleDb().update(userSchema).set({ email: own }).where(eq(userSchema.id, insider.id)).run();
                expect([own, await answerTo(insider, event)]).toEqual([own, 'ask-first']);
            }
        } finally {
            await updateServerConfig({ memberDomains: {} });
        }
    });

    test('the guests somebody else organizes an event for are not those of its call', async () => {
        const event = await eventWith('trusted', { data: { attendees: [guest(gus)] } });
        await listOnPhone(event, gus.email);
        await ask(anna, event);
        expect((await ask(gus, event, { join: false })).status).toBe('ready');
        await listOnPhone(event, gus.email, 'olga@else.test');
        expect((await ask(gus, event, { join: false })).status).toBe('ask-first');
    });

    test('the call shows the title the event has now', async () => {
        const event = await eventWith('trusted');
        expect(await ask(tom, event)).toMatchObject({ title: 'Weekly' });
        await save(event, { title: 'Budget' });
        expect(await ask(tom, event)).toMatchObject({ title: 'Budget' });
        await assertJson(await call(anna, 'PUT', `${url}/${event.id}`, { status: 'cancelled' }));
        expect((await ask(tom, event)).status).toBe('come-in');
    });

    test('someone taken off the guest list stays in the call, and another who was knocks', async () => {
        const stan = await createTestGuest('Stan');
        const event = await eventWith('restricted', { data: { attendees: [guest(gus), guest(stan)] } });
        await ask(anna, event);
        const answer = await ask(gus, event);
        if (answer.status !== 'come-in') throw new Error(`Expected to come in, got ${answer.status}`);
        await save(event, { data: { attendees: [] } });
        const { pass, room } = answer;
        expect((await ask(gus, event, { pass, room })).status).toBe('come-in');
        expect(await answerTo(stan, event)).toBe('ask-first');
    });

    test('nobody walks in on a cancelled event', async () => {
        const event = await eventWith('restricted', { data: { attendees: [guest(tom)] } });
        await save(event, { status: 'cancelled' });
        await ask(anna, event);
        expect(await answerTo(tom, event)).toBe('ask-first');
    });
});

test('the event of a call is found by the index on its Meeting', async () => {
    // A fresh Home, because the connection prepares each statement once.
    const { calendar } = await getHome((await freshUser('Paul')).id);
    const prepared = spyOn(Database.prototype, 'prepare');
    calendar.getEventOfCall(crypto.randomUUID(), null);
    const queries = prepared.mock.calls.map(([query]) => query);
    prepared.mockRestore();
    const plans = queries.map((query) =>
        calendar.db.all<{ detail: string }>(sql.raw(`EXPLAIN QUERY PLAN ${query}`)).map((row) => row.detail),
    );
    expect(plans.flat().join('; ')).toContain('idx_resources_call');
});

describe('A guest of one date walks in near that date alone', () => {
    // Gus is on the date of week 2 alone.
    async function dated(extra: object = {}, on: object = {}): Promise<CalendarEvent> {
        const event = await series('trusted', extra);
        await save(event, { scope: 'this', occurrence: date(2), data: { attendees: [guest(gus)] }, ...on });
        return event;
    }

    // Gus only looks, so he takes no place in the call.
    const lookedUp = async (event: CalendarEvent) => (await ask(gus, event, { join: false })).status;

    // What Gus hears at that moment. Anna asks first, so the call goes on.
    const at = async (time: number, event: CalendarEvent) => {
        setSystemTime(time);
        expect(await answerTo(anna, event)).toBe('come-in');
        return lookedUp(event);
    };

    test('from halfway after the date before it to halfway before the date after it', async () => {
        const event = await dated();
        const half = FIRST + 14 * DAY - 3.5 * DAY;
        expect(await at(half - HOUR, event)).toBe('ask-first');
        expect(await at(half + 2 * HOUR, event)).toBe('ready');
        expect(await at(FIRST + 14 * DAY + HOUR / 2, event)).toBe('ready');
        expect(await at(FIRST + 14 * DAY + 3.4 * DAY, event)).toBe('ready');
        expect(await at(FIRST + 14 * DAY + 3.7 * DAY, event)).toBe('ask-first');
    });

    test('at the moment two dates are exactly as close, and while one that is longer than a day goes on', async () => {
        const event = await dated();
        expect(await at(FIRST + 7 * DAY + HOUR + (7 * DAY - HOUR) / 2, event)).toBe('ready');

        const long = await dated({ endTime: new Date(FIRST + 6 * DAY) });
        // Half a day before the end of a date, and one and a half before the start of the next.
        expect(await at(FIRST + 7 * DAY + 5.5 * DAY, long)).toBe('ask-first');
        expect(await at(FIRST + 14 * DAY + 5.5 * DAY, long)).toBe('ready');
    });

    // A phone's series that the index can't repeat, with Tom on every date and Gus on that of week 2.
    test.each([
        ['listed one by one', `RDATE:${stamp(FIRST + 7 * DAY)},${stamp(FIRST + 14 * DAY)}`],
        ['by a rule that is too long', 'RRULE:FREQ=DAILY;COUNT=5000'],
    ])('never in a series whose dates are %s, where its own guests still walk in', async (_, dates) => {
        const event = await eventWith('restricted');
        const times = (from: number) => [`DTSTART:${stamp(from)}`, `DTEND:${stamp(from + HOUR)}`];
        const people = [`ORGANIZER:mailto:${anna.email}`, `ATTENDEE:mailto:${tom.email}`];
        const second = FIRST + 14 * DAY;
        await saveOnPhone(event, [
            [...times(FIRST), dates, ...people],
            [`RECURRENCE-ID:${stamp(second)}`, ...times(second), ...people, `ATTENDEE:mailto:${gus.email}`],
        ]);
        expect(await at(FIRST, event)).toBe('ask-first');
        expect((await ask(tom, event, { join: false })).status).toBe('ready');
    });

    test('at the time the date was moved to, and not near its old slot', async () => {
        const moved = FIRST + 19 * DAY;
        const event = await dated({}, { startTime: new Date(moved), endTime: new Date(moved + HOUR) });
        expect(await at(moved - HOUR, event)).toBe('ready');
        // Two days before its old slot, and five after the date before that.
        expect(await at(FIRST + 12 * DAY, event)).toBe('ask-first');
    });

    test('a date that was cancelled counts for nobody, and neither does the one a deletion leaves', async () => {
        const event = await dated();
        // The date after it goes, so week 2 stays the closest until halfway before week 4.
        expect((await call(anna, 'DELETE', `${url}/${event.id}?scope=this&occurrence=${date(3)}`)).status).toBe(200);
        expect(await at(FIRST + 14 * DAY + 5 * DAY, event)).toBe('ready');
        expect((await call(anna, 'DELETE', `${url}/${event.id}?scope=this&occurrence=${date(2)}`)).status).toBe(200);
        expect(await at(FIRST + 14 * DAY, event)).toBe('ask-first');
    });

    test('a guest of the series who was taken off that date still walks in', async () => {
        const event = await series('restricted', { data: { attendees: [guest(gus)] } });
        await save(event, { scope: 'this', occurrence: date(2), data: { attendees: [] } });
        expect(await at(FIRST + 14 * DAY, event)).toBe('ready');
    });

    test.each([
        ['is the nearest', 4, 'ready'],
        ['comes after one that is nearer', 8, 'ask-first'],
    ] as const)('in a yearly series whose next date %s', async (_, months, status) => {
        const today = new Date();
        const inYear = (back: number) => Date.UTC(today.getUTCFullYear() - back, today.getUTCMonth() + months, 1, 9);
        const next = inYear(1) > today.getTime() ? inYear(1) : inYear(0);
        const event = await series('trusted', {
            rrule: 'FREQ=YEARLY',
            startTime: new Date(inYear(9)),
            endTime: new Date(inYear(9) + HOUR),
        });
        await save(event, { scope: 'this', occurrence: keyOf(next), data: { attendees: [guest(gus)] } });
        await ask(anna, event);
        expect(await lookedUp(event)).toBe(status);
    });

    test('in a daily series that has run since 1950', async () => {
        const [startTime, endTime] = ['1950-01-04T09:00:00Z', '1950-01-04T10:00:00Z'].map((time) => new Date(time));
        const event = await series('trusted', { rrule: 'FREQ=DAILY', startTime, endTime });
        await save(event, { scope: 'this', occurrence: date(0), data: { attendees: [guest(gus)] } });
        expect(await at(FIRST - HOUR, event)).toBe('ready');
        expect(await at(FIRST + DAY, event)).toBe('ask-first');
    });
});
