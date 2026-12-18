import { beforeAll, describe, expect, test } from 'bun:test';
import type { CalendarEvent, CalendarEventOccurrence, CalendarItem } from '@workspace/lib/types/calendar';
import { getHome } from '../../lib/home';
import { parseIcs } from '../../lib/ical';
import { storedEvents } from '../calendar-test-helpers';
import { davRequest } from '../dav-test-helpers';
import type { TestUser } from '../setup';
import { assertJson, call, eventually, findOrFail, getTestContext, present } from '../setup';

let alice: TestUser;
let bob: TestUser;

beforeAll(async () => {
    const ctx = await getTestContext();
    [alice, bob] = [ctx.alice.user, ctx.bob.user];
});

const HALF_HOUR = 1800_000;

const eventsUrl = (who: TestUser, calendarId: string) => `/calendar/${who.id}/calendars/${calendarId}/events`;

// A calendar of Alice's own for one test.
async function newCalendar(): Promise<string> {
    const body = { name: 'Zones', color: '#2563eb' };
    return (await assertJson<CalendarItem>(await call(alice, 'POST', `/calendar/${alice.id}/calendars`, body))).id;
}

const post = async (calendarId: string, body: object) =>
    assertJson<CalendarEvent>(await call(alice, 'POST', eventsUrl(alice, calendarId), body));

// One date of a series saved at `this`, as "This event" sends it.
const saveDate = async (calendarId: string, seriesId: string, occurrence: string, fields: object) =>
    assertJson<CalendarEvent>(
        await call(alice, 'PUT', `${eventsUrl(alice, calendarId)}/${seriesId}`, {
            ...fields,
            scope: 'this',
            occurrence,
        }),
    );

// An event of half an hour that starts at this instant.
const newEvent = (calendarId: string, startTime: string, fields: object = {}) =>
    post(calendarId, {
        title: 'Zoned',
        startTime,
        endTime: new Date(Date.parse(startTime) + HALF_HOUR),
        allDay: false,
        ...fields,
    });

// What these days draw of one event, in order.
async function occurrencesOf(who: TestUser, uid: string, from: string, to: string) {
    const [start, end] = [Date.parse(from) / 1000, Date.parse(to) / 1000];
    const res = await call(who, 'GET', `/calendar/${who.id}/event-range/${start}/${end}`);
    return (await assertJson<CalendarEventOccurrence[]>(res))
        .filter((e) => e.uid === uid)
        .sort((a, b) => a.startTime.getTime() - b.startTime.getTime());
}

const startsOf = async (who: TestUser, uid: string, from: string, to: string) =>
    (await occurrencesOf(who, uid, from, to)).map((e) => e.startTime.toISOString());

// The copy Bob holds of an event he is invited to. The fan-out is fire-and-forget: his Home writes its own file after
// Alice's call answered.
async function bobsCopy(uid: string) {
    const { calendar } = await getHome(bob.id);
    return eventually(async () => (await calendar.getEventsByUid(uid))[0], "the invitation to reach Bob's calendar");
}

const inviteBob = () => ({ data: { attendees: [{ email: bob.email, status: 'pending', role: 'required' }] } });

async function answerAsBob(copy: CalendarEvent, recurrenceDate: string) {
    const body = { status: 'accepted', scope: 'this', recurrenceDate };
    const res = await call(bob, 'PUT', `${eventsUrl(bob, copy.calendarId)}/${copy.id}/rsvp`, body);
    expect(res.status).toBe(200);
}

describe('The zone an event stores', () => {
    const START = '2025-03-12T10:00:00Z';
    let calendarId: string;

    beforeAll(async () => {
        calendarId = await newCalendar();
    });

    test('the create seam stores a named zone, and leaves it null where there is none', async () => {
        expect((await newEvent(calendarId, START, { timezone: 'Europe/Amsterdam' })).timezone).toBe('Europe/Amsterdam');
        expect((await newEvent(calendarId, START)).timezone).toBeNull();

        // An all-day event's bounds are midnight UTC, so it stores no zone by design.
        const allDay = await post(calendarId, {
            title: 'Holiday',
            startTime: '2025-03-12T00:00:00Z',
            endTime: '2025-03-13T00:00:00Z',
            allDay: true,
            timezone: null,
        });
        expect(allDay.timezone).toBeNull();
    });

    test('update event preserves timezone when not specified', async () => {
        const event = await newEvent(calendarId, START, { timezone: 'America/New_York' });
        const res = await call(alice, 'PUT', `${eventsUrl(alice, calendarId)}/${event.id}`, { title: 'Renamed' });
        const updated = await assertJson<CalendarEvent>(res);
        expect([updated.title, updated.timezone]).toEqual(['Renamed', 'America/New_York']);
    });

    test('update event can change timezone', async () => {
        const event = await newEvent(calendarId, START, { timezone: 'America/New_York' });
        const url = `${eventsUrl(alice, calendarId)}/${event.id}`;
        const updated = await assertJson<CalendarEvent>(
            await call(alice, 'PUT', url, { timezone: 'Europe/Amsterdam' }),
        );
        expect(updated.timezone).toBe('Europe/Amsterdam');
        expect(updated.etag).not.toBe(event.etag);
    });
});

// A series keeps its wall-clock time, so its instants move with the offset of its zone.
describe('A weekly series across a clock change', () => {
    test.each([
        [
            'at 23:30 in Amsterdam stays on Monday when summer time starts',
            { startTime: '2026-03-16T22:30:00Z', day: 'MO', timezone: 'Europe/Amsterdam', until: '2026-04-14' },
            ['2026-03-16T22:30', '2026-03-23T22:30', '2026-03-30T21:30', '2026-04-06T21:30', '2026-04-13T21:30'],
        ],
        // The local Monday becomes a Sunday in UTC.
        [
            'at 01:00 in Amsterdam stays on Monday when summer time starts',
            { startTime: '2026-03-16T00:00:00Z', day: 'MO', timezone: 'Europe/Amsterdam', until: '2026-04-14' },
            ['2026-03-16T00:00', '2026-03-23T00:00', '2026-03-29T23:00', '2026-04-05T23:00', '2026-04-12T23:00'],
        ],
        [
            'at 17:00 in New York stays at 17:00 when summer time starts',
            { startTime: '2026-03-06T22:00:00Z', day: 'FR', timezone: 'America/New_York', until: '2026-04-01' },
            ['2026-03-06T22:00', '2026-03-13T21:00', '2026-03-20T21:00', '2026-03-27T21:00'],
        ],
        // On 26 October the clock shows 02:30 twice; RFC 5545 takes the first, still in summer time.
        [
            'at 02:30 in Amsterdam takes the first 02:30 of the day that has two',
            { startTime: '2025-10-12T00:30:00Z', day: 'SU', timezone: 'Europe/Amsterdam', until: '2025-11-10' },
            ['2025-10-12T00:30', '2025-10-19T00:30', '2025-10-26T00:30', '2025-11-02T01:30', '2025-11-09T01:30'],
        ],
        // On 30 March the clock jumps from 02:00 to 03:00. The offset before the gap holds, so it reads 03:30.
        [
            'at 02:30 in Amsterdam reads 03:30 on the day that has no 02:30',
            { startTime: '2025-03-16T01:30:00Z', day: 'SU', timezone: 'Europe/Amsterdam', until: '2025-04-14' },
            ['2025-03-16T01:30', '2025-03-23T01:30', '2025-03-30T01:30', '2025-04-06T00:30', '2025-04-13T00:30'],
        ],
    ])('%s', async (_what, { startTime, day, timezone, until }, starts) => {
        const rrule = `FREQ=WEEKLY;BYDAY=${day}`;
        const { uid } = await newEvent(await newCalendar(), startTime, { rrule, timezone });
        expect(await startsOf(alice, uid, startTime.slice(0, 10), until)).toEqual(starts.map((at) => `${at}:00.000Z`));
    });

    // The last Sunday of October has 25 hours, and a late event on it once fell between two days.
    test('at 23:30 in Amsterdam is not dropped on the Sunday summer time ends', async () => {
        const { uid } = await newEvent(await newCalendar(), '2025-09-14T21:30:00Z', {
            rrule: 'FREQ=WEEKLY;BYDAY=SU',
            timezone: 'Europe/Amsterdam',
        });

        expect(await startsOf(alice, uid, '2025-09-29', '2025-11-03')).toEqual([
            '2025-10-05T21:30:00.000Z',
            '2025-10-12T21:30:00.000Z',
            '2025-10-19T21:30:00.000Z',
            '2025-10-26T22:30:00.000Z',
            '2025-11-02T22:30:00.000Z',
        ]);
        const week = await occurrencesOf(alice, uid, '2025-10-20', '2025-10-27');
        expect(week.map((e) => e.occurrenceDate)).toEqual(['2025-10-26']);
        // The series has no end, so the Sunday of the next year is drawn too.
        expect(await startsOf(alice, uid, '2026-10-19', '2026-11-04')).toEqual([
            '2026-10-25T22:30:00.000Z',
            '2026-11-01T22:30:00.000Z',
        ]);
    });

    test('without a zone keeps its instant in UTC', async () => {
        const event = await newEvent(await newCalendar(), '2026-03-16T22:30:00Z', {
            rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=3',
        });
        expect(event.timezone).toBeNull();
        expect(await startsOf(alice, event.uid, '2026-03-16', '2026-04-10')).toEqual([
            '2026-03-16T22:30:00.000Z',
            '2026-03-23T22:30:00.000Z',
            '2026-03-30T22:30:00.000Z',
        ]);
    });
});

describe('One occurrence after a clock change', () => {
    // Four Mondays at 23:30 in Amsterdam, the last two in summer time.
    const START = '2026-03-16T22:30:00Z';
    const SERIES = { rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=4', timezone: 'Europe/Amsterdam' };
    const STARTS = [
        '2026-03-16T22:30:00.000Z',
        '2026-03-23T22:30:00.000Z',
        '2026-03-30T21:30:00.000Z',
        '2026-04-06T21:30:00.000Z',
    ];

    test('is drawn at the same time for a guest, whose copy has the zone of the series', async () => {
        const { uid } = await newEvent(await newCalendar(), START, { ...SERIES, ...inviteBob() });
        expect((await bobsCopy(uid)).timezone).toBe('Europe/Amsterdam');
        expect(await startsOf(bob, uid, '2026-03-16', '2026-04-14')).toEqual(STARTS);
    });

    test('keeps its time when a guest answers it alone', async () => {
        const { uid } = await newEvent(await newCalendar(), START, { ...SERIES, ...inviteBob() });
        await answerAsBob(await bobsCopy(uid), '2026-04-06');

        const occurrences = await occurrencesOf(bob, uid, '2026-03-16', '2026-04-14');
        expect(occurrences.map((e) => e.startTime.toISOString())).toEqual(STARTS);
        expect(occurrences.map((e) => e.data?.attendees?.[0].status)).toEqual([
            'pending',
            'pending',
            'pending',
            'accepted',
        ]);
    });

    test('goes when it is cancelled, and no other with it', async () => {
        const calendarId = await newCalendar();
        const event = await newEvent(calendarId, START, SERIES);
        await saveDate(calendarId, event.id, '2026-03-30', { status: 'cancelled' });
        expect(await startsOf(alice, event.uid, '2026-03-16', '2026-04-14')).toEqual([STARTS[0], STARTS[1], STARTS[3]]);
    });
});

// Puts a calendar file over CalDAV under `${uid}.ics` in a calendar of Alice's.
function putFile(calendarId: string, uid: string, body: string) {
    return davRequest('PUT', `/dav/calendars/${alice.id}/${calendarId}/${uid}.ics`, {
        email: alice.email,
        headers: { 'Content-Type': 'text/calendar' },
        body,
    });
}

const getFile = (calendarId: string, uid: string) =>
    davRequest('GET', `/dav/calendars/${alice.id}/${calendarId}/${uid}.ics`, { email: alice.email });

// The overrides and exclusions a series holds, by the date they are keyed on.
async function exceptionsOf(calendarId: string, uid: string) {
    const { calendar } = await getHome(alice.id);
    return storedEvents(calendar, calendarId)
        .filter((e) => e.uid === uid && e.parentEventId)
        .map((e) => [e.recurrenceDate, e.status, e.title])
        .sort();
}

// A RECURRENCE-ID or EXDATE is keyed by the wall-clock date of the series, not the UTC date of the instant: at 23:00 in
// New York the two differ, and a wrong key cancels a neighbor and draws the changed occurrence twice.
describe('The date an exception in a calendar file is keyed on', () => {
    const VTIMEZONE_NY = [
        'BEGIN:VTIMEZONE',
        'TZID:America/New_York',
        'BEGIN:DAYLIGHT',
        'TZOFFSETFROM:-0500',
        'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU',
        'DTSTART:20070311T020000',
        'TZNAME:EDT',
        'TZOFFSETTO:-0400',
        'END:DAYLIGHT',
        'BEGIN:STANDARD',
        'TZOFFSETFROM:-0400',
        'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU',
        'DTSTART:20071104T020000',
        'TZNAME:EST',
        'TZOFFSETTO:-0500',
        'END:STANDARD',
        'END:VTIMEZONE',
    ];
    const vevent = (uid: string, lines: string[]) => [
        'BEGIN:VEVENT',
        `UID:${uid}`,
        ...lines,
        'DTSTAMP:20260101T000000Z',
        'END:VEVENT',
    ];
    const file = (...vevents: string[][]) =>
        [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'PRODID:-//Test//Test//EN',
            ...VTIMEZONE_NY,
            ...vevents.flat(),
            'END:VCALENDAR',
        ].join('\r\n');
    // 23:00 to 23:50 in New York on this day.
    const lateOn = (day: string) => [
        `DTSTART;TZID=America/New_York:${day}T230000`,
        `DTEND;TZID=America/New_York:${day}T235000`,
    ];

    // Title and start of everything drawn of the series.
    const drawn = async (uid: string, from: string, to: string) =>
        (await occurrencesOf(alice, uid, from, to)).map((e) => [e.title, e.startTime.toISOString()]);

    test('is the wall-clock date, on either side of midnight UTC', async () => {
        const calendarId = await newCalendar();
        const uid = crypto.randomUUID();
        const master = (extra: string[] = []) =>
            vevent(uid, ['SUMMARY:Late Standup', ...lateOn('20260112'), 'RRULE:FREQ=DAILY;COUNT=6', ...extra]);
        expect((await putFile(calendarId, uid, file(master()))).status).toBe(201);

        const on = (day: string) => [`RECURRENCE-ID;TZID=America/New_York:${day}T230000`, ...lateOn(day), 'SEQUENCE:1'];
        const body = file(
            master(['EXDATE;TZID=America/New_York:20260114T230000']),
            vevent(uid, ['SUMMARY:Late Standup', 'STATUS:CANCELLED', ...on('20260116')]),
            vevent(uid, ['SUMMARY:Moved occurrence', ...on('20260115')]),
        );
        expect((await putFile(calendarId, uid, body)).status).toBe(204);

        expect(await exceptionsOf(calendarId, uid)).toEqual([
            ['2026-01-14', 'cancelled', 'Late Standup'],
            ['2026-01-15', 'confirmed', 'Moved occurrence'],
            ['2026-01-16', 'cancelled', 'Late Standup'],
        ]);
        expect(await drawn(uid, '2026-01-12', '2026-01-24')).toEqual([
            ['Late Standup', '2026-01-13T04:00:00.000Z'],
            ['Late Standup', '2026-01-14T04:00:00.000Z'],
            ['Moved occurrence', '2026-01-16T04:00:00.000Z'],
            ['Late Standup', '2026-01-18T04:00:00.000Z'],
        ]);
    });

    test('stays the wall-clock date in the week summer time ends', async () => {
        const calendarId = await newCalendar();
        const uid = crypto.randomUUID();
        const body = file(
            vevent(uid, ['SUMMARY:Fall Standup', ...lateOn('20261030'), 'RRULE:FREQ=DAILY;COUNT=5']),
            vevent(uid, [
                'SUMMARY:DST Moved',
                'RECURRENCE-ID;TZID=America/New_York:20261102T230000',
                ...lateOn('20261102'),
                'SEQUENCE:1',
            ]),
        );
        expect((await putFile(calendarId, uid, body)).status).toBe(201);

        expect(await exceptionsOf(calendarId, uid)).toEqual([['2026-11-02', 'confirmed', 'DST Moved']]);
        // Summer time ends on 1 November, and 23:00 is an hour later in UTC from there.
        expect(await drawn(uid, '2026-10-30', '2026-11-08')).toEqual([
            ['Fall Standup', '2026-10-31T03:00:00.000Z'],
            ['Fall Standup', '2026-11-01T03:00:00.000Z'],
            ['Fall Standup', '2026-11-02T04:00:00.000Z'],
            ['DST Moved', '2026-11-03T04:00:00.000Z'],
            ['Fall Standup', '2026-11-04T04:00:00.000Z'],
        ]);
    });

    // Eigen's own serializer writes an override without a zone this way: DTSTART and RECURRENCE-ID in UTC.
    test('is the date in the zone of the series when the exception is written in UTC', async () => {
        const calendarId = await newCalendar();
        const uid = crypto.randomUUID();
        const master = vevent(uid, ['SUMMARY:Evening Sync', ...lateOn('20260115'), 'RRULE:FREQ=WEEKLY;COUNT=3']);
        expect((await putFile(calendarId, uid, file(master))).status).toBe(201);

        const override = vevent(uid, [
            'SUMMARY:Moved via Z-form',
            'RECURRENCE-ID:20260123T040000Z',
            'DTSTART:20260123T040000Z',
            'DTEND:20260123T045000Z',
            'SEQUENCE:1',
        ]);
        expect((await putFile(calendarId, uid, file(master, override))).status).toBe(204);

        expect(await exceptionsOf(calendarId, uid)).toEqual([['2026-01-22', 'confirmed', 'Moved via Z-form']]);
        expect(await drawn(uid, '2026-01-15', '2026-02-01')).toEqual([
            ['Evening Sync', '2026-01-16T04:00:00.000Z'],
            ['Moved via Z-form', '2026-01-23T04:00:00.000Z'],
            ['Evening Sync', '2026-01-30T04:00:00.000Z'],
        ]);
    });

    test('an exception and an exclusion in year 500 are stored, listed and lifted by their key', async () => {
        const calendarId = await newCalendar();
        const uid = crypto.randomUUID();
        const body = file(
            vevent(uid, [
                'SUMMARY:Daily',
                'DTSTART;TZID=America/New_York:20260112T090000',
                'DTEND;TZID=America/New_York:20260112T093000',
                'RRULE:FREQ=DAILY;COUNT=10',
                'EXDATE;TZID=America/New_York:05000105T090000',
            ]),
            vevent(uid, [
                'SUMMARY:Ancient',
                'RECURRENCE-ID:05000106T140000Z',
                'DTSTART:05000106T140000Z',
                'DTEND:05000106T143000Z',
            ]),
        );
        expect((await putFile(calendarId, uid, body)).status).toBe(201);

        expect(await exceptionsOf(calendarId, uid)).toEqual([
            ['0500-01-05', 'cancelled', 'Daily'],
            ['0500-01-06', 'confirmed', 'Ancient'],
        ]);
        const ancient = await occurrencesOf(alice, uid, '0500-01-01', '0500-02-01');
        expect(ancient.map((e) => e.occurrenceDate)).toEqual(['0500-01-06']);
    });

    // 31 December 9999 23:00Z is already 1 January 10000 in Tokyo, a date no key can name.
    test.each([
        ['an exception', [], ['RECURRENCE-ID:99991231T230000Z']],
        ['an exclusion', ['EXDATE:99991231T230000Z'], []],
    ])('%s past year 9999 in the series zone is refused and stores nothing', async (_, exdate, rid) => {
        const calendarId = await newCalendar();
        const uid = crypto.randomUUID();
        const inTokyo = ['DTSTART;TZID=Asia/Tokyo:20260302T090000', 'DTEND;TZID=Asia/Tokyo:20260302T100000'];
        const master = vevent(uid, ['SUMMARY:Weekly', 'RRULE:FREQ=WEEKLY', ...exdate, ...inTokyo]);
        const overrides = rid.length ? [vevent(uid, ['SUMMARY:Moved', ...rid, ...inTokyo])] : [];

        expect((await putFile(calendarId, uid, file(master, ...overrides))).status).toBe(403);

        const { calendar } = await getHome(alice.id);
        expect(storedEvents(calendar, calendarId)).toEqual([]);
        expect((await getFile(calendarId, uid)).status).toBe(404);
    });
});

// The app sends the occurrence date it was given back with the next answer. Were that the UTC date of the start and not
// the stored key, the second answer would make a second override of one occurrence.
test('an answer by the occurrence date that was drawn finds the override the last answer made', async () => {
    // 23:00 in New York, where the date is one day behind UTC.
    const { uid } = await newEvent(await newCalendar(), '2026-06-02T03:00:00Z', {
        rrule: 'FREQ=DAILY;COUNT=5',
        timezone: 'America/New_York',
        ...inviteBob(),
    });
    const copy = await bobsCopy(uid);
    await answerAsBob(copy, '2026-06-02');

    const drawn = findOrFail(
        await occurrencesOf(bob, uid, '2026-06-01', '2026-06-08'),
        (e) => e.startTime.toISOString() === '2026-06-03T03:00:00.000Z',
    );
    expect(drawn.occurrenceDate).toBe('2026-06-02');

    await answerAsBob(copy, drawn.occurrenceDate);
    const { calendar } = await getHome(bob.id);
    const overrides = storedEvents(calendar, copy.calendarId).filter((e) => e.parentEventId === copy.id);
    expect(overrides.map((e) => e.recurrenceDate)).toEqual(['2026-06-02']);
});

// Every Outlook and Exchange invitation names its zone the Windows way, and a series whose zone the
// index dropped expands in UTC: its wall time then jumps by the offset at the next DST change.
describe('A series whose TZID is a Windows zone name', () => {
    const outlookFile = (...lines: string[]) =>
        [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'PRODID:-//Microsoft Corporation//Outlook 16.0 MIMEDIR//EN',
            ...lines,
            'DTSTART;TZID="W. Europe Standard Time":20260302T100000',
            'DTEND;TZID="W. Europe Standard Time":20260302T103000',
            'RRULE:FREQ=WEEKLY;COUNT=8',
            'DTSTAMP:20260101T000000Z',
            'END:VEVENT',
            'END:VCALENDAR',
        ].join('\r\n');

    const berlin = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Europe/Berlin',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
    });
    const inBerlin = async (uid: string) =>
        (await occurrencesOf(alice, uid, '2026-03-01', '2026-05-01')).map(
            (e) => `${e.title} ${berlin.format(e.startTime)}`,
        );

    test('a weekly 10:00 Berlin series reads 10:00 on both sides of the March transition', async () => {
        const calendarId = await newCalendar();
        const uid = crypto.randomUUID();
        const body = outlookFile(
            'BEGIN:VTIMEZONE',
            'TZID:W. Europe Standard Time',
            'BEGIN:STANDARD',
            'DTSTART:16011028T030000',
            'TZOFFSETFROM:+0200',
            'TZOFFSETTO:+0100',
            'RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=10',
            'END:STANDARD',
            'BEGIN:DAYLIGHT',
            'DTSTART:16010325T020000',
            'TZOFFSETFROM:+0100',
            'TZOFFSETTO:+0200',
            'RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=3',
            'END:DAYLIGHT',
            'END:VTIMEZONE',
            'BEGIN:VEVENT',
            `UID:${uid}`,
            'SUMMARY:Berlin Standup',
        );
        expect((await putFile(calendarId, uid, body)).status).toBe(201);

        const days = ['02/03', '09/03', '16/03', '23/03', '30/03', '06/04', '13/04', '20/04'];
        expect(await inBerlin(uid)).toEqual(days.map((day) => `Berlin Standup ${day}, 10:00`));
    });

    test('an edit keeps a Windows TZID the file defines no VTIMEZONE for, and adds none for it', async () => {
        const calendarId = await newCalendar();
        const uid = crypto.randomUUID();
        const body = outlookFile(
            'BEGIN:VEVENT',
            `UID:${uid}`,
            'SUMMARY:Berlin Sync',
            'EXDATE;TZID="W. Europe Standard Time":20260316T100000',
        );
        expect((await putFile(calendarId, uid, body)).status).toBe(201);

        const { calendar } = await getHome(alice.id);
        const master = present(
            storedEvents(calendar, calendarId).find((e) => !e.parentEventId),
            'the stored series',
        );
        expect(master.timezone).toBe('Europe/Berlin');

        // Moving the series to 11:00 Berlin rewrites DTSTART and DTEND, and the EXDATE moves along with them.
        const patched = await call(alice, 'PUT', `${eventsUrl(alice, calendarId)}/${master.id}`, {
            startTime: '2026-03-02T10:00:00Z',
            endTime: '2026-03-02T10:30:00Z',
            timezone: 'Europe/Berlin',
        });
        expect(patched.status).toBe(200);
        await saveDate(calendarId, master.id, '2026-03-09', { status: 'cancelled' });
        await saveDate(calendarId, master.id, '2026-04-06', {
            title: 'Berlin Sync (moved)',
            startTime: '2026-04-06T12:00:00Z',
            endTime: '2026-04-06T12:30:00Z',
            timezone: 'Europe/Berlin',
        });

        const stored = await (await getFile(calendarId, uid)).text();
        expect(stored).toContain('EXDATE;TZID=Europe/Berlin:20260316T110000');
        expect(stored).not.toContain('TZID:W. Europe Standard Time');
        const parsed = parseIcs(stored).events.map((e) => `${e.recurrenceDate ?? 'master'} ${e.status}`);
        expect(parsed.sort()).toEqual([
            '2026-03-09 cancelled',
            '2026-03-16 cancelled',
            '2026-04-06 confirmed',
            'master confirmed',
        ]);

        expect(await inBerlin(uid)).toEqual([
            'Berlin Sync 02/03, 11:00',
            'Berlin Sync 23/03, 11:00',
            'Berlin Sync 30/03, 11:00',
            'Berlin Sync (moved) 06/04, 14:00',
            'Berlin Sync 13/04, 11:00',
            'Berlin Sync 20/04, 11:00',
        ]);
    });
});
