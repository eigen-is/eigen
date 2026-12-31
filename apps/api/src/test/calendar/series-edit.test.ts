import { describe, expect, test } from 'bun:test';
import { occurrencesOf } from '@workspace/lib/calendar/calendar-utils';
import type { CalendarEvent, RecurrenceScope } from '@workspace/lib/types/calendar';
import type { Calendar } from '../../lib/calendar/calendar';
import { editSeries } from '../../lib/calendar/series-edit';
import type { CreateEventRequest, EventPatchRequest } from '../../lib/calendar/types';
import { buildResource } from '../../lib/ical/ical-component';
import { recurrenceKeyIn } from '../../lib/ical/wall-clock';
import type { User } from '../../lib/user';
import { defaultCalendarId, makeCalendar, putResource, resourceTextOf, storedEvents } from '../calendar-test-helpers';
import { refusal, statusOf } from '../rejection-test-helpers';
import { seriesMaster } from '../series-test-helpers';
import { findOrFail } from '../wait-test-helpers';

const TZ = 'Europe/Amsterdam';
const WEEKDAYS = 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR';

type Organizer = { calendar: Calendar; calendarId: string; user: User };

async function organizer(): Promise<Organizer> {
    const harness = await makeCalendar();
    return {
        calendar: harness.instance,
        calendarId: await defaultCalendarId(harness),
        user: harness.instance.home.user,
    };
}

// What the calendar shows from January to March 2027: each date's start and title, in order.
async function shown(o: Organizer): Promise<string[]> {
    const rows = occurrencesOf(
        await o.calendar.getEventsInRange(
            new Date('2027-01-01T00:00:00Z'),
            new Date('2027-03-31T00:00:00Z'),
            o.calendarId,
        ),
    );
    return rows.map((row) => `${row.startTime.toISOString().slice(5, 16)} ${row.title}`).toSorted();
}

// Each stored file's unfolded lines that start with one of the names, a file per entry.
async function files(o: Organizer, ...names: string[]): Promise<string[][]> {
    const uris = [...new Set(storedEvents(o.calendar, o.calendarId).map((row) => row.uri))];
    const texts = await Promise.all(uris.map((uri) => resourceTextOf(o.calendar, o.calendarId, uri)));
    return texts
        .map((text) =>
            text
                .replace(/\r\n[ \t]/g, '')
                .split('\r\n')
                .filter((line) => names.some((name) => line.startsWith(name))),
        )
        .toSorted((a, b) => a.join().localeCompare(b.join()));
}

// Each distinct weekday and clock time the dates of 2027 start at, in Amsterdam, or as a day in UTC.
async function clocks(o: Organizer): Promise<string[]> {
    const rows = occurrencesOf(
        await o.calendar.getEventsInRange(
            new Date('2027-01-01T00:00:00Z'),
            new Date('2027-12-31T00:00:00Z'),
            o.calendarId,
        ),
    );
    const clock = (row: CalendarEvent) =>
        row.allDay
            ? `${row.startTime.toUTCString().slice(0, 3)} all day`
            : new Intl.DateTimeFormat('en', {
                  timeZone: TZ,
                  weekday: 'short',
                  hour: '2-digit',
                  minute: '2-digit',
                  hourCycle: 'h23',
              })
                  .format(row.startTime)
                  .replace(',', '');
    return [...new Set(rows.map(clock))].toSorted();
}

const master = async (o: Organizer, uid?: string): Promise<CalendarEvent> =>
    findOrFail(storedEvents(o.calendar, o.calendarId), (row) => !row.parentEventId && (!uid || row.uid === uid));

const update = (o: Organizer, id: string, input: EventPatchRequest, etag?: string) =>
    o.calendar.updateEvent(o.calendarId, id, input, o.user, etag);

const remove = (o: Organizer, id: string, scope: RecurrenceScope, occurrence?: string, etag?: string) =>
    o.calendar.deleteEvent(o.calendarId, id, o.user, etag, { scope, occurrence });

function series(o: Organizer, input: Partial<CreateEventRequest> = {}): Promise<CalendarEvent> {
    return o.calendar.createEvent(
        o.calendarId,
        {
            title: 'Weekly',
            startTime: new Date('2027-01-04T09:00:00Z'),
            endTime: new Date('2027-01-04T10:00:00Z'),
            allDay: false,
            rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=8',
            timezone: TZ,
            ...input,
        },
        o.user,
    );
}

// Eight Mondays at 10:00 in Amsterdam: 18 January renamed, 1 February moved to 15:00, 8 February cancelled.
async function editedSeries(o: Organizer, input: Partial<CreateEventRequest> = {}): Promise<CalendarEvent> {
    const { id } = await series(o, input);
    await update(o, id, { scope: 'this', occurrence: '2027-01-18', title: 'Renamed' });
    await update(o, id, {
        scope: 'this',
        occurrence: '2027-02-01',
        title: 'Moved',
        startTime: new Date('2027-02-01T14:00:00Z'),
        endTime: new Date('2027-02-01T15:00:00Z'),
    });
    await remove(o, id, 'this', '2027-02-08');
    return master(o);
}

// A Monday series from 4 January 2027 as a file states it, with an edited date titled Extra on each of `extraDays`.
async function importedSeries(o: Organizer, rrule: string, extraDays: readonly string[]): Promise<CalendarEvent> {
    const event = (day: string, title: string, ...lines: string[]) => [
        'BEGIN:VEVENT',
        'UID:imported@eigen',
        'DTSTAMP:20261201T000000Z',
        `DTSTART;TZID=${TZ}:${day}T100000`,
        `DTEND;TZID=${TZ}:${day}T110000`,
        `SUMMARY:${title}`,
        ...lines,
        'END:VEVENT',
    ];
    const body = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//x//x//EN',
        ...event('20270104', 'Weekly', `RRULE:${rrule}`),
        ...extraDays.flatMap((day) => event(day, 'Extra', `RECURRENCE-ID;TZID=${TZ}:${day}T100000`)),
        'END:VCALENDAR',
        '',
    ].join('\r\n');
    expect((await putResource(o.calendar, o.calendarId, 'imported.ics', body)).ok).toBe(true);
    return master(o);
}

const EDITED = [
    '01-04T09:00 Weekly',
    '01-11T09:00 Weekly',
    '01-18T09:00 Renamed',
    '01-25T09:00 Weekly',
    '02-01T14:00 Moved',
    '02-15T09:00 Weekly',
    '02-22T09:00 Weekly',
];

// The kinds of date a user can open, by the key the series gives each.
const KINDS = [
    ['a plain date', '2027-01-11'],
    ['an edited date', '2027-01-18'],
    ['a moved date', '2027-02-01'],
    ['the first date', '2027-01-04'],
    ['the last date', '2027-02-22'],
] as const;

// The shown line of each date by its key, for expectations built from EDITED.
const LINE: Record<string, number> = {
    '2027-01-04': 0,
    '2027-01-11': 1,
    '2027-01-18': 2,
    '2027-01-25': 3,
    '2027-02-01': 4,
    '2027-02-15': 5,
    '2027-02-22': 6,
};
const retitled = (lines: readonly string[], at: (index: number) => boolean) =>
    lines.map((line, i) => (at(i) ? line.replace(/ .*/, ' Changed') : line));

describe('Editing one date of a series', () => {
    test.each(KINDS)('%s takes the typed title, and every other date stays', async (_, key) => {
        const o = await organizer();
        const { id } = await editedSeries(o);
        await update(o, id, { scope: 'this', occurrence: key, title: 'Changed' });
        expect(await shown(o)).toEqual(retitled(EDITED, (i) => i === LINE[key]));
        expect(storedEvents(o.calendar, o.calendarId).filter((row) => !row.parentEventId)).toHaveLength(1);
    });

    test('a moved date takes a new time, and keeps its title', async () => {
        const o = await organizer();
        const { id } = await editedSeries(o);
        await update(o, id, {
            scope: 'this',
            occurrence: '2027-02-01',
            startTime: new Date('2027-02-02T08:00:00Z'),
            endTime: new Date('2027-02-02T09:00:00Z'),
        });
        expect(await shown(o)).toEqual(EDITED.with(4, '02-02T08:00 Moved').toSorted());
    });

    test('a cancelled date stays cancelled, and comes back when the edit confirms it', async () => {
        const o = await organizer();
        const { id } = await editedSeries(o);
        await update(o, id, { scope: 'this', occurrence: '2027-02-08', title: 'Changed' });
        expect(await shown(o)).toEqual(EDITED);
        await update(o, id, { scope: 'this', occurrence: '2027-02-08', title: 'Back', status: 'confirmed' });
        expect(await shown(o)).toEqual([...EDITED, '02-08T09:00 Back'].toSorted());
    });
    test('a cancelled date brought back keeps the description and location of the series', async () => {
        const o = await organizer();
        const { id } = await series(o, { description: 'Agenda', location: 'Room 1' });
        await remove(o, id, 'this', '2027-01-11');
        await update(o, id, { scope: 'this', occurrence: '2027-01-11', title: 'Back', status: 'confirmed' });
        const rows = occurrencesOf(
            await o.calendar.getEventsInRange(
                new Date('2027-01-11T00:00:00Z'),
                new Date('2027-01-12T00:00:00Z'),
                o.calendarId,
            ),
        );
        expect(rows.map(({ title, description, location }) => [title, description, location])).toEqual([
            ['Back', 'Agenda', 'Room 1'],
        ]);
    });
});

describe('Editing a whole series from one of its dates', () => {
    test.each(KINDS)('from %s, a new title reaches every date that had the old one', async (_, key) => {
        const o = await organizer();
        const { id } = await editedSeries(o);
        await update(o, id, { scope: 'all', occurrence: key, title: 'Changed' });
        // The opened date takes what the user typed, whatever it held of its own.
        expect(await shown(o)).toEqual(retitled(EDITED, (i) => EDITED[i].endsWith('Weekly') || i === LINE[key]));
    });

    test('from a cancelled date, the series takes the title and the date stays cancelled', async () => {
        const o = await organizer();
        const { id } = await editedSeries(o);
        await update(o, id, { scope: 'all', occurrence: '2027-02-08', title: 'Changed' });
        expect(await shown(o)).toEqual(retitled(EDITED, (i) => EDITED[i].endsWith('Weekly')));
    });

    test('an hour later from an edited date moves every slot by the hour, and the moved date keeps its clock', async () => {
        const o = await organizer();
        const { id } = await editedSeries(o);
        await update(o, id, {
            scope: 'all',
            occurrence: '2027-01-18',
            startTime: new Date('2027-01-18T10:00:00Z'),
            endTime: new Date('2027-01-18T11:00:00Z'),
        });
        expect(await shown(o)).toEqual(EDITED.map((line) => line.replace('T09:00', 'T10:00')));
    });

    test('two days later from a moved date moves the series to Wednesday with its edited and cancelled dates', async () => {
        const o = await organizer();
        const { id } = await editedSeries(o);
        await update(o, id, {
            scope: 'all',
            occurrence: '2027-02-01',
            startTime: new Date('2027-02-03T14:00:00Z'),
            endTime: new Date('2027-02-03T15:00:00Z'),
        });
        expect(await shown(o)).toEqual([
            '01-06T09:00 Weekly',
            '01-13T09:00 Weekly',
            '01-20T09:00 Renamed',
            '01-27T09:00 Weekly',
            '02-03T14:00 Moved',
            '02-17T09:00 Weekly',
            '02-24T09:00 Weekly',
        ]);
    });

    test('with no date named, the series takes the edit and its moved first date keeps its own', async () => {
        const o = await organizer();
        const { id } = await series(o);
        await update(o, id, {
            scope: 'this',
            occurrence: '2027-01-04',
            title: 'FirstMoved',
            startTime: new Date('2027-01-04T14:00:00Z'),
            endTime: new Date('2027-01-04T15:00:00Z'),
        });
        await update(o, id, {
            scope: 'all',
            title: 'Changed',
            startTime: new Date('2027-01-04T09:00:00Z'),
            endTime: new Date('2027-01-04T10:00:00Z'),
        });
        expect(await shown(o)).toEqual([
            '01-04T14:00 FirstMoved',
            '01-11T09:00 Changed',
            '01-18T09:00 Changed',
            '01-25T09:00 Changed',
            '02-01T09:00 Changed',
            '02-08T09:00 Changed',
            '02-15T09:00 Changed',
            '02-22T09:00 Changed',
        ]);
    });

    // The series takes the clock time the user typed, as many days on, so a clock change between the opened date and
    // the series' first moves nothing.
    test.each([
        [
            'a Saturday moved into summer time lands on Mondays at 10:00 all year',
            {
                startTime: new Date('2027-01-02T09:00:00Z'),
                endTime: new Date('2027-01-02T10:00:00Z'),
                rrule: 'FREQ=WEEKLY;BYDAY=SA;COUNT=30',
            },
            '2027-03-27',
            { startTime: new Date('2027-03-29T08:00:00Z'), endTime: new Date('2027-03-29T09:00:00Z') },
            ['Mon 10:00'],
        ],
        [
            'an all-day series set to 10:00 on a June date is at 10:00 all year',
            {
                startTime: new Date('2027-01-04T00:00:00Z'),
                endTime: new Date('2027-01-05T00:00:00Z'),
                allDay: true,
                timezone: null,
                rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=30',
            },
            '2027-06-07',
            {
                startTime: new Date('2027-06-07T08:00:00Z'),
                endTime: new Date('2027-06-07T09:00:00Z'),
                allDay: false,
                timezone: TZ,
            },
            ['Mon 10:00'],
        ],
        [
            'a timed series made all-day on a June date is all-day on every date',
            { rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=30' },
            '2027-06-07',
            { startTime: new Date('2027-06-07T00:00:00Z'), endTime: new Date('2027-06-08T00:00:00Z'), allDay: true },
            ['Mon all day'],
        ],
    ] as const)('%s', async (_, created, occurrence, typed, expected) => {
        const o = await organizer();
        const { id } = await series(o, created);
        await update(o, id, { scope: 'all', occurrence, ...typed });
        expect(await clocks(o)).toEqual([...expected]);
    });

    test('from a date at its own time, the series takes the time that was typed', async () => {
        const o = await organizer();
        const { id } = await editedSeries(o);
        await update(o, id, {
            scope: 'all',
            occurrence: '2027-02-01',
            startTime: new Date('2027-02-01T15:00:00Z'),
            endTime: new Date('2027-02-01T16:00:00Z'),
        });
        expect(await shown(o)).toEqual(EDITED.map((line) => line.replace(/T(09|14):00/, 'T15:00')));
    });

    test('an edited date of a set of weekdays that gets a new start alone keeps its length', async () => {
        const o = await organizer();
        const { id } = await series(o, { rrule: 'FREQ=WEEKLY;BYDAY=MO,WE' });
        await update(o, id, { scope: 'this', occurrence: '2027-01-11', title: 'Renamed' });
        await update(o, id, { scope: 'all', occurrence: '2027-01-11', startTime: new Date('2027-01-14T09:00:00Z') });
        const renamed = findOrFail(storedEvents(o.calendar, o.calendarId), (row) => row.title === 'Renamed');
        expect([renamed.startTime, renamed.endTime]).toEqual([
            new Date('2027-01-14T09:00:00Z'),
            new Date('2027-01-14T10:00:00Z'),
        ]);
    });

    test('from a date in its own zone, a new title moves no date', async () => {
        const o = await organizer();
        const { id } = await series(o);
        const own = {
            startTime: new Date('2027-01-18T15:00:00Z'),
            endTime: new Date('2027-01-18T16:00:00Z'),
            timezone: 'America/New_York',
        };
        await update(o, id, { scope: 'this', occurrence: '2027-01-18', ...own });
        const before = await shown(o);
        await update(o, id, { scope: 'all', occurrence: '2027-01-18', title: 'Renamed', allDay: false, ...own });
        expect(await shown(o)).toEqual(before.map((line) => line.replace('Weekly', 'Renamed')));
        expect((await master(o)).timezone).toBe(TZ);
    });

    // 22:00 in Los Angeles is the next day in New York, and the date at 10:00 is not.
    test('from a date at its own time, another zone and a new end leave its start', async () => {
        const o = await organizer();
        const late = { startTime: new Date('2027-01-05T06:00:00Z'), endTime: new Date('2027-01-05T07:00:00Z') };
        const { id } = await series(o, { ...late, timezone: 'America/Los_Angeles' });
        const own = { startTime: new Date('2027-01-11T18:00:00Z'), endTime: new Date('2027-01-11T19:00:00Z') };
        await update(o, id, { scope: 'this', occurrence: '2027-01-11', title: 'Moved', ...own });
        const endTime = new Date('2027-01-11T18:30:00Z');
        await update(o, id, { scope: 'all', occurrence: '2027-01-11', timezone: NEW_YORK, endTime });
        const saved = findOrFail(storedEvents(o.calendar, o.calendarId), (row) => row.title === 'Moved');
        expect([saved.startTime, saved.endTime]).toEqual([own.startTime, endTime]);
    });

    test('from a date in its own zone, an hour later is an hour later for the series', async () => {
        const o = await organizer();
        const { id } = await series(o);
        // The same instant as the series' date, spelled in New York.
        const own = { startTime: new Date('2027-01-18T09:00:00Z'), endTime: new Date('2027-01-18T10:00:00Z') };
        await update(o, id, { scope: 'this', occurrence: '2027-01-18', ...own, timezone: 'America/New_York' });
        await update(o, id, {
            scope: 'all',
            occurrence: '2027-01-18',
            startTime: new Date('2027-01-18T10:00:00Z'),
            endTime: new Date('2027-01-18T11:00:00Z'),
            timezone: 'America/New_York',
        });
        expect(await clocks(o)).toEqual(['Mon 11:00']);
    });

    test('a new length alone reaches the edited dates that were as long as the series', async () => {
        const o = await organizer();
        const { id } = await editedSeries(o);
        await update(o, id, {
            scope: 'all',
            occurrence: '2027-01-11',
            startTime: new Date('2027-01-11T09:00:00Z'),
            endTime: new Date('2027-01-11T11:00:00Z'),
        });
        const rows = occurrencesOf(
            await o.calendar.getEventsInRange(new Date('2027-01-01'), new Date('2027-12-31'), o.calendarId),
        );
        const hours = rows.map((row) => (row.endTime.getTime() - row.startTime.getTime()) / 3600_000);
        expect(new Set(hours)).toEqual(new Set([2]));
        expect(await shown(o)).toEqual(EDITED);
    });

    test('made all-day from a date at its own time, the series keeps its day', async () => {
        const o = await organizer();
        const { id } = await editedSeries(o);
        await update(o, id, {
            scope: 'all',
            occurrence: '2027-02-01',
            startTime: new Date('2027-02-01T00:00:00Z'),
            endTime: new Date('2027-02-02T00:00:00Z'),
            allDay: true,
        });
        expect(await clocks(o)).toEqual(['Mon all day']);
        expect((await files(o, 'DTSTART')).flat()).toContain('DTSTART;VALUE=DATE:20270104');
    });
});

const NEW_YORK = 'America/New_York';

// The dates one calendar shows from December 2026 to February 2027, as New York days, and whether each is all-day.
async function days(o: Organizer): Promise<string[]> {
    const [from, to] = [new Date('2026-12-01T00:00:00Z'), new Date('2027-03-01T00:00:00Z')];
    const rows = occurrencesOf(await o.calendar.getEventsInRange(from, to, o.calendarId));
    const day = (row: CalendarEvent) => recurrenceKeyIn(row.startTime, row.allDay ? null : NEW_YORK);
    return rows.map((row) => `${day(row)}${row.allDay ? ' all day' : ''}`);
}

// Thursdays from 3 December 2026, 10:00 to 11:00 in New York.
const thursdays = (o: Organizer, input: Partial<CreateEventRequest> = {}) =>
    series(o, {
        startTime: new Date('2026-12-03T15:00:00Z'),
        endTime: new Date('2026-12-03T16:00:00Z'),
        timezone: NEW_YORK,
        rrule: 'FREQ=WEEKLY;BYDAY=TH',
        ...input,
    });

const ALL_DAY = {
    startTime: new Date('2026-12-03T00:00:00Z'),
    endTime: new Date('2026-12-04T00:00:00Z'),
    allDay: true,
    timezone: null,
};

describe('A new event starts on the first date of its rule', () => {
    test.each([
        [
            'timed, on a UTC day past its own',
            {
                startTime: new Date('2026-12-04T02:00:00Z'),
                endTime: new Date('2026-12-04T03:00:00Z'),
                timezone: NEW_YORK,
            },
            `DTSTART;TZID=${NEW_YORK}:20261209T210000`,
            ['2026-12-09', '2026-12-16', '2026-12-23'],
        ],
        [
            'all-day',
            ALL_DAY,
            'DTSTART;VALUE=DATE:20261209',
            ['2026-12-09 all day', '2026-12-16 all day', '2026-12-23 all day'],
        ],
    ])('%s', async (_, created, start, expected) => {
        const o = await organizer();
        await series(o, { ...created, rrule: 'FREQ=WEEKLY;BYDAY=WE;COUNT=3' });
        expect((await files(o, 'DTSTART')).flat()).toContain(start);
        expect(await days(o)).toEqual(expected);
    });
});

test('a new event whose rule ends on a day keeps that day in its own zone', async () => {
    const o = await organizer();
    // 23:00 in New York, so the last date is on the next day in UTC.
    const at23 = { startTime: new Date('2027-01-06T04:00:00Z'), endTime: new Date('2027-01-06T04:30:00Z') };
    await series(o, { ...at23, timezone: NEW_YORK, rrule: 'FREQ=DAILY;UNTIL=20270107' });
    expect(await days(o)).toEqual(['2027-01-05', '2027-01-06', '2027-01-07']);
});

describe('A rule kept on a series that moves to another day', () => {
    test('a monthly weekday counted again from a later date starts on the first such day and keeps its last month', async () => {
        const o = await organizer();
        const { id } = await series(o, {
            startTime: new Date('2026-11-09T15:00:00Z'),
            endTime: new Date('2026-11-09T16:00:00Z'),
            timezone: NEW_YORK,
            rrule: 'FREQ=MONTHLY;BYDAY=+2MO;UNTIL=20270308',
        });
        const wednesday = { startTime: new Date('2026-12-16T15:00:00Z'), endTime: new Date('2026-12-16T16:00:00Z') };
        const saved = await update(o, id, { scope: 'all', occurrence: '2026-12-14', ...wednesday });
        // 18 November 2026 is the third Wednesday.
        expect(saved.startTime).toEqual(new Date('2026-11-18T15:00:00Z'));
        // The second Monday of March is the 8th, nine days before the third Wednesday, and still the last month.
        expect(saved.rrule).toBe('FREQ=MONTHLY;BYDAY=+3WE;UNTIL=20270401T035959Z');
        expect(await shown(o)).toEqual(['01-20T15:00 Weekly', '02-17T15:00 Weekly', '03-17T14:00 Weekly']);
    });

    test.each([
        [
            'a weekday every other month',
            '2026-12-14',
            'FREQ=MONTHLY;INTERVAL=2;BYDAY=+2MO',
            ['2027-02-08', '2027-02-09'],
            ['2026-12-08', '2027-02-09'],
        ],
        [
            'the 1st of every third month',
            '2026-10-01',
            'FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=1',
            ['2027-01-01', '2026-12-31'],
            ['2026-12-31'],
        ],
    ])('%s: a skipped month stays skipped', async (_, start, rrule, [occurrence, moved], expected) => {
        const o = await organizer();
        const at = (day: string) => ({
            startTime: new Date(`${day}T09:00:00Z`),
            endTime: new Date(`${day}T10:00:00Z`),
        });
        const { id } = await series(o, { ...at(start), rrule });
        await update(o, id, { scope: 'all', occurrence, ...at(moved) });
        expect(await days(o)).toEqual(expected);
    });

    // A date of 10:00 in Amsterdam, moved to another day, and in one row an hour later too.
    test.each<[string, string, [string, string], RecurrenceScope, string?]>([
        ['a day earlier', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH', ['01-21', '01-20T09'], 'all'],
        ['a day and an hour later', `${WEEKDAYS};COUNT=5`, ['01-06', '01-07T10'], 'all'],
        ['a week and a day later', WEEKDAYS, ['01-06', '01-14T09'], 'all'],
        ['to a weekend, with another end', WEEKDAYS, ['01-06', '01-09T09'], 'all', `${WEEKDAYS};COUNT=9`],
        ['a day later, and the dates after it', WEEKDAYS, ['01-06', '01-07T09'], 'this-and-following'],
        ['the first a day later, and the dates after it', WEEKDAYS, ['01-04', '01-05T09'], 'this-and-following'],
        ['of a daily rule a week later', 'FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR', ['01-06', '01-13T09'], 'all'],
        ['on two days of the month', 'FREQ=MONTHLY;BYMONTHDAY=1,15', ['01-15', '01-14T09'], 'all'],
        ['on the last day of the month', 'FREQ=MONTHLY;BYMONTHDAY=-1', ['01-31', '01-30T09'], 'all'],
        ['on the first and third Monday', 'FREQ=MONTHLY;BYDAY=MO;BYSETPOS=1,3', ['01-18', '01-20T09'], 'all'],
        [
            'on the first and third Tuesday, with another end',
            'FREQ=MONTHLY;BYDAY=1TU,3TU',
            ['01-19', '01-20T09'],
            'all',
            'FREQ=MONTHLY;BYDAY=1TU,3TU;COUNT=9',
        ],
        ['on every Monday of a month', 'FREQ=MONTHLY;INTERVAL=2;BYDAY=MO', ['01-04', '01-02T09'], 'all'],
        ['on a Monday of two months', 'FREQ=YEARLY;BYMONTH=1,2;BYDAY=MO;BYSETPOS=2', ['01-11', '01-13T09'], 'all'],
        ['on the 11th day of the year', 'FREQ=YEARLY;BYYEARDAY=11', ['01-11', '01-13T09'], 'all'],
        ['in the second week of the year', 'FREQ=YEARLY;BYWEEKNO=2', ['01-12', '01-14T09'], 'all'],
    ])("a move its rule can't follow is refused and writes nothing: %s", async (...row) => {
        const [, rrule, [occurrence, moved], scope, picked] = row;
        const o = await organizer();
        const { id, etag } = await series(o, { rrule });
        const typed = { startTime: new Date(`2027-${moved}:00:00Z`), endTime: new Date(`2027-${moved}:30:00Z`) };
        const save = update(o, id, { scope, occurrence: `2027-${occurrence}`, ...typed, rrule: picked });
        expect(await refusal(save)).toEqual({
            status: 400,
            message: 'This event repeats on fixed days. To move them, change how it repeats.',
        });
        expect(storedEvents(o.calendar, o.calendarId).map((row) => row.etag)).toEqual([etag]);
    });

    test('a move that leaves the kept rule no date before its end is refused and writes nothing', async () => {
        const o = await organizer();
        const { id } = await importedSeries(o, 'FREQ=DAILY;BYMONTH=1;UNTIL=20270131T100000Z', []);
        const before = await files(o, '');
        const typed = { startTime: new Date('2027-02-01T09:00:00Z'), endTime: new Date('2027-02-01T10:00:00Z') };
        const save = update(o, id, { scope: 'this-and-following', occurrence: '2027-01-20', ...typed });
        expect(await refusal(save)).toEqual({
            status: 400,
            message: "The event can't stop repeating before it starts",
        });
        expect(await files(o, '')).toEqual(before);
    });

    // Monday to Friday from 4 January, 10:00 to 11:00 in Amsterdam unless the row says else.
    test.each<[string, Partial<CreateEventRequest>, EventPatchRequest, [string, string]]>([
        [
            'a week later',
            {},
            { startTime: new Date('2027-01-13T09:00:00Z') },
            ['2027-01-11T09:00:00.000Z', '2027-01-11T10:00:00.000Z'],
        ],
        [
            'an hour later on its day',
            {},
            { startTime: new Date('2027-01-06T10:00:00Z') },
            ['2027-01-04T10:00:00.000Z', '2027-01-04T11:00:00.000Z'],
        ],
        [
            'to an end two days later',
            {},
            { startTime: new Date('2027-01-06T09:00:00Z'), endTime: new Date('2027-01-08T10:00:00Z') },
            ['2027-01-04T09:00:00.000Z', '2027-01-06T10:00:00.000Z'],
        ],
        [
            'to all day',
            {},
            {
                allDay: true,
                timezone: null,
                startTime: new Date('2027-01-06T00:00:00Z'),
                endTime: new Date('2027-01-07T00:00:00Z'),
            },
            ['2027-01-04T00:00:00.000Z', '2027-01-05T00:00:00.000Z'],
        ],
        [
            'to 10:00 in New York',
            {},
            { timezone: NEW_YORK, startTime: new Date('2027-01-06T15:00:00Z') },
            ['2027-01-04T15:00:00.000Z', '2027-01-04T16:00:00.000Z'],
        ],
        // Half past midnight in Amsterdam is the evening before in New York.
        [
            'an hour later by someone who sees it on the day before',
            { startTime: new Date('2027-01-03T23:30:00Z'), endTime: new Date('2027-01-04T00:30:00Z') },
            { startTime: new Date('2027-01-06T00:30:00Z') },
            ['2027-01-04T00:30:00.000Z', '2027-01-04T01:30:00.000Z'],
        ],
    ])('a set of weekdays goes along with a date set %s', async (_, created, typed, expected) => {
        const o = await organizer();
        const { id } = await series(o, { rrule: WEEKDAYS, ...created });
        const { startTime, endTime } = await update(o, id, { scope: 'all', occurrence: '2027-01-06', ...typed });
        expect([startTime, endTime].map((at) => at.toISOString())).toEqual(expected);
    });

    // 23:30 in UTC is the next day in Amsterdam, whose zone the form sends for a series without one. Taking that zone
    // also shifts the days, a row in KNOWN-ISSUES.md, so only the length is held here.
    test('a longer end saved from a zone where the date is the next day is no move', async () => {
        const o = await organizer();
        const [startTime, endTime] = [new Date('2027-01-06T23:30:00Z'), new Date('2027-01-07T01:30:00Z')];
        const { id } = await series(o, {
            startTime: new Date('2027-01-04T23:30:00Z'),
            endTime: new Date('2027-01-05T00:30:00Z'),
            timezone: null,
            rrule: WEEKDAYS,
        });
        const typed = { startTime, endTime, timezone: TZ };
        const saved = await update(o, id, { scope: 'all', occurrence: '2027-01-06', ...typed });
        expect(saved.endTime.getTime() - saved.startTime.getTime()).toBe(endTime.getTime() - startTime.getTime());
    });

    test('a set of weekdays with a last date takes that along by a whole week', async () => {
        const o = await organizer();
        const { id } = await series(o, { rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH;UNTIL=20270121T225959Z' });
        const typed = { startTime: new Date('2027-01-28T09:00:00Z'), endTime: new Date('2027-01-28T10:00:00Z') };
        await update(o, id, { scope: 'all', occurrence: '2027-01-21', ...typed });
        expect(await days(o)).toEqual(['2027-01-11', '2027-01-14', '2027-01-25', '2027-01-28']);
    });

    test('a first Monday moved to Tuesday keeps its first month, and an edit stays in its own month', async () => {
        const o = await organizer();
        const { id } = await series(o, {
            startTime: new Date('2026-12-07T09:00:00Z'),
            endTime: new Date('2026-12-07T10:00:00Z'),
            rrule: 'FREQ=MONTHLY;BYDAY=+1MO;COUNT=3',
        });
        await update(o, id, { scope: 'this', occurrence: '2027-02-01', title: 'Renamed' });
        const tuesday = { startTime: new Date('2027-01-05T09:00:00Z'), endTime: new Date('2027-01-05T10:00:00Z') };
        await update(o, id, { scope: 'all', occurrence: '2027-01-04', ...tuesday });
        expect(await days(o)).toEqual(['2026-12-01', '2027-01-05', '2027-02-02']);
        const renamed = findOrFail(storedEvents(o.calendar, o.calendarId), (row) => row.title === 'Renamed');
        expect(renamed.recurrenceDate).toBe('2027-02-02');
    });

    // Mondays and Wednesdays from 4 to 20 January. The opened date and the one after it are edited.
    test.each([
        ['the first, to a free day', ['01-04', '01-05'], '01-06'],
        ['the first, to a day of the series', ['01-04', '01-06'], '01-06'],
        ['a later one, to a free day', ['01-13', '01-14'], '01-18'],
        ['a later one, to a day of the series', ['01-13', '01-18'], '01-18'],
    ])('an edited date of a set of weekdays goes where the user puts it, alone: %s', async (_, [from, to], next) => {
        const o = await organizer();
        const { id } = await series(o, { rrule: 'FREQ=WEEKLY;BYDAY=MO,WE;COUNT=6' });
        await update(o, id, { scope: 'this', occurrence: `2027-${from}`, title: 'Renamed' });
        await update(o, id, { scope: 'this', occurrence: `2027-${next}`, title: 'Next' });
        const before = await shown(o);
        const typed = { startTime: new Date(`2027-${to}T09:00:00Z`), endTime: new Date(`2027-${to}T10:00:00Z`) };
        await update(o, id, { scope: 'all', occurrence: `2027-${from}`, ...typed });
        const moved = before.map((line) => (line.endsWith('Renamed') ? `${to}T09:00 Renamed` : line));
        expect(await shown(o)).toEqual(moved.toSorted());
    });

    // Outlook ends a series on its last start, and a move that changes no other date leaves that as it is.
    test('an edited date moved out of its set of weekdays leaves the rule as another app wrote it', async () => {
        const o = await organizer();
        const { id } = await importedSeries(o, 'FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20270120T090000Z', []);
        await update(o, id, { scope: 'this', occurrence: '2027-01-11', title: 'Renamed' });
        const tuesday = { startTime: new Date('2027-01-12T09:00:00Z'), endTime: new Date('2027-01-12T10:00:00Z') };
        await update(o, id, { scope: 'all', occurrence: '2027-01-11', ...tuesday });
        expect((await master(o)).rrule).toBe('FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20270120T090000Z');
    });

    test.each([
        ['first', '2027-01-04', '2027-01-06', ['01-06T09:00 Extra', '01-06T09:00 Renamed', '01-13T09:00 Weekly']],
        ['later', '2027-01-11', '2027-01-13', ['01-06T09:00 Weekly', '01-13T09:00 Extra', '01-13T09:00 Renamed']],
    ])('an edited %s date moved onto an extra edited date shows beside it', async (...row) => {
        const [, occurrence, moved, expected] = row;
        const o = await organizer();
        const { id } = await importedSeries(o, 'FREQ=WEEKLY;BYDAY=MO;COUNT=2', [moved.replaceAll('-', '')]);
        await update(o, id, { scope: 'this', occurrence, title: 'Renamed' });
        const typed = { startTime: new Date(`${moved}T09:00:00Z`), endTime: new Date(`${moved}T10:00:00Z`) };
        await update(o, id, { scope: 'all', occurrence, ...typed });
        expect(await shown(o)).toEqual(expected);
    });

    // 25 January is an extra date after the end, and the series goes along by a week.
    test('an edited extra date on the new day of a moved date leaves every other edit its place', async () => {
        const o = await organizer();
        const { id } = await importedSeries(o, 'FREQ=WEEKLY;BYDAY=MO;COUNT=3', ['20270125']);
        await update(o, id, { scope: 'this', occurrence: '2027-01-11', title: 'Renamed' });
        const typed = { startTime: new Date('2027-01-25T09:00:00Z'), endTime: new Date('2027-01-25T10:00:00Z') };
        await update(o, id, { scope: 'all', occurrence: '2027-01-18', ...typed });
        expect(await shown(o)).toEqual(['01-11T09:00 Weekly', '01-18T09:00 Renamed', '01-25T09:00 Extra']);
    });

    test('an edited date goes along to the day of a deleted extra one', async () => {
        const o = await organizer();
        const { id } = await importedSeries(o, 'FREQ=WEEKLY;BYDAY=MO;COUNT=2', ['20270113']);
        await remove(o, id, 'this', '2027-01-13');
        await update(o, id, { scope: 'this', occurrence: '2027-01-11', title: 'Renamed' });
        const typed = { startTime: new Date('2027-01-06T09:00:00Z'), endTime: new Date('2027-01-06T10:00:00Z') };
        await update(o, id, { scope: 'all', occurrence: '2027-01-04', ...typed });
        expect(await shown(o)).toEqual(['01-06T09:00 Weekly', '01-13T09:00 Renamed']);
    });

    // Every day an edit leaves here is still a date of the series, and 25 January is deleted.
    test.each<[RecurrenceScope, [string, string], string[]]>([
        ['all', ['01-18', '01-25'], ['01-11', '01-18', '01-25 Renamed', '02-08']],
        // The earlier half ends on 11 January, a date of its own.
        ['this-and-following', ['01-18', '01-11'], ['01-04', '01-11 Renamed', '01-11', '01-25']],
    ])('%s, by a week: the edited date is on its new day once, and a deleted one goes along', async (...row) => {
        const [scope, [from, to], expected] = row;
        const o = await organizer();
        const { id } = await series(o, { rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=5' });
        await update(o, id, { scope: 'this', occurrence: `2027-${from}`, title: 'Renamed' });
        await remove(o, id, 'this', '2027-01-25');
        const typed = { startTime: new Date(`2027-${to}T09:00:00Z`), endTime: new Date(`2027-${to}T10:00:00Z`) };
        await update(o, id, { scope, occurrence: `2027-${from}`, ...typed });
        expect((await shown(o)).map((line) => line.replace(/T09:00( Weekly)?/, ''))).toEqual(expected);
    });

    // The file starts the series on 4 January, which neither rule names.
    test.each([
        [
            'weeks',
            'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU;COUNT=4',
            ['2027-02-02', '2027-02-01'],
            ['2027-01-04', '2027-01-18', '2027-02-01', '2027-02-15'],
        ],
        [
            'weeks from Sunday',
            'FREQ=WEEKLY;INTERVAL=2;BYDAY=SU;WKST=SU;COUNT=3',
            ['2027-01-17', '2027-01-18'],
            ['2027-01-18', '2027-02-01', '2027-02-15'],
        ],
        ['months', 'FREQ=MONTHLY;BYMONTHDAY=1;COUNT=3', ['2027-02-01', '2027-02-08'], ['2027-02-08']],
    ])('a series imported with a start before its first date moves in its own %s', async (_, rrule, move, expected) => {
        const o = await organizer();
        const { id } = await importedSeries(o, rrule, []);
        const [occurrence, moved] = move;
        const typed = { startTime: new Date(`${moved}T09:00:00Z`), endTime: new Date(`${moved}T10:00:00Z`) };
        await update(o, id, { scope: 'all', occurrence, ...typed });
        expect(await days(o)).toEqual(expected);
    });

    test.each([
        ['title', { title: 'Renamed' }, '20270105T100000'],
        [
            'time',
            { startTime: new Date('2027-01-06T10:00:00Z'), endTime: new Date('2027-01-06T11:00:00Z') },
            '20270105T110000',
        ],
    ])('a new %s leaves an imported start its rule leaves out on its day', async (_, typed, start) => {
        const o = await organizer();
        const body = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'PRODID:-//x//x//EN',
            'BEGIN:VEVENT',
            'UID:unnamed-start@eigen',
            'DTSTAMP:20261201T000000Z',
            `DTSTART;TZID=${TZ}:20270105T100000`,
            `DTEND;TZID=${TZ}:20270105T110000`,
            'RRULE:FREQ=WEEKLY;BYDAY=MO,WE',
            'SUMMARY:Weekly',
            'END:VEVENT',
            'END:VCALENDAR',
            '',
        ].join('\r\n');
        expect((await putResource(o.calendar, o.calendarId, 'unnamed-start.ics', body)).ok).toBe(true);
        const { id } = await master(o);
        await update(o, id, { scope: 'all', occurrence: '2027-01-06', ...typed });
        expect((await files(o, 'DTSTART')).flat()).toContain(`DTSTART;TZID=${TZ}:${start}`);
    });
});

describe('A monthly or yearly series moved by one of its dates', () => {
    // Every date the calendar shows from December 2026 on, as a day in UTC.
    async function datesOf(o: Organizer): Promise<string[]> {
        const [from, to] = [new Date('2026-12-01T00:00:00Z'), new Date('2030-01-01T00:00:00Z')];
        const rows = occurrencesOf(await o.calendar.getEventsInRange(from, to, o.calendarId));
        return rows.map((row) => row.startTime.toISOString().slice(0, 10));
    }
    const at = (day: string) => ({
        startTime: new Date(`${day}T09:00:00Z`),
        endTime: new Date(`${day}T10:00:00Z`),
    });

    test.each([
        [
            'on the 1st until the middle of June, to the 28th',
            '2027-01-01',
            'FREQ=MONTHLY;BYMONTHDAY=1;UNTIL=20270615T215959Z',
            ['2027-03-01', '2027-02-28'],
            ['2026-12-28', '2027-01-28', '2027-02-28', '2027-03-28', '2027-04-28', '2027-05-28'],
        ],
        [
            'on the first Tuesday of June, to the last Monday of May',
            '2027-06-01',
            'FREQ=YEARLY;BYMONTH=6;BYDAY=+1TU;COUNT=3',
            ['2028-06-06', '2028-05-29'],
            ['2027-05-31', '2028-05-29', '2029-05-28'],
        ],
        [
            'in four months of the year',
            '2027-01-01',
            'FREQ=MONTHLY;BYMONTH=1,4,7,10;BYMONTHDAY=1;COUNT=4',
            ['2027-04-01', '2027-03-28'],
            ['2026-12-28', '2027-03-28', '2027-06-28', '2027-09-28'],
        ],
        [
            'on the second Monday of June as Outlook writes it, to the third Wednesday',
            '2027-06-14',
            'FREQ=YEARLY;BYMONTH=6;BYDAY=MO;BYSETPOS=2;COUNT=3',
            ['2027-06-14', '2027-06-16'],
            ['2027-06-16', '2028-06-21', '2029-06-20'],
        ],
    ])(
        'every date goes to the day the user picked, as many months on: %s',
        async (_, start, rrule, [occurrence, moved], expected) => {
            const o = await organizer();
            const { id } = await series(o, { ...at(start), rrule });
            await update(o, id, { scope: 'all', occurrence, ...at(moved) });
            expect(await datesOf(o)).toEqual(expected);
        },
    );

    test('an edited and a deleted date go along in their own months', async () => {
        const o = await organizer();
        const rrule = 'FREQ=MONTHLY;BYMONTHDAY=28;COUNT=5';
        const { id } = await series(o, { ...at('2027-01-28'), timezone: 'UTC', rrule });
        await update(o, id, { scope: 'this', occurrence: '2027-02-28', title: 'Renamed' });
        await remove(o, id, 'this', '2027-03-28');
        await update(o, id, { scope: 'all', occurrence: '2027-04-28', ...at('2027-05-01') });
        expect(await datesOf(o)).toEqual(['2027-02-01', '2027-03-01', '2027-05-01', '2027-06-01']);
        const renamed = findOrFail(storedEvents(o.calendar, o.calendarId), (row) => row.title === 'Renamed');
        expect([renamed.recurrenceDate, renamed.startTime]).toEqual(['2027-03-01', at('2027-03-01').startTime]);
    });

    test('a date moved by hand before moves the series only as far as it goes now', async () => {
        const o = await organizer();
        const { id } = await series(o, { ...at('2027-01-15'), rrule: 'FREQ=MONTHLY;BYMONTHDAY=15;COUNT=4' });
        await update(o, id, { scope: 'this', occurrence: '2027-03-15', ...at('2027-03-17') });
        await update(o, id, { scope: 'all', occurrence: '2027-03-15', ...at('2027-03-18') });
        expect(await datesOf(o)).toEqual(['2027-01-16', '2027-02-16', '2027-03-18', '2027-04-16']);
    });

    test('the date the user moved stays in a series that ends after a number of times', async () => {
        const o = await organizer();
        // March, May, July and August have a 31st, and on the 8th four times end in July.
        const { id } = await series(o, { ...at('2027-03-31'), rrule: 'FREQ=MONTHLY;BYMONTHDAY=31;COUNT=4' });
        await update(o, id, { scope: 'this', occurrence: '2027-08-31', title: 'Renamed' });
        await update(o, id, { scope: 'all', occurrence: '2027-08-31', ...at('2027-09-08') });
        expect(await datesOf(o)).toEqual([
            '2027-04-08',
            '2027-05-08',
            '2027-06-08',
            '2027-07-08',
            '2027-08-08',
            '2027-09-08',
        ]);
        const renamed = findOrFail(storedEvents(o.calendar, o.calendarId), (row) => row.title === 'Renamed');
        expect(renamed.recurrenceDate).toBe('2027-09-08');
    });

    test.each([
        ['on a day its rule leaves out', 'FREQ=MONTHLY;COUNT=3', '2027-03-20', '2027-03-21'],
        ['after the end of its series', 'FREQ=MONTHLY;BYMONTHDAY=4;COUNT=3', '2027-09-04', '2027-09-06'],
    ])('an edited date %s moves alone', async (_, rrule, occurrence, moved) => {
        const o = await organizer();
        const { id } = await importedSeries(o, rrule, [occurrence.replaceAll('-', '')]);
        await update(o, id, { scope: 'all', occurrence, ...at(moved) });
        expect(await datesOf(o)).toEqual(['2027-01-04', '2027-02-04', '2027-03-04', moved]);
    });

    test('a rule that skips more years than a calendar holds moves its one date', async () => {
        const o = await organizer();
        const { id } = await series(o, { ...at('2027-03-10'), rrule: 'FREQ=YEARLY;INTERVAL=7000' });
        await update(o, id, { scope: 'all', occurrence: '2027-03-10', ...at('2027-03-11') });
        expect(await datesOf(o)).toEqual(['2027-03-11']);
    });

    test('a move and a switch to all-day in one save keep the dates and the end', async () => {
        const o = await organizer();
        const { id } = await series(o, {
            // 21:00 on the 1st in New York, which is the 2nd in UTC.
            startTime: new Date('2027-01-02T02:00:00Z'),
            endTime: new Date('2027-01-02T03:00:00Z'),
            timezone: NEW_YORK,
            rrule: 'FREQ=MONTHLY;BYMONTHDAY=1;UNTIL=20270502T035959Z',
        });
        await update(o, id, {
            scope: 'all',
            occurrence: '2027-03-01',
            startTime: new Date('2027-02-28T00:00:00Z'),
            endTime: new Date('2027-03-01T00:00:00Z'),
            allDay: true,
            timezone: null,
        });
        expect(await datesOf(o)).toEqual(['2026-12-28', '2027-01-28', '2027-02-28', '2027-03-28', '2027-04-28']);
        expect((await files(o, 'DTSTART', 'RRULE')).flat()).toEqual([
            'DTSTART;VALUE=DATE:20261228',
            'RRULE:FREQ=MONTHLY;BYMONTHDAY=28;UNTIL=20270430',
        ]);
    });
});

describe('A rule picked on one date of a series', () => {
    test('from a date moved to Friday, a COUNT leaves the series its first Thursday', async () => {
        const o = await organizer();
        const { id } = await thursdays(o);
        const friday = { startTime: new Date('2027-01-15T15:00:00Z'), endTime: new Date('2027-01-15T16:00:00Z') };
        await update(o, id, { scope: 'this', occurrence: '2027-01-14', ...friday });
        const rrule = 'FREQ=WEEKLY;BYDAY=TH;COUNT=20';
        await update(o, id, { scope: 'all', occurrence: '2027-01-14', ...friday, rrule });
        const dates = await days(o);
        expect(dates.slice(0, 9)).toEqual([
            '2026-12-03',
            '2026-12-10',
            '2026-12-17',
            '2026-12-24',
            '2026-12-31',
            '2027-01-07',
            '2027-01-15',
            '2027-01-21',
            '2027-01-28',
        ]);
    });

    test('a date with its own time that the picked rule keeps stays where it is', async () => {
        const o = await organizer();
        const { id } = await series(o, { rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR' });
        const afternoon = { startTime: new Date('2027-01-13T14:00:00Z'), endTime: new Date('2027-01-13T15:00:00Z') };
        await update(o, id, { scope: 'this', occurrence: '2027-01-13', title: 'Moved', ...afternoon });
        const thursday = { startTime: new Date('2027-01-21T09:00:00Z'), endTime: new Date('2027-01-21T10:00:00Z') };
        await update(o, id, { scope: 'all', occurrence: '2027-01-22', ...thursday, rrule: 'FREQ=WEEKLY;BYDAY=WE,TH' });
        expect(await shown(o)).toContain('01-13T14:00 Moved');
    });

    test('an earlier day of the month starts in the next one, without the edits of the old day', async () => {
        const o = await organizer();
        const { id } = await series(o, {
            startTime: new Date('2027-01-15T09:00:00Z'),
            endTime: new Date('2027-01-15T10:00:00Z'),
            rrule: 'FREQ=MONTHLY;BYMONTHDAY=15',
        });
        await update(o, id, { scope: 'this', occurrence: '2027-01-15', title: 'First' });
        await update(o, id, { scope: 'this', occurrence: '2027-02-15', title: 'Second' });
        await update(o, id, { scope: 'all', occurrence: '2027-01-15', rrule: 'FREQ=MONTHLY;BYMONTHDAY=10' });
        expect(await shown(o)).toEqual(['02-10T09:00 Weekly', '03-10T09:00 Weekly']);
    });

    test('a monthly day starts the series on the first such day', async () => {
        const o = await organizer();
        const { id } = await thursdays(o);
        const rrule = 'FREQ=MONTHLY;BYMONTHDAY=14;COUNT=3';
        const saved = await update(o, id, { scope: 'all', occurrence: '2027-01-14', rrule });
        expect([saved.startTime, saved.endTime]).toEqual([
            new Date('2026-12-14T15:00:00Z'),
            new Date('2026-12-14T16:00:00Z'),
        ]);
        expect(await days(o)).toEqual(['2026-12-14', '2027-01-14', '2027-02-14']);
    });

    test('at this and following, the later series starts on the first such day', async () => {
        const o = await organizer();
        const { id } = await thursdays(o);
        const rrule = 'FREQ=WEEKLY;BYDAY=TU;COUNT=2';
        const saved = await update(o, id, { scope: 'this-and-following', occurrence: '2026-12-17', rrule });
        expect(saved.startTime).toEqual(new Date('2026-12-22T15:00:00Z'));
        expect(await days(o)).toEqual(['2026-12-03', '2026-12-10', '2026-12-22', '2026-12-29']);
    });

    // 14 January is a date of the earlier half too.
    test('a rule and a new date picked at this and following put the edited date on that day', async () => {
        const o = await organizer();
        const { id } = await series(o, { rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR' });
        const thursday = { startTime: new Date('2027-01-14T09:00:00Z'), endTime: new Date('2027-01-14T10:00:00Z') };
        await update(o, id, { scope: 'this', occurrence: '2027-01-15', title: 'Renamed' });
        const rrule = 'FREQ=WEEKLY;BYDAY=TH;COUNT=2';
        await update(o, id, { scope: 'this-and-following', occurrence: '2027-01-15', ...thursday, rrule });
        expect((await days(o)).slice(-3)).toEqual(['2027-01-14', '2027-01-14', '2027-01-21']);
        const renamed = findOrFail(storedEvents(o.calendar, o.calendarId), (row) => row.title === 'Renamed');
        expect(renamed.recurrenceDate).toBe('2027-01-14');
    });

    // Mondays from 4 January, with 11 January or the first moved by hand. The save sends the times the date shows.
    test.each<[string, string, string, string, RecurrenceScope, string[]]>([
        ['an earlier day', '01-11', '01-08', 'BYDAY=FR;COUNT=3', 'all', ['01-08', '01-15', '01-22']],
        [
            'an earlier day, for the later dates',
            '01-11',
            '01-08',
            'BYDAY=FR;COUNT=3',
            'this-and-following',
            ['01-04', '01-08', '01-15', '01-22'],
        ],
        ['a day before the start', '01-04', '01-01', 'BYDAY=FR;COUNT=3', 'all', ['01-01', '01-08', '01-15']],
        ['a day a week later', '01-11', '01-20', 'BYDAY=WE;COUNT=3', 'all', ['01-06', '01-13', '01-20']],
        ['every second week', '01-11', '01-08', 'INTERVAL=2;BYDAY=FR;COUNT=2', 'all', ['01-08', '01-22']],
    ])('a rule picked on a date moved by hand counts from the day it shows on: %s', async (...row) => {
        const [, key, day, parts, scope, expected] = row;
        const o = await organizer();
        const { id } = await series(o, { rrule: 'FREQ=WEEKLY;BYDAY=MO' });
        const typed = { startTime: new Date(`2027-${day}T09:00:00Z`), endTime: new Date(`2027-${day}T10:00:00Z`) };
        await update(o, id, { scope: 'this', occurrence: `2027-${key}`, ...typed });
        await update(o, id, { scope, occurrence: `2027-${key}`, ...typed, rrule: `FREQ=WEEKLY;${parts}` });
        expect(await days(o)).toEqual(expected.map((date) => `2027-${date}`));
    });

    // Every day from 4 January. The opened date keeps its own day in the rule, whatever day it shows on.
    test.each([
        ['a later day', '13', '20', ['12', '14', '15', '18', '19', '20', '20']],
        [
            'an earlier day',
            '20',
            '13',
            ['12', '13', '13', '14', '15', '16', '17', '18', '19', '21', '22', '25', '26', '27'],
        ],
    ])('every weekday picked at this and following, on a date moved by hand to %s', async (...row) => {
        const [, key, day, expected] = row;
        const o = await organizer();
        const { id } = await series(o, { rrule: 'FREQ=DAILY' });
        const typed = {
            startTime: new Date(`2027-01-${day}T09:00:00Z`),
            endTime: new Date(`2027-01-${day}T10:00:00Z`),
        };
        const occurrence = `2027-01-${key}`;
        await update(o, id, { scope: 'this', occurrence, ...typed });
        const rrule = 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;COUNT=6';
        await update(o, id, { scope: 'this-and-following', occurrence, ...typed, rrule });
        expect((await days(o)).slice(8)).toEqual(expected.map((date) => `2027-01-${date}`));
    });

    // Monday to Friday, with Thursday 14 and Friday 15 January changed. Friday goes to Thursday, with a rule for it.
    test.each([
        ['edited stays', { title: 'Other' }, 'Other'],
        ['deleted gives way', { status: 'cancelled' as const }, 'Renamed'],
    ])('picked with a new date, a date there that was %s', async (_, thursday, title) => {
        const o = await organizer();
        const { id } = await series(o, { rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR' });
        await update(o, id, { scope: 'this', occurrence: '2027-01-14', ...thursday });
        await update(o, id, { scope: 'this', occurrence: '2027-01-15', title: 'Renamed' });
        const typed = { startTime: new Date('2027-01-14T09:00:00Z'), endTime: new Date('2027-01-14T10:00:00Z') };
        await update(o, id, {
            scope: 'all',
            occurrence: '2027-01-15',
            ...typed,
            rrule: 'FREQ=WEEKLY;BYDAY=TH;COUNT=2',
        });
        expect(await shown(o)).toEqual(['01-07T09:00 Weekly', `01-14T09:00 ${title}`]);
        const edited = findOrFail(storedEvents(o.calendar, o.calendarId), (row) => row.title === title);
        expect(edited.recurrenceDate).toBe('2027-01-14');
    });

    test('an unedited date moved onto a deleted one, with a new rule, shows there', async () => {
        const o = await organizer();
        const { id } = await series(o, { rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR' });
        await remove(o, id, 'this', '2027-01-14');
        const typed = { startTime: new Date('2027-01-14T09:00:00Z'), endTime: new Date('2027-01-14T10:00:00Z') };
        const rrule = 'FREQ=WEEKLY;BYDAY=TH;COUNT=2';
        await update(o, id, { scope: 'all', occurrence: '2027-01-15', ...typed, rrule });
        expect(await days(o)).toEqual(['2027-01-07', '2027-01-14']);
    });

    test('a deleted first date does not take the day the user picks', async () => {
        const o = await organizer();
        const { id } = await series(o, { rrule: 'FREQ=WEEKLY;BYDAY=MO' });
        await remove(o, id, 'this', '2027-01-04');
        const typed = { startTime: new Date('2027-01-20T09:00:00Z'), endTime: new Date('2027-01-20T10:00:00Z') };
        const rrule = 'FREQ=MONTHLY;BYMONTHDAY=20;COUNT=2';
        await update(o, id, { scope: 'all', occurrence: '2027-01-18', ...typed, rrule });
        expect(await days(o)).toEqual(['2027-01-20', '2027-02-20']);
    });

    test('a rule picked on the series itself shows on its new first day, though the old one was deleted', async () => {
        const o = await organizer();
        const { id } = await series(o, { rrule: 'FREQ=WEEKLY;BYDAY=MO' });
        await remove(o, id, 'this', '2027-01-04');
        const typed = { startTime: new Date('2027-01-20T09:00:00Z'), endTime: new Date('2027-01-20T10:00:00Z') };
        await update(o, id, { scope: 'all', ...typed, rrule: 'FREQ=MONTHLY;BYMONTHDAY=20;COUNT=2' });
        expect(await days(o)).toEqual(['2027-01-20', '2027-02-20']);
    });

    test('a rule picked on the series itself takes its first date along at a time of its own', async () => {
        const o = await organizer();
        const { id } = await series(o, { rrule: 'FREQ=WEEKLY;BYDAY=MO' });
        const afternoon = { startTime: new Date('2027-01-04T14:00:00Z'), endTime: new Date('2027-01-04T15:00:00Z') };
        await update(o, id, { scope: 'this', occurrence: '2027-01-04', title: 'Moved', ...afternoon });
        const typed = { startTime: new Date('2027-01-05T09:00:00Z'), endTime: new Date('2027-01-05T10:00:00Z') };
        await update(o, id, { scope: 'all', ...typed, rrule: 'FREQ=WEEKLY;BYDAY=TU,TH;COUNT=2' });
        expect(await shown(o)).toEqual(['01-05T14:00 Moved', '01-07T09:00 Weekly']);
    });

    test.each([
        ['every second week', 'FREQ=WEEKLY', '01-12', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU', ['01-12', '01-26']],
        [
            'two days of every second week',
            'FREQ=DAILY',
            '01-13',
            'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE',
            ['01-11', '01-13'],
        ],
        ['every third day', 'FREQ=DAILY', '01-09', 'FREQ=DAILY;INTERVAL=3', ['01-06', '01-09']],
        ['every second month', 'FREQ=DAILY', '02-08', 'FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=8', ['02-08']],
    ])('%s counts from the date the user picked it on, which keeps its edit', async (_, was, day, rrule, expected) => {
        const o = await organizer();
        const { id } = await series(o, { rrule: was });
        const occurrence = was === 'FREQ=WEEKLY' ? '2027-01-11' : `2027-${day}`;
        await update(o, id, { scope: 'this', occurrence, title: 'Renamed' });
        const typed = { startTime: new Date(`2027-${day}T09:00:00Z`), endTime: new Date(`2027-${day}T10:00:00Z`) };
        await update(o, id, { scope: 'all', occurrence, ...typed, rrule });
        const lines = await shown(o);
        expect(lines.slice(0, expected.length).map((line) => line.slice(0, 5))).toEqual(expected);
        expect(lines).toContain(`${day}T09:00 Renamed`);
    });

    test.each(['FREQ=DAILY', 'FREQ=WEEKLY'])('%s in steps longer than the calendar is one date', async (freq) => {
        const o = await organizer();
        const { id } = await series(o);
        const rrule = `${freq};INTERVAL=1000000000`;
        await update(o, id, { scope: 'all', occurrence: '2027-01-18', rrule });
        expect(await days(o)).toEqual(['2027-01-18']);
    });

    // Every twelve months from February never meets a 30th. On 30 March summer time has begun.
    test('a long interval counts from the first month that has the day', async () => {
        const o = await organizer();
        const { id } = await series(o, {
            startTime: new Date('2027-02-04T09:00:00Z'),
            endTime: new Date('2027-02-04T10:00:00Z'),
            rrule: 'FREQ=DAILY',
        });
        await update(o, id, { scope: 'this', occurrence: '2027-02-10', title: 'Renamed' });
        const rrule = 'FREQ=MONTHLY;INTERVAL=12;BYMONTHDAY=30';
        await update(o, id, { scope: 'all', occurrence: '2027-02-10', rrule });
        expect(await shown(o)).toEqual(['03-30T08:00 Weekly']);
    });

    test.each([
        ['the same days, after a number of times', 'FREQ=WEEKLY;BYDAY=MO;COUNT=2'],
        ['the same days, by a date', 'FREQ=WEEKLY;BYDAY=MO;UNTIL=20270117'],
        ['other days, after a number of times', 'FREQ=WEEKLY;BYDAY=MO,TH;COUNT=4'],
    ])('a rule that ends before the date it is picked on is refused and writes nothing: %s', async (_, rrule) => {
        const o = await organizer();
        const { id } = await series(o);
        await update(o, id, { scope: 'this', occurrence: '2027-01-18', title: 'Renamed' });
        const { etag } = await master(o);
        expect(await refusal(update(o, id, { scope: 'all', occurrence: '2027-01-18', rrule }))).toEqual({
            status: 400,
            message: 'This schedule ends before the date you opened. Choose a later end.',
        });
        expect((await master(o)).etag).toBe(etag);
    });

    // Friday 8 January is the last of five days, and shows on the Monday after the sixth.
    test('a date moved by hand past the end still takes a later end', async () => {
        const o = await organizer();
        const { id } = await series(o, { rrule: 'FREQ=DAILY;COUNT=5' });
        const monday = { startTime: new Date('2027-01-11T09:00:00Z'), endTime: new Date('2027-01-11T10:00:00Z') };
        await update(o, id, { scope: 'this', occurrence: '2027-01-08', ...monday });
        await update(o, id, { scope: 'all', occurrence: '2027-01-08', ...monday, rrule: 'FREQ=DAILY;COUNT=6' });
        expect((await days(o)).slice(-3)).toEqual(['2027-01-07', '2027-01-09', '2027-01-11']);
    });

    test.each<[string, string, RecurrenceScope]>([
        ['that takes too many days to count', 'FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR;COUNT=3000', 'all'],
        ['that names no day', 'FREQ=WEEKLY;BYDAY=TH;BYSETPOS=2', 'this-and-following'],
        ['with the same days, too many times', 'FREQ=WEEKLY;BYDAY=MO;COUNT=3651', 'all'],
    ])('a rule %s is refused and writes nothing', async (_, rrule, scope) => {
        const o = await organizer();
        const { id, etag } = await series(o);
        expect(await refusal(update(o, id, { scope, occurrence: '2027-01-18', rrule }))).toEqual({
            status: 400,
            message: "This event can't repeat like that. Repeat it fewer times or on other days.",
        });
        expect(storedEvents(o.calendar, o.calendarId).map((row) => row.etag)).toEqual([etag]);
    });

    // No write stores such a series any more, so it is handed to the edit as its row reads.
    test('a rule an older version stored past the limits still takes a new time, but no other day', () => {
        const old = seriesMaster({
            startTime: new Date('2027-01-04T09:00:00Z'),
            endTime: new Date('2027-01-04T10:00:00Z'),
            allDay: false,
            rrule: 'FREQ=DAILY;COUNT=5000',
            timezone: TZ,
        });
        const ctx = { now: new Date(0), actorIsOrganizer: true };
        const startAt = (startTime: Date) => {
            const typed = { startTime, rrule: old.rrule };
            return editSeries(buildResource([old]), { master: old, dates: [] }, 'all', null, typed, ctx);
        };
        const startTime = new Date('2027-01-04T10:00:00Z');
        expect(startAt(startTime).edits?.get(null)).toMatchObject({ patch: { startTime } });
        expect(() => startAt(new Date('2027-01-05T09:00:00Z'))).toThrow('This event repeats on fixed days.');
    });

    // Daily since 1995 is more dates than an edit works out, so it may count only those near the edited ones.
    test('a rule that ends before an edited date drops it, however old the series', async () => {
        const o = await organizer();
        const { id } = await series(o, {
            startTime: new Date('1995-01-01T09:00:00Z'),
            endTime: new Date('1995-01-01T10:00:00Z'),
            rrule: 'FREQ=DAILY',
        });
        await update(o, id, { scope: 'this', occurrence: '2027-03-02', title: 'Renamed' });
        await update(o, id, { scope: 'all', occurrence: '2027-03-01', rrule: 'FREQ=DAILY;UNTIL=20270301' });
        expect((await shown(o)).at(-1)).toBe('03-01T09:00 Weekly');
    });

    // Mondays from 4 January, with 18 January renamed and 25 January deleted. The picked end is the one that counts.
    test.each([
        ['no end', '', ';COUNT=4'],
        ['a number of times', ';COUNT=8', ';COUNT=4'],
        ['a last day', ';UNTIL=20270222T225959Z', ';UNTIL=20270127'],
    ])('Tuesdays picked for a date moved to Tuesday take a series with %s along', async (_, stored, end) => {
        const o = await organizer();
        const { id } = await series(o, { rrule: `FREQ=WEEKLY;BYDAY=MO${stored}` });
        await update(o, id, { scope: 'this', occurrence: '2027-01-18', title: 'Renamed' });
        await remove(o, id, 'this', '2027-01-25');
        const typed = { startTime: new Date('2027-01-12T09:00:00Z'), endTime: new Date('2027-01-12T10:00:00Z') };
        await update(o, id, { scope: 'all', occurrence: '2027-01-11', ...typed, rrule: `FREQ=WEEKLY;BYDAY=TU${end}` });
        expect(await shown(o)).toEqual(['01-05T09:00 Weekly', '01-12T09:00 Weekly', '01-19T09:00 Renamed']);
    });

    // A rule that names no day repeats on its start's, so the day it means moves with the series.
    test.each<[string, string, RecurrenceScope, string[], string]>([
        ['monthly', 'FREQ=MONTHLY', 'all', ['2027-01-24', '2027-02-24', '2027-02-26', '2027-04-24'], '2027-04-26'],
        [
            'monthly, and the dates after it',
            'FREQ=MONTHLY',
            'this-and-following',
            ['2027-01-24', '2027-02-24', '2027-02-26', '2027-04-24'],
            '2027-04-26',
        ],
        ['yearly', 'FREQ=YEARLY', 'all', ['2027-01-24', '2028-01-24', '2028-01-26', '2029-01-24'], '2029-01-26'],
    ])('a rule that names no day, sent with another end, takes the edits along: %s', async (...row) => {
        const [, rule, scope, [start, occurrence, moved, edited], expected] = row;
        const o = await organizer();
        const at = (day: string) => ({
            startTime: new Date(`${day}T09:00:00Z`),
            endTime: new Date(`${day}T10:00:00Z`),
        });
        const { id } = await series(o, { ...at(start), rrule: rule });
        await update(o, id, { scope: 'this', occurrence: edited, title: 'Renamed' });
        await update(o, id, { scope, occurrence, ...at(moved), rrule: `${rule};UNTIL=20291231` });
        const renamed = findOrFail(storedEvents(o.calendar, o.calendarId), (event) => event.title === 'Renamed');
        expect(renamed.recurrenceDate).toBe(expected);
        const { startTime, rrule } = await master(o, renamed.uid);
        expect([startTime.getUTCDate(), rrule]).toEqual([26, `${rule};UNTIL=20291231T225959Z`]);
    });

    test('"Weekly on Tuesday" takes a weekly series that names no day along to Tuesday', async () => {
        const o = await organizer();
        const { id } = await series(o, { rrule: 'FREQ=WEEKLY' });
        await update(o, id, { scope: 'this', occurrence: '2027-01-18', title: 'Renamed' });
        const typed = { startTime: new Date('2027-01-12T09:00:00Z'), endTime: new Date('2027-01-12T10:00:00Z') };
        const rrule = 'FREQ=WEEKLY;BYDAY=TU;COUNT=3';
        await update(o, id, { scope: 'all', occurrence: '2027-01-11', ...typed, rrule });
        expect(await shown(o)).toEqual(['01-05T09:00 Weekly', '01-12T09:00 Weekly', '01-19T09:00 Renamed']);
    });

    // 18 January was moved to 25 January, in a week the rule skips. The picked rule states its parts in another order.
    test('another end alone moves nothing, from a date moved by hand too', async () => {
        const o = await organizer();
        const { id } = await series(o, { rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO' });
        const later = { startTime: new Date('2027-01-25T09:00:00Z'), endTime: new Date('2027-01-25T10:00:00Z') };
        await update(o, id, { scope: 'this', occurrence: '2027-01-18', title: 'Moved', ...later });
        const rrule = 'FREQ=WEEKLY;BYDAY=MO;COUNT=3;INTERVAL=2';
        await update(o, id, { scope: 'all', occurrence: '2027-01-18', rrule });
        expect(await shown(o)).toEqual(['01-04T09:00 Weekly', '01-25T09:00 Moved', '02-01T09:00 Weekly']);
    });

    // The file starts the series on Monday 4 January, in the week of its first skipped Sunday.
    test('another end alone keeps the weeks of a series imported with a start before its first date', async () => {
        const o = await organizer();
        const { id } = await importedSeries(o, 'FREQ=WEEKLY;INTERVAL=2;BYDAY=SU;WKST=SU', []);
        const rrule = 'FREQ=WEEKLY;INTERVAL=2;BYDAY=SU;WKST=SU;COUNT=3';
        await update(o, id, { scope: 'all', occurrence: '2027-01-17', rrule });
        expect(await days(o)).toEqual(['2027-01-17', '2027-01-31', '2027-02-14']);
    });

    test('a new day of the month picked with its date keeps the months the rule skips', async () => {
        const o = await organizer();
        const { id } = await series(o, {
            startTime: new Date('2027-01-01T09:00:00Z'),
            endTime: new Date('2027-01-01T10:00:00Z'),
            rrule: 'FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=1',
        });
        await update(o, id, {
            scope: 'all',
            occurrence: '2027-03-01',
            startTime: new Date('2027-02-26T09:00:00Z'),
            endTime: new Date('2027-02-26T10:00:00Z'),
            rrule: 'FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=26',
        });
        expect((await days(o)).slice(0, 2)).toEqual(['2026-12-26', '2027-02-26']);
    });

    test('a rule that drops Monday drops a deleted Monday, not the Tuesday after it', async () => {
        const o = await organizer();
        const { id } = await series(o, { rrule: 'FREQ=WEEKLY;BYDAY=MO,TU;COUNT=6' });
        await update(o, id, { scope: 'this', occurrence: '2027-01-11', status: 'cancelled' });
        await update(o, id, { scope: 'all', rrule: 'FREQ=WEEKLY;BYDAY=TU;COUNT=3' });
        expect(await days(o)).toEqual(['2027-01-05', '2027-01-12', '2027-01-19']);
    });

    test('picked with a new time, the dates that stay are filed under it', async () => {
        const o = await organizer();
        const { id } = await editedSeries(o);
        const typed = { startTime: new Date('2027-01-11T10:00:00Z'), endTime: new Date('2027-01-11T11:00:00Z') };
        const rrule = 'FREQ=WEEKLY;BYDAY=MO,WE;COUNT=16';
        await update(o, id, { scope: 'all', occurrence: '2027-01-11', ...typed, rrule });
        expect(await files(o, 'EXDATE', 'RECURRENCE-ID')).toEqual([
            [
                `EXDATE;TZID=${TZ}:20270208T110000`,
                `RECURRENCE-ID;TZID=${TZ}:20270118T110000`,
                `RECURRENCE-ID;TZID=${TZ}:20270201T110000`,
            ],
        ]);
    });

    test('from an all-day edited date of a timed series, the last day picked is still there', async () => {
        const o = await organizer();
        const { id } = await thursdays(o);
        const whole = { startTime: new Date('2026-12-10T00:00:00Z'), endTime: new Date('2026-12-11T00:00:00Z') };
        await update(o, id, { scope: 'this', occurrence: '2026-12-10', ...whole, allDay: true });
        const rrule = 'FREQ=WEEKLY;BYDAY=TH;UNTIL=20270107';
        await update(o, id, { scope: 'all', occurrence: '2026-12-10', rrule });
        const dates = await days(o);
        expect([dates.length, dates.at(-1)]).toEqual([6, '2027-01-07']);
    });
});

test('a series that turns all-day and back keeps its rule and its last day', async () => {
    const o = await organizer();
    const { id } = await thursdays(o, { rrule: 'FREQ=DAILY;UNTIL=20261206T045959Z' });
    await update(o, id, { scope: 'all', ...ALL_DAY });
    expect(await days(o)).toEqual(['2026-12-03 all day', '2026-12-04 all day', '2026-12-05 all day']);
    await update(o, id, {
        scope: 'all',
        startTime: new Date('2026-12-03T15:00:00Z'),
        endTime: new Date('2026-12-03T16:00:00Z'),
        allDay: false,
        timezone: NEW_YORK,
    });
    expect(await days(o)).toEqual(['2026-12-03', '2026-12-04', '2026-12-05']);
});

// The lines a series' file holds for its other dates, the zone's own rules aside. An event that doesn't repeat holds none.
const REPEATS = ['BEGIN:VEVENT', 'RRULE:FREQ=WEEKLY', 'RDATE', 'EXDATE', 'X-EIGEN-EXDATE', 'RECURRENCE-ID'];

describe('"Does not repeat" on a whole series', () => {
    test.each([
        ['a later date', '2027-01-25', '01-25T09:00 Weekly'],
        ['an edited date', '2027-02-01', '02-01T14:00 Moved'],
        ['no date', undefined, '01-04T09:00 Weekly'],
    ])('from %s leaves that date alone, as it shows, under the series', async (_, occurrence, line) => {
        const o = await organizer();
        const old = await editedSeries(o);
        const saved = await update(o, old.id, { scope: 'all', occurrence, rrule: null });
        expect(await shown(o)).toEqual([line]);
        expect([saved.id, saved.uid, saved.rrule]).toEqual([old.id, old.uid, null]);
        expect(await files(o, ...REPEATS)).toEqual([['BEGIN:VEVENT']]);
    });

    test.each([
        ['a plain date', '2027-01-25'],
        ['an edited date', '2027-01-18'],
    ])('from %s with a new title, time and color in the same save, the date takes them', async (_, occurrence) => {
        const o = await organizer();
        const { id } = await editedSeries(o);
        await update(o, id, {
            scope: 'all',
            occurrence,
            title: 'Once',
            startTime: new Date(`${occurrence}T11:00:00Z`),
            endTime: new Date(`${occurrence}T13:00:00Z`),
            rrule: null,
            data: { color: '#ff0000' },
        });
        expect(await shown(o)).toEqual([`${occurrence.slice(5)}T11:00 Once`]);
        const [row] = storedEvents(o.calendar, o.calendarId);
        expect([row.endTime.toISOString(), row.data?.color]).toEqual([`${occurrence}T13:00:00.000Z`, '#ff0000']);
    });

    test.each([
        [
            'an all-day series',
            {
                startTime: new Date('2027-01-04T00:00:00Z'),
                endTime: new Date('2027-01-05T00:00:00Z'),
                allDay: true,
                timezone: null,
            },
            '2027-01-18',
            ['Mon all day'],
            '01-18T00:00 Weekly',
        ],
        [
            'a date past the clock change',
            { rrule: 'FREQ=WEEKLY;BYDAY=MO' },
            '2027-03-29',
            ['Mon 10:00'],
            '03-29T08:00 Weekly',
        ],
    ] as const)('%s keeps the date where it was', async (_, created, occurrence, clock, line) => {
        const o = await organizer();
        const { id } = await series(o, created);
        await update(o, id, { scope: 'all', occurrence, rrule: null });
        expect(await clocks(o)).toEqual([...clock]);
        expect(await shown(o)).toEqual([line]);
    });

    test('an RDATE goes with the rule', async () => {
        const o = await organizer();
        const body = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'PRODID:-//x//x//EN',
            'BEGIN:VEVENT',
            'UID:rdate-once@eigen',
            'DTSTAMP:20261201T000000Z',
            `DTSTART;TZID=${TZ}:20270104T100000`,
            `DTEND;TZID=${TZ}:20270104T110000`,
            'RRULE:FREQ=WEEKLY;COUNT=8',
            `RDATE;TZID=${TZ}:20270107T100000`,
            'SUMMARY:Weekly',
            'END:VEVENT',
            'END:VCALENDAR',
            '',
        ].join('\r\n');
        expect((await putResource(o.calendar, o.calendarId, 'rdate-once.ics', body)).ok).toBe(true);
        const { id } = await master(o);
        await update(o, id, { scope: 'all', occurrence: '2027-01-11', rrule: null });
        expect(await shown(o)).toEqual(['01-11T09:00 Weekly']);
        expect(await files(o, ...REPEATS)).toEqual([['BEGIN:VEVENT']]);
    });

    test('a series whose rule the index cannot expand keeps it', async () => {
        const o = await organizer();
        const body = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'PRODID:-//x//x//EN',
            'BEGIN:VEVENT',
            'UID:hourly@eigen',
            'DTSTAMP:20261201T000000Z',
            'DTSTART:20270104T090000Z',
            'DTEND:20270104T093000Z',
            'RRULE:FREQ=HOURLY;COUNT=10',
            'SUMMARY:Hourly',
            'END:VEVENT',
            'END:VCALENDAR',
            '',
        ].join('\r\n');
        expect((await putResource(o.calendar, o.calendarId, 'hourly.ics', body)).ok).toBe(true);
        const { id } = await master(o);
        await update(o, id, { scope: 'all', title: 'Renamed', rrule: null });
        expect(await files(o, 'SUMMARY', 'RRULE:FREQ=HOURLY')).toEqual([
            ['RRULE:FREQ=HOURLY;COUNT=10', 'SUMMARY:Renamed'],
        ]);
    });

    test('an event that does not repeat is left as it was', async () => {
        const o = await organizer();
        const { id, etag } = await series(o, { rrule: null });
        const saved = await update(o, id, { scope: 'all', rrule: null });
        expect(saved.etag).toBe(etag);
    });
});

describe('Deleting dates of a series', () => {
    test.each(KINDS)('this date: %s goes, and only it', async (_, key) => {
        const o = await organizer();
        const { id } = await editedSeries(o);
        await remove(o, id, 'this', key);
        expect(await shown(o)).toEqual(EDITED.toSpliced(LINE[key], 1));
    });

    test('this date: a cancelled date stays gone and nothing is written', async () => {
        const o = await organizer();
        const before = await editedSeries(o);
        await remove(o, before.id, 'this', '2027-02-08');
        expect((await master(o)).etag).toBe(before.etag);
    });

    test.each([...KINDS, ['a cancelled date', '2027-02-08']] as const)(
        'this and following: from %s, the dates before it stay',
        async (_, key) => {
            const o = await organizer();
            const { id } = await editedSeries(o);
            await remove(o, id, 'this-and-following', key);
            expect(await shown(o)).toEqual(EDITED.filter((line) => line < key.slice(5)));
            if (key === '2027-01-04') expect(storedEvents(o.calendar, o.calendarId)).toEqual([]);
        },
    );

    test('this and following leaves no edited or cancelled date from the cut on in the file', async () => {
        const o = await organizer();
        const { id } = await editedSeries(o);
        await remove(o, id, 'this-and-following', '2027-01-25');
        expect(await files(o, 'RRULE:FREQ=WEEKLY', 'RECURRENCE-ID', 'EXDATE')).toEqual([
            [
                'RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20270124T225959Z',
                'RECURRENCE-ID;TZID=Europe/Amsterdam:20270118T100000',
            ],
        ]);
    });

    test.each(KINDS)('all: from %s, the whole series goes', async (_, key) => {
        const o = await organizer();
        const { id } = await editedSeries(o);
        await remove(o, id, 'all', key);
        expect(storedEvents(o.calendar, o.calendarId)).toEqual([]);
    });
});

describe('Splitting a series at a date', () => {
    test('a COUNT series keeps its eight dates, and the later edited and cancelled dates move to the new series', async () => {
        const o = await organizer();
        const old = await editedSeries(o);
        const created = await update(o, old.id, {
            scope: 'this-and-following',
            occurrence: '2027-01-11',
            title: 'Later',
        });

        expect(await shown(o)).toEqual([
            '01-04T09:00 Weekly',
            '01-11T09:00 Later',
            '01-18T09:00 Renamed',
            '01-25T09:00 Later',
            '02-01T14:00 Moved',
            '02-15T09:00 Later',
            '02-22T09:00 Later',
        ]);
        expect(await files(o, 'RRULE:FREQ=WEEKLY', 'RECURRENCE-ID', 'EXDATE')).toEqual([
            [
                'EXDATE;TZID=Europe/Amsterdam:20270208T100000',
                'RRULE:FREQ=WEEKLY;COUNT=7;BYDAY=MO',
                'RECURRENCE-ID;TZID=Europe/Amsterdam:20270118T100000',
                'RECURRENCE-ID;TZID=Europe/Amsterdam:20270201T100000',
            ],
            ['RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20270110T225959Z'],
        ]);
        // The new series is a series of its own: its UID, its rows and its cancelled date's row are new.
        expect(created.uid).not.toBe(old.uid);
        const rows = storedEvents(o.calendar, o.calendarId);
        const oldIds = new Set([old.id, ...rows.filter((r) => r.uid === old.uid).map((r) => r.id)]);
        const newRows = rows.filter((row) => row.uid === created.uid);
        expect(newRows.map((row) => row.recurrenceDate ?? 'series').toSorted()).toEqual([
            '2027-01-18',
            '2027-02-01',
            '2027-02-08',
            'series',
        ]);
        expect(newRows.filter((row) => oldIds.has(row.id))).toEqual([]);
        expect(created.id).toBe((await master(o, created.uid)).id);
    });

    test('an UNTIL series ends where it ended, and the old one ends before the cut', async () => {
        const o = await organizer();
        const { id } = await series(o, { rrule: 'FREQ=WEEKLY;BYDAY=MO;UNTIL=20270222T225959Z' });
        await update(o, id, { scope: 'this-and-following', occurrence: '2027-02-01', title: 'Later' });
        expect(await shown(o)).toEqual([
            '01-04T09:00 Weekly',
            '01-11T09:00 Weekly',
            '01-18T09:00 Weekly',
            '01-25T09:00 Weekly',
            '02-01T09:00 Later',
            '02-08T09:00 Later',
            '02-15T09:00 Later',
            '02-22T09:00 Later',
        ]);
    });

    test('an all-day COUNT series keeps its last date and stays all-day', async () => {
        const o = await organizer();
        const { id } = await series(o, { ...ALL_DAY, rrule: 'FREQ=WEEKLY;BYDAY=TH;COUNT=4' });
        const friday = { startTime: new Date('2026-12-18T00:00:00Z'), endTime: new Date('2026-12-19T00:00:00Z') };
        await update(o, id, { scope: 'this-and-following', occurrence: '2026-12-17', ...friday });
        expect(await days(o)).toEqual([
            '2026-12-03 all day',
            '2026-12-10 all day',
            '2026-12-18 all day',
            '2026-12-25 all day',
        ]);
        expect(await files(o, 'DTSTART', 'RRULE')).toEqual([
            ['DTSTART;VALUE=DATE:20261203', 'RRULE:FREQ=WEEKLY;BYDAY=TH;UNTIL=20261216'],
            ['DTSTART;VALUE=DATE:20261218', 'RRULE:FREQ=WEEKLY;COUNT=2;BYDAY=FR'],
        ]);
    });

    test('an RDATE stays in the old file alone', async () => {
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
            'RRULE:FREQ=WEEKLY;COUNT=8',
            `RDATE;TZID=${TZ}:20270107T100000`,
            'SUMMARY:Weekly',
            'END:VEVENT',
            'END:VCALENDAR',
            '',
        ].join('\r\n');
        expect((await putResource(o.calendar, o.calendarId, 'rdate.ics', body)).ok).toBe(true);
        const { id } = await master(o);
        await update(o, id, { scope: 'this-and-following', occurrence: '2027-01-18', title: 'Later' });
        expect(await files(o, 'RDATE')).toEqual([[], [`RDATE;TZID=${TZ}:20270107T100000`]]);
    });

    test('an edited date between two dates of a rule that goes on splits the series there', async () => {
        const o = await organizer();
        const { id } = await importedSeries(o, 'FREQ=WEEKLY;BYDAY=MO;COUNT=5', ['20270120']);
        await update(o, id, { scope: 'this-and-following', occurrence: '2027-01-20', title: 'Later' });
        expect(await shown(o)).toEqual([
            '01-04T09:00 Weekly',
            '01-11T09:00 Weekly',
            '01-18T09:00 Weekly',
            '01-20T09:00 Later',
            '01-25T09:00 Later',
            '02-01T09:00 Later',
        ]);
    });

    test('an endless series goes on in the new one', async () => {
        const o = await organizer();
        const { id } = await series(o, { rrule: 'FREQ=WEEKLY;BYDAY=MO' });
        await update(o, id, { scope: 'this-and-following', occurrence: '2027-03-15', title: 'Later' });
        const dates = await shown(o);
        expect(dates.filter((line) => line.endsWith('Weekly'))).toHaveLength(10);
        expect(dates.filter((line) => line.endsWith('Later'))).toEqual([
            '03-15T09:00 Later',
            '03-22T09:00 Later',
            '03-29T08:00 Later',
        ]);
        expect((await files(o, 'RRULE:FREQ=WEEKLY')).flat()).toContain('RRULE:FREQ=WEEKLY;BYDAY=MO');
    });

    test('a new time, day and rule in one save move the later dates with the new series', async () => {
        const o = await organizer();
        const { id } = await editedSeries(o);
        await update(o, id, {
            scope: 'this-and-following',
            occurrence: '2027-01-18',
            startTime: new Date('2027-01-20T10:00:00Z'),
            endTime: new Date('2027-01-20T11:00:00Z'),
            rrule: 'FREQ=WEEKLY;BYDAY=WE;COUNT=3',
        });
        expect(await shown(o)).toEqual([
            '01-04T09:00 Weekly',
            '01-11T09:00 Weekly',
            '01-20T10:00 Renamed',
            '01-27T10:00 Weekly',
            '02-03T14:00 Moved',
        ]);
    });

    test('a new day with the rule kept moves the rule and keeps what is left of its count', async () => {
        const o = await organizer();
        const { id } = await editedSeries(o);
        await update(o, id, {
            scope: 'this-and-following',
            occurrence: '2027-01-25',
            startTime: new Date('2027-01-27T09:00:00Z'),
            endTime: new Date('2027-01-27T10:00:00Z'),
        });
        expect(await shown(o)).toEqual([
            '01-04T09:00 Weekly',
            '01-11T09:00 Weekly',
            '01-18T09:00 Renamed',
            '01-27T09:00 Weekly',
            '02-03T14:00 Moved',
            '02-17T09:00 Weekly',
            '02-24T09:00 Weekly',
        ]);
    });

    test('a series as old as 1900 keeps what is left of its count', async () => {
        const o = await organizer();
        const { id } = await series(o, {
            startTime: new Date('1900-01-04T09:00:00Z'),
            endTime: new Date('1900-01-04T10:00:00Z'),
            rrule: 'FREQ=YEARLY;COUNT=130',
        });
        await update(o, id, { scope: 'this-and-following', occurrence: '2027-01-04', title: 'Later' });
        const rules = storedEvents(o.calendar, o.calendarId).map((row) => row.rrule);
        expect(rules).toContain('FREQ=YEARLY;COUNT=3');
    });

    test('with "Does not repeat" the new series is one date, and the later edited and cancelled dates go', async () => {
        const o = await organizer();
        const old = await editedSeries(o);
        const created = await update(o, old.id, {
            scope: 'this-and-following',
            occurrence: '2027-01-25',
            title: 'Once',
            startTime: new Date('2027-01-25T09:00:00Z'),
            endTime: new Date('2027-01-25T10:00:00Z'),
            rrule: null,
        });
        expect(await shown(o)).toEqual([
            '01-04T09:00 Weekly',
            '01-11T09:00 Weekly',
            '01-18T09:00 Renamed',
            '01-25T09:00 Once',
        ]);
        expect(created.uid).not.toBe(old.uid);
        expect(created.rrule).toBeNull();
        expect(await files(o, 'RRULE:FREQ=WEEKLY', 'RECURRENCE-ID', 'EXDATE')).toEqual([
            [],
            ['RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20270124T225959Z', `RECURRENCE-ID;TZID=${TZ}:20270118T100000`],
        ]);
    });

    test('from the first date it edits the whole series in its own file', async () => {
        const o = await organizer();
        const old = await editedSeries(o);
        const saved = await update(o, old.id, {
            scope: 'this-and-following',
            occurrence: '2027-01-04',
            title: 'Changed',
        });
        expect(saved.uid).toBe(old.uid);
        expect(await shown(o)).toEqual(retitled(EDITED, (i) => EDITED[i].endsWith('Weekly')));
        expect(await files(o, 'UID')).toHaveLength(1);
    });
});

describe.each([['COUNT=3'], ['UNTIL=20270118T225959Z']])('An edited date after the end of a series with %s', (end) => {
    const RULE = `FREQ=WEEKLY;${end}`;
    const DATES = ['01-04T09:00 Weekly', '01-11T09:00 Weekly', '01-18T09:00 Weekly'];

    test.each([
        ['no rule', undefined],
        ["the series' own rule", RULE],
        ['"Does not repeat"', null],
    ])('this and following with %s edits that date alone, and the series keeps its end', async (_, rrule) => {
        const o = await organizer();
        const { id } = await importedSeries(o, RULE, ['20270208', '20270215']);
        await update(o, id, { scope: 'this-and-following', occurrence: '2027-02-08', title: 'Later', rrule });
        expect(await shown(o)).toEqual([...DATES, '02-08T09:00 Later', '02-15T09:00 Extra']);
        expect(await files(o, 'RRULE:FREQ=WEEKLY')).toEqual([[`RRULE:${RULE}`]]);
    });

    test('deleting this and following takes every edited date from there on, and the series keeps its end', async () => {
        const o = await organizer();
        const { id } = await importedSeries(o, RULE, ['20270208', '20270215']);
        await remove(o, id, 'this-and-following', '2027-02-08');
        expect(await shown(o)).toEqual(DATES);
        expect(await files(o, 'RRULE:FREQ=WEEKLY')).toEqual([[`RRULE:${RULE}`]]);
    });

    test('a rule picked at this and following starts a new series there, and the old one keeps its end', async () => {
        const o = await organizer();
        const { id } = await importedSeries(o, RULE, ['20270208']);
        await update(o, id, {
            scope: 'this-and-following',
            occurrence: '2027-02-08',
            title: 'Later',
            rrule: 'FREQ=WEEKLY;COUNT=2',
        });
        expect(await shown(o)).toEqual([...DATES, '02-08T09:00 Later', '02-15T09:00 Later']);
        expect(await files(o, 'RRULE:FREQ=WEEKLY')).toEqual([['RRULE:FREQ=WEEKLY;COUNT=2'], [`RRULE:${RULE}`]]);
    });
});

describe('What a scoped write refuses', () => {
    test('a length that takes an edited date past the year 9999, and the date stays', async () => {
        const o = await organizer();
        const day = (from: string, to: string) => ({
            startTime: new Date(`${from}T00:00:00Z`),
            endTime: new Date(`${to}T00:00:00Z`),
        });
        const { id } = await series(o, { ...day('2027-01-04', '2027-01-05'), allDay: true, timezone: null });
        await update(o, id, { scope: 'this', occurrence: '2027-01-18', title: 'Renamed' });
        const before = await shown(o);
        expect(await statusOf(update(o, id, { scope: 'all', ...day('2027-01-04', '9999-12-31') }))).toBe(400);
        expect(await shown(o)).toEqual(before);
    });

    test('an edited date typed past the year 9999 with another rule, and the date stays', async () => {
        const o = await organizer();
        const { id } = await series(o, { rrule: 'FREQ=WEEKLY;BYDAY=MO' });
        await update(o, id, { scope: 'this', occurrence: '2027-01-11', title: 'Renamed' });
        const { etag } = await master(o);
        const far = { startTime: new Date(Date.UTC(20000, 0, 1, 9)), endTime: new Date(Date.UTC(20000, 0, 1, 10)) };
        const edit = { scope: 'all' as const, occurrence: '2027-01-11', ...far, rrule: 'FREQ=DAILY' };
        expect(await statusOf(update(o, id, edit))).toBe(400);
        expect((await master(o)).etag).toBe(etag);
        expect(await shown(o)).toContain('01-11T09:00 Renamed');
    });

    test.each(['this', 'this-and-following', 'all'] as const)(
        '%s: a date the series does not hold is a 404, and an edited date named by its own id a 400',
        async (scope) => {
            const o = await organizer();
            const { id } = await editedSeries(o);
            const renamed = findOrFail(storedEvents(o.calendar, o.calendarId), (row) => row.title === 'Renamed');
            expect(await statusOf(update(o, id, { scope, occurrence: '2027-01-05', title: 'X' }))).toBe(404);
            expect(await statusOf(remove(o, id, scope, '2027-01-05'))).toBe(404);
            expect(await statusOf(update(o, renamed.id, { scope, occurrence: '2027-01-18', title: 'X' }))).toBe(400);
            expect(await statusOf(remove(o, renamed.id, scope, '2027-01-18'))).toBe(400);
            expect(await shown(o)).toEqual(EDITED);
        },
    );

    test('a date far past the end of a COUNT series is a 404 and writes nothing', async () => {
        const o = await organizer();
        const opened = await series(o);
        expect(await statusOf(update(o, opened.id, { scope: 'this', occurrence: '9998-01-04', title: 'X' }))).toBe(404);
        expect(await statusOf(remove(o, opened.id, 'this', '9998-01-04'))).toBe(404);
        expect((await master(o)).etag).toBe(opened.etag);
    });

    test.each(['this', 'this-and-following', 'all'] as const)(
        '%s: a stale etag is a 412 and writes nothing',
        async (scope) => {
            const o = await organizer();
            const opened = await editedSeries(o);
            await update(o, opened.id, { scope: 'this', occurrence: '2027-01-25', description: 'elsewhere' });
            const rows = storedEvents(o.calendar, o.calendarId).length;
            const stale = opened.etag;
            const edit = { scope, occurrence: '2027-01-11', title: 'X' };
            expect(await statusOf(update(o, opened.id, edit, stale))).toBe(412);
            expect(await statusOf(remove(o, opened.id, scope, '2027-01-11', stale))).toBe(412);
            expect(await shown(o)).toEqual(EDITED);
            expect(storedEvents(o.calendar, o.calendarId)).toHaveLength(rows);
        },
    );
});

// A range read stops at 500 dates of one event, and an edit may not.
test('an edit past the 500th date of a daily series splits it there, and its count adds up', async () => {
    const o = await organizer();
    const { id } = await series(o, { rrule: 'FREQ=DAILY;COUNT=1000' });
    await update(o, id, { scope: 'this-and-following', occurrence: '2028-08-26', title: 'Later' });
    expect(await files(o, 'RRULE:FREQ=DAILY')).toEqual([
        ['RRULE:FREQ=DAILY;COUNT=400'],
        ['RRULE:FREQ=DAILY;UNTIL=20280825T215959Z'],
    ]);
});
