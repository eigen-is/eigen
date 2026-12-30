import { describe, expect, test } from 'bun:test';
import type { CustomRecurrence } from '../../components/recurrence-rule';
import { readRecurrence, repeatChoices, weeklyRule, writeRecurrence } from '../../components/recurrence-rule';

// A Thursday, the fourth and not the last of its month.
const THURSDAY = new Date(2026, 11, 24);
const ZONE = 'America/New_York';

const RULES = {
    day: 'FREQ=DAILY',
    week: 'FREQ=WEEKLY;BYDAY=TH',
    month: 'FREQ=MONTHLY;BYMONTHDAY=24',
    year: 'FREQ=YEARLY;BYMONTH=12;BYMONTHDAY=24',
};
const daily: CustomRecurrence = { interval: 1, unit: 'day', weekdays: [3], rules: RULES, ends: 'never' };
const weekly: CustomRecurrence = { ...daily, unit: 'week' };

describe('a rule and its fields', () => {
    test.each<[string, CustomRecurrence]>([
        ['FREQ=DAILY', daily],
        ['FREQ=WEEKLY;BYDAY=TH', weekly],
        ['FREQ=MONTHLY;BYMONTHDAY=24', { ...daily, unit: 'month' }],
        ['FREQ=YEARLY;BYMONTH=12;BYMONTHDAY=24', { ...daily, unit: 'year' }],
        ['FREQ=WEEKLY;BYDAY=TH;INTERVAL=2;COUNT=13', { ...weekly, interval: 2, ends: 'after', count: 13 }],
        ['FREQ=WEEKLY;BYDAY=TH;UNTIL=20270325', { ...weekly, ends: 'on', until: '2027-03-25' }],
    ])('%s reads into its fields and is written from them', (rule, fields) => {
        expect(readRecurrence(rule, THURSDAY, ZONE)).toEqual(fields);
        expect(writeRecurrence({ until: '', count: 0, ...fields })).toBe(rule);
    });

    test.each<[string, string | null, CustomRecurrence]>([
        ['no rule is weekly on the day of the start', null, weekly],
        ['a rule rrule cannot read', 'FREQ=SOMETIMES', weekly],
        ['a position rrule refuses', 'FREQ=MONTHLY;BYDAY=MO;BYSETPOS=0', weekly],
        ['an hourly rule', 'FREQ=HOURLY;INTERVAL=4;BYDAY=MO;COUNT=9', weekly],
        [
            'days out of order',
            'FREQ=WEEKLY;BYDAY=FR,MO',
            { ...weekly, weekdays: [0, 4], rules: { ...RULES, week: 'FREQ=WEEKLY;BYDAY=FR,MO' } },
        ],
        [
            'a weekday of a month, which the toggles of a week leave out',
            'FREQ=MONTHLY;BYDAY=TU;BYSETPOS=2',
            { ...daily, unit: 'month', rules: { ...RULES, month: 'FREQ=MONTHLY;BYDAY=TU;BYSETPOS=2' } },
        ],
        // 25 March 23:59:59 in New York.
        ['an instant', 'FREQ=DAILY;UNTIL=20270326T035959Z', { ...daily, ends: 'on', until: '2027-03-25' }],
    ])('%s', (_name, rule, fields) => {
        expect(readRecurrence(rule, THURSDAY, ZONE)).toEqual(fields);
    });

    test.each([
        ['daily on some days', 'FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR'],
        ['weeks that start on Sunday', 'FREQ=WEEKLY;BYDAY=SU,TH;WKST=SU'],
        ['weekly without its days', 'FREQ=WEEKLY'],
        ['monthly without its day', 'FREQ=MONTHLY'],
        ['two month days', 'FREQ=MONTHLY;BYMONTHDAY=1,15'],
        ['the last working day', 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1'],
        ['one counted weekday', 'FREQ=MONTHLY;BYDAY=TU;BYSETPOS=2'],
        ['some months', 'FREQ=MONTHLY;BYMONTH=1,3;BYMONTHDAY=24'],
        ['a counted weekday of a year', 'FREQ=YEARLY;BYMONTH=11;BYDAY=4TH'],
    ])('a change of the end keeps the days: %s', (_name, rule) => {
        const fields = readRecurrence(`${rule};INTERVAL=2;UNTIL=20270326T035959Z`, THURSDAY, ZONE);
        expect(writeRecurrence({ ...fields, ends: 'after', count: 5, until: '' })).toBe(`${rule};INTERVAL=2;COUNT=5`);
    });
});

test.each([
    ['the days it opened with', [1, 3], 'FREQ=WEEKLY;BYDAY=TU,TH;BYSETPOS=1;WKST=SU'],
    ['other days, which its position did not count', [3], 'FREQ=WEEKLY;WKST=SU;BYDAY=TH'],
])('a weekly rule on %s', (_name, weekdays, rule) => {
    const opened = readRecurrence('FREQ=WEEKLY;BYDAY=TU,TH;BYSETPOS=1;WKST=SU', THURSDAY, ZONE);
    expect(weeklyRule(opened, weekdays)).toBe(rule);
});

const DAY_24 = ['FREQ=MONTHLY;BYMONTHDAY=24', 'Monthly on day 24'];
const FOURTH = ['FREQ=MONTHLY;BYDAY=+4TH', 'Monthly on the fourth Thursday'];
const ANNUALLY = ['FREQ=YEARLY;BYMONTH=12;BYMONTHDAY=24', 'Annually on 24 December'];

describe('the choices', () => {
    test.each([
        ['one more Thursday to come', THURSDAY, ['Monthly on day 24', 'Monthly on the fourth Thursday']],
        [
            'the fourth and last of its month',
            new Date(2027, 1, 25),
            ['Monthly on day 25', 'Monthly on the fourth Thursday', 'Monthly on the last Thursday'],
        ],
        ['a fifth week', new Date(2026, 11, 31), ['Monthly on day 31', 'Monthly on the last Thursday']],
    ])('a month offers the days of the start: %s', (_name, startDate, labels) => {
        const opened = readRecurrence(null, startDate, ZONE);
        expect(repeatChoices('month', opened, startDate).map(({ label }) => label)).toEqual(labels);
    });

    // A rule that says what a choice of the start says takes its place, in its own words.
    test.each<[string, string[][]]>([
        ['FREQ=DAILY', [['FREQ=DAILY', 'Every day']]],
        [
            'FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR',
            [
                ['FREQ=DAILY', 'Every day'],
                ['FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR', 'Every weekday'],
            ],
        ],
        ['FREQ=MONTHLY', [['FREQ=MONTHLY', 'Monthly on day 24'], FOURTH]],
        [
            'FREQ=MONTHLY;BYDAY=TH;BYSETPOS=4',
            [DAY_24, ['FREQ=MONTHLY;BYDAY=TH;BYSETPOS=4', 'Monthly on the fourth Thursday']],
        ],
        ...[
            ['FREQ=MONTHLY;BYMONTHDAY=15', 'Monthly on day 15'],
            ['FREQ=MONTHLY;BYDAY=TU;BYSETPOS=2;WKST=SU', 'Monthly on the second Tuesday'],
            ['FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1', 'Monthly on the last weekday'],
            ['FREQ=MONTHLY;BYMONTHDAY=1,15', 'Monthly on the 1st and 15th'],
            ['FREQ=MONTHLY;BYDAY=TU,TH;BYSETPOS=-1', 'Monthly'],
            ['FREQ=MONTHLY;BYMONTH=12;BYMONTHDAY=24', 'Every December on the 24th'],
        ].map((own): [string, string[][]] => [own[0], [DAY_24, FOURTH, own]]),
        ['FREQ=YEARLY', [['FREQ=YEARLY', 'Annually on 24 December']]],
        ...[
            ['FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29', 'Annually on 29 February'],
            ['FREQ=YEARLY;BYYEARDAY=100,-1', 'Annually on the 100th and last day'],
            ['FREQ=YEARLY;BYMONTH=11;BYDAY=4TH', 'Annually on the fourth Thursday in November'],
            ['FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=-1', 'Annually on the last day in February'],
            ['FREQ=YEARLY;BYMONTH=11', 'Annually in November'],
            ['FREQ=YEARLY;BYMONTH=3,9;BYDAY=2TU', 'Every March and September on the second Tuesday'],
        ].map((own): [string, string[][]] => [own[0], [ANNUALLY, own]]),
    ])('%s has its own among them', (rule, choices) => {
        const opened = readRecurrence(rule, THURSDAY, ZONE);
        expect(repeatChoices(opened.unit, opened, THURSDAY).map(({ value, label }) => [value, label])).toEqual(choices);
    });
});
