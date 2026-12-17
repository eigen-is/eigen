import { describe, expect, test } from 'bun:test';
import {
    formatEventWhen,
    getInviteStatus,
    guestKey,
    isAttendee,
    isSeriesOccurrence,
    normalizeTimezone,
    occurrenceDateToString,
    occurrenceScopes,
    rruleToText,
    seriesEditFromOccurrence,
    shiftRRuleDays,
    viewerTimeZone,
} from '../../../core/calendar/calendar-utils';
import { WINDOWS_ZONES } from '../../../core/calendar/windows-zones';
import type { Attendee, CalendarEventOccurrence } from '../../../types/calendar';
import type { Reference } from '../../../types/owner';
import { parseReference } from '../../../types/owner';

function ref(value: string): Reference {
    const parsed = parseReference(value);
    if (!parsed) throw new Error(`${value} is not a reference`);
    return parsed.ref;
}

describe('isSeriesOccurrence', () => {
    const row = (rrule: string | null, parentEventId: string | null) => ({ rrule, parentEventId });

    test('the master and every occurrence expanded from it belong to a series', () => {
        expect(isSeriesOccurrence(row('FREQ=WEEKLY', null))).toBe(true);
    });

    test('an override belongs to its series even though it carries no rule of its own', () => {
        expect(isSeriesOccurrence(row(null, 'evt-master'))).toBe(true);
    });

    test('an event that repeats nowhere and overrides nothing is on its own', () => {
        expect(isSeriesOccurrence(row(null, null))).toBe(false);
    });
});

describe('occurrenceScopes', () => {
    const row = (rrule: string | null, parentEventId: string | null) => ({ rrule, parentEventId });

    test('an occurrence of a series offers this one, this and following, and all', () => {
        expect(occurrenceScopes(row('FREQ=WEEKLY', null))).toEqual(['this', 'this-and-following', 'all']);
    });

    test('an override has no rule to cut, so it offers this one and all', () => {
        expect(occurrenceScopes(row(null, 'evt-master'))).toEqual(['this', 'all']);
    });

    test('an event on its own offers no choice', () => {
        expect(occurrenceScopes(row(null, null))).toEqual([]);
    });
});

describe('guestKey', () => {
    const ZOE = ref('zoe'.padEnd(32, '0'));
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
        ['a line with no stamp is no one by stamp alone', line('zoe@old.org'), { ref: ZOE }, false],
    ])('isAttendee: %s', (_name, attendee, who, expected) => {
        expect(isAttendee(attendee, who)).toBe(expected);
    });
});

describe('getInviteStatus', () => {
    const ME = ref('me'.padEnd(32, '0'));
    const OLD_ME = ref('oldme'.padEnd(32, '0'));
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
});

// The edit dialog opens on the occurrence the user clicked, and "all events in series" saves on the master:
// only what they changed travels, and the times travel as a delta so the series keeps its earlier occurrences.
describe('seriesEditFromOccurrence', () => {
    // A weekly 09:00–10:00 series from 2 Nov, opened on the 9 Nov occurrence.
    const master = { startTime: new Date('2026-11-02T09:00:00Z'), endTime: new Date('2026-11-02T10:00:00Z') };
    type SeriesEdit = Parameters<typeof seriesEditFromOccurrence>[0];
    const occurrence: SeriesEdit = {
        title: 'Weekly Sync',
        description: null,
        location: null,
        allDay: false,
        startTime: new Date('2026-11-09T09:00:00Z'),
        endTime: new Date('2026-11-09T10:00:00Z'),
    };

    test('a dialog nobody touched sends nothing at all', () => {
        expect(seriesEditFromOccurrence(occurrence, master, occurrence)).toEqual({});
    });

    test('a new time of day shifts the master by that delta, not to the occurrence date', () => {
        const patch = seriesEditFromOccurrence(occurrence, master, {
            ...occurrence,
            startTime: new Date('2026-11-09T11:00:00Z'),
            endTime: new Date('2026-11-09T12:00:00Z'),
        });
        expect(patch.startTime?.toISOString()).toBe('2026-11-02T11:00:00.000Z');
        expect(patch.endTime?.toISOString()).toBe('2026-11-02T12:00:00.000Z');
    });

    test('a longer occurrence stretches the series and leaves its start alone', () => {
        const patch = seriesEditFromOccurrence(occurrence, master, {
            ...occurrence,
            endTime: new Date('2026-11-09T11:30:00Z'),
        });
        expect(patch.startTime).toBeUndefined();
        expect(patch.endTime?.toISOString()).toBe('2026-11-02T11:30:00.000Z');
    });

    test('picking another day moves every occurrence by whole days', () => {
        const patch = seriesEditFromOccurrence(occurrence, master, {
            ...occurrence,
            startTime: new Date('2026-11-11T09:00:00Z'),
            endTime: new Date('2026-11-11T10:00:00Z'),
        });
        expect(patch.startTime?.toISOString()).toBe('2026-11-04T09:00:00.000Z');
        expect(patch.endTime?.toISOString()).toBe('2026-11-04T10:00:00.000Z');
    });

    test('an override title reaches the series only when the user retypes it', () => {
        const override: SeriesEdit = { ...occurrence, title: 'Solo Edited' };
        expect(seriesEditFromOccurrence(override, master, override).title).toBeUndefined();
        expect(seriesEditFromOccurrence(override, master, { ...override, title: 'Renamed' }).title).toBe('Renamed');
    });

    test('a cleared description and a new location travel, an untouched one does not', () => {
        const described: SeriesEdit = { ...occurrence, description: 'Agenda', location: 'Room 1' };
        const patch = seriesEditFromOccurrence(described, master, {
            ...described,
            description: null,
            location: 'Room 2',
        });
        expect(patch).toEqual({ description: null, location: 'Room 2' });
    });

    test('turning the series all-day restates both bounds, midnight UTC to midnight UTC', () => {
        const patch = seriesEditFromOccurrence(occurrence, master, {
            ...occurrence,
            allDay: true,
            startTime: new Date('2026-11-09T00:00:00Z'),
            endTime: new Date('2026-11-10T00:00:00Z'),
        });
        expect(patch.allDay).toBe(true);
        expect(patch.startTime?.toISOString()).toBe('2026-11-02T00:00:00.000Z');
        expect(patch.endTime?.toISOString()).toBe('2026-11-03T00:00:00.000Z');
    });
});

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

// Every stored timezone, every parsed TZID and every serialized VEVENT passes through here, and one
// calendar file names the same handful of zones on every event it holds. The TZIDs are a stranger's
// strings, so whatever remembers an answer stays bounded and keeps answering correctly when it fills.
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
