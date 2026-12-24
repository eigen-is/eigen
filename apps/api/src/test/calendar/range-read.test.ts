import { Database } from 'bun:sqlite';
import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { occurrencesOf } from '@workspace/lib/calendar/calendar-utils';
import type { CalendarEventOccurrence } from '@workspace/lib/types/calendar';
import { sql } from 'drizzle-orm';
import { RRule } from 'rrule';
import type { Calendar } from '../../lib/calendar/calendar';
import { DAY_MS } from '../../lib/ical/wall-clock';
import { defaultCalendarId, makeCalendar, putResource } from '../calendar-test-helpers';
import { vcal } from '../ics-test-helpers';

const ev = (uid: string, lines: string[]): string[] => [
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `SUMMARY:${uid}`,
    ...lines,
    'END:VEVENT',
];

// Every shape a month view draws: single, multi-day and all-day events, open, ended and counted series in zones on both
// sides of UTC, an EXDATE, overrides moved into the window and past their series' end, and a second calendar.
const HOME: Record<string, string[][]> = {
    single: [ev('single', ['DTSTART:20260310T090000Z', 'DTEND:20260310T100000Z'])],
    multiday: [ev('multiday', ['DTSTART:20260226T120000Z', 'DTEND:20260302T120000Z'])],
    allday: [ev('allday', ['DTSTART;VALUE=DATE:20260315', 'DTEND;VALUE=DATE:20260316'])],
    amsterdam: [
        ev('amsterdam', [
            'DTSTART;TZID=Europe/Amsterdam:20250106T090000',
            'DTEND;TZID=Europe/Amsterdam:20250106T100000',
            'RRULE:FREQ=WEEKLY;BYDAY=MO',
            'EXDATE;TZID=Europe/Amsterdam:20260309T090000',
        ]),
        ev('amsterdam', [
            'RECURRENCE-ID;TZID=Europe/Amsterdam:20260316T090000',
            'DTSTART;TZID=Europe/Amsterdam:20260317T140000',
            'DTEND;TZID=Europe/Amsterdam:20260317T150000',
        ]),
    ],
    ended: [ev('ended', ['DTSTART:20250101T080000Z', 'DTEND:20250101T090000Z', 'RRULE:FREQ=DAILY;UNTIL=20250201'])],
    newyork: [
        ev('newyork', [
            'DTSTART;TZID=America/New_York:20260105T190000',
            'DURATION:PT2H',
            'RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20260317T035959Z',
        ]),
    ],
    lastweekday: [
        ev('lastweekday', [
            'DTSTART:20250131T170000Z',
            'DTEND:20250131T180000Z',
            'RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1;COUNT=14',
        ]),
    ],
    auckland: [
        ev('auckland', [
            'DTSTART;TZID=Pacific/Auckland:20251201T080000',
            'DTEND;TZID=Pacific/Auckland:20251201T090000',
            'RRULE:FREQ=WEEKLY;UNTIL=20260222T190000Z',
        ]),
        ev('auckland', [
            'RECURRENCE-ID;TZID=Pacific/Auckland:20260223T080000',
            'DTSTART;TZID=Pacific/Auckland:20260320T080000',
            'DTEND;TZID=Pacific/Auckland:20260320T090000',
        ]),
        ev('auckland', [
            'RECURRENCE-ID;TZID=Pacific/Auckland:20251208T080000',
            'DTSTART;TZID=Pacific/Auckland:20260305T120000',
            'DTEND;TZID=Pacific/Auckland:20260305T130000',
        ]),
    ],
    birthday: [ev('birthday', ['DTSTART;VALUE=DATE:20200307', 'RRULE:FREQ=YEARLY;COUNT=10'])],
    retreat: [
        ev('retreat', ['DTSTART:20260126T100000Z', 'DTEND:20260129T100000Z', 'RRULE:FREQ=WEEKLY;COUNT=6']),
        ev('retreat', ['RECURRENCE-ID:20260223T100000Z', 'DTSTART:20260420T100000Z', 'DTEND:20260423T100000Z']),
    ],
};
const WORK: Record<string, string[][]> = {
    nightly: [ev('nightly', ['DTSTART:20260331T220000Z', 'DTEND:20260331T230000Z', 'RRULE:FREQ=DAILY;COUNT=3'])],
    review: [ev('review', ['DTSTART:20260304T130000Z', 'DTEND:20260304T140000Z'])],
    sydney: [
        ev('sydney', [
            'DTSTART;TZID=Australia/Sydney:20260302T080000',
            'DTEND;TZID=Australia/Sydney:20260302T090000',
            'RRULE:FREQ=WEEKLY;COUNT=3',
        ]),
        ev('sydney', [
            'RECURRENCE-ID;TZID=Australia/Sydney:20260309T080000',
            'DTSTART;TZID=Australia/Sydney:20260325T080000',
            'DTEND;TZID=Australia/Sydney:20260325T090000',
        ]),
    ],
    late: [
        ev('late', [
            'DTSTART;TZID=America/New_York:20260223T233000',
            'DTEND;TZID=America/New_York:20260223T235900',
            'RRULE:FREQ=WEEKLY;COUNT=4',
        ]),
        ev('late', [
            'RECURRENCE-ID;TZID=America/New_York:20260302T233000',
            'DTSTART;TZID=America/New_York:20260310T120000',
            'DTEND;TZID=America/New_York:20260310T130000',
        ]),
    ],
};

async function seeded(): Promise<{ calendar: Calendar; calendarIds: string[] }> {
    const harness = await makeCalendar();
    const calendar = harness.instance;
    const home = await defaultCalendarId(harness);
    const work = (await calendar.createCalendar({ name: 'Work' })).id;
    for (const [calendarId, resources] of [
        [home, HOME],
        [work, WORK],
    ] as const) {
        for (const [name, blocks] of Object.entries(resources)) {
            expect((await putResource(calendar, calendarId, `${name}.ics`, vcal(...blocks))).ok).toBe(true);
        }
    }
    return { calendar, calendarIds: [home, work] };
}

const drawn = (occurrences: CalendarEventOccurrence[]): string[] =>
    occurrences.map((o) => `${o.uri} ${o.occurrenceDate} ${o.startTime.toISOString()}`);

const MONTH_GRID = [new Date('2026-02-23T00:00:00Z'), new Date('2026-04-06T00:00:00Z')] as const;

let calendar: Calendar;
let calendarIds: string[];

beforeAll(async () => {
    ({ calendar, calendarIds } = await seeded());
});

describe('a range read', () => {
    // Read from the build before the range queries were bounded, so a bound that drops an occurrence fails here.
    test.each([
        [
            'a month grid',
            MONTH_GRID,
            [
                'amsterdam.ics 2026-02-23 2026-02-23T08:00:00.000Z',
                'newyork.ics 2026-02-23 2026-02-24T00:00:00.000Z',
                'late.ics 2026-02-23 2026-02-24T04:30:00.000Z',
                'multiday.ics 2026-02-26 2026-02-26T12:00:00.000Z',
                'lastweekday.ics 2026-02-27 2026-02-27T17:00:00.000Z',
                'sydney.ics 2026-03-02 2026-03-01T21:00:00.000Z',
                'amsterdam.ics 2026-03-02 2026-03-02T08:00:00.000Z',
                'retreat.ics 2026-03-02 2026-03-02T10:00:00.000Z',
                'newyork.ics 2026-03-02 2026-03-03T00:00:00.000Z',
                'review.ics 2026-03-04 2026-03-04T13:00:00.000Z',
                'auckland.ics 2025-12-08 2026-03-04T23:00:00.000Z',
                'birthday.ics 2026-03-07 2026-03-07T00:00:00.000Z',
                'newyork.ics 2026-03-09 2026-03-09T23:00:00.000Z',
                'late.ics 2026-03-09 2026-03-10T03:30:00.000Z',
                'single.ics 2026-03-10 2026-03-10T09:00:00.000Z',
                'late.ics 2026-03-02 2026-03-10T16:00:00.000Z',
                'allday.ics 2026-03-15 2026-03-15T00:00:00.000Z',
                'sydney.ics 2026-03-16 2026-03-15T21:00:00.000Z',
                'newyork.ics 2026-03-16 2026-03-16T23:00:00.000Z',
                'late.ics 2026-03-16 2026-03-17T03:30:00.000Z',
                'amsterdam.ics 2026-03-16 2026-03-17T13:00:00.000Z',
                'auckland.ics 2026-02-23 2026-03-19T19:00:00.000Z',
                'amsterdam.ics 2026-03-23 2026-03-23T08:00:00.000Z',
                'sydney.ics 2026-03-09 2026-03-24T21:00:00.000Z',
                'amsterdam.ics 2026-03-30 2026-03-30T07:00:00.000Z',
                'nightly.ics 2026-03-31 2026-03-31T22:00:00.000Z',
                'nightly.ics 2026-04-01 2026-04-01T22:00:00.000Z',
                'nightly.ics 2026-04-02 2026-04-02T22:00:00.000Z',
            ],
        ],
        // The occurrence of 23 February began two days before the window and is moved out of it.
        [
            'a window that opens inside a moved multi-day occurrence',
            [new Date('2026-02-25T12:00:00Z'), new Date('2026-02-27T00:00:00Z')],
            ['multiday.ics 2026-02-26 2026-02-26T12:00:00.000Z'],
        ],
        // New York's evening of 2 March is 3 March in UTC, and that occurrence is moved out of the window, which opens
        // inside the retreat of 2 March.
        [
            'a window that opens on the UTC day after a moved key',
            [new Date('2026-03-03T04:00:00Z'), new Date('2026-03-04T00:00:00Z')],
            ['retreat.ics 2026-03-02 2026-03-02T10:00:00.000Z'],
        ],
        // Sydney's morning of 9 March is 8 March in UTC, and that occurrence is moved out of the window.
        [
            'a window that closes on the UTC day before a moved key',
            [new Date('2026-03-08T00:00:00Z'), new Date('2026-03-08T22:00:00Z')],
            ['birthday.ics 2026-03-07 2026-03-07T00:00:00.000Z'],
        ],
    ] as const)('draws what it drew before the bounds: %s', async (_name, [from, to], expected) => {
        expect(drawn(occurrencesOf(await calendar.getEventsInRange(from, to)))).toEqual([...expected]);
    });

    test('of the whole Home is the reads of its calendars together', async () => {
        const each = (await Promise.all(calendarIds.map((id) => calendar.getEventsInRange(...MONTH_GRID, id)))).flat();

        expect(drawn(occurrencesOf(await calendar.getEventsInRange(...MONTH_GRID))).sort()).toEqual(
            drawn(occurrencesOf(each)).sort(),
        );
    });

    test('answers no series that has no date in the window', async () => {
        const answered = (await calendar.getEventsInRange(...MONTH_GRID)).map((event) => event.uri);

        expect(answered).toContain('newyork.ics');
        expect(answered).not.toContain('ended.ics');
    });

    // Edit event shows this rule and compares a save against it. A write compares the stored row, which holds none.
    test('answers an edited date with the rule of its series, also where the series itself has no date', async () => {
        const harness = await makeCalendar();
        const calendarId = await defaultCalendarId(harness);
        const blocks = [
            ev('weekly', ['DTSTART:20260504T090000Z', 'DTEND:20260504T100000Z', 'RRULE:FREQ=WEEKLY;COUNT=4']),
            ev('weekly', ['RECURRENCE-ID:20260511T090000Z', 'DTSTART:20260512T090000Z', 'DTEND:20260512T100000Z']),
            ev('weekly', ['RECURRENCE-ID:20260518T090000Z', 'DTSTART:20260420T090000Z', 'DTEND:20260420T100000Z']),
        ];
        expect((await putResource(harness.instance, calendarId, 'weekly.ics', vcal(...blocks))).ok).toBe(true);
        const april = occurrencesOf(
            await harness.instance.getEventsInRange(new Date('2026-04-01'), new Date('2026-05-01')),
        );
        const may = occurrencesOf(
            await harness.instance.getEventsInRange(new Date('2026-05-01'), new Date('2026-06-01')),
        );

        expect(may.map((o) => [o.occurrenceDate, o.rrule])).toEqual([
            ['2026-05-04', 'FREQ=WEEKLY;COUNT=4'],
            ['2026-05-11', 'FREQ=WEEKLY;COUNT=4'],
            ['2026-05-25', 'FREQ=WEEKLY;COUNT=4'],
        ]);
        expect(april.map((o) => [o.occurrenceDate, o.rrule])).toEqual([['2026-05-18', 'FREQ=WEEKLY;COUNT=4']]);
        expect(await harness.instance.getEventById(calendarId, april[0].id)).toMatchObject({ rrule: null });
    });

    test('maps only the overrides of the window, however many the series holds', async () => {
        const harness = await makeCalendar();
        const calendarId = await defaultCalendarId(harness);
        const overrides = Array.from({ length: 200 }, (_, week) => {
            const day = new Date(Date.UTC(2024, 0, 1 + 7 * week)).toISOString().slice(0, 10).replaceAll('-', '');
            return ev('weekly', [`RECURRENCE-ID:${day}T090000Z`, `DTSTART:${day}T150000Z`, `DTEND:${day}T160000Z`]);
        });
        const master = ev('weekly', ['DTSTART:20240101T090000Z', 'DTEND:20240101T100000Z', 'RRULE:FREQ=WEEKLY']);
        expect((await putResource(harness.instance, calendarId, 'weekly.ics', vcal(master, ...overrides))).ok).toBe(
            true,
        );
        const mapped = spyOn(harness.instance, 'toEvent');

        const month = occurrencesOf(
            await harness.instance.getEventsInRange(new Date('2025-03-01T00:00:00Z'), new Date('2025-04-01T00:00:00Z')),
        );

        expect(month.map((o) => o.startTime.getUTCHours())).toEqual([15, 15, 15, 15, 15]);
        expect(mapped.mock.calls.length).toBeLessThan(20);
    });

    // One mailed event can hold a megabyte of text or guests and repeat 24 times a day.
    test('writes what an event says once, however many dates it has', async () => {
        const harness = await makeCalendar();
        const calendarId = await defaultCalendarId(harness);
        const hours = Array.from({ length: 24 }, (_, hour) => hour).join(',');
        const said = ['the-title', 'the-place', 'the-text', 'the-guest'];
        const series = [
            'BEGIN:VEVENT',
            'UID:busy',
            'SUMMARY:the-title',
            'LOCATION:the-place',
            'DESCRIPTION:the-text',
            'ATTENDEE:mailto:the-guest@example.com',
            'DTSTART:20260301T000000Z',
            'DTEND:20260301T001000Z',
            `RRULE:FREQ=DAILY;BYHOUR=${hours}`,
            'END:VEVENT',
        ];
        expect((await putResource(harness.instance, calendarId, 'busy.ics', vcal(series))).ok).toBe(true);

        const answer = await harness.instance.getEventsInRange(
            new Date('2026-03-01T00:00:00Z'),
            new Date('2026-03-10T23:59:59Z'),
        );

        expect(occurrencesOf(answer)).toHaveLength(240);
        const written = JSON.stringify(answer);
        expect(said.map((text) => written.split(text).length - 1)).toEqual([1, 1, 1, 1]);
    });

    // Anyone can mail an event that starts 24 times a day and lasts for years, so that every date overlaps every view.
    describe('the dates one event gives', () => {
        const DAILY = `RRULE:FREQ=DAILY;BYHOUR=${Array.from({ length: 24 }, (_, hour) => hour).join(',')}`;
        const HOURLY = ['DTSTART:20260301T000000Z', 'DTEND:20260301T001000Z', DAILY];
        const read = async (lines: string[], days: number) => {
            const harness = await makeCalendar();
            const calendarId = await defaultCalendarId(harness);
            expect((await putResource(harness.instance, calendarId, 'busy.ics', vcal(ev('busy', lines)))).ok).toBe(
                true,
            );
            const from = new Date('2026-04-01T00:00:00Z');
            using walk = spyOn(RRule.prototype, 'between');
            const [event] = await harness.instance.getEventsInRange(from, new Date(from.getTime() + days * DAY_MS - 1));
            return { event, walked: walk.mock.results.map(({ value }) => [value].flat().length) };
        };

        test('all of them in a week of 24 a day', async () => {
            expect((await read(HOURLY, 7)).event.dates).toHaveLength(168);
        });

        test('the first 500 in a month of 24 a day, and no date past them is worked out', async () => {
            const { event, walked } = await read(HOURLY, 42);

            const hours = Array.from({ length: 500 }, (_, hour) => new Date(Date.UTC(2026, 3, 1, hour)));
            expect(event.dates.map(({ startTime }) => startTime)).toEqual(hours);
            expect(walked).toEqual([500]);
        });

        test.each([
            // The walk starts a day before the window, for the offset.
            ['in a time zone', ['DTSTART;TZID=Europe/Amsterdam:20260301T000000', 'DURATION:PT10M', DAILY], 476],
            ['each years long', ['DTSTART:20200101T000000Z', 'DTEND:20250101T000000Z', DAILY], 500],
        ])('at most 500 of 24 a day %s', async (_name, lines, dates) => {
            const { event, walked } = await read(lines, 42);

            expect(event.dates).toHaveLength(dates);
            expect(walked).toEqual([500]);
        });
    });

    // A date is judged by its series' organizer, whose guest list may be long and whose dates may be many.
    test("reads a series' guests a fixed number of times, however many of its dates it finds", async () => {
        const listReads = async (dates: number) => {
            const harness = await makeCalendar();
            const calendarId = await defaultCalendarId(harness);
            const guest = `guest-${crypto.randomUUID()}@example.com`;
            const moved = Array.from({ length: dates }, (_, i) => {
                const day = new Date(Date.UTC(2026, 5, 1 + i)).toISOString().slice(0, 10).replaceAll('-', '');
                return ev('mailed', [
                    `RECURRENCE-ID:${day}T090000Z`,
                    'DTSTART:20260310T090000Z',
                    'DTEND:20260310T100000Z',
                ]);
            });
            const master = ev('mailed', [
                'DTSTART:20260601T090000Z',
                'DTEND:20260601T100000Z',
                'RRULE:FREQ=DAILY',
                'ORGANIZER:mailto:organizer@example.com',
                `ATTENDEE:mailto:${guest}`,
            ]);
            const stored = await putResource(harness.instance, calendarId, 'mailed.ics', vcal(master, ...moved));
            expect(stored.ok).toBe(true);
            const parse = spyOn(JSON, 'parse');
            try {
                const march = await harness.instance.getEventsInRange(new Date('2026-03-01'), new Date('2026-04-01'));
                const ofRange = parse.mock.calls.filter(([text]) => text.includes(guest)).length;
                const whole = await harness.instance.getEventsByUid('mailed');
                const ofBoth = parse.mock.calls.filter(([text]) => text.includes(guest)).length;
                expect(occurrencesOf(march).map((o) => o.invitation)).toEqual(moved.map(() => true));
                expect(whole).toHaveLength(dates + 1);
                return { range: ofRange, series: ofBoth - ofRange };
            } finally {
                parse.mockRestore();
            }
        };

        const few = await listReads(2);
        expect(few.range).toBeGreaterThan(0);
        expect(await listReads(40)).toEqual(few);
    });

    // Every index on events leads with the calendar, so a read that does not name one scans the table. A fresh Home,
    // because the connection prepares each statement once.
    test('reads the events through an index on the calendar and a time', async () => {
        const fresh = await seeded();
        const spy = spyOn(Database.prototype, 'prepare');
        let seen: string[];
        try {
            await fresh.calendar.getEventsInRange(...MONTH_GRID);
            await fresh.calendar.getResourcesInRange(fresh.calendarIds[0], ...MONTH_GRID);
            seen = spy.mock.calls.map(([query]) => query).filter((query) => query.includes('"events"'));
        } finally {
            spy.mockRestore();
        }

        const plans = seen.map((query) =>
            calendar.db
                .all<{ detail: string }>(sql.raw(`EXPLAIN QUERY PLAN ${query}`))
                .map((row) => row.detail)
                .join('; '),
        );
        expect(plans.length).toBeGreaterThanOrEqual(3);
        // A search on the calendar alone reads every event of it, as a scan would.
        for (const plan of plans) expect(plan).not.toMatch(/SCAN events\b|events USING INDEX \w+ \(calendarId=\?\)/);
        // The series sit among every event of their calendar, so the reads of the masters go through the index of
        // masters alone: the masters read, the parents of the overrides and the CalDAV branch.
        const masters = '"rrule" is not null and "events"."parentEventId" is null and "events"."startTime" <= ?';
        const masterPlans = plans.filter((_, i) => seen[i].includes(masters));
        expect(masterPlans.length).toBe(3);
        for (const plan of masterPlans) expect(plan).toContain('idx_events_calendar_series');
    });
});

describe('a CalDAV time-range', () => {
    const uris = (occurrences: CalendarEventOccurrence[]) => new Set(occurrences.map((o) => o.uri));

    test('names every resource with an occurrence in the window, in any month of the fixture', async () => {
        const missed: string[] = [];
        for (let month = 0; month < 72; month++) {
            const [from, to] = [new Date(Date.UTC(2024, month, 1)), new Date(Date.UTC(2024, month + 1, 1))];
            for (const calendarId of calendarIds) {
                const reported = new Set(
                    (await calendar.getResourcesInRange(calendarId, from, to)).map((resource) => resource.uri),
                );
                for (const uri of uris(occurrencesOf(await calendar.getEventsInRange(from, to, calendarId)))) {
                    if (!reported.has(uri)) missed.push(`${from.toISOString()} ${uri}`);
                }
            }
        }
        expect(missed).toEqual([]);
    });

    // A series matches from its start on, so one that ended before the window is reported too.
    test('finds an occurrence moved past the end of its series', async () => {
        const reported = await calendar.getResourcesInRange(
            calendarIds[0],
            new Date('2026-03-19T00:00:00Z'),
            new Date('2026-03-21T00:00:00Z'),
        );

        expect(reported.map((resource) => resource.uri).sort()).toEqual([
            'amsterdam.ics',
            'auckland.ics',
            'birthday.ics',
            'ended.ics',
            'lastweekday.ics',
            'newyork.ics',
            'retreat.ics',
        ]);
    });
});
