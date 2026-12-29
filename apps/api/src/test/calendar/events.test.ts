import { describe, expect, test } from 'bun:test';
import { occurrencesOf } from '@workspace/lib/calendar/calendar-utils';
import type { Calendar } from '../../lib/calendar/calendar';
import {
    ctagOf,
    defaultCalendarId,
    makeCalendar,
    putResource,
    resourceRowOf,
    resourceTextOf,
    storedEvents,
    vevent,
} from '../calendar-test-helpers';
import { breakTransaction } from '../db-test-helpers';
import type { TestHome } from '../home-test-helpers';
import { vcal } from '../ics-test-helpers';
import { rejectionOf } from '../rejection-test-helpers';
import { findOrFail } from '../wait-test-helpers';

describe('a patch that changes nothing', () => {
    // A client's own spelling, which a rewrite through the store must not get a chance to disturb.
    const CLIENT_LINES = [
        'DURATION:PT1H',
        'X-CLIENT;X-P="a b":kept',
        'ATTENDEE;PARTSTAT=TENTATIVE;ROLE=REQ-PARTICIPANT:mailto:g@example.com',
    ];
    const stored = async () => {
        const harness = await makeCalendar();
        const calendarId = await defaultCalendarId(harness);
        const calendar = harness.instance;
        const body = vcal([
            'BEGIN:VEVENT',
            'UID:same',
            'DTSTART:20260401T100000Z',
            'SUMMARY:Same',
            // Apple Calendar and Thunderbird name the account itself on every event they send guests.
            `ORGANIZER:mailto:${calendar.home.user.email}`,
            ...CLIENT_LINES,
            'END:VEVENT',
        ]);
        await putResource(calendar, calendarId, 'same.ics', body);
        const event = storedEvents(calendar, calendarId)[0];
        return { calendar, calendarId, event, ctag: ctagOf(calendar, calendarId) };
    };

    test('a save restating the stored event leaves the row and the bytes alone', async () => {
        const { calendar, calendarId, event, ctag } = await stored();
        const row = resourceRowOf(calendar, calendarId, 'same.ics');

        const saved = await calendar.updateEvent(calendarId, event.id, {
            title: event.title,
            startTime: event.startTime,
            endTime: event.endTime,
            allDay: event.allDay,
            timezone: event.timezone,
            data: event.data,
        });

        expect(saved.etag).toBe(event.etag);
        expect(ctagOf(calendar, calendarId)).toBe(ctag);
        expect(resourceRowOf(calendar, calendarId, 'same.ics').ics).toEqual(row.ics);
    });

    test('an answer the guest already gave moves no ctag', async () => {
        const { calendar, calendarId, event, ctag } = await stored();

        await calendar.receiveAttendeeStatus(event.id, { email: 'g@example.com' }, 'tentative');

        expect(ctagOf(calendar, calendarId)).toBe(ctag);
        expect(storedEvents(calendar, calendarId)[0].etag).toBe(event.etag);
    });
});

test("a later start with the same end shortens a client's event that states a DURATION", async () => {
    const harness = await makeCalendar();
    const calendarId = await defaultCalendarId(harness);
    const calendar = harness.instance;
    const body = vcal(['BEGIN:VEVENT', 'UID:length', 'DTSTART:20260401T100000Z', 'DURATION:PT1H', 'END:VEVENT']);
    await putResource(calendar, calendarId, 'length.ics', body);
    const [{ id, endTime }] = storedEvents(calendar, calendarId);
    const startTime = new Date('2026-04-01T10:30:00Z');

    await calendar.updateEvent(calendarId, id, { startTime, endTime });

    const [saved] = storedEvents(calendar, calendarId);
    expect([saved.startTime, saved.endTime]).toEqual([startTime, endTime]);
});

test('an event that ends past the year 9999, which a file cannot say, is refused and keeps what it had', async () => {
    const harness = await makeCalendar();
    const calendarId = await defaultCalendarId(harness);
    const calendar = harness.instance;
    const times = { startTime: new Date('2027-01-04T00:00:00Z'), endTime: new Date('2027-01-05T00:00:00Z') };
    const past = { title: 'Long', allDay: true, ...times, endTime: new Date(Date.UTC(10000, 0, 1)) };
    const { id } = await calendar.createEvent(calendarId, { ...past, ...times }, calendar.home.user);

    expect(await rejectionOf(calendar.updateEvent(calendarId, id, past))).toMatchObject({ status: 400 });
    expect(await rejectionOf(calendar.createEvent(calendarId, past, calendar.home.user))).toMatchObject({
        status: 400,
    });
    expect(storedEvents(calendar, calendarId)).toMatchObject([{ id, ...times }]);
});

describe("the first web save of a client's event", () => {
    const GUEST = 'guest@example.com';
    const AMSTERDAM = [
        'BEGIN:VTIMEZONE',
        'TZID:Europe/Amsterdam',
        'BEGIN:STANDARD',
        'TZOFFSETFROM:+0200',
        'TZOFFSETTO:+0100',
        'DTSTART:19961027T030000',
        'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
        'END:STANDARD',
        'BEGIN:DAYLIGHT',
        'TZOFFSETFROM:+0100',
        'TZOFFSETTO:+0200',
        'DTSTART:19810329T020000',
        'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
        'END:DAYLIGHT',
        'END:VTIMEZONE',
    ];
    // Each as the client writes it: the parameters and spellings Eigen's form can't restate are the point.
    const CLIENT_EVENTS = (owner: string): Record<string, string[]> => ({
        outlook: [
            `ATTENDEE;CN="Guest One";RSVP=TRUE:mailto:${GUEST}`,
            'DESCRIPTION;LANGUAGE=en-us:Agenda\\n',
            'DTSTART;TZID="W. Europe Standard Time":20261110T100000',
            'DTEND;TZID="W. Europe Standard Time":20261110T110000',
            'LOCATION;LANGUAGE=en-us:Room 1',
            `ORGANIZER;CN="The Owner":mailto:${owner}`,
            'SUMMARY;LANGUAGE=en-us:Standup',
            'X-MICROSOFT-CDO-BUSYSTATUS:BUSY',
        ],
        exchange: [
            `ORGANIZER;CN=The Owner:MAILTO:${owner}`,
            `ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE;CN=Guest One:MAILTO:${GUEST}`,
            'SUMMARY;LANGUAGE=en-US:Standup',
            'DTSTART:20261110T090000Z',
            'DTEND:20261110T100000Z',
            'STATUS:CONFIRMED',
        ],
        thunderbird: [
            'SUMMARY:Standup',
            `ORGANIZER;RSVP=FALSE;PARTSTAT=ACCEPTED;ROLE=CHAIR:mailto:${owner}`,
            `ATTENDEE;RSVP=TRUE;PARTSTAT=NEEDS-ACTION;ROLE=REQ-PARTICIPANT:mailto:${GUEST}`,
            'DTSTART;TZID=Europe/Amsterdam:20261110T100000',
            'DTEND;TZID=Europe/Amsterdam:20261110T110000',
            'X-MOZ-GENERATION:1',
        ],
        apple: [
            `ATTENDEE;CN="The Owner";CUTYPE=INDIVIDUAL;EMAIL="${owner}";PARTSTAT=ACCEPTED;ROLE=CHAIR:mailto:${owner}`,
            `ATTENDEE;CN="${GUEST}";CUTYPE=INDIVIDUAL;EMAIL="${GUEST}";RSVP=TRUE;SCHEDULE-STATUS=1.2:mailto:${GUEST}`,
            'DTSTART;TZID=Europe/Amsterdam:20261110T100000',
            'DTEND;TZID=Europe/Amsterdam:20261110T110000',
            `ORGANIZER;CN="The Owner";EMAIL="${owner}";SCHEDULE-AGENT=NONE:mailto:${owner}`,
            'RRULE:FREQ=WEEKLY;INTERVAL=1',
            'SUMMARY:Standup',
            'URL;VALUE=URI:https://example.com/agenda',
        ],
        google: [
            'DTSTART:20261110T090000Z',
            'DTEND:20261110T100000Z',
            `ORGANIZER;CN=${owner}:mailto:${owner}`,
            `ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE;CN=${GUEST};X-NUM-GUESTS=0:mailto:${GUEST}`,
            'DESCRIPTION:',
            'LOCATION:',
            'STATUS:CONFIRMED',
            'SUMMARY:Standup',
        ],
    });
    const stored = async (client: string) => {
        const harness = await makeCalendar();
        const calendarId = await defaultCalendarId(harness);
        const calendar = harness.instance;
        const body = ['BEGIN:VEVENT', 'UID:client', ...CLIENT_EVENTS(harness.user.email)[client], 'END:VEVENT'];
        await putResource(calendar, calendarId, 'client.ics', vcal(AMSTERDAM, body));
        return { calendar, calendarId, event: storedEvents(calendar, calendarId)[0] };
    };

    for (const client of ['outlook', 'exchange', 'thunderbird', 'apple', 'google']) {
        test(`${client}'s bytes stay when the form restates what it read`, async () => {
            const { calendar, calendarId, event } = await stored(client);
            const before = await resourceTextOf(calendar, calendarId, 'client.ics');

            const saved = await calendar.updateEvent(calendarId, event.id, {
                title: event.title,
                description: event.description,
                location: event.location,
                startTime: event.startTime,
                endTime: event.endTime,
                allDay: event.allDay,
                timezone: event.timezone,
                rrule: event.rrule,
                data: event.data,
            });

            expect(await resourceTextOf(calendar, calendarId, 'client.ics')).toBe(before);
            expect(saved.etag).toBe(event.etag);
        });
    }

    test('an edit rewrites what it changes and leaves the parameters beside it', async () => {
        const { calendar, calendarId, event } = await stored('outlook');

        await calendar.updateEvent(calendarId, event.id, { title: 'Retro', location: event.location });

        const text = await resourceTextOf(calendar, calendarId, 'client.ics');
        expect(text).toContain('SUMMARY:Retro');
        expect(text).toContain('LOCATION;LANGUAGE=en-us:Room 1');
    });

    test('a guest answer moves their PARTSTAT and no other parameter', async () => {
        const { calendar, calendarId, event } = await stored('thunderbird');

        await calendar.receiveAttendeeStatus(event.id, { email: GUEST }, 'accepted');

        const text = (await resourceTextOf(calendar, calendarId, 'client.ics')).replaceAll('\r\n ', '');
        expect(text).toContain(`ATTENDEE;RSVP=TRUE;PARTSTAT=ACCEPTED;ROLE=REQ-PARTICIPANT:mailto:${GUEST}`);
        expect(text).toContain(';RSVP=FALSE;PARTSTAT=ACCEPTED;ROLE=CHAIR;X-EIGEN-USER=');
    });

    test('the same wall clock in another zone is another time, so the TZID still counts', async () => {
        const { calendar, calendarId, event } = await stored('thunderbird');

        await calendar.updateEvent(calendarId, event.id, { timezone: 'Europe/Paris' });

        const text = await resourceTextOf(calendar, calendarId, 'client.ics');
        expect(text).toContain('DTSTART;TZID=Europe/Paris:20261110T100000');
    });
});

// A client may store one occurrence of a series alone. Its UTC RECURRENCE-ID keys on its UTC date, so the row and every
// edit of the file name one date, here 12 January.
describe('a lone occurrence a client wrote', () => {
    const stored = async () => {
        const harness = await makeCalendar();
        const calendarId = await defaultCalendarId(harness);
        const calendar = harness.instance;
        const body = vcal([
            'BEGIN:VEVENT',
            'UID:lone',
            'DTSTAMP:20260101T000000Z',
            'RECURRENCE-ID:20260112T233000Z',
            'DTSTART;TZID=Europe/Amsterdam:20260113T013000',
            'DTEND;TZID=Europe/Amsterdam:20260113T023000',
            'SUMMARY:Lone',
            'END:VEVENT',
        ]);
        await putResource(calendar, calendarId, 'lone.ics', body);
        const event = storedEvents(calendar, calendarId)[0];
        expect(event.recurrenceDate).toBe('2026-01-12');
        return { calendar, calendarId, event };
    };

    test('a web save renames it', async () => {
        const { calendar, calendarId, event } = await stored();

        await calendar.updateEvent(calendarId, event.id, { title: 'Renamed' });

        expect(storedEvents(calendar, calendarId).map((e) => e.title)).toEqual(['Renamed']);
    });

    test('deleting it takes the file with it', async () => {
        const { calendar, calendarId, event } = await stored();

        await calendar.deleteEvent(calendarId, event.id);

        expect(await calendar.listResources(calendarId)).toHaveLength(0);
    });
});

// An all-day series has no clock, so a timed EXDATE or RECURRENCE-ID names the date it is written on, here in Auckland,
// where midnight is the day before in UTC.
describe('an all-day series a client wrote with timed exceptions', () => {
    test('each exception names the date it is written on', async () => {
        const harness = await makeCalendar();
        const calendarId = await defaultCalendarId(harness);
        const calendar = harness.instance;
        const body = vcal(
            [
                'BEGIN:VEVENT',
                'UID:all-day',
                'DTSTAMP:20260101T000000Z',
                'DTSTART;VALUE=DATE:20260504',
                'DTEND;VALUE=DATE:20260505',
                'RRULE:FREQ=DAILY;COUNT=4',
                'EXDATE;TZID=Pacific/Auckland:20260505T000000',
                'SUMMARY:Holiday',
                'END:VEVENT',
            ],
            [
                'BEGIN:VEVENT',
                'UID:all-day',
                'DTSTAMP:20260101T000000Z',
                'RECURRENCE-ID;TZID=Pacific/Auckland:20260506T000000',
                'DTSTART;VALUE=DATE:20260506',
                'DTEND;VALUE=DATE:20260507',
                'SUMMARY:Moved',
                'END:VEVENT',
            ],
        );
        await putResource(calendar, calendarId, 'all-day.ics', body);

        const keys = storedEvents(calendar, calendarId).map((e) => [e.recurrenceDate, e.status]);
        expect(keys.toSorted()).toEqual([
            [null, 'confirmed'],
            ['2026-05-05', 'cancelled'],
            ['2026-05-06', 'confirmed'],
        ]);
        const range = occurrencesOf(await calendar.getEventsInRange(new Date('2026-05-01'), new Date('2026-06-01')));
        expect(range.map((o) => [o.occurrenceDate, o.title])).toEqual([
            ['2026-05-04', 'Holiday'],
            ['2026-05-06', 'Moved'],
            ['2026-05-07', 'Holiday'],
        ]);
    });
});

describe('moveEvent', () => {
    const seriesOf = async (harness: TestHome<Calendar>, calendarId: string, uid: string, uri: string) => {
        await putResource(harness.instance, calendarId, uri, vcal(vevent(uid, 'Movable')));
        return findOrFail(storedEvents(harness.instance, calendarId), (e) => e.uid === uid);
    };

    test('the blob and its rows re-home together, under the same ids', async () => {
        const harness = await makeCalendar();
        const source = await defaultCalendarId(harness);
        const target = (await harness.instance.createCalendar({ name: 'Target', color: '#2563eb' })).id;
        const moved = await seriesOf(harness, source, 'move-1@eigen', 'movable.ics');
        const bytes = await harness.instance.size();

        const after = await harness.instance.moveEvent(source, moved.id, target);

        expect(after.id).toBe(moved.id);
        expect(after.calendarId).toBe(target);
        expect(await harness.instance.listResources(source)).toHaveLength(0);
        expect((await harness.instance.listResources(target)).map((r) => r.uri)).toEqual(['movable.ics']);
        expect(await resourceTextOf(harness.instance, target, 'movable.ics')).toContain('SUMMARY:Movable');
        // Nothing was written or removed, so the counter cannot have moved.
        expect(await harness.instance.size()).toBe(bytes);
        // The source lists the uri as gone exactly once, and the target never as both.
        expect((await harness.instance.getDeletedResourcesSince(source, 0)).map((d) => d.uri)).toEqual(['movable.ics']);
        expect(await harness.instance.getDeletedResourcesSince(target, 0)).toEqual([]);
    });

    test('a target that already holds the UID refuses the move', async () => {
        const harness = await makeCalendar();
        const source = await defaultCalendarId(harness);
        const target = (await harness.instance.createCalendar({ name: 'Target', color: '#2563eb' })).id;
        const moved = await seriesOf(harness, source, 'move-2@eigen', 'a.ics');
        await putResource(harness.instance, target, 'b.ics', vcal(vevent('move-2@eigen', 'Twin')));

        expect((await rejectionOf(harness.instance.moveEvent(source, moved.id, target))).message).toContain(
            'The target calendar already holds this event',
        );
        expect((await harness.instance.listResources(source)).map((r) => r.uri)).toEqual(['a.ics']);
    });

    test('a name the target already uses becomes a fresh one', async () => {
        const harness = await makeCalendar();
        const source = await defaultCalendarId(harness);
        const target = (await harness.instance.createCalendar({ name: 'Target', color: '#2563eb' })).id;
        const moved = await seriesOf(harness, source, 'move-3@eigen', 'taken.ics');
        await putResource(harness.instance, target, 'taken.ics', vcal(vevent('other@eigen', 'Already there')));

        await harness.instance.moveEvent(source, moved.id, target);

        const names = (await harness.instance.listResources(target)).map((r) => r.uri).sort();
        expect(names).toHaveLength(2);
        expect(names).toContain('taken.ics');
        expect(await harness.instance.listResources(source)).toHaveLength(0);
        // The one the target already held keeps its own bytes.
        expect(await resourceTextOf(harness.instance, target, 'taken.ics')).toContain('SUMMARY:Already there');
    });

    test('a uri the target holds only as a tombstone is free, and the move drops that removal', async () => {
        const harness = await makeCalendar();
        const source = await defaultCalendarId(harness);
        const target = (await harness.instance.createCalendar({ name: 'Target', color: '#2563eb' })).id;
        await putResource(harness.instance, target, 'reused.ics', vcal(vevent('reused@eigen', 'Removed later')));
        await harness.instance.deleteResource(target, 'reused.ics', { ifMatch: null });
        const moved = await seriesOf(harness, source, 'move-4@eigen', 'reused.ics');

        await harness.instance.moveEvent(source, moved.id, target);

        // The name is free, so the move keeps it — and the stale removal is dropped with the write.
        expect((await harness.instance.listResources(target)).map((r) => r.uri)).toEqual(['reused.ics']);
        expect(await harness.instance.getDeletedResourcesSince(target, 0)).toEqual([]);
    });

    test('a move whose transaction throws leaves both calendars as they were', async () => {
        const harness = await makeCalendar();
        const calendar = harness.instance;
        const source = await defaultCalendarId(harness);
        const target = (await calendar.createCalendar({ name: 'Target', color: '#2563eb' })).id;
        const moved = await seriesOf(harness, source, 'move-5@eigen', 'rolled-back.ics');
        const before = resourceRowOf(calendar, source, 'rolled-back.ics');
        const sourceCtag = ctagOf(calendar, source);
        const targetCtag = ctagOf(calendar, target);

        const restore = breakTransaction(calendar);
        try {
            expect((await rejectionOf(calendar.moveEvent(source, moved.id, target))).message).toContain(
                'transaction boom',
            );
        } finally {
            restore();
        }

        expect(resourceRowOf(calendar, source, 'rolled-back.ics')).toEqual(before);
        expect(await calendar.listResources(target)).toHaveLength(0);
        expect(ctagOf(calendar, source)).toBe(sourceCtag);
        expect(ctagOf(calendar, target)).toBe(targetCtag);
        expect(await calendar.getDeletedResourcesSince(source, 0)).toEqual([]);
    });
});
