import { describe, expect, test } from 'bun:test';
import { occurrencesOf } from '@workspace/lib/calendar/calendar-utils';
import { costRatio } from '@workspace/lib/test/cost-ratio';
import type { CalendarEvent } from '@workspace/lib/types/calendar';
import { RRule } from 'rrule';
import { expandRecurrence } from '../../lib/calendar/recurrence';
import { parseIcs, parseResource, projectResource } from '../../lib/ical';
import { isExpandableRrule, isTooCostlyRrule, MAX_DATES_IN_RANGE } from '../../lib/ical/recurrence-limits';
import { computeOccurrenceTimes, DAY_MS } from '../../lib/ical/wall-clock';
import { defaultCalendarId, makeCalendar, putResource, resourceTextOf, storedEvents } from '../calendar-test-helpers';
import { cpuClock } from '../cpu-time';
import { vcal } from '../ics-test-helpers';

const START = new Date('2026-03-02T09:00:00Z');
const hours = Array.from({ length: 24 }, (_, i) => i).join(',');
const minutes = Array.from({ length: 60 }, (_, i) => i).join(',');
const positions = (n: number) => Array.from({ length: n }, (_, i) => i + 1).join(',');

const rowWith = (rrule: string, startTime = START): CalendarEvent => ({
    id: 'series',
    calendarId: 'calendar',
    uid: 'series@eigen',
    uri: 'series.ics',
    title: 'Series',
    description: null,
    location: null,
    startTime,
    endTime: new Date(startTime.getTime() + 3600_000),
    allDay: false,
    rrule,
    timezone: null,
    parentEventId: null,
    recurrenceDate: null,
    status: 'confirmed',
    visibility: 'public',
    availability: 'busy',
    sequence: 0,
    etag: '',
    data: null,
    createByUserId: null,
    invitation: false,
    createdAt: startTime,
    updatedAt: startTime,
});

const series = (rrule: string, ...extra: string[]) => [
    'BEGIN:VEVENT',
    'UID:series@eigen',
    'DTSTART:20260302T090000Z',
    'DTEND:20260302T100000Z',
    `RRULE:${rrule}`,
    ...extra,
    'END:VEVENT',
];

const REAL_RULES: [string, string, string][] = [
    ['every day', 'FREQ=DAILY', '2026-03-03'],
    ['every weekday', 'FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR', '2026-03-03'],
    ['every other week', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE', '2026-03-04'],
    ['the last Friday of each month', 'FREQ=MONTHLY;BYDAY=-1FR', '2026-03-27'],
    ['the last working day of each month', 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1', '2026-03-31'],
    [
        'the first ten working days of each month',
        `FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=${positions(10)}`,
        '2026-03-13',
    ],
    ['every day, by day of the month', `FREQ=MONTHLY;BYMONTHDAY=${positions(31)}`, '2026-03-31'],
    ['the 31st of each month', 'FREQ=MONTHLY;BYMONTHDAY=31', '2026-03-31'],
    ['each 29 February', 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29', '2028-02-29'],
    ['each 29 February on a Monday', 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29;BYDAY=MO', '2044-02-29'],
    ['each 29 February, stepping day by day', 'FREQ=DAILY;BYMONTH=2;BYMONTHDAY=29', '2028-02-29'],
    ['each January, every fifty years', 'FREQ=YEARLY;INTERVAL=50;BYMONTH=1;BYMONTHDAY=1', '2076-01-01'],
    ['every Monday, stepping seven days', 'FREQ=DAILY;INTERVAL=7;BYDAY=MO', '2026-03-09'],
    ['every other Monday, stepping fourteen days', 'FREQ=DAILY;INTERVAL=14;BYDAY=MO', '2026-03-16'],
    ['three times', 'FREQ=WEEKLY;COUNT=3', '2026-03-09'],
    ['every day for ten years', 'FREQ=DAILY;COUNT=3650', '2036-02-27'],
    ['every Monday for fifty years', 'FREQ=WEEKLY;COUNT=2600', '2075-12-23'],
    ['a birthday, a hundred times', 'FREQ=YEARLY;COUNT=100', '2125-03-02'],
    ['every hundred days, a thousand times', 'FREQ=DAILY;INTERVAL=100;COUNT=1000', '2026-06-10'],
    ['until a date', 'FREQ=DAILY;UNTIL=20260310T000000Z', '2026-03-05'],
    ['twice a day', 'FREQ=DAILY;BYHOUR=9,17', '2026-03-03'],
    [
        'every twenty minutes of a working day',
        `FREQ=DAILY;BYHOUR=9,10,11,12,13,14,15,16;BYMINUTE=0,20,40`,
        '2026-03-03',
    ],
];

const NO_SUCH_DATE: [string, string] = ['a date no year holds', 'FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30'];
const NEGATIVE_COUNT: [string, string] = ['a negative count of months', 'FREQ=MONTHLY;COUNT=-1'];
const LONG_WEEKDAY_LIST: [string, string] = [
    'more weekdays than a month has days',
    `FREQ=MONTHLY;BYDAY=${Array.from({ length: 16 }, (_, i) => `${i + 1}MO,${i + 1}TU`).join(',')}`,
];
const ENDLESS_INTERVAL: [string, string] = [
    'an interval past the largest number',
    `FREQ=DAILY;INTERVAL=${'9'.repeat(400)}`,
];
const COSTLY_RULES: [string, string][] = [
    NO_SUCH_DATE,
    NEGATIVE_COUNT,
    ['a week number no month holds', 'FREQ=DAILY;BYWEEKNO=1;BYMONTH=6'],
    ['a position past the last Monday', 'FREQ=MONTHLY;BYDAY=MO;BYSETPOS=6'],
    ...['SU', 'TU', 'WE', 'TH', 'FR', 'SA'].map((day): [string, string] => [
        `a step that misses ${day}`,
        `FREQ=DAILY;INTERVAL=7;BYDAY=${day}`,
    ]),
    ['a step that misses every leap day', 'FREQ=YEARLY;INTERVAL=4;BYMONTH=2;BYMONTHDAY=29'],
    ['a position rrule refuses', 'FREQ=MONTHLY;BYDAY=MO;BYSETPOS=0'],
    ['more positions than a month has days', `FREQ=DAILY;BYSETPOS=${positions(32)}`],
    ['more times than ten years have days', 'FREQ=DAILY;COUNT=3651'],
    ['a count that takes centuries of days', 'FREQ=DAILY;BYMONTH=2;BYMONTHDAY=29;COUNT=50'],
    ['every second of a day in daily words', `FREQ=DAILY;BYHOUR=${hours};BYMINUTE=${minutes};BYSECOND=${minutes}`],
];

describe('isExpandableRrule', () => {
    test.each(REAL_RULES)('%s expands', (_name, rrule, day) => {
        expect(isExpandableRrule(rrule, START)).toBe(true);

        const [from, to] = [new Date(`${day}T00:00:00Z`), new Date(`${day}T23:59:59Z`)];
        const dates = expandRecurrence(rowWith(rrule), from, to).map((occurrence) => occurrence.occurrenceDate);
        expect(dates).toContain(day);
    });

    test.each(COSTLY_RULES)('%s does not, at little cost', (_name, rrule) => {
        const cpuMs = cpuClock();
        expect(isExpandableRrule(rrule, START)).toBe(false);
        expect(cpuMs()).toBeLessThan(500);
    });

    // 400 years are 27 times 5,411 days, so every 27 days from here never meets such a Monday, and every 28 days does.
    test.each([
        ['misses every 29 February that is a Monday', 27, false],
        ['meets one', 28, true],
    ])('a step from its own start that %s', (_name, step, expected) => {
        const rrule = `FREQ=DAILY;INTERVAL=${step};BYDAY=MO;BYMONTH=2;BYMONTHDAY=29`;
        expect(isExpandableRrule(rrule, new Date('1990-01-01T09:00:00Z'))).toBe(expected);
    });

    test('a rule that waits 40 years for its first date expands, and one that waits past 2200 does not', () => {
        const rrule = (interval: number) => `FREQ=YEARLY;INTERVAL=${interval};BYMONTH=2;BYMONTHDAY=29;BYDAY=MO`;
        expect(isExpandableRrule(rrule(1), new Date('2072-03-01T09:00:00Z'))).toBe(true);
        expect(isExpandableRrule(rrule(7), new Date('2026-01-01T09:00:00Z'))).toBe(false);
    });

    test('a start out of range does not', () => {
        expect(isExpandableRrule('FREQ=DAILY', new Date('1000-01-01T00:00:00Z'))).toBe(false);
    });

    test('a rule whose UNTIL or COUNT ended long ago stays a rule that ended', () => {
        expect(isExpandableRrule('FREQ=DAILY;UNTIL=20200101T000000Z', START)).toBe(true);
        expect(isExpandableRrule('FREQ=DAILY;COUNT=1', START)).toBe(true);
    });
});

describe('isTooCostlyRrule', () => {
    test.each([
        ['FREQ=HOURLY', true],
        [`FREQ=DAILY;BYHOUR=${hours};BYMINUTE=0,30`, true],
        [`FREQ=DAILY;BYHOUR=${hours}`, false],
        ['FREQ=DAILY;BYHOUR=9,17;BYMINUTE=0,30', false],
        ['FREQ=WEEKLY', false],
        ['FREQ=WEEKLY;INTERVAL=2', false],
        ['FREQ=DAILY;INTERVAL=1.5', true],
        ['FREQ=DAILY;INTERVAL=Infinity', true],
        ['FREQ=DAILY;INTERVAL=-1', true],
        ['FREQ=DAILY;DTSTART=20260101T000000Z', true],
        ['FREQ=DAILY;DTSTART;TZID=Europe/Amsterdam:20260101T000000', true],
    ])('%s: %p', (rrule, expected) => {
        expect(isTooCostlyRrule(rrule)).toBe(expected);
    });

    test.each([
        ['BYSETPOS', '1'],
        ['BYMONTH', '1'],
        ['BYMONTHDAY', '1'],
        ['BYYEARDAY', '1'],
        ['BYWEEKNO', '1'],
        ['BYDAY', 'MO'],
    ])('%s may list 31 values and no more', (list, value) => {
        const listing = (n: number) => `FREQ=YEARLY;${list}=${Array(n).fill(value).join(',')}`;
        expect([31, 32].map((n) => isTooCostlyRrule(listing(n)))).toEqual([false, true]);
    });
});

describe('a stored rule that does not expand', () => {
    // As ical.js prints an INTERVAL of 22 digits. One of 400 is Infinity, which without the check hangs this test.
    test('an interval an older version stored gives no dates', () => {
        const dates = expandRecurrence(rowWith('FREQ=DAILY;INTERVAL=1e+21'), START, new Date('2026-03-08'));
        expect(dates).toEqual([]);
    });

    test.each([NO_SUCH_DATE, NEGATIVE_COUNT, LONG_WEEKDAY_LIST, ENDLESS_INTERVAL])(
        '%s: the event stays, without its repeats, and the bytes keep the rule',
        async (_name, rrule) => {
            const harness = await makeCalendar();
            const calendarId = await defaultCalendarId(harness);
            const body = vcal(series(rrule, 'EXDATE:20260303T090000Z'));

            expect((await putResource(harness.instance, calendarId, 'series.ics', body)).ok).toBe(true);

            const rows = storedEvents(harness.instance, calendarId);
            expect(rows.map((row) => row.rrule)).toEqual([null]);
            expect(await resourceTextOf(harness.instance, calendarId, 'series.ics')).toContain('RRULE:');

            const week = occurrencesOf(
                await harness.instance.getEventsInRange(new Date('2026-03-01'), new Date('2026-03-08'), calendarId),
            );
            expect(week.map((occurrence) => occurrence.startTime)).toEqual([START]);
            const later = await harness.instance.getResourcesInRange(
                calendarId,
                new Date('2030-01-01'),
                new Date('2030-01-08'),
            );
            expect(later.map((resource) => resource.uri)).toEqual(['series.ics']);
        },
    );

    test('a calendar with one such event reads its other events', async () => {
        const harness = await makeCalendar();
        const calendarId = await defaultCalendarId(harness);
        const { instance } = harness;
        await putResource(instance, calendarId, 'costly.ics', vcal(series('FREQ=MONTHLY;BYDAY=MO;BYSETPOS=0')));
        const plain = series('FREQ=DAILY').map((line) => line.replace('series@eigen', 'plain@eigen'));
        await putResource(instance, calendarId, 'plain.ics', vcal(plain));

        const week = occurrencesOf(
            await instance.getEventsInRange(new Date('2026-03-02'), new Date('2026-03-05'), calendarId),
        );

        expect(week.filter((occurrence) => occurrence.uid === 'plain@eigen')).toHaveLength(3);
        expect(week.filter((occurrence) => occurrence.uid === 'series@eigen')).toHaveLength(1);
    });

    // The UTC weekday differs from the wall weekday in both zones, and the rule steps on the wall's.
    test.each([
        ['a zone behind UTC, whose Sunday evening is Monday in UTC', 'America/New_York:20261108T200000', null],
        [
            'a zone ahead of UTC, whose Monday morning is Sunday in UTC',
            'Australia/Sydney:20261109T090000',
            '2026-11-16',
        ],
    ])('a zoned rule is tried in its wall clock: %s', async (_name, dtstart, monday) => {
        const harness = await makeCalendar();
        const calendarId = await defaultCalendarId(harness);
        const rrule = 'FREQ=DAILY;INTERVAL=7;BYDAY=MO';
        const body = vcal([
            'BEGIN:VEVENT',
            'UID:zoned@eigen',
            `DTSTART;TZID=${dtstart}`,
            'DURATION:PT1H',
            `RRULE:${rrule}`,
            'END:VEVENT',
        ]);
        expect((await putResource(harness.instance, calendarId, 'zoned.ics', body)).ok).toBe(true);

        expect(storedEvents(harness.instance, calendarId).map((row) => row.rrule)).toEqual([monday && rrule]);
        const days = occurrencesOf(
            await harness.instance.getEventsInRange(new Date('2026-11-12'), new Date('2026-11-19'), calendarId),
        );
        expect(days.map((occurrence) => occurrence.occurrenceDate)).toEqual(monday ? [monday] : []);
    });

    test('a range read tries no rule: it expands the row the store kept', () => {
        const row = rowWith('FREQ=HOURLY;COUNT=3');
        expect(expandRecurrence(row, new Date('2026-03-02'), new Date('2026-03-03'))).toHaveLength(3);
        const { startTime } = computeOccurrenceTimes(rowWith('FREQ=HOURLY;BYHOUR=10'), '2026-03-03');
        expect(startTime.toISOString()).toBe('2026-03-03T10:00:00.000Z');
    });

    test('a day with several times keys to its earliest, in whatever order the rule lists them', () => {
        const { startTime } = computeOccurrenceTimes(rowWith('FREQ=DAILY;BYHOUR=17,9;BYMINUTE=45,15'), '2026-03-03');
        expect(startTime.toISOString()).toBe('2026-03-03T09:15:00.000Z');
    });

    test('parseIcs keeps a rule it does not walk, for the store to judge', () => {
        const { events } = parseIcs(vcal(series('FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30')));
        expect(events[0].rrule).toBe('FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30');
    });

    test('a file of many such masters reads for a look at little cost', () => {
        const masters = Array.from({ length: 5000 }, (_, i) =>
            series('FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30').map((line) => line.replace('series@eigen', `s${i}@eigen`)),
        );
        const body = vcal(masters.flat());

        const cpuMs = cpuClock();
        expect(parseIcs(body).events).toHaveLength(5000);
        expect(cpuMs()).toBeLessThan(1500);
    });

    test('a resource of many masters tries one rule', () => {
        const body = vcal(Array.from({ length: 200 }, () => series('FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30')).flat());

        const cpuMs = cpuClock();
        const { events, hasUnindexedRecurrence } = projectResource(parseResource(body));

        expect(cpuMs()).toBeLessThan(1000);
        expect(events.filter((row) => row.rrule === null)).toHaveLength(1);
        expect(hasUnindexedRecurrence).toBe(true);
    });

    test('an override states no repeats of its own', () => {
        const override = [
            'BEGIN:VEVENT',
            'UID:series@eigen',
            'RECURRENCE-ID:20260303T090000Z',
            'DTSTART:20260303T100000Z',
            'DTEND:20260303T110000Z',
            'RRULE:FREQ=DAILY',
            'END:VEVENT',
        ];
        const { events } = projectResource(parseResource(vcal(series('FREQ=DAILY'), override)));
        expect(events.map((row) => row.rrule)).toEqual(['FREQ=DAILY', null]);
    });
});

describe('a window far past any recurring start', () => {
    test('a daily series has no repeats there', () => {
        const week = expandRecurrence(rowWith('FREQ=DAILY'), new Date('9000-01-01'), new Date('9000-01-08'));
        expect(week).toEqual([]);
    });

    test('an occurrence key there places the start time', () => {
        const { startTime } = computeOccurrenceTimes(rowWith('FREQ=DAILY'), '9000-01-01');
        expect(startTime.toISOString()).toBe('9000-01-01T09:00:00.000Z');
    });

    test('a series still expands at the last year a start may have', () => {
        const row = rowWith('FREQ=DAILY', new Date('2199-12-01T09:00:00Z'));
        const days = expandRecurrence(row, new Date('2199-12-30'), new Date('2199-12-31'));
        expect(days).toHaveLength(1);
    });
});

// Thursday 31 January 1901 and Monday 29 February 1904: a start in the middle of its week, and days most months lack.
const OLD_STARTS = [new Date('1901-01-31T09:00:00Z'), new Date('1904-02-29T09:00:00Z')];
const OLD_RULES = [
    'FREQ=DAILY',
    'FREQ=DAILY;INTERVAL=3',
    'FREQ=DAILY;INTERVAL=2;BYDAY=MO,TH;BYHOUR=9,17',
    'FREQ=WEEKLY;INTERVAL=3',
    'FREQ=WEEKLY;INTERVAL=2;BYDAY=SU,MO;WKST=SU',
    'FREQ=WEEKLY;BYDAY=MO,WE,FR,SU;BYSETPOS=2',
    'FREQ=MONTHLY',
    'FREQ=MONTHLY;INTERVAL=5;BYDAY=-1FR',
    'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=2,-1',
    'FREQ=YEARLY',
    'FREQ=YEARLY;INTERVAL=3;BYMONTH=1,2',
    'FREQ=YEARLY;BYDAY=20MO',
    'FREQ=DAILY;INTERVAL=3;UNTIL=20261210T090000Z',
    'FREQ=WEEKLY;INTERVAL=3;COUNT=2190',
    'FREQ=MONTHLY;INTERVAL=5;COUNT=-1',
];

const WINDOWS = (
    [
        ['1901-02-10', 40],
        ['2026-12-01', 31],
        ['2026-12-16', 400],
        ['2028-01-10', 60],
        ['2103-12-30', 1500],
    ] as const
).map(([day, length]) => {
    const from = new Date(`${day}T00:00:00Z`);
    return { from, to: new Date(from.getTime() + length * DAY_MS) };
});
const WALK_END = new Date(Math.max(...WINDOWS.map(({ to }) => to.getTime())));

describe('a series that began long ago', () => {
    test.each(OLD_RULES)('%s falls on the dates a walk from its start gives', (rrule) => {
        for (const start of OLD_STARTS) {
            const walked = new RRule({ ...RRule.parseString(rrule), dtstart: start }).between(start, WALK_END, true);
            for (const { from, to } of WINDOWS) {
                const dates = expandRecurrence(rowWith(rrule, start), from, to).map((o) => o.startTime);
                const within = walked.filter((date) => date >= from && date <= to);
                expect(dates).toEqual(within.slice(0, MAX_DATES_IN_RANGE));
            }
        }
    });

    test.each([
        ['daily', 'FREQ=DAILY'],
        ['weekly', 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR,SA,SU'],
        ['monthly', 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR,SA,SU'],
        ['yearly', 'FREQ=YEARLY;BYDAY=MO,TU,WE,TH,FR,SA,SU'],
        ['negatively counted', 'FREQ=MONTHLY;COUNT=-1;BYDAY=MO,TU,WE,TH,FR,SA,SU'],
    ])('a %s one costs what a new one does', async (_name, rrule) => {
        const yearFrom = (start: string) => ({
            run: () => {
                const row = rowWith(rrule, new Date(start));
                for (let i = 0; i < 40; i++) expandRecurrence(row, new Date('2026-01-01'), new Date('2027-01-01'));
            },
        });
        const ratio = await costRatio(yearFrom('1901-01-01T09:00:00Z'), yearFrom('2025-01-01T09:00:00Z'));
        expect(ratio).toBeLessThan(7); // about 1, and about 50 when the walk starts at the series' first date
    });

    // Every 27 days from this start never falls on a 29 February that is a Monday.
    test('a rule with no date in the window stops at the end of it', async () => {
        const december = (rrule: string, times: number) => ({
            run: () => {
                const row = rowWith(rrule, new Date('1990-01-01'));
                for (let i = 0; i < times; i++) expandRecurrence(row, new Date('2026-12-01'), new Date('2027-01-01'));
            },
        });
        const never = december('FREQ=DAILY;INTERVAL=27;BYDAY=MO;BYMONTH=2;BYMONTHDAY=29', 3);
        const ratio = await costRatio(never, december('FREQ=DAILY', 300));
        expect(ratio).toBeLessThan(0.3); // about 0.003, and about 24 without our patch of rrule
    });
});
