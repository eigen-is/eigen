import { describe, expect, test } from 'bun:test';
import { movedRule, settleRule } from '../../lib/calendar/recurrence';
import { expandWallClock, seriesDay } from '../../lib/ical/wall-clock';

const NY = 'America/New_York';

const at = (iso: string, timezone: string | null = 'Europe/Amsterdam', allDay = false) => ({
    startTime: new Date(iso),
    allDay,
    timezone,
});

// A series' rule names its days in the wall clock its start reads in, so a start moved to another day takes the rule
// along: RRule expands only the days the rule names, and a start the rule misses drops out of its own series.
describe('movedRule', () => {
    // The user opened the series itself, so what they typed is what the series becomes.
    const shift = (rrule: string, from: ReturnType<typeof at>, to: ReturnType<typeof at>) =>
        movedRule(rrule, from, to, { from: seriesDay(from), to: seriesDay(to) }, true).rrule;
    const monday = at('2026-12-14T08:00:00Z');

    test('a weekly day moves with the start, from Monday to Wednesday', () => {
        expect(shift('FREQ=WEEKLY;BYDAY=MO', monday, at('2026-12-16T08:00:00Z'))).toBe('FREQ=WEEKLY;BYDAY=WE');
    });

    test('a move across the week boundary wraps the weekday, either way', () => {
        expect(shift('FREQ=WEEKLY;BYDAY=FR', at('2026-12-18T08:00:00Z'), monday)).toBe('FREQ=WEEKLY;BYDAY=MO');
        expect(shift('FREQ=WEEKLY;BYDAY=MO', monday, at('2026-12-13T08:00:00Z'))).toBe('FREQ=WEEKLY;BYDAY=SU');
    });

    test('a monthly nth weekday keeps its prefix and counts it again at the new date', () => {
        // 16 December 2026 is the third Wednesday, and 30 December the last one.
        expect(shift('FREQ=MONTHLY;BYDAY=+2MO', monday, at('2026-12-16T08:00:00Z'))).toBe('FREQ=MONTHLY;BYDAY=+3WE');
        expect(shift('FREQ=MONTHLY;BYDAY=-1MO', at('2026-12-28T08:00:00Z'), at('2026-12-30T08:00:00Z'))).toBe(
            'FREQ=MONTHLY;BYDAY=-1WE',
        );
        expect(shift('FREQ=MONTHLY;BYDAY=+1MO', at('2026-12-07T08:00:00Z'), at('2026-12-01T08:00:00Z'))).toBe(
            'FREQ=MONTHLY;BYDAY=+1TU',
        );
        // From the last Friday of October to the first Monday of November.
        expect(shift('FREQ=MONTHLY;BYDAY=-1FR', at('2026-10-30T08:00:00Z'), at('2026-11-02T08:00:00Z'))).toBe(
            'FREQ=MONTHLY;BYDAY=+1MO',
        );
    });

    test('a yearly date moves to the new day and month', () => {
        expect(
            shift('FREQ=YEARLY;BYMONTH=12;BYMONTHDAY=31', at('2026-12-31T08:00:00Z'), at('2027-01-02T08:00:00Z')),
        ).toBe('FREQ=YEARLY;BYMONTH=1;BYMONTHDAY=2');
    });

    test('a rule that repeats on its start names the day once it moves, as Eigen writes it', () => {
        const [from, to] = [at('2027-06-08T08:00:00Z'), at('2027-06-09T08:00:00Z')];
        expect(shift('FREQ=MONTHLY', from, to)).toBe('FREQ=MONTHLY;BYMONTHDAY=9');
        expect(shift('FREQ=YEARLY', from, to)).toBe('FREQ=YEARLY;BYMONTH=6;BYMONTHDAY=9');
    });

    test('the day counts in the series zone, where the UTC day can differ', () => {
        // 08:00 and 14:00 on Monday in Auckland fall on Sunday and Monday in UTC.
        const auckland = (iso: string) => at(iso, 'Pacific/Auckland');
        const rule = 'FREQ=WEEKLY;BYDAY=MO';
        expect(shift(rule, auckland('2026-12-13T19:00:00Z'), auckland('2026-12-14T01:00:00Z'))).toBe(rule);
        expect(shift(rule, auckland('2026-12-13T19:00:00Z'), auckland('2026-12-15T19:00:00Z'))).toBe(
            'FREQ=WEEKLY;BYDAY=WE',
        );
    });

    test('a series without a zone counts in UTC, and an all-day one always does', () => {
        // 23:30 UTC on Monday is already Tuesday in Amsterdam, where the saved series will read its rule.
        const instant = '2026-12-14T23:30:00Z';
        expect(shift('FREQ=WEEKLY;BYDAY=MO', at(instant, null), at(instant))).toBe('FREQ=WEEKLY;BYDAY=TU');
        expect(
            shift(
                'FREQ=WEEKLY;BYDAY=MO',
                at('2026-12-14T00:00:00Z', 'America/Los_Angeles', true),
                at('2026-12-16T00:00:00Z', 'America/Los_Angeles', true),
            ),
        ).toBe('FREQ=WEEKLY;BYDAY=WE');
    });

    test('a rule with no day of the start in it, or a set of weekdays, stays as it is', () => {
        const wednesday = at('2026-12-16T08:00:00Z');
        expect(shift('FREQ=DAILY', monday, wednesday)).toBe('FREQ=DAILY');
        expect(shift('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', monday, wednesday)).toBe('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR');
    });

    test('a new time on the same day leaves the rule untouched', () => {
        const rule = 'FREQ=WEEKLY;BYDAY=MO;COUNT=5';
        expect(shift(rule, monday, at('2026-12-14T15:00:00Z'))).toBe(rule);
    });

    // The last day an UNTIL keeps moves in the series' wall clock, so a clock change between the two keeps it whole.
    test.each([
        [
            'a timed one',
            'UNTIL=20270125T225959Z',
            at('2027-01-04T09:00:00Z'),
            at('2027-01-06T09:00:00Z'),
            'UNTIL=20270127T225959Z',
        ],
        [
            'one across a clock change',
            'UNTIL=20270327T225959Z',
            at('2027-03-01T09:00:00Z'),
            at('2027-03-03T09:00:00Z'),
            'UNTIL=20270329T215959Z',
        ],
        [
            'an all-day one',
            'UNTIL=20270125',
            at('2027-01-04T00:00:00Z', null, true),
            at('2027-01-06T00:00:00Z', null, true),
            'UNTIL=20270127',
        ],
    ])('the UNTIL of %s moves with the days, so the series keeps its last date', (_, until, from, to, moved) => {
        expect(shift(`FREQ=WEEKLY;BYDAY=MO;${until}`, from, to)).toBe(`FREQ=WEEKLY;BYDAY=WE;${moved}`);
    });

    test('a yearly counted weekday keeps its last date, which moves more days than the first', () => {
        const from = at('2026-12-14T00:00:00Z', null, true);
        const to = at('2026-12-16T00:00:00Z', null, true);
        expect(shift('FREQ=YEARLY;BYMONTH=12;BYDAY=+2MO;UNTIL=20281211', from, to)).toBe(
            'FREQ=YEARLY;BYMONTH=12;BYDAY=+3WE;UNTIL=20281231',
        );
    });

    // How far a counted weekday moves differs by month, from the second Monday to the third Wednesday 2 days in December
    // 2026 and 9 in April 2027. The new rule names one day a month, so the end only says which month is the last.
    const day = (iso: string) => at(`${iso}T00:00:00Z`, null, true);
    const inAmsterdam = (iso: string) => at(`${iso}T09:00:00Z`);
    test.each([
        [
            'timed, across a clock change',
            ['+2MO;UNTIL=20270412T215959Z', '+3WE;UNTIL=20270430T215959Z'],
            [inAmsterdam('2026-12-14'), inAmsterdam('2026-12-16')],
            ['2027-04-12', '2027-04-21'],
        ],
        [
            'all-day',
            ['+2MO;UNTIL=20270412', '+3WE;UNTIL=20270430'],
            [day('2026-12-14'), day('2026-12-16')],
            ['2027-04-12', '2027-04-21'],
        ],
        [
            'an end on 31 December, which stays',
            ['+2MO;UNTIL=20271231', '+3WE;UNTIL=20271231'],
            [day('2026-12-14'), day('2026-12-16')],
            ['2027-12-13', '2027-12-15'],
        ],
        [
            "an UNTIL before that month's date",
            ['+3WE;UNTIL=20270414', '+2MO;UNTIL=20270331'],
            [day('2026-12-16'), day('2026-12-14')],
            ['2027-03-17', '2027-03-08'],
        ],
        [
            'into the next month, in the next year',
            ['-1FR;UNTIL=20270326', '+1MO;UNTIL=20270430'],
            [day('2026-12-25'), day('2027-01-04')],
            ['2027-03-26', '2027-04-05'],
        ],
        [
            'to the first Monday, as June has no fifth one from the end',
            ['-4MO;UNTIL=20270620', '+1MO;UNTIL=20270630'],
            [day('2027-03-08'), day('2027-03-01')],
            ['2027-06-07', '2027-06-07'],
        ],
        [
            'from a fifth weekday from the end, which June lacks',
            ['-5MO;UNTIL=20270620', '-4MO;UNTIL=20270531'],
            [day('2027-03-01'), day('2027-03-08')],
            ['2027-05-03', '2027-05-10'],
        ],
        [
            'an UNTIL that is in the year 10000 in Amsterdam',
            ['-1FR;UNTIL=99991231T235959Z', '+1MO;UNTIL=22000101T000000Z'],
            [at('2026-10-29T23:30:00Z'), at('2026-11-01T23:30:00Z')],
            ['2199-12-27', '2199-12-02'],
        ],
    ])('a monthly weekday that moves ends in the month it ended in: %s', (_, [was, moved], [from, to], last) => {
        const lastDate = (start: ReturnType<typeof at>, rrule: string) =>
            expandWallClock(
                rrule,
                start.startTime,
                start.timezone,
                start.startTime,
                new Date('2200-01-01T00:00:00Z'),
            ).at(-1)?.occurrenceDate;
        const rrule = shift(`FREQ=MONTHLY;BYDAY=${was}`, from, to);
        expect(rrule).toBe(`FREQ=MONTHLY;BYDAY=${moved}`);
        expect([lastDate(from, `FREQ=MONTHLY;BYDAY=${was}`), lastDate(to, rrule)]).toEqual(last);
    });

    // Thursday 3 December 2026 at 10:00 in New York, its dates up to 7 January, and what it turns into.
    const timed = at('2026-12-03T15:00:00Z', NY);
    const allDay = at('2026-12-03T00:00:00Z', null, true);
    const tokyo = at('2026-12-03T01:00:00Z', 'Asia/Tokyo');
    test.each([
        ['timed to all-day', 'UNTIL=20270108T045959Z', timed, allDay, 'UNTIL=20270107'],
        ['all-day to timed', 'UNTIL=20270107', allDay, timed, 'UNTIL=20270108T045959Z'],
        ['New York to Tokyo', 'UNTIL=20270108T045959Z', timed, tokyo, 'UNTIL=20270107T145959Z'],
        // Outlook ends a series on its last start, which a later clock would otherwise pass.
        [
            'an UNTIL at the last start, to a later time',
            'UNTIL=20270107T150000Z',
            timed,
            at('2026-12-03T17:00:00Z', NY),
            'UNTIL=20270108T045959Z',
        ],
        ['an UNTIL at the last start, to all-day', 'UNTIL=20270107T150000Z', timed, allDay, 'UNTIL=20270107'],
        ['an UNTIL a second before a start, to all-day', 'UNTIL=20270107T145959Z', timed, allDay, 'UNTIL=20270106'],
        [
            'an UNTIL in the last year, to a later time',
            'UNTIL=99991231T235959Z',
            timed,
            at('2026-12-03T17:00:00Z', NY),
            'UNTIL=22000101T000000Z',
        ],
    ])('a switch keeps the last day: %s', (_, until, before, after, kept) => {
        expect(shift(`FREQ=WEEKLY;BYDAY=TH;${until}`, before, after)).toBe(`FREQ=WEEKLY;BYDAY=TH;${kept}`);
    });

    test('a switch a day later moves the last day by that day', () => {
        expect(
            shift('FREQ=WEEKLY;BYDAY=TH;UNTIL=20270108T045959Z', timed, at('2026-12-04T00:00:00Z', null, true)),
        ).toBe('FREQ=WEEKLY;BYDAY=FR;UNTIL=20270108');
    });

    test('an all-day edited date of a timed series moved a day keeps the UNTIL an instant', () => {
        const opened = at('2027-01-07T00:00:00Z', null, true);
        const typed = at('2027-01-08T00:00:00Z', null, true);
        const after = at('2026-12-04T15:00:00Z', NY);
        expect(
            movedRule(
                'FREQ=WEEKLY;BYDAY=TH;UNTIL=20270108T045959Z',
                timed,
                after,
                { from: seriesDay(opened), to: seriesDay(typed) },
                false,
            ).rrule,
        ).toBe('FREQ=WEEKLY;BYDAY=FR;UNTIL=20270109T045959Z');
    });

    test('a switch on an edited date in another week leaves the nth weekday as it is', () => {
        const third = at('2026-12-17T15:00:00Z', NY);
        const typed = at('2026-12-17T00:00:00Z', null, true);
        expect(
            movedRule(
                'FREQ=MONTHLY;BYDAY=+1TH;UNTIL=20270108T045959Z',
                timed,
                allDay,
                { from: seriesDay(third), to: seriesDay(typed) },
                false,
            ).rrule,
        ).toBe('FREQ=MONTHLY;BYDAY=+1TH;UNTIL=20270107');
    });
});

describe('settleRule', () => {
    const event = (start: ReturnType<typeof at>, rrule: string | null) => ({
        ...start,
        endTime: new Date(start.startTime.getTime() + 3600_000),
        rrule,
    });

    test.each([
        // 21:00 on Thursday 3 December in New York is already Friday in UTC.
        ['a day the rule names stays', at('2026-12-04T02:00:00Z', NY), 'FREQ=WEEKLY;BYDAY=TH', '2026-12-04T02:00:00Z'],
        ['the next day it names', at('2026-12-04T02:00:00Z', NY), 'FREQ=WEEKLY;BYDAY=FR', '2026-12-05T02:00:00Z'],
        [
            'at the same clock past a DST change',
            at('2027-03-12T15:00:00Z', NY),
            'FREQ=WEEKLY;BYDAY=MO',
            '2027-03-15T14:00:00Z',
        ],
        ['without a zone, in UTC', at('2026-12-04T02:00:00Z', null), 'FREQ=WEEKLY;BYDAY=TH', '2026-12-10T02:00:00Z'],
        ['all-day, in UTC', at('2026-12-03T00:00:00Z', NY, true), 'FREQ=WEEKLY;BYDAY=FR', '2026-12-04T00:00:00Z'],
        [
            'a rule that names no day moves nothing',
            at('2026-12-03T15:00:00Z', NY),
            'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30',
            '2026-12-03T15:00:00Z',
        ],
        ['no rule moves nothing', at('2026-12-03T15:00:00Z', NY), null, '2026-12-03T15:00:00Z'],
        // The second 01:30 of the night the clocks go back, which its wall clock alone can't name.
        [
            'a repeated hour stays the pass it was',
            at('2026-11-01T06:30:00Z', NY),
            'FREQ=WEEKLY;BYDAY=SU',
            '2026-11-01T06:30:00Z',
        ],
    ])('the start: %s', (_, start, rrule, moved) => {
        const settled = settleRule(event(start, rrule));
        expect([settled.startTime, settled.endTime, settled.rrule]).toEqual([
            new Date(moved),
            new Date(Date.parse(moved) + 3600_000),
            rrule,
        ]);
    });

    test.each([
        ['a date, in New York', at('2026-12-03T15:00:00Z', NY), 'UNTIL=20270107', 'UNTIL=20270108T045959Z'],
        ['a date, in Tokyo', at('2026-12-03T01:00:00Z', 'Asia/Tokyo'), 'UNTIL=20270107', 'UNTIL=20270107T145959Z'],
        ['a date, without a zone', at('2026-12-03T15:00:00Z', null), 'UNTIL=20270107', 'UNTIL=20270107T235959Z'],
        ['an instant', at('2026-12-03T15:00:00Z', NY), 'UNTIL=20270107T150000Z', 'UNTIL=20270107T150000Z'],
        ['a date, all-day', at('2026-12-03T00:00:00Z', null, true), 'UNTIL=20270107', 'UNTIL=20270107'],
        ['a date in the last year', at('2026-12-03T15:00:00Z', NY), 'UNTIL=99991231', 'UNTIL=22000101T000000Z'],
        [
            'the day it starts, all-day with a zone',
            at('2027-01-07T00:00:00Z', 'Asia/Tokyo', true),
            'UNTIL=20270107',
            'UNTIL=20270107',
        ],
        ['an instant, all-day', at('2026-12-03T00:00:00Z', null, true), 'UNTIL=20270107T150000Z', 'UNTIL=20270107'],
    ])('the UNTIL: %s', (_, start, until, settled) => {
        expect(settleRule(event(start, `FREQ=WEEKLY;BYDAY=TH;${until}`)).rrule).toBe(`FREQ=WEEKLY;BYDAY=TH;${settled}`);
    });
});
