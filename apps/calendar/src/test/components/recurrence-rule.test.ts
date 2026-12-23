import { describe, expect, test } from 'bun:test';
import type { CustomRecurrence } from '../../components/recurrence-rule';
import { monthlyOptions, readRecurrence, writeRecurrence } from '../../components/recurrence-rule';

// A Thursday, the fourth and not the last of its month.
const THURSDAY = new Date(2026, 11, 24);
const ZONE = 'America/New_York';

const daily: CustomRecurrence = {
    interval: 1,
    unit: 'day',
    weekdays: [3],
    monthly: 'BYMONTHDAY=24',
    yearly: 'BYMONTH=12;BYMONTHDAY=24',
    ends: 'never',
};
const weekly: CustomRecurrence = { ...daily, unit: 'week' };
const monthly: CustomRecurrence = { ...daily, unit: 'month' };
const yearly: CustomRecurrence = { ...daily, unit: 'year' };

describe('a rule and its fields', () => {
    test.each<[string, CustomRecurrence]>([
        ['FREQ=DAILY', daily],
        ['FREQ=WEEKLY;BYDAY=TH', weekly],
        ['FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR', { ...weekly, interval: 2, weekdays: [0, 4] }],
        ['FREQ=MONTHLY;BYMONTHDAY=24', monthly],
        ['FREQ=MONTHLY;INTERVAL=3;BYDAY=+4TH', { ...monthly, interval: 3, monthly: 'BYDAY=+4TH' }],
        ['FREQ=MONTHLY;BYDAY=-1TH', { ...monthly, monthly: 'BYDAY=-1TH' }],
        ['FREQ=YEARLY;BYMONTH=12;BYMONTHDAY=24', yearly],
        ['FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29', { ...yearly, yearly: 'BYMONTH=2;BYMONTHDAY=29' }],
        ['FREQ=WEEKLY;BYDAY=TH;COUNT=13', { ...weekly, ends: 'after', count: 13 }],
        ['FREQ=WEEKLY;BYDAY=TH;UNTIL=20270325', { ...weekly, ends: 'on', until: '2027-03-25' }],
    ])('%s reads into its fields and is written from them', (rule, fields) => {
        expect(readRecurrence(rule, THURSDAY, ZONE)).toEqual(fields);
        expect(writeRecurrence(fields, THURSDAY)).toBe(rule);
    });

    test.each<[string, string | null, CustomRecurrence]>([
        ['no rule is weekly on the day of the start', null, weekly],
        ['a rule rrule cannot read', 'FREQ=SOMETIMES', weekly],
        ['an hourly rule', 'FREQ=HOURLY', weekly],
        ['a weekly rule without its days', 'FREQ=WEEKLY', weekly],
        ['days out of order', 'FREQ=WEEKLY;BYDAY=FR,MO', { ...weekly, weekdays: [0, 4] }],
        ['a list of month days', 'FREQ=MONTHLY;BYMONTHDAY=1,15', monthly],
        ['a day counted from the end', 'FREQ=MONTHLY;BYMONTHDAY=-2', monthly],
        ['a weekday with BYSETPOS', 'FREQ=MONTHLY;BYDAY=TH;BYSETPOS=2', monthly],
        ['a yearly rule without its day', 'FREQ=YEARLY', yearly],
        ['a yearly rule in two months', 'FREQ=YEARLY;BYMONTH=3,9;BYMONTHDAY=1', yearly],
        ['a yearly day counted from the end', 'FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=-1', yearly],
        ['a position without its sign', 'FREQ=MONTHLY;BYDAY=4TH', { ...monthly, monthly: 'BYDAY=+4TH' }],
        // 25 March 23:59:59 in New York.
        ['an instant', 'FREQ=DAILY;UNTIL=20270326T035959Z', { ...daily, ends: 'on', until: '2027-03-25' }],
    ])('%s', (_name, rule, fields) => {
        expect(readRecurrence(rule, THURSDAY, ZONE)).toEqual(fields);
    });

    test.each([
        ['day', 'FREQ=DAILY', 30, '20270123'],
        ['week', 'FREQ=WEEKLY;BYDAY=TH', 13, '20270325'],
        ['month', 'FREQ=MONTHLY;BYMONTHDAY=24', 12, '20271224'],
        ['year', 'FREQ=YEARLY;BYMONTH=12;BYMONTHDAY=24', 5, '20311224'],
    ] as const)('an end nobody typed follows the unit: %s', (unit, rule, count, until) => {
        const fields = { ...daily, unit };
        expect(writeRecurrence({ ...fields, ends: 'after' }, THURSDAY)).toBe(`${rule};COUNT=${count}`);
        expect(writeRecurrence({ ...fields, ends: 'on' }, THURSDAY)).toBe(`${rule};UNTIL=${until}`);
    });
});

test.each([
    [
        'the fourth and last of its month',
        new Date(2027, 1, 25),
        null,
        ['Monthly on day 25', 'Monthly on the fourth Thursday', 'Monthly on the last Thursday'],
    ],
    ['one more to come', THURSDAY, null, ['Monthly on day 24', 'Monthly on the fourth Thursday']],
    ['a fifth week', new Date(2026, 11, 31), null, ['Monthly on day 31', 'Monthly on the last Thursday']],
    [
        "the rule's own day beside a moved start",
        new Date(2026, 11, 26),
        'FREQ=MONTHLY;BYMONTHDAY=24',
        ['Monthly on day 26', 'Monthly on the fourth Saturday', 'Monthly on the last Saturday', 'Monthly on day 24'],
    ],
    [
        'a yearly rule',
        THURSDAY,
        'FREQ=YEARLY;BYMONTH=12;BYMONTHDAY=20',
        ['Monthly on day 24', 'Monthly on the fourth Thursday'],
    ],
    ['its own day once', THURSDAY, 'FREQ=MONTHLY;BYDAY=4TH', ['Monthly on day 24', 'Monthly on the fourth Thursday']],
])('the monthly choices: %s', (_name, startDate, rule, labels) => {
    expect(monthlyOptions(rule, startDate).map(({ label }) => label)).toEqual(labels);
});
