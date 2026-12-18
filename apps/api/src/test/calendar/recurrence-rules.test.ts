import { describe, expect, test } from 'bun:test';
import { shiftRRuleDays } from '../../lib/calendar/recurrence';

// A series' rule names its days in the wall clock its start reads in, so a start moved to another day takes the rule
// along: RRule expands only the days the rule names, and a start the rule misses drops out of its own series.
describe('shiftRRuleDays', () => {
    const at = (iso: string, timezone: string | null = 'Europe/Amsterdam', allDay = false) => ({
        startTime: new Date(iso),
        allDay,
        timezone,
    });
    const monday = at('2026-12-14T08:00:00Z');

    test('a weekly day moves with the start, from Monday to Wednesday', () => {
        expect(shiftRRuleDays('FREQ=WEEKLY;BYDAY=MO', monday, at('2026-12-16T08:00:00Z'))).toBe('FREQ=WEEKLY;BYDAY=WE');
    });

    test('a move across the week boundary wraps the weekday, either way', () => {
        expect(shiftRRuleDays('FREQ=WEEKLY;BYDAY=FR', at('2026-12-18T08:00:00Z'), monday)).toBe('FREQ=WEEKLY;BYDAY=MO');
        expect(shiftRRuleDays('FREQ=WEEKLY;BYDAY=MO', monday, at('2026-12-13T08:00:00Z'))).toBe('FREQ=WEEKLY;BYDAY=SU');
    });

    test('a monthly nth weekday keeps its prefix and counts it again at the new date', () => {
        // 16 December 2026 is the third Wednesday, and 30 December the last one.
        expect(shiftRRuleDays('FREQ=MONTHLY;BYDAY=+2MO', monday, at('2026-12-16T08:00:00Z'))).toBe(
            'FREQ=MONTHLY;BYDAY=+3WE',
        );
        expect(shiftRRuleDays('FREQ=MONTHLY;BYDAY=-1MO', at('2026-12-28T08:00:00Z'), at('2026-12-30T08:00:00Z'))).toBe(
            'FREQ=MONTHLY;BYDAY=-1WE',
        );
        expect(shiftRRuleDays('FREQ=MONTHLY;BYDAY=+1MO', at('2026-12-07T08:00:00Z'), at('2026-12-01T08:00:00Z'))).toBe(
            'FREQ=MONTHLY;BYDAY=+1TU',
        );
    });

    test('a yearly date moves to the new day and month', () => {
        expect(
            shiftRRuleDays(
                'FREQ=YEARLY;BYMONTH=12;BYMONTHDAY=31',
                at('2026-12-31T08:00:00Z'),
                at('2027-01-02T08:00:00Z'),
            ),
        ).toBe('FREQ=YEARLY;BYMONTH=1;BYMONTHDAY=2');
    });

    test('the day counts in the series zone, where the UTC day can differ', () => {
        // 08:00 and 14:00 on Monday in Auckland fall on Sunday and Monday in UTC.
        const auckland = (iso: string) => at(iso, 'Pacific/Auckland');
        const rule = 'FREQ=WEEKLY;BYDAY=MO';
        expect(shiftRRuleDays(rule, auckland('2026-12-13T19:00:00Z'), auckland('2026-12-14T01:00:00Z'))).toBe(rule);
        expect(shiftRRuleDays(rule, auckland('2026-12-13T19:00:00Z'), auckland('2026-12-15T19:00:00Z'))).toBe(
            'FREQ=WEEKLY;BYDAY=WE',
        );
    });

    test('a series without a zone counts in UTC, and an all-day one always does', () => {
        // 23:30 UTC on Monday is already Tuesday in Amsterdam, where the saved series will read its rule.
        const instant = '2026-12-14T23:30:00Z';
        expect(shiftRRuleDays('FREQ=WEEKLY;BYDAY=MO', at(instant, null), at(instant))).toBe('FREQ=WEEKLY;BYDAY=TU');
        expect(
            shiftRRuleDays(
                'FREQ=WEEKLY;BYDAY=MO',
                at('2026-12-14T00:00:00Z', 'America/Los_Angeles', true),
                at('2026-12-16T00:00:00Z', 'America/Los_Angeles', true),
            ),
        ).toBe('FREQ=WEEKLY;BYDAY=WE');
    });

    test('a rule with no day of the start in it, or a set of weekdays, stays as it is', () => {
        const wednesday = at('2026-12-16T08:00:00Z');
        expect(shiftRRuleDays('FREQ=DAILY', monday, wednesday)).toBe('FREQ=DAILY');
        expect(shiftRRuleDays('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', monday, wednesday)).toBe(
            'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
        );
    });

    test('a new time on the same day leaves the rule untouched', () => {
        const rule = 'FREQ=WEEKLY;BYDAY=MO;COUNT=5';
        expect(shiftRRuleDays(rule, monday, at('2026-12-14T15:00:00Z'))).toBe(rule);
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
        expect(shiftRRuleDays(`FREQ=WEEKLY;BYDAY=MO;${until}`, from, to)).toBe(`FREQ=WEEKLY;BYDAY=WE;${moved}`);
    });
});
