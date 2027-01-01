import { describe, expect, test } from 'bun:test';
import { testRef } from '@workspace/lib/test/reference';
import type { Attendee, CalendarEvent } from '@workspace/lib/types/calendar';
import { guestMessages } from '../../lib/calendar/guest-messages';
import type { GuestMessage, Series } from '../../lib/calendar/types';

const HOUR = 3600_000;
const guest = (email: string, ref?: string): Attendee => ({
    email,
    status: 'pending',
    role: 'required',
    ...(ref && { ref: testRef(ref) }),
});
const ANN = guest('ann@example.org');
const BOB = guest('bob@example.org');
// Carol is invited to single dates only.
const CAROL = guest('carol@example.org');

const master = (over: Partial<CalendarEvent> = {}): CalendarEvent => ({
    id: 'master',
    calendarId: 'work',
    uid: 'weekly@eigen',
    uri: 'weekly.ics',
    title: 'Weekly',
    description: null,
    location: null,
    startTime: new Date('2027-02-01T09:00:00Z'),
    endTime: new Date('2027-02-01T10:00:00Z'),
    allDay: false,
    rrule: 'FREQ=WEEKLY;COUNT=4',
    timezone: null,
    parentEventId: null,
    recurrenceDate: null,
    status: 'confirmed',
    visibility: 'public',
    availability: 'busy',
    sequence: 1,
    etag: 'etag',
    data: { attendees: [ANN, BOB] },
    createByUserId: null,
    invitation: false,
    createdAt: new Date('2027-01-01T00:00:00Z'),
    updatedAt: new Date('2027-01-01T00:00:00Z'),
    ...over,
});

const date = (key: string, over: Partial<CalendarEvent> = {}): CalendarEvent =>
    master({
        id: `date-${key}`,
        rrule: null,
        parentEventId: 'master',
        recurrenceDate: key,
        startTime: new Date(`${key}T09:00:00Z`),
        endTime: new Date(`${key}T10:00:00Z`),
        data: { attendees: [ANN, BOB, CAROL] },
        ...over,
    });

const series = (head: CalendarEvent, ...dates: CalendarEvent[]): Series => ({ master: head, dates });

// Each message as one line: what, to whom, about which date, and whether it is new to them.
const told = (messages: readonly GuestMessage[]) =>
    messages.map((m) => `${m.method} ${m.guest.email} ${m.date?.recurrenceDate ?? 'series'}${m.isNew ? ' new' : ''}`);

describe('guestMessages', () => {
    test('a new event invites every guest to the series', () => {
        expect(told(guestMessages(null, series(master())))).toEqual([
            'REQUEST ann@example.org series new',
            'REQUEST bob@example.org series new',
        ]);
    });

    test('a restored series is new to everyone, since a cancelled event is held by nobody', () => {
        const before = series(master({ status: 'cancelled' }));
        expect(told(guestMessages(before, series(master())))).toEqual([
            'REQUEST ann@example.org series new',
            'REQUEST bob@example.org series new',
        ]);
    });

    test('a deleted series cancels it once for everyone who held any of it, a guest of one date included', () => {
        const before = series(master(), date('2027-02-08'), date('2027-02-15', { status: 'cancelled' }));
        const gone = master({ status: 'cancelled', sequence: 5, updatedAt: new Date('2027-01-09T00:00:00Z') });
        const messages = guestMessages(before, { ...before, master: gone });
        expect(told(messages)).toEqual([
            'CANCEL ann@example.org series',
            'CANCEL bob@example.org series',
            'CANCEL carol@example.org series',
        ]);
        // The slot the guests last saw, at the revision the delete raised.
        expect(messages[0].master.status).toBe('confirmed');
        expect(messages[0].master.sequence).toBe(5);
        expect(messages[0].master.updatedAt).toEqual(gone.updatedAt);
    });

    test('a cancelled series tells nobody again', () => {
        const cancelled = series(master({ status: 'cancelled' }), date('2027-02-08'));
        const deleted = { ...cancelled, master: { ...cancelled.master, sequence: 9 } };
        expect(guestMessages(cancelled, deleted)).toEqual([]);
    });

    test('a changed series reaches every guest on it, and one taken off it hears a CANCEL first', () => {
        const before = series(master());
        const after = series(master({ title: 'Weekly sync', data: { attendees: [BOB, CAROL] } }));
        expect(told(guestMessages(before, after))).toEqual([
            'CANCEL ann@example.org series',
            'REQUEST bob@example.org series',
            'REQUEST carol@example.org series new',
        ]);
    });

    test('a changed date reaches who is on it: an update, a new guest, and a CANCEL for one taken off', () => {
        const before = series(master(), date('2027-02-08', { data: { attendees: [ANN, BOB] } }));
        const after = series(master(), date('2027-02-08', { title: 'Moved', data: { attendees: [ANN, CAROL] } }));
        expect(told(guestMessages(before, after))).toEqual([
            'CANCEL bob@example.org 2027-02-08',
            'REQUEST ann@example.org 2027-02-08',
            'REQUEST carol@example.org 2027-02-08 new',
        ]);
    });

    test('an event made private reaches every guest, so their copies hide too', () => {
        expect(told(guestMessages(series(master()), series(master({ visibility: 'private' }))))).toEqual([
            'REQUEST ann@example.org series',
            'REQUEST bob@example.org series',
        ]);
    });

    test('a series with thousands of deleted dates reads each date a few times, not once per other date', () => {
        const count = 2000;
        let reads = 0;
        const deleted = Array.from({ length: count }, (_, day) => {
            const key = new Date(Date.UTC(2027, 1, 1 + day)).toISOString().slice(0, 10);
            const row = date(key, { status: 'cancelled' });
            return Object.defineProperty(row, 'recurrenceDate', {
                get: () => {
                    reads++;
                    return key;
                },
            });
        });
        const daily = master({ rrule: 'FREQ=DAILY' });
        const renamed = guestMessages(series(daily, ...deleted), series({ ...daily, title: 'Daily' }, ...deleted));
        expect(told(renamed)).toEqual(['REQUEST ann@example.org series', 'REQUEST bob@example.org series']);
        expect(reads).toBeLessThan(10 * count);
    });

    test('a date nobody changed tells nobody', () => {
        const both = series(master(), date('2027-02-08'), date('2027-02-15', { status: 'cancelled' }));
        expect(guestMessages(both, series(both.master, ...both.dates))).toEqual([]);
    });

    test('a date set apart with nothing a guest sees changed tells nobody', () => {
        const recolored = date('2027-02-08', { data: { attendees: [ANN, BOB], color: '#ff0000' } });
        expect(guestMessages(series(master()), series(master(), recolored))).toEqual([]);
    });

    test('a cancelled date cancels it for the guests the series gave it', () => {
        const after = series(master(), date('2027-02-08', { status: 'cancelled', sequence: 2 }));
        expect(told(guestMessages(series(master()), after))).toEqual([
            'CANCEL ann@example.org 2027-02-08',
            'CANCEL bob@example.org 2027-02-08',
        ]);
    });

    test("a moved date's CANCEL names its moved slot, at the revision the cancel gave it", () => {
        const moved = date('2027-02-08', {
            title: 'Moved',
            startTime: new Date('2027-02-08T14:00:00Z'),
            endTime: new Date('2027-02-08T15:00:00Z'),
        });
        const cancelled = date('2027-02-08', { status: 'cancelled', sequence: 4, updatedAt: new Date('2027-01-05') });
        const [message] = guestMessages(series(master(), moved), series(master(), cancelled));
        expect(message.method).toBe('CANCEL');
        expect(message.date?.title).toBe('Moved');
        expect(message.date?.startTime).toEqual(moved.startTime);
        expect(message.date?.sequence).toBe(4);
        expect(message.date?.updatedAt).toEqual(cancelled.updatedAt);
        expect(message.master.id).toBe('master');
    });

    test('a guest of one date hears a series-wide change of that date, and nothing of a date that kept its own', () => {
        const before = series(master(), date('2027-02-08'), date('2027-02-15', { title: 'Own title' }));
        const after = series(
            master({ title: 'Weekly sync' }),
            date('2027-02-08', { title: 'Weekly sync' }),
            before.dates[1],
        );
        expect(told(guestMessages(before, after))).toEqual([
            'REQUEST ann@example.org series',
            'REQUEST bob@example.org series',
            'REQUEST carol@example.org 2027-02-08',
        ]);
    });

    test('a guest of one date a shortened rule drops hears a CANCEL for it', () => {
        const before = series(master(), date('2027-02-22'));
        const after = series(master({ rrule: 'FREQ=WEEKLY;COUNT=2' }));
        expect(told(guestMessages(before, after))).toEqual([
            'CANCEL carol@example.org 2027-02-22',
            'REQUEST ann@example.org series',
            'REQUEST bob@example.org series',
        ]);
    });

    test('a series moved to another time gives a guest of one date a CANCEL for the old date and a new one', () => {
        const before = series(master(), date('2027-02-08'));
        const later = master({
            startTime: new Date(master().startTime.getTime() + HOUR),
            endTime: new Date(master().endTime.getTime() + HOUR),
        });
        const messages = guestMessages(before, series(later, date('2027-02-08')));
        expect(told(messages)).toEqual([
            'CANCEL carol@example.org 2027-02-08',
            'REQUEST ann@example.org series',
            'REQUEST bob@example.org series',
            'REQUEST carol@example.org 2027-02-08 new',
        ]);
        // A CANCEL names its date through the series the guest last saw, a REQUEST through the series now.
        expect(messages[0].master.startTime).toEqual(master().startTime);
        expect(messages[3].master.startTime).toEqual(later.startTime);
    });

    test('a stamp swapped on one address reaches its new person as new, and cancels the old stamp', () => {
        const [OLD, NEW] = ['old'.padEnd(32, '0'), 'new'.padEnd(32, '0')];
        const zoe = (ref: string) => master({ rrule: null, data: { attendees: [guest('zoe@example.org', ref)] } });
        const messages = guestMessages(series(zoe(OLD)), series(zoe(NEW)));
        expect(messages.map((m) => [m.method, m.guest.ref, m.isNew])).toEqual([
            ['CANCEL', testRef(OLD), false],
            ['REQUEST', testRef(NEW), true],
        ]);
    });

    test('two lines of one mailbox hear once', () => {
        const zoe = [guest('zoe@münchen.de'), guest('Zoe@xn--mnchen-3ya.de')];
        expect(told(guestMessages(null, series(master({ data: { attendees: zoe } }))))).toEqual([
            'REQUEST zoe@münchen.de series new',
        ]);
    });

    const single = master({ rrule: null, timezone: 'Europe/Amsterdam', data: { attendees: [ANN] } });
    test.each<[string, Partial<CalendarEvent>]>([
        ['a color', { data: { attendees: [ANN], color: '#ff0000' } }],
        ['a reminder', { data: { attendees: [ANN], reminders: [{ type: 'email', minutes: 10 }] } }],
        ['the spelling of an address', { data: { attendees: [guest('ANN@Example.org')] } }],
        ['the ORGANIZER line', { data: { attendees: [ANN], organizer: { email: 'me@example.org' } } }],
        ['the zone of an event that does not repeat', { timezone: 'Europe/London' }],
        ['the revision', { sequence: 7, updatedAt: new Date('2027-01-07') }],
    ])('%s tells nobody', (_name, change) => {
        expect(guestMessages(series(single), series({ ...single, ...change }))).toEqual([]);
    });

    test('the zone of a repeating event reaches its guests, since its rule steps in that zone', () => {
        const zoned = master({ timezone: 'Europe/Amsterdam' });
        expect(told(guestMessages(series(zoned), series({ ...zoned, timezone: 'Europe/London' })))).toEqual([
            'REQUEST ann@example.org series',
            'REQUEST bob@example.org series',
        ]);
    });
});
