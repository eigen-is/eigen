import { describe, expect, spyOn, test } from 'bun:test';
import { occurrencesOf } from '@workspace/lib/calendar/calendar-utils';
import type { CalendarEvent } from '@workspace/lib/types/calendar';
import type { Calendar } from '../../lib/calendar/calendar';
import type { CreateEventRequest, EventPatchRequest } from '../../lib/calendar/types';
import { getHome } from '../../lib/home';
import { parseIcs } from '../../lib/ical';
import * as mailer from '../../lib/mailer/mailer';
import type { User } from '../../lib/user';
import { defaultCalendarId, makeCalendar, putResource, resourceTextOf, storedEvents } from '../calendar-test-helpers';
import { testRef } from '../reference-test-helpers';
import { freshUser, getTestContext } from '../setup';
import { eventually, findOrFail } from '../wait-test-helpers';

const TZ = 'Europe/Amsterdam';
const HOUR = 3600_000;
const DAY = 24 * HOUR;

type Organizer = { calendar: Calendar; calendarId: string; user: User };

async function organizer(): Promise<Organizer> {
    const harness = await makeCalendar();
    return {
        calendar: harness.instance,
        calendarId: await defaultCalendarId(harness),
        user: harness.instance.home.user,
    };
}

// A test user's own Home, as the relay reaches it.
async function member(id: string): Promise<Organizer> {
    const { calendar, user } = await getHome(id);
    const calendarId = findOrFail(await calendar.getCalendars(), (c) => c.isDefault).id;
    return { calendar, calendarId, user };
}

// What a calendar shows of every series it holds in 2027: each date's start and title, in order.
async function shown(calendar: Calendar, calendarId: string): Promise<string[]> {
    const rows = occurrencesOf(
        await calendar.getEventsInRange(new Date('2027-01-01T00:00:00Z'), new Date('2028-01-01T00:00:00Z'), calendarId),
    );
    return rows.map((row) => `${row.startTime.toISOString()} ${row.allDay ? 'all day ' : ''}${row.title}`).toSorted();
}

// When each date of one series a calendar shows in January 2027 starts and ends.
async function spans(o: Organizer, uid: string): Promise<string[]> {
    const rows = occurrencesOf(
        await o.calendar.getEventsInRange(
            new Date('2027-01-01T00:00:00Z'),
            new Date('2027-02-01T00:00:00Z'),
            o.calendarId,
        ),
    );
    return rows
        .filter((row) => row.uid === uid)
        .map((row) => `${row.startTime.toISOString()} ${row.endTime.toISOString()}`)
        .toSorted();
}

// The edited and cancelled dates a series holds, by key, with their titles.
async function editedDates(o: Organizer, master: CalendarEvent): Promise<string[]> {
    const rows = await o.calendar.getEventsByUid(master.uid);
    return rows.flatMap((row) => (row.parentEventId ? [`${row.recurrenceDate} ${row.title}`] : [])).toSorted();
}

// The unfolded lines of a stored file that start with one of the names.
async function fileLines(calendar: Calendar, calendarId: string, ...names: string[]): Promise<string[]> {
    const [{ uri }] = storedEvents(calendar, calendarId);
    const text = (await resourceTextOf(calendar, calendarId, uri)).replace(/\r\n[ \t]/g, '');
    return text.split('\r\n').filter((line) => names.some((name) => line.startsWith(name)));
}

function series(o: Organizer, input: Partial<CreateEventRequest> = {}): Promise<CalendarEvent> {
    return o.calendar.createEvent(
        o.calendarId,
        {
            title: 'Weekly',
            startTime: new Date('2027-01-04T09:00:00Z'),
            endTime: new Date('2027-01-04T10:00:00Z'),
            allDay: false,
            rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=6',
            timezone: TZ,
            ...input,
        },
        o.user,
    );
}

// One date set apart, at its own slot unless the input moves it.
function except(o: Organizer, master: CalendarEvent, date: string, input: EventPatchRequest = {}) {
    return o.calendar.updateEvent(
        o.calendarId,
        master.id,
        { scope: 'this', occurrence: date, title: 'Renamed', ...input },
        o.user,
    );
}

// A weekly series from Monday 4 January, 10:00 in Amsterdam, with a date moved to 15:00, a date renamed and a date
// cancelled.
async function editedSeries(o: Organizer): Promise<CalendarEvent> {
    const master = await series(o);
    await except(o, master, '2027-01-11', {
        title: 'Moved',
        startTime: new Date('2027-01-11T14:00:00Z'),
        endTime: new Date('2027-01-11T15:00:00Z'),
    });
    await except(o, master, '2027-01-18');
    await except(o, master, '2027-01-25', { status: 'cancelled' });
    return findOrFail(await o.calendar.getEventsByUid(master.uid), (e) => e.id === master.id);
}

// "All events" as Edit event saves it: the new times and zone, and a rule only when the user picked one.
async function moveSeries(o: Organizer, opened: CalendarEvent, to: Partial<CalendarEvent>): Promise<CalendarEvent> {
    const master = findOrFail(await o.calendar.getEventsByUid(opened.uid), (e) => e.id === opened.id);
    const { startTime, endTime, allDay, timezone } = { ...master, ...to };
    const typed = { startTime, endTime, allDay, timezone, rrule: to.rrule };
    return o.calendar.updateEvent(o.calendarId, master.id, typed, o.user, master.etag);
}

const TWO_DAYS_LATER = [
    '2027-01-06T09:00:00.000Z Weekly',
    '2027-01-13T14:00:00.000Z Moved',
    '2027-01-20T09:00:00.000Z Renamed',
    '2027-02-03T09:00:00.000Z Weekly',
    '2027-02-10T09:00:00.000Z Weekly',
];

const later = (master: CalendarEvent, ms: number) => ({
    startTime: new Date(master.startTime.getTime() + ms),
    endTime: new Date(master.endTime.getTime() + ms),
});

describe('A series that moves takes its edited and cancelled dates along', () => {
    test.each([
        [
            'an hour later',
            (m: CalendarEvent) => later(m, HOUR),
            [
                '2027-01-04T10:00:00.000Z Weekly',
                '2027-01-11T14:00:00.000Z Moved',
                '2027-01-18T10:00:00.000Z Renamed',
                '2027-02-01T10:00:00.000Z Weekly',
                '2027-02-08T10:00:00.000Z Weekly',
            ],
        ],
        [
            'two days later',
            (m: CalendarEvent) => later(m, 2 * DAY),
            [
                '2027-01-06T09:00:00.000Z Weekly',
                '2027-01-13T14:00:00.000Z Moved',
                '2027-01-20T09:00:00.000Z Renamed',
                '2027-02-03T09:00:00.000Z Weekly',
                '2027-02-10T09:00:00.000Z Weekly',
            ],
        ],
        [
            'to 10:00 in New York',
            () => ({
                startTime: new Date('2027-01-04T15:00:00Z'),
                endTime: new Date('2027-01-04T16:00:00Z'),
                timezone: 'America/New_York',
            }),
            [
                '2027-01-04T15:00:00.000Z Weekly',
                '2027-01-11T14:00:00.000Z Moved',
                '2027-01-18T15:00:00.000Z Renamed',
                '2027-02-01T15:00:00.000Z Weekly',
                '2027-02-08T15:00:00.000Z Weekly',
            ],
        ],
    ])(
        'moved %s, a date at its slot takes the new one, a moved date keeps its time, a cancelled one stays',
        async (_, to, dates) => {
            const o = await organizer();
            const master = await editedSeries(o);
            await moveSeries(o, master, to(master));

            expect(await shown(o.calendar, o.calendarId)).toEqual(dates);
            // Each date it moved is a scheduling change at the write's one number.
            const rows = storedEvents(o.calendar, o.calendarId);
            const moved = findOrFail(rows, (e) => !e.parentEventId);
            for (const date of rows.filter((e) => e.parentEventId)) expect(date.sequence).toBe(moved.sequence);
        },
    );

    test('a timed series that turns all-day and back takes its renamed date along both ways', async () => {
        const o = await organizer();
        const master = await series(o);
        await except(o, master, '2027-01-18');
        const allDay = await moveSeries(o, master, {
            allDay: true,
            startTime: new Date('2027-01-04T00:00:00Z'),
            endTime: new Date('2027-01-05T00:00:00Z'),
        });
        expect((await shown(o.calendar, o.calendarId)).filter((d) => d.endsWith('Renamed'))).toEqual([
            '2027-01-18T00:00:00.000Z all day Renamed',
        ]);

        await moveSeries(o, allDay, {
            allDay: false,
            startTime: new Date('2027-01-04T09:00:00Z'),
            endTime: new Date('2027-01-04T10:00:00Z'),
        });
        expect((await shown(o.calendar, o.calendarId)).filter((d) => d.endsWith('Renamed'))).toEqual([
            '2027-01-18T09:00:00.000Z Renamed',
        ]);
    });

    test('a set of weekdays moved a day and an hour keeps each edited date on its own day', async () => {
        const o = await organizer();
        const master = await series(o, { rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;COUNT=5' });
        await except(o, master, '2027-01-06');
        await moveSeries(o, master, later(master, DAY + HOUR));
        expect(await shown(o.calendar, o.calendarId)).toEqual([
            '2027-01-05T10:00:00.000Z Weekly',
            '2027-01-06T10:00:00.000Z Renamed',
            '2027-01-07T10:00:00.000Z Weekly',
            '2027-01-08T10:00:00.000Z Weekly',
            '2027-01-11T10:00:00.000Z Weekly',
        ]);
    });

    test('a monthly second Monday moved to the second Wednesday takes 14 June to 9 June', async () => {
        const o = await organizer();
        const master = await series(o, {
            startTime: new Date('2027-01-11T09:00:00Z'),
            endTime: new Date('2027-01-11T10:00:00Z'),
            rrule: 'FREQ=MONTHLY;BYDAY=+2MO;COUNT=6',
        });
        await except(o, master, '2027-06-14');
        await moveSeries(o, master, later(master, 2 * DAY));
        const dates = await shown(o.calendar, o.calendarId);
        expect(dates).toHaveLength(6);
        expect(dates.filter((d) => d.endsWith('Renamed'))).toEqual(['2027-06-09T08:00:00.000Z Renamed']);
    });

    test('an UNTIL moved with the days keeps the last date, and its edit', async () => {
        const o = await organizer();
        const master = await series(o, { rrule: 'FREQ=WEEKLY;BYDAY=MO;UNTIL=20270125T225959Z' });
        await except(o, master, '2027-01-25');
        await moveSeries(o, master, later(master, 2 * DAY));
        expect(await shown(o.calendar, o.calendarId)).toEqual([
            '2027-01-06T09:00:00.000Z Weekly',
            '2027-01-13T09:00:00.000Z Weekly',
            '2027-01-20T09:00:00.000Z Weekly',
            '2027-01-27T09:00:00.000Z Renamed',
        ]);
    });

    test('a rule that no longer reaches an edited or a cancelled date drops it from the file', async () => {
        const o = await organizer();
        const master = await editedSeries(o);
        await o.calendar.updateEvent(
            o.calendarId,
            master.id,
            { rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=2' },
            o.user,
            master.etag,
        );
        expect(await shown(o.calendar, o.calendarId)).toEqual([
            '2027-01-04T09:00:00.000Z Weekly',
            '2027-01-11T14:00:00.000Z Moved',
        ]);
        expect(await fileLines(o.calendar, o.calendarId, 'RECURRENCE-ID', 'EXDATE')).toEqual([
            'RECURRENCE-ID;TZID=Europe/Amsterdam:20270111T100000',
        ]);
    });

    test('two edited dates of a daily series both go a day on', async () => {
        const o = await organizer();
        const master = await series(o, { rrule: 'FREQ=DAILY;COUNT=5' });
        await except(o, master, '2027-01-04', { title: 'First' });
        await except(o, master, '2027-01-05', { title: 'Second' });
        await moveSeries(o, master, later(master, DAY));
        expect(await shown(o.calendar, o.calendarId)).toEqual([
            '2027-01-05T09:00:00.000Z First',
            '2027-01-06T09:00:00.000Z Second',
            '2027-01-07T09:00:00.000Z Weekly',
            '2027-01-08T09:00:00.000Z Weekly',
            '2027-01-09T09:00:00.000Z Weekly',
        ]);
    });

    test('a date across a clock change takes its new slot in the wall clock', async () => {
        const o = await organizer();
        const master = await series(o, {
            startTime: new Date('2027-03-01T09:00:00Z'),
            endTime: new Date('2027-03-01T10:00:00Z'),
        });
        await except(o, master, '2027-04-05');
        await moveSeries(o, master, later(master, HOUR));
        expect((await shown(o.calendar, o.calendarId)).filter((d) => d.endsWith('Renamed'))).toEqual([
            '2027-04-05T09:00:00.000Z Renamed',
        ]);
        expect(await fileLines(o.calendar, o.calendarId, 'RECURRENCE-ID')).toEqual([
            'RECURRENCE-ID;TZID=Europe/Amsterdam:20270405T110000',
        ]);
    });

    test('an edited RDATE is no date of the rule and stays as it was', async () => {
        const o = await organizer();
        const body = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'PRODID:-//x//x//EN',
            'BEGIN:VEVENT',
            'UID:rdate@eigen',
            'DTSTAMP:20261201T000000Z',
            `DTSTART;TZID=${TZ}:20270104T100000`,
            `DTEND;TZID=${TZ}:20270104T110000`,
            'RRULE:FREQ=WEEKLY;COUNT=3',
            `RDATE;TZID=${TZ}:20270107T100000`,
            'SUMMARY:Weekly',
            'END:VEVENT',
            'BEGIN:VEVENT',
            'UID:rdate@eigen',
            'DTSTAMP:20261201T000000Z',
            `RECURRENCE-ID;TZID=${TZ}:20270107T100000`,
            `DTSTART;TZID=${TZ}:20270107T120000`,
            `DTEND;TZID=${TZ}:20270107T130000`,
            'SUMMARY:Extra',
            'END:VEVENT',
            'BEGIN:VEVENT',
            'UID:rdate@eigen',
            'DTSTAMP:20261201T000000Z',
            `RECURRENCE-ID;TZID=${TZ}:20270111T100000`,
            `DTSTART;TZID=${TZ}:20270111T100000`,
            `DTEND;TZID=${TZ}:20270111T110000`,
            'SUMMARY:Renamed',
            'END:VEVENT',
            'END:VCALENDAR',
            '',
        ].join('\r\n');
        expect((await putResource(o.calendar, o.calendarId, 'rdate.ics', body)).ok).toBe(true);
        const master = findOrFail(await o.calendar.getEventsByUid('rdate@eigen'), (e) => !e.parentEventId);
        await moveSeries(o, master, later(master, HOUR));
        expect(await fileLines(o.calendar, o.calendarId, 'RECURRENCE-ID', 'DTSTART;')).toEqual([
            `DTSTART;TZID=${TZ}:20270104T110000`,
            `RECURRENCE-ID;TZID=${TZ}:20270107T100000`,
            `DTSTART;TZID=${TZ}:20270107T120000`,
            `RECURRENCE-ID;TZID=${TZ}:20270111T110000`,
            `DTSTART;TZID=${TZ}:20270111T110000`,
        ]);
    });

    test('an edited RDATE keeps its time and its day where the moved rule could take it along', async () => {
        const o = await organizer();
        const item = (date: string, title: string) => [
            'BEGIN:VEVENT',
            'UID:rdates@eigen',
            'DTSTAMP:20261201T000000Z',
            `RECURRENCE-ID;TZID=${TZ}:${date}T100000`,
            `DTSTART;TZID=${TZ}:${date}T100000`,
            `DTEND;TZID=${TZ}:${date}T110000`,
            `SUMMARY:${title}`,
            'END:VEVENT',
        ];
        const body = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'PRODID:-//x//x//EN',
            'BEGIN:VEVENT',
            'UID:rdates@eigen',
            'DTSTAMP:20261201T000000Z',
            `DTSTART;TZID=${TZ}:20270104T100000`,
            `DTEND;TZID=${TZ}:20270104T110000`,
            'RRULE:FREQ=MONTHLY;BYDAY=1MO;COUNT=4',
            `RDATE;TZID=${TZ}:20270210T100000,20270302T100000`,
            'SUMMARY:Monthly',
            'END:VEVENT',
            ...item('20270210', 'Extra'),
            ...item('20270302', 'Extra on a new day'),
            ...item('20270301', 'Edited'),
            'END:VCALENDAR',
            '',
        ].join('\r\n');
        expect((await putResource(o.calendar, o.calendarId, 'rdates.ics', body)).ok).toBe(true);
        const master = findOrFail(await o.calendar.getEventsByUid('rdates@eigen'), (e) => !e.parentEventId);
        // 2 March is a date of the moved rule and of the RDATE, so the edit that stayed there keeps it.
        await moveSeries(o, master, { ...later(master, DAY), rrule: 'FREQ=MONTHLY;BYDAY=1TU;COUNT=4' });
        expect(await editedDates(o, master)).toEqual(['2027-02-10 Extra', '2027-03-02 Extra on a new day']);
        expect(await fileLines(o.calendar, o.calendarId, 'RECURRENCE-ID', 'DTSTART;')).toEqual([
            `DTSTART;TZID=${TZ}:20270105T100000`,
            `RECURRENCE-ID;TZID=${TZ}:20270210T100000`,
            `DTSTART;TZID=${TZ}:20270210T100000`,
            `RECURRENCE-ID;TZID=${TZ}:20270302T100000`,
            `DTSTART;TZID=${TZ}:20270302T100000`,
        ]);
    });

    test('an edited date 250 years on moves with its series', async () => {
        const o = await organizer();
        const body = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'PRODID:-//x//x//EN',
            'BEGIN:VEVENT',
            'UID:far@eigen',
            'DTSTAMP:20261201T000000Z',
            'DTSTART:19000101T100000Z',
            'DTEND:19000101T110000Z',
            'RRULE:FREQ=WEEKLY',
            'SUMMARY:Old',
            'END:VEVENT',
            'BEGIN:VEVENT',
            'UID:far@eigen',
            'DTSTAMP:20261201T000000Z',
            'RECURRENCE-ID:21500105T100000Z',
            'DTSTART:21500105T100000Z',
            'DTEND:21500105T110000Z',
            'SUMMARY:Far',
            'END:VEVENT',
            'END:VCALENDAR',
            '',
        ].join('\r\n');
        expect((await putResource(o.calendar, o.calendarId, 'far.ics', body)).ok).toBe(true);
        const master = findOrFail(await o.calendar.getEventsByUid('far@eigen'), (e) => !e.parentEventId);
        await moveSeries(o, master, later(master, HOUR));
        expect(await fileLines(o.calendar, o.calendarId, 'RECURRENCE-ID', 'DTSTART')).toEqual([
            'DTSTART:19000101T110000Z',
            'RECURRENCE-ID:21500105T110000Z',
            'DTSTART:21500105T110000Z',
        ]);
    });

    test('a monthly fourth Monday moved a week becomes the first Monday, taking 22 March to 5 April', async () => {
        const o = await organizer();
        const master = await series(o, {
            startTime: new Date('2027-02-22T09:00:00Z'),
            endTime: new Date('2027-02-22T10:00:00Z'),
            rrule: 'FREQ=MONTHLY;BYDAY=+4MO;COUNT=6',
        });
        await except(o, master, '2027-03-22');
        await moveSeries(o, master, later(master, 7 * DAY));
        expect(await editedDates(o, master)).toEqual(['2027-04-05 Renamed']);
    });

    test('a monthly 30th moved a day takes 30 May to 31 May and drops 30 April, as April has no 31st', async () => {
        const o = await organizer();
        const master = await series(o, {
            startTime: new Date('2027-01-30T09:00:00Z'),
            endTime: new Date('2027-01-30T10:00:00Z'),
            rrule: 'FREQ=MONTHLY;BYMONTHDAY=30;COUNT=6',
        });
        await except(o, master, '2027-04-30', { title: 'April' });
        await except(o, master, '2027-05-30', { title: 'May' });
        await moveSeries(o, master, later(master, DAY));
        expect(await editedDates(o, master)).toEqual(['2027-05-31 May']);
    });

    test('a yearly 1 March moved back a day takes the 2028 edit to 28 February', async () => {
        const o = await organizer();
        const master = await series(o, {
            startTime: new Date('2027-03-01T09:00:00Z'),
            endTime: new Date('2027-03-01T10:00:00Z'),
            rrule: 'FREQ=YEARLY;COUNT=3',
        });
        await except(o, master, '2028-03-01');
        await moveSeries(o, master, later(master, -DAY));
        expect(await editedDates(o, master)).toEqual(['2028-02-28 Renamed']);
    });

    test('a weekly series that turns fortnightly drops an edit in a week it skips', async () => {
        const o = await organizer();
        const master = await series(o);
        await except(o, master, '2027-01-11');
        const rrule = 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO;COUNT=3';
        await o.calendar.updateEvent(o.calendarId, master.id, { rrule }, o.user);
        expect(await editedDates(o, master)).toEqual([]);
    });

    test('an empty rule beside a new start changes no rule and keeps every edited date', async () => {
        const o = await organizer();
        const master = await editedSeries(o);
        await o.calendar.updateEvent(
            o.calendarId,
            master.id,
            { ...later(master, HOUR), rrule: '' },
            o.user,
            master.etag,
        );
        expect(await editedDates(o, master)).toEqual(['2027-01-11 Moved', '2027-01-18 Renamed', '2027-01-25 ']);
    });

    // A rule with no dates at all makes rrule step to year 9999, so the move must not walk it.
    test('a rule the expansion refuses is never walked, and its edited date stays', async () => {
        const o = await organizer();
        const body = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'PRODID:-//x//x//EN',
            'BEGIN:VEVENT',
            'UID:never@eigen',
            'DTSTAMP:20261201T000000Z',
            'DTSTART:20270104T100000Z',
            'DTEND:20270104T110000Z',
            'RRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30',
            'SUMMARY:Never',
            'END:VEVENT',
            'BEGIN:VEVENT',
            'UID:never@eigen',
            'DTSTAMP:20261201T000000Z',
            'RECURRENCE-ID:20270111T100000Z',
            'DTSTART:20270111T120000Z',
            'DTEND:20270111T130000Z',
            'SUMMARY:Edited',
            'END:VEVENT',
            'END:VCALENDAR',
            '',
        ].join('\r\n');
        expect((await putResource(o.calendar, o.calendarId, 'never.ics', body)).ok).toBe(true);
        for (const _ of [1, 2]) {
            const master = findOrFail(await o.calendar.getEventsByUid('never@eigen'), (e) => !e.parentEventId);
            await o.calendar.updateEvent(o.calendarId, master.id, later(master, HOUR), o.user, master.etag);
        }
        expect(await fileLines(o.calendar, o.calendarId, 'RECURRENCE-ID')).toEqual(['RECURRENCE-ID:20270111T100000Z']);
    });

    test('a save that moves no schedule leaves every key and its bytes alone', async () => {
        const o = await organizer();
        const master = await editedSeries(o);
        const keys = await fileLines(o.calendar, o.calendarId, 'RECURRENCE-ID', 'EXDATE', 'X-EIGEN-EXDATE');
        const same = await moveSeries(o, master, {});
        expect(same.etag).toBe(master.etag);

        await o.calendar.updateEvent(o.calendarId, master.id, { title: 'Weekly sync' }, o.user, master.etag);
        expect(await fileLines(o.calendar, o.calendarId, 'RECURRENCE-ID', 'EXDATE', 'X-EIGEN-EXDATE')).toEqual(keys);
    });
});

// The messages one organizer's saves mail to an outside guest, delivered to a Home that stands in for that guest.
describe("A guest's copy of a moved series holds the organizer's dates", () => {
    const OUTSIDE = 'outside@else.test';

    async function mailedPair() {
        const o = await organizer();
        const guest = await organizer();
        const sent = spyOn(mailer, 'sendMail').mockResolvedValue(true);
        let read = 0;
        // Each REQUEST mailed since the last call, as the guest's Home receives it.
        const requests = async (count: number) => {
            await eventually(async () => sent.mock.calls.length >= read + count, 'the mails to go out');
            const mails = sent.mock.calls.slice(read).map(([mail]) => String(mail.icalEvent?.content ?? ''));
            read = sent.mock.calls.length;
            return mails.map((text) => parseIcs(text.replaceAll(OUTSIDE, guest.user.email)).events);
        };
        const link = {
            organizerEmail: o.user.email,
            organizerEventId: '',
            organizerUserId: testRef(o.user.email),
            createByUserId: testRef(o.user.email),
        };
        const deliver = async (events: Awaited<ReturnType<typeof requests>>[number]) =>
            guest.calendar.receiveRequest(events, { ...link, organizerEventId: events[0].uid });
        return { o, guest, sent, requests, deliver };
    }

    async function invite(o: Organizer, master: CalendarEvent): Promise<CalendarEvent> {
        const data = { attendees: [{ email: OUTSIDE, status: 'pending' as const, role: 'required' as const }] };
        return o.calendar.updateEvent(o.calendarId, master.id, { data }, o.user, master.etag);
    }

    test('a mailed guest who gets each update ends with the dates the organizer shows', async () => {
        const { o, guest, sent, requests, deliver } = await mailedPair();
        try {
            const master = await invite(o, await editedSeries(o));
            for (const message of await requests(1)) await deliver(message);
            await moveSeries(o, master, later(master, 2 * DAY));
            for (const message of await requests(1)) await deliver(message);
            expect(await shown(o.calendar, o.calendarId)).toEqual(TWO_DAYS_LATER);
            expect(await shown(guest.calendar, guest.calendarId)).toEqual(TWO_DAYS_LATER);
        } finally {
            sent.mockRestore();
        }
    });

    test('a mailed guest follows a monthly series over the end of a month', async () => {
        const { o, guest, sent, requests, deliver } = await mailedPair();
        try {
            const monthly = await series(o, {
                startTime: new Date('2027-01-28T09:00:00Z'),
                endTime: new Date('2027-01-28T10:00:00Z'),
                rrule: 'FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=28;COUNT=4',
                timezone: 'UTC',
            });
            await except(o, monthly, '2027-07-28');
            await except(o, monthly, '2027-10-28', { status: 'cancelled' });
            await invite(
                o,
                findOrFail(await o.calendar.getEventsByUid(monthly.uid), (e) => e.id === monthly.id),
            );
            for (const message of await requests(1)) await deliver(message);
            const typed = { startTime: new Date('2027-05-01T09:00:00Z'), endTime: new Date('2027-05-01T10:00:00Z') };
            await o.calendar.updateEvent(o.calendarId, monthly.id, { occurrence: '2027-04-28', ...typed }, o.user);
            for (const message of await requests(1)) await deliver(message);
            const dates = [
                '2027-02-01T09:00:00.000Z Weekly',
                '2027-05-01T09:00:00.000Z Weekly',
                '2027-08-01T09:00:00.000Z Renamed',
            ];
            expect(await shown(o.calendar, o.calendarId)).toEqual(dates);
            expect(await shown(guest.calendar, guest.calendarId)).toEqual(dates);
        } finally {
            sent.mockRestore();
        }
    });

    test('a guest who missed an update ends with the dates the organizer shows', async () => {
        const { o, guest, sent, requests, deliver } = await mailedPair();
        try {
            let master = await invite(o, await editedSeries(o));
            for (const message of await requests(1)) await deliver(message);
            master = await moveSeries(o, master, later(master, 2 * DAY));
            await requests(1);
            await moveSeries(o, master, later(master, HOUR));
            for (const message of await requests(1)) await deliver(message);
            const dates = [
                '2027-01-06T10:00:00.000Z Weekly',
                '2027-01-13T14:00:00.000Z Moved',
                '2027-01-20T10:00:00.000Z Renamed',
                '2027-02-03T10:00:00.000Z Weekly',
                '2027-02-10T10:00:00.000Z Weekly',
            ];
            expect(await shown(o.calendar, o.calendarId)).toEqual(dates);
            expect(await shown(guest.calendar, guest.calendarId)).toEqual(dates);
        } finally {
            sent.mockRestore();
        }
    });
});

// An outside organizer's REQUESTs, as their own calendar writes them.
describe('A moved series from an outside organizer', () => {
    const BOSS = 'boss@else.test';
    const at = (name: string, date: string, hour = '10') => `${name};TZID=${TZ}:${date}T${hour}0000`;

    function request(me: string, stamp: string, sequence: number, blocks: string[][]) {
        const lines = blocks.flatMap((block) => [
            'BEGIN:VEVENT',
            'UID:boss@else',
            `DTSTAMP:${stamp}`,
            `SEQUENCE:${sequence}`,
            `ORGANIZER:mailto:${BOSS}`,
            `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${me}`,
            ...block,
            'END:VEVENT',
        ]);
        const text = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'PRODID:-//x//x//EN',
            'METHOD:REQUEST',
            ...lines,
            'END:VCALENDAR',
            '',
        ];
        return parseIcs(text.join('\r\n')).events;
    }

    async function guestOf() {
        const g = await organizer();
        const link = {
            organizerEmail: BOSS,
            organizerEventId: 'boss@else',
            organizerUserId: testRef(BOSS),
            createByUserId: testRef(BOSS),
        };
        const send = (stamp: string, sequence: number, blocks: string[][]) =>
            g.calendar.receiveRequest(request(g.user.email, stamp, sequence, blocks), link);
        return { g, send };
    }

    const first = [
        [
            at('DTSTART', '20270104'),
            at('DTEND', '20270104', '11'),
            'RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=4',
            at('EXDATE', '20270125'),
            'SUMMARY:Weekly',
        ],
        [at('RECURRENCE-ID', '20270111'), at('DTSTART', '20270111'), at('DTEND', '20270111', '11'), 'SUMMARY:Other'],
        [at('RECURRENCE-ID', '20270118'), at('DTSTART', '20270118'), at('DTEND', '20270118', '11'), 'SUMMARY:Renamed'],
    ];

    test('moved to Wednesday, the copy shows each date once', async () => {
        const { g, send } = await guestOf();
        await send('20261201T000000Z', 0, first);
        await send('20261202T000000Z', 1, [
            [
                at('DTSTART', '20270106'),
                at('DTEND', '20270106', '11'),
                'RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=4',
                at('EXDATE', '20270127'),
                'SUMMARY:Weekly',
            ],
            [
                at('RECURRENCE-ID', '20270113'),
                at('DTSTART', '20270113'),
                at('DTEND', '20270113', '11'),
                'SUMMARY:Other',
            ],
            [
                at('RECURRENCE-ID', '20270120'),
                at('DTSTART', '20270120'),
                at('DTEND', '20270120', '11'),
                'SUMMARY:Renamed',
            ],
        ]);
        const moved = [
            '2027-01-06T09:00:00.000Z Weekly',
            '2027-01-13T09:00:00.000Z Other',
            '2027-01-20T09:00:00.000Z Renamed',
        ];
        expect(await shown(g.calendar, g.calendarId)).toEqual(moved);

        // The first message again is older than the copy, and changes nothing.
        const [{ etag }] = storedEvents(g.calendar, g.calendarId);
        await send('20261201T000000Z', 0, first);
        expect(await shown(g.calendar, g.calendarId)).toEqual(moved);
        expect(storedEvents(g.calendar, g.calendarId)[0].etag).toBe(etag);
    });

    test('an hour later, a date the message no longer names goes from the copy', async () => {
        const { g, send } = await guestOf();
        await send('20261201T000000Z', 0, first);
        await send('20261202T000000Z', 1, [
            [
                at('DTSTART', '20270104', '11'),
                at('DTEND', '20270104', '12'),
                'RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=4',
                at('EXDATE', '20270125', '11'),
                'SUMMARY:Weekly',
            ],
            [
                at('RECURRENCE-ID', '20270118', '11'),
                at('DTSTART', '20270118', '11'),
                at('DTEND', '20270118', '12'),
                'SUMMARY:Renamed',
            ],
        ]);
        expect(await shown(g.calendar, g.calendarId)).toEqual([
            '2027-01-04T10:00:00.000Z Weekly',
            '2027-01-11T10:00:00.000Z Weekly',
            '2027-01-18T10:00:00.000Z Renamed',
        ]);
    });
});

describe('A longer series resets a date the guest set apart alone', () => {
    const BOSS = 'boss@else.test';
    const LONGER = [
        '2027-01-04T09:00:00.000Z 2027-01-04T11:00:00.000Z',
        '2027-01-11T09:00:00.000Z 2027-01-11T11:00:00.000Z',
        '2027-01-18T09:00:00.000Z 2027-01-18T11:00:00.000Z',
    ];
    const remind = (g: Organizer, master: CalendarEvent) =>
        g.calendar.updateEvent(
            g.calendarId,
            master.id,
            { scope: 'this', occurrence: '2027-01-11', data: { reminders: [{ type: 'notification', minutes: 5 }] } },
            g.user,
        );

    test('from an outside organizer by mail', async () => {
        const g = await organizer();
        const weekly = (sequence: number, end: string) => {
            const text = [
                'BEGIN:VCALENDAR',
                'VERSION:2.0',
                'PRODID:-//x//x//EN',
                'METHOD:REQUEST',
                'BEGIN:VEVENT',
                'UID:boss@else',
                `DTSTAMP:2026120${sequence + 1}T000000Z`,
                `SEQUENCE:${sequence}`,
                `ORGANIZER:mailto:${BOSS}`,
                `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${g.user.email}`,
                `DTSTART;TZID=${TZ}:20270104T100000`,
                `DTEND;TZID=${TZ}:20270104T${end}0000`,
                'RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=3',
                'SUMMARY:Weekly',
                'END:VEVENT',
                'END:VCALENDAR',
                '',
            ];
            const link = {
                organizerEmail: BOSS,
                organizerEventId: 'boss@else',
                organizerUserId: testRef(BOSS),
                createByUserId: testRef(BOSS),
            };
            return g.calendar.receiveRequest(parseIcs(text.join('\r\n')).events, link);
        };
        await weekly(0, '11');
        const [copy] = storedEvents(g.calendar, g.calendarId);
        await remind(g, copy);
        await weekly(1, '12');
        expect(await spans(g, 'boss@else')).toEqual(LONGER);
    });

    test('from an organizer on this server by relay', async () => {
        const alice = await member((await freshUser('Organizer')).id);
        const bob = await member((await freshUser('Guest')).id);
        const attendees = [{ email: bob.user.email, status: 'pending' as const, role: 'required' as const }];
        const master = await series(alice, { rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=3', data: { attendees } });
        const copy = await eventually(
            async () => (await bob.calendar.getEventsByUid(master.uid)).find((e) => !e.parentEventId),
            'the invitation to reach Bob',
        );
        await remind(bob, copy);
        await moveSeries(alice, master, { endTime: new Date(master.endTime.getTime() + HOUR) });
        await eventually(
            async () => JSON.stringify(await spans(bob, master.uid)) === JSON.stringify(LONGER),
            "the longer series to reach Bob's copy",
        );
    });
});

describe('A date an outside organizer sends that the copy does not hold', () => {
    const BOSS = 'boss@else.test';
    const at = (name: string, date: string, hour = '10') => `${name};TZID=${TZ}:${date}T${hour}0000`;
    const series = (...extra: string[]) => [
        at('DTSTART', '20270104'),
        at('DTEND', '20270104', '11'),
        'RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=4',
        'SUMMARY:Weekly',
        ...extra,
    ];
    const date = (day: string, title: string, ...extra: string[]) => [
        at('RECURRENCE-ID', day),
        at('DTSTART', day),
        at('DTEND', day, '11'),
        `SUMMARY:${title}`,
        ...extra,
    ];

    async function guestOf() {
        const g = await organizer();
        const link = {
            organizerEmail: BOSS,
            organizerEventId: 'boss@else',
            organizerUserId: testRef(BOSS),
            createByUserId: testRef(BOSS),
        };
        const send = (stamp: string, sequence: number, blocks: string[][]) => {
            const lines = blocks.flatMap((block) => [
                'BEGIN:VEVENT',
                'UID:boss@else',
                `DTSTAMP:${stamp}`,
                ...(block.some((line) => line.startsWith('SEQUENCE')) ? [] : [`SEQUENCE:${sequence}`]),
                `ORGANIZER:mailto:${BOSS}`,
                ...(block.some((line) => line.startsWith('ATTENDEE'))
                    ? []
                    : ['ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:ME']),
                ...block,
                'END:VEVENT',
            ]);
            const text = [
                'BEGIN:VCALENDAR',
                'VERSION:2.0',
                'PRODID:-//x//x//EN',
                'METHOD:REQUEST',
                ...lines,
                'END:VCALENDAR',
                '',
            ];
            const ics = text.join('\r\n').replaceAll('mailto:ME', `mailto:${g.user.email}`);
            return g.calendar.receiveRequest(parseIcs(ics).events, link);
        };
        return { g, send };
    }

    test('in a full update at a revision below the series, the date is taken', async () => {
        const { g, send } = await guestOf();
        await send('20261201T000000Z', 0, [series()]);
        await send('20261202T000000Z', 2, [series()]);
        await send('20261203T000000Z', 2, [series(), date('20270111', 'Retitled', 'SEQUENCE:0')]);
        expect(await shown(g.calendar, g.calendarId)).toContain('2027-01-11T09:00:00.000Z Retitled');
    });

    test('alone, without its series, at a revision below the series, the date is taken', async () => {
        const { g, send } = await guestOf();
        await send('20261201T000000Z', 0, [series()]);
        await send('20261202T000000Z', 1, [series()]);
        await send('20261203T000000Z', 0, [date('20270111', 'Single')]);
        expect(await shown(g.calendar, g.calendarId)).toContain('2027-01-11T09:00:00.000Z Single');
    });

    test('in a move at a higher revision, a kept date at revision 0 is taken', async () => {
        const { g, send } = await guestOf();
        await send('20261201T000000Z', 1, [series()]);
        const moved = [
            at('DTSTART', '20270106'),
            at('DTEND', '20270106', '11'),
            'RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=4',
            'SUMMARY:Weekly',
        ];
        await send('20261202T000000Z', 2, [moved, date('20270113', 'Kept', 'SEQUENCE:0')]);
        expect(await shown(g.calendar, g.calendarId)).toContain('2027-01-13T09:00:00.000Z Kept');
    });

    test('in a move by a week, a date takes no answer the guest gave the one that was on its day', async () => {
        const { g, send } = await guestOf();
        const [accepted, declined] = ['ACCEPTED', 'DECLINED'].map((answer) => `ATTENDEE;PARTSTAT=${answer}:mailto:ME`);
        await send('20261201T000000Z', 0, [series(accepted), date('20270111', 'First', accepted)]);
        const copy = findOrFail(await g.calendar.getEventsByUid('boss@else'), (e) => !e.parentEventId);
        await g.calendar.rsvp(copy.id, g.user, { status: 'declined', scope: 'this', recurrenceDate: '2027-01-18' });
        const later = [at('DTSTART', '20270111'), at('DTEND', '20270111', '11')];
        const moved = [...later, 'RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=4', 'SUMMARY:Weekly', accepted];
        await send('20261202T000000Z', 1, [
            moved,
            date('20270118', 'First', accepted),
            date('20270125', 'Weekly', declined),
        ]);
        const held = await g.calendar.getEventsByUid('boss@else');
        const answers = held.map((e) => {
            const mine = e.data?.attendees?.find((a) => a.email === g.user.email)?.status;
            return `${e.recurrenceDate} ${mine}`;
        });
        expect(answers.toSorted()).toEqual(['2027-01-18 accepted', '2027-01-25 declined', 'null accepted']);
    });

    test('in an update that moves nothing, the date keeps the answer the guest gave the series', async () => {
        const { g, send } = await guestOf();
        await send('20261201T000000Z', 0, [series()]);
        const copy = findOrFail(await g.calendar.getEventsByUid('boss@else'), (e) => !e.parentEventId);
        await g.calendar.rsvp(copy.id, g.user, { status: 'accepted' });
        await send('20261202T000000Z', 0, [
            series('ATTENDEE;PARTSTAT=ACCEPTED:mailto:ME'),
            date('20270111', 'Retitled'),
        ]);
        const held = findOrFail(await g.calendar.getEventsByUid('boss@else'), (e) => e.recurrenceDate === '2027-01-11');
        expect(held.data?.attendees?.find((a) => a.email === g.user.email)?.status).toBe('accepted');
    });
});

// Two members of this server, so every message travels over the home relay.
describe("A relayed guest's copy of a moved series", () => {
    test("holds the organizer's dates and keeps the guest's own answer for one date", async () => {
        const ctx = await getTestContext();
        const alice = await member(ctx.alice.user.id);
        const bob = await member(ctx.bob.user.id);
        const attendees = [{ email: bob.user.email, status: 'pending' as const, role: 'required' as const }];
        const master = await editedSeries(alice);
        await alice.calendar.updateEvent(
            alice.calendarId,
            master.id,
            { title: 'Relayed', data: { attendees } },
            alice.user,
        );
        const copy = await eventually(
            async () => (await bob.calendar.getEventsByUid(master.uid)).find((e) => !e.parentEventId),
            'the invitation to reach Bob',
        );
        await bob.calendar.rsvp(copy.id, bob.user, { status: 'declined' });
        await bob.calendar.rsvp(copy.id, bob.user, { status: 'accepted', scope: 'this', recurrenceDate: '2027-01-18' });
        const answered = (events: CalendarEvent[], date: string) =>
            events.find((e) => e.recurrenceDate === date)?.data?.attendees?.find((a) => a.ref === bob.user.id)?.status;
        await eventually(
            async () => answered(await alice.calendar.getEventsByUid(master.uid), '2027-01-18') === 'accepted',
            "Bob's answer for one date to reach Alice",
        );

        await moveSeries(alice, master, later(master, 2 * DAY));
        const expected = TWO_DAYS_LATER.map((date) => date.replace('Weekly', 'Relayed'));
        expect(await shown(alice.calendar, alice.calendarId)).toEqual(expected);
        await eventually(
            async () => JSON.stringify(await shown(bob.calendar, bob.calendarId)) === JSON.stringify(expected),
            "the moved series to reach Bob's copy",
        );
        const held = await bob.calendar.getEventsByUid(master.uid);
        expect(answered(held, '2027-01-20')).toBe('accepted');
        expect(
            findOrFail(held, (e) => !e.parentEventId).data?.attendees?.find((a) => a.ref === bob.user.id)?.status,
        ).toBe('declined');
    });
});
