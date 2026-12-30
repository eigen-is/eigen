import { describe, expect, test } from 'bun:test';
import {
    firstRepeatDay,
    formatEventWhen,
    getInviteStatus,
    guestKey,
    isAttendee,
    isSeriesOccurrence,
    normalizeTimezone,
    occurrenceDateToString,
    occurrencesOf,
    rruleToText,
    viewerTimeZone,
} from '../../../core/calendar/calendar-utils';
import { WINDOWS_ZONES } from '../../../core/calendar/windows-zones';
import type { Attendee, CalendarEventOccurrence, EventInRange } from '../../../types/calendar';
import type { Reference } from '../../../types/owner';
import { testRef } from '../../reference';

describe('isSeriesOccurrence', () => {
    const row = (rrule: string | null, parentEventId: string | null) => ({ rrule, parentEventId });

    test('the master and every occurrence expanded from it belong to a series', () => {
        expect(isSeriesOccurrence(row('FREQ=WEEKLY', null))).toBe(true);
    });

    test('an override with no rule belongs to its series by its link to the master', () => {
        expect(isSeriesOccurrence(row(null, 'evt-master'))).toBe(true);
    });

    test('an event that repeats nowhere and overrides nothing is on its own', () => {
        expect(isSeriesOccurrence(row(null, null))).toBe(false);
    });
});

describe('occurrencesOf', () => {
    const stored = (id: string, title: string, ...days: number[]): EventInRange => ({
        id,
        calendarId: 'cal',
        uid: id,
        uri: `${id}.ics`,
        title,
        description: null,
        location: null,
        startTime: new Date('2026-01-01T09:00:00Z'),
        endTime: new Date('2026-01-01T10:00:00Z'),
        allDay: false,
        rrule: null,
        timezone: null,
        parentEventId: null,
        recurrenceDate: null,
        status: 'confirmed',
        visibility: 'public',
        availability: 'busy',
        sequence: 0,
        etag: 'v1',
        data: { attendees: [] },
        createByUserId: null,
        invitation: false,
        createdAt: new Date(0),
        updatedAt: new Date(0),
        dates: days.map((day) => ({
            startTime: new Date(Date.UTC(2026, 2, day, 9)),
            occurrenceDate: `2026-03-0${day}`,
        })),
    });

    // The schedule view shows events of one start in the order the list has them.
    test('gives each date of each event in order of start, and events of one start as the answer lists them', () => {
        const drawn = occurrencesOf([stored('b', 'Lunch', 3), stored('c', 'Daily', 2, 3, 4), stored('a', 'Moved', 3)]);

        expect(drawn.map((o) => `${o.occurrenceDate} ${o.title} ends ${o.endTime.toISOString()}`)).toEqual([
            '2026-03-02 Daily ends 2026-03-02T10:00:00.000Z',
            '2026-03-03 Lunch ends 2026-03-03T10:00:00.000Z',
            '2026-03-03 Daily ends 2026-03-03T10:00:00.000Z',
            '2026-03-03 Moved ends 2026-03-03T10:00:00.000Z',
            '2026-03-04 Daily ends 2026-03-04T10:00:00.000Z',
        ]);
        expect(drawn[0]).not.toHaveProperty('dates');
    });
});

describe('guestKey', () => {
    const ZOE = testRef('zoe'.padEnd(32, '0'));
    const line = (email: string, ref?: Reference): Attendee => ({ email, status: 'pending', role: 'required', ref });

    test.each([
        ['a stamped line is its stamp, whatever address it holds', line('zoe@old.org', ZOE), ZOE],
        ['a line with no stamp is its mailbox', line(' Zoe@Example.ORG '), 'zoe@example.org'],
        ['an ASCII domain is the mailbox its letters spell', line('Zoe@xn--mnchen-3ya.de'), 'zoe@münchen.de'],
    ])('%s', (_name, attendee, key) => {
        expect(guestKey(attendee)).toBe(key);
    });

    test('two lines of one mailbox are one guest, and grouping keeps both lines', () => {
        const lines = [line('zoe@münchen.de'), line('Zoe@xn--mnchen-3ya.de'), line('zoe@münchen.de', ZOE)];
        const groups = Map.groupBy(lines, guestKey);
        expect([...groups.keys()]).toEqual(['zoe@münchen.de', ZOE]);
        expect(groups.get('zoe@münchen.de')).toEqual([lines[0], lines[1]]);
    });

    test.each([
        ['a stamped line is the person its stamp names', line('zoe@old.org', ZOE), { ref: ZOE }, true],
        ['a stamped line is not whoever brings its address', line('zoe@old.org', ZOE), { email: 'zoe@old.org' }, false],
        [
            'a line with no stamp is whoever brings its mailbox',
            line('Zoe@xn--mnchen-3ya.de'),
            { email: 'zoe@münchen.de' },
            true,
        ],
        ['a line that holds no address is itself', line('urn:uuid:3F2504E0'), line('urn:uuid:3F2504E0'), true],
        ['a space around an address is no part of it', line(' zoe@old.org '), { email: 'zoe@old.org' }, true],
        ['a line with no stamp is no one by stamp alone', line('zoe@old.org'), { ref: ZOE }, false],
    ])('isAttendee: %s', (_name, attendee, who, expected) => {
        expect(isAttendee(attendee, who)).toBe(expected);
    });
});

describe('getInviteStatus', () => {
    const ME = testRef('me'.padEnd(32, '0'));
    const OLD_ME = testRef('oldme'.padEnd(32, '0'));
    const me = { ref: ME, email: 'me@acme.com' };
    const on = (invitation: boolean, attendees: Attendee[]): CalendarEventOccurrence => ({
        id: 'e1',
        calendarId: 'work',
        uid: 'e1@eigen',
        uri: 'e1.ics',
        title: 'Review',
        description: null,
        location: null,
        startTime: new Date('2026-10-09T14:00:00Z'),
        endTime: new Date('2026-10-09T15:00:00Z'),
        allDay: false,
        rrule: null,
        timezone: null,
        parentEventId: null,
        recurrenceDate: null,
        status: 'confirmed',
        visibility: 'public',
        availability: 'busy',
        sequence: 0,
        etag: '1',
        data: { attendees },
        createByUserId: null,
        invitation,
        createdAt: new Date('2026-10-01T00:00:00Z'),
        updatedAt: new Date('2026-10-01T00:00:00Z'),
        occurrenceDate: '2026-10-09',
    });
    const line = (email: string, status: Attendee['status'], ref?: Reference): Attendee => ({
        email,
        status,
        role: 'required',
        ref,
    });

    test('my line is the one my stamp names, even under another address', () => {
        expect(getInviteStatus(on(true, [line('old@acme.com', 'pending', ME)]), me)).toBe('pending');
    });

    test('a line stamped with someone else is not mine, though it holds my address', () => {
        expect(getInviteStatus(on(true, [line('me@acme.com', 'pending', OLD_ME)]), me)).toBeNull();
    });

    test('a line with no stamp is mine by its address, in any case', () => {
        expect(getInviteStatus(on(true, [line('Me@Acme.com', 'declined')]), me)).toBe('declined');
    });

    test('a stamped line is not a viewer with no stamp, though the address is the same', () => {
        expect(getInviteStatus(on(true, [line('me@acme.com', 'pending', ME)]), { email: 'me@acme.com' })).toBeNull();
    });

    test('an event that is not an invitation has no answer of mine to show', () => {
        expect(getInviteStatus(on(false, [line('me@acme.com', 'pending', ME)]), me)).toBeNull();
    });
});

describe('formatEventWhen', () => {
    const start = new Date('2026-09-10T09:00:00Z');
    const end = new Date('2026-09-10T10:00:00Z');

    test('a valid IANA zone shifts the wall-clock time', () => {
        // Sept 2026 is CEST (UTC+2), so 09:00Z renders as 11:00.
        expect(formatEventWhen(start, end, false, 'Europe/Amsterdam', 'UTC')).toContain('11:00');
    });

    test('an event with no stored zone renders in the given fallback, not UTC', () => {
        // What the browser passes: the viewer zone the week grid positions the same event in.
        expect(formatEventWhen(start, end, false, null, 'Europe/Amsterdam')).toContain('11:00');
        expect(formatEventWhen(start, end, false, null, 'UTC')).toContain('9:00');
    });

    test('the viewer fallback agrees with the grid, which reads local Date getters', () => {
        const originalTz = process.env.TZ;
        process.env.TZ = 'Europe/Amsterdam';
        try {
            expect(formatEventWhen(start, end, false, null, viewerTimeZone())).toContain(
                `${start.getHours()}:${String(start.getMinutes()).padStart(2, '0')}`,
            );
        } finally {
            process.env.TZ = originalTz ?? 'UTC';
        }
    });

    test('a timed event reads on a 24-hour clock, and one past midnight reads 00:00, not 24:00', () => {
        expect(formatEventWhen(start, end, false, null, 'UTC')).toBe('Thursday, 10 Sep 2026 · 09:00 – 10:00');
        const late = new Date('2026-09-10T23:00:00Z');
        const pastMidnight = new Date('2026-09-11T00:30:00Z');
        expect(formatEventWhen(late, pastMidnight, false, null, 'UTC')).toBe(
            'Thursday, 10 Sep 2026, 23:00 – Friday, 11 Sep 2026, 00:30',
        );
    });

    test('an all-day event keeps its UTC date whatever the fallback is', () => {
        // Midnight-UTC bounds, exclusive end: one day, 10 Sept, for a viewer west of UTC too.
        const dayStart = new Date('2026-09-10T00:00:00Z');
        const dayEnd = new Date('2026-09-11T00:00:00Z');
        expect(formatEventWhen(dayStart, dayEnd, true, null, 'America/Los_Angeles')).toBe('Thursday, 10 Sep 2026');
    });

    test('a non-IANA zone (pre-normalization stored TZID) falls back instead of throwing', () => {
        expect(formatEventWhen(start, end, false, 'Not/A_Zone', 'Europe/Amsterdam')).toBe(
            formatEventWhen(start, end, false, null, 'Europe/Amsterdam'),
        );
    });
});

describe('occurrenceDateToString', () => {
    test('pads the year to four digits, as a recurrence key does', () => {
        const date = new Date(Date.UTC(2000, 2, 7));
        date.setUTCFullYear(500);
        expect(occurrenceDateToString(date)).toBe('0500-03-07');
    });
});

describe('rruleToText', () => {
    test('says a recurrence as a sentence', () => {
        expect(rruleToText('FREQ=WEEKLY;BYDAY=SU', null)).toBe('Every week on Sunday');
    });

    test('the last date reads day-month-year', () => {
        expect(rruleToText('FREQ=WEEKLY;BYDAY=WE;UNTIL=20261215T225959Z', 'Europe/Amsterdam')).toBe(
            'Every week on Wednesday until 15 December 2026',
        );
    });

    // A cut stores the last second before the cut day in the event's zone, which west of UTC is the next UTC day.
    test('a timed last date is the wall date in the event zone', () => {
        expect(rruleToText('FREQ=WEEKLY;BYDAY=TU;UNTIL=20261216T045959Z', 'America/New_York')).toBe(
            'Every week on Tuesday until 15 December 2026',
        );
    });

    test('an all-day last date reads as written', () => {
        expect(rruleToText('FREQ=DAILY;UNTIL=20261215', 'America/New_York')).toBe('Every day until 15 December 2026');
    });

    test('an event that does not repeat has nothing to say', () => {
        expect(rruleToText(null, null)).toBeNull();
    });

    // A file's own RRULE is untrusted input: the card prints it verbatim rather than nothing.
    test('a rule rrule cannot read comes back as itself', () => {
        expect(rruleToText('FREQ=NEVER', null)).toBe('FREQ=NEVER');
    });

    // rrule's own ordinals stop at a month day, so anything past the 31st reads "131th" without this.
    test('a day of the year past the 31st still gets the right ordinal', () => {
        const text = rruleToText('FREQ=YEARLY;BYYEARDAY=32,101,111,112,113,121,131', null);
        expect(text).toBe('Every year on the 32nd, 101st, 111th, 112th, 113th, 121st and 131st day');
    });

    test('the teens and the month days rrule already spells keep their suffix', () => {
        expect(rruleToText('FREQ=MONTHLY;BYMONTHDAY=1,2,3,11,12,13,21,22,23,31', null)).toBe(
            'Every month on the 1st, 2nd, 3rd, 11th, 12th, 13th, 21st, 22nd, 23rd and 31st',
        );
    });

    test('a count and an interval are numbers, not ordinals', () => {
        expect(rruleToText('FREQ=WEEKLY;INTERVAL=2;COUNT=13', null)).toBe('Every 2 weeks for 13 times');
    });

    // rrule leaves the word out: "Every 2 years December on the 24th", "Every month on the last".
    test.each([
        ['FREQ=YEARLY;INTERVAL=2;BYMONTH=12;BYMONTHDAY=24', 'Every 2 years in December on the 24th'],
        ['FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TU,WE,TH,FR,SA,SU', 'Every 2 weeks on every day'],
        ['FREQ=MONTHLY;BYMONTHDAY=-1', 'Every month on the last day'],
        ['FREQ=MONTHLY;BYMONTHDAY=15,-1;COUNT=12', 'Every month on the 15th and last day for 12 times'],
        [
            'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=-2;UNTIL=20301231',
            'Every February on the second to last day until 31 December 2030',
        ],
        ['FREQ=MONTHLY;BYMONTHDAY=-6', 'Every month on the 6th to last day'],
        ['FREQ=MONTHLY;BYDAY=2TU', 'Every month on the second Tuesday'],
        ['FREQ=MONTHLY;BYDAY=-2TH', 'Every month on the second to last Thursday'],
        ['FREQ=YEARLY;BYDAY=20MO', 'Every year on the 20th Monday'],
        ['FREQ=YEARLY;BYYEARDAY=2', 'Every year on the 2nd day'],
    ])('%s reads as English', (rrule, text) => {
        expect(rruleToText(rrule, null)).toBe(text);
    });

    test.each([
        ['FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1', 'Every month on the last weekday'],
        ['FREQ=MONTHLY;BYDAY=TU;BYSETPOS=2', 'Every month on the second Tuesday'],
        ['FREQ=MONTHLY;BYDAY=SA,SU;BYSETPOS=1', 'Every month on the first weekend day'],
        ['FREQ=MONTHLY;BYDAY=SU,MO,TU,WE,TH,FR,SA;BYSETPOS=2', 'Every month on the second day'],
        ['FREQ=YEARLY;BYMONTH=5;BYDAY=SU;BYSETPOS=2', 'Every May on the second Sunday'],
        [
            'FREQ=YEARLY;INTERVAL=2;BYMONTH=5;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=1',
            'Every 2 years in May on the first weekday',
        ],
        ['FREQ=MONTHLY;BYDAY=TU;BYSETPOS=1,3', 'Every month on the first Tuesday and third Tuesday'],
        ['FREQ=MONTHLY;BYDAY=SA,SU;BYSETPOS=1,-1', 'Every month on the first weekend day and last weekend day'],
    ])('the position in %s is in the words', (rrule, text) => {
        expect(rruleToText(rrule, null)).toBe(text);
    });

    test.each([
        ['FREQ=WEEKLY;BYDAY=MO', 'Every week on Monday'],
        ['FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=1', 'Every weekday'],
        ['FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR', 'Every month on weekdays'],
    ])('%s keeps its words', (rrule, text) => {
        expect(rruleToText(rrule, null)).toBe(text);
    });

    test.each([
        ['FREQ=MONTHLY;BYDAY=TU,TH;BYSETPOS=-1', 'Every month'],
        ['FREQ=MONTHLY;BYDAY=2TU;BYSETPOS=1', 'Every month'],
        ['FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1', 'Every month'],
        ['FREQ=MONTHLY;BYMONTHDAY=1,2;BYDAY=TU;BYSETPOS=1', 'Every month'],
        ['FREQ=WEEKLY;INTERVAL=2;BYDAY=TU;BYSETPOS=1;COUNT=5', 'Every 2 weeks for 5 times'],
        ['FREQ=YEARLY;BYDAY=SU;BYSETPOS=2', 'Every year'],
        ['FREQ=YEARLY;BYMONTH=5;BYYEARDAY=130,140;BYDAY=TU;BYSETPOS=1', 'Every May'],
        ['FREQ=YEARLY;BYMONTH=5;BYWEEKNO=20;BYDAY=TU;BYSETPOS=1', 'Every May'],
        ['FREQ=YEARLY;BYMONTH=5,6;BYDAY=SU;BYSETPOS=2', 'Every May and June'],
    ])('%s leaves out days whose position it has no words for', (rrule, text) => {
        expect(rruleToText(rrule, null)).toBe(text);
    });
});

describe('firstRepeatDay', () => {
    // 24 December 2026 is a Thursday.
    test.each([
        ['the day itself when the rule names it', 'FREQ=WEEKLY;BYDAY=MO,TH', '2026-12-24'],
        ['the next day the rule names', 'FREQ=WEEKLY;BYDAY=MO', '2026-12-28'],
        ['the next one too when the rule skips weeks', 'FREQ=WEEKLY;INTERVAL=3;BYDAY=MO', '2026-12-28'],
        ['a day past the end of the rule', 'FREQ=WEEKLY;BYDAY=MO;UNTIL=20261225', '2026-12-28'],
        ['a 29 February, years on', 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29', '2028-02-29'],
        ['nothing for a day no month has', 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30', undefined],
    ])('%s', (_name, rrule, first) => {
        expect(firstRepeatDay(rrule, '2026-12-24')).toBe(first);
    });
});

describe('normalizeTimezone', () => {
    test('an IANA zone is kept and anything else degrades to null', () => {
        expect(normalizeTimezone('Europe/Amsterdam')).toBe('Europe/Amsterdam');
        expect(normalizeTimezone('Not/A_Zone')).toBeNull();
        expect(normalizeTimezone(null)).toBeNull();
        expect(normalizeTimezone('')).toBeNull();
    });

    test('a Windows zone name resolves to the IANA zone CLDR names for it', () => {
        expect(normalizeTimezone('W. Europe Standard Time')).toBe('Europe/Berlin');
        expect(normalizeTimezone('Pacific Standard Time')).toBe('America/Los_Angeles');
        expect(normalizeTimezone('AUS Eastern Standard Time')).toBe('Australia/Sydney');
    });

    test("any spelling of a zone answers Intl's own", () => {
        expect(normalizeTimezone('EUROPE/amsterdam')).toBe('Europe/Amsterdam');
        expect(normalizeTimezone('america/new_york')).toBe('America/New_York');
    });

    test('a zone spelled as Intl spells it stays as it is', () => {
        const zones = Intl.supportedValuesOf('timeZone').filter((zone) => !WINDOWS_ZONES.has(zone));

        expect(zones.filter((zone) => normalizeTimezone(zone) !== zone)).toEqual([]);
    });

    test('every zone the Windows table names is one Intl knows', () => {
        expect([...WINDOWS_ZONES.keys()].filter((name) => normalizeTimezone(name) === null)).toEqual([]);
    });

    test('a file naming hundreds of zones still answers each of them correctly', () => {
        for (let i = 0; i < 500; i++) {
            expect(normalizeTimezone(`Not/A_Zone_${i}`)).toBeNull();
            expect(normalizeTimezone('Pacific/Auckland')).toBe('Pacific/Auckland');
        }

        expect(normalizeTimezone('Europe/Amsterdam')).toBe('Europe/Amsterdam');
        expect(normalizeTimezone('Not/A_Zone')).toBeNull();
    });

    test('the zones one file repeats cost one formatter each', () => {
        const zones = ['Europe/Amsterdam', 'America/New_York', 'Pacific/Auckland', 'Not/A_Zone'];

        const startedAt = performance.now();
        for (let i = 0; i < 50_000; i++) normalizeTimezone(zones[i % zones.length]);

        expect(performance.now() - startedAt).toBeLessThan(300);
    });
});
