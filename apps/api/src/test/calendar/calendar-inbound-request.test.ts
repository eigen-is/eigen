import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { rmSync } from 'node:fs';
import type { Attendee } from '@workspace/lib/types/calendar';
import ICAL from 'ical.js';
import type { Calendar } from '../../lib/calendar/calendar';
import { parseIcs } from '../../lib/ical';
import type { ParsedEvent } from '../../lib/ical/ical-parse';
import { icalTimeToInstant, parseResource, propTzid } from '../../lib/ical/ical-parse';
import { makeSyntheticUser } from '../../lib/user';
import {
    CALENDAR_TEST_ROOT,
    makeCalendar,
    receiveMailed,
    resourceTextOf,
    storedEvents,
} from '../calendar-test-helpers';
import { cpuClock } from '../cpu-time';
import type { TestHome } from '../home-test-helpers';
import { vcal } from '../ics-test-helpers';
import { testRef } from '../reference-test-helpers';
import { findOrFail } from '../setup';

const ORG = 'organizer@external.com';
const OTHER = 'someone.else@external.com';
const UID = 'inbound-request@external.com';

const request = (extra: string[] = [], organizer = ORG, uid = UID): string =>
    vcal([
        'BEGIN:VEVENT',
        `UID:${uid}`,
        'SUMMARY:Quarterly review',
        'DTSTART:20260501T090000Z',
        'DTEND:20260501T100000Z',
        'SEQUENCE:2',
        `ORGANIZER;CN=Ext Org:mailto:${organizer}`,
        'ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:owner@test.local',
        'DTSTAMP:20260101T000000Z',
        ...extra,
        'END:VEVENT',
    ]);

const parsedOf = (ics: string): ParsedEvent => parseIcs(ics).events[0];

// An event the Home already holds, written by its own client: an ORGANIZER address and no link.
const stored = (organizer: string | null, uid = UID): string =>
    vcal([
        'BEGIN:VEVENT',
        `UID:${uid}`,
        'SUMMARY:Quarterly review (mine)',
        'DTSTART:20260501T090000Z',
        'DTEND:20260501T100000Z',
        ...(organizer ? [`ORGANIZER;CN=Ext Org:mailto:${organizer}`] : []),
        'DTSTAMP:20260101T000000Z',
        'END:VEVENT',
    ]);

async function harnessWith(body?: string): Promise<{ harness: TestHome<Calendar>; calendar: Calendar; id: string }> {
    const harness = await makeCalendar();
    const calendar = harness.instance;
    const id = (await calendar.getCalendars())[0].id;
    if (body) expect((await calendar.putResource(id, 'mine.ics', body, NO_PRECONDITIONS)).ok).toBe(true);
    return { harness, calendar, id };
}

const NO_PRECONDITIONS = { ifMatch: null, ifNoneMatch: null };

describe('inbound iMIP REQUEST', () => {
    beforeAll(() => {
        rmSync(CALENDAR_TEST_ROOT, { recursive: true, force: true });
    });

    test('the organizer a stored event names adopts it in place', async () => {
        const { calendar, id } = await harnessWith(stored(ORG));
        const before = storedEvents(calendar, id)[0];

        await receiveMailed(calendar, parsedOf(request()), ORG);

        const rows = await calendar.getEventsByUid(UID);
        expect(rows).toHaveLength(1);
        // Same row, same file: an adoption is a write of the resource the Home already had.
        expect(rows[0].id).toBe(before.id);
        expect(rows[0].uri).toBe('mine.ics');
        expect(rows[0].data?.organizerEventId).toBe(UID);
        expect(rows[0].data?.organizer?.userId).toBe(testRef(ORG));
        expect(rows[0].data?.attendees?.[0].email).toBe('owner@test.local');
        expect(rows[0].title).toBe('Quarterly review');
        expect(rows[0].sequence).toBe(2);
    });

    // An override the copy lacked is built from the row before the claim, and still has to carry the link.
    test('an adoption links the occurrences it adds', async () => {
        const weekly = ['RRULE:FREQ=WEEKLY;COUNT=4'];
        const { calendar } = await harnessWith(stored(ORG).replace('DTSTAMP', `${weekly[0]}\r\nDTSTAMP`));
        const moved = [
            'BEGIN:VEVENT',
            `UID:${UID}`,
            'SUMMARY:Quarterly review moved',
            'RECURRENCE-ID:20260508T090000Z',
            'DTSTART:20260508T110000Z',
            'DTEND:20260508T120000Z',
            'SEQUENCE:2',
            `ORGANIZER;CN=Ext Org:mailto:${ORG}`,
            'ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:owner@test.local',
            'DTSTAMP:20260101T000000Z',
            'END:VEVENT',
        ];

        await calendar.receiveRequest(
            parseIcs(request(weekly).replace('END:VCALENDAR', `${moved.join('\r\n')}\r\nEND:VCALENDAR`)).events,
            {
                organizerEmail: ORG,
                organizerEventId: UID,
                organizerUserId: testRef(ORG),
                createByUserId: testRef(ORG),
            },
        );

        const rows = await calendar.getEventsByUid(UID);
        expect(rows).toHaveLength(2);
        for (const row of rows) {
            expect(row.data?.organizerEventId).toBe(UID);
            expect(row.data?.organizer?.userId).toBe(testRef(ORG));
        }
    });

    // The stored event names somebody else as its organizer, so this Home only mirrors the numbers the message states:
    // a number of its own would outrank the organizer's next update.
    test('an adoption that cancels a date keeps the SEQUENCE the message states', async () => {
        const weekly = ['RRULE:FREQ=WEEKLY;COUNT=4'];
        const { calendar, id } = await harnessWith(
            stored(ORG).replace('DTSTAMP', `${weekly[0]}\r\nSEQUENCE:2\r\nDTSTAMP`),
        );
        const update = (title: string, stamp: string) =>
            request([...weekly, 'EXDATE:20260508T090000Z'])
                .replace('SEQUENCE:2', 'SEQUENCE:3')
                .replace('SUMMARY:Quarterly review', `SUMMARY:${title}`)
                .replace('DTSTAMP:20260101T000000Z', `DTSTAMP:${stamp}`);

        await calendar.receiveRequest(parseIcs(update('Adopted', '20260102T000000Z')).events, {
            organizerEmail: ORG,
            organizerEventId: UID,
            organizerUserId: testRef(ORG),
            createByUserId: testRef(ORG),
        });
        const text = (await resourceTextOf(calendar, id, 'mine.ics')).replace(/\r\n[ \t]/g, '');
        expect(text).toContain('\r\nSEQUENCE:3\r\n');
        expect(text).toContain('X-EIGEN-SEQ=3');

        await calendar.receiveRequest(parseIcs(update('Renamed at 3', '20260103T000000Z')).events, {
            organizerEmail: ORG,
            organizerEventId: UID,
            organizerUserId: testRef(ORG),
            createByUserId: testRef(ORG),
        });
        expect(findOrFail(await calendar.getEventsByUid(UID), (e) => !e.parentEventId).title).toBe('Renamed at 3');
    });

    test('the address an imported event was filed under adopts it too', async () => {
        const harness = await makeCalendar();
        const id = (await harness.instance.getCalendars())[0].id;
        // Stage 7's import writes this stamp; the put seam does the same for an imported organizer.
        expect(
            (
                await harness.instance.putResource(id, 'imported.ics', stored(null), {
                    ...NO_PRECONDITIONS,
                    import: { organizer: { address: ORG } },
                })
            ).ok,
        ).toBe(true);

        await receiveMailed(harness.instance, parsedOf(request()), ORG);
        const rows = await harness.instance.getEventsByUid(UID);
        expect(rows).toHaveLength(1);
        expect(rows[0].uri).toBe('imported.ics');
        expect(rows[0].data?.organizerEventId).toBe(UID);
    });

    test('a sender the stored event does not name is dropped', async () => {
        const { calendar, id } = await harnessWith(stored(ORG));

        await receiveMailed(calendar, parsedOf(request([], OTHER)), OTHER);

        const rows = await calendar.getEventsByUid(UID);
        expect(rows).toHaveLength(1);
        expect(rows[0].data?.organizerEventId).toBeUndefined();
        expect(rows[0].title).toBe('Quarterly review (mine)');
        expect(await calendar.listResources(id)).toHaveLength(1);
    });

    test('a REQUEST for a UID linked to another organizer is dropped', async () => {
        const { calendar } = await harnessWith();
        await receiveMailed(calendar, parsedOf(request()), ORG);

        // A co-attendee re-sending the same series must not take the invitation over.
        await receiveMailed(calendar, parsedOf(request(['SEQUENCE:9'], OTHER)), OTHER);

        const rows = await calendar.getEventsByUid(UID);
        expect(rows).toHaveLength(1);
        expect(rows[0].data?.organizer?.email).toBe(ORG);
        expect(rows[0].sequence).toBe(2);
    });

    test('a body whose ORGANIZER is not the sender never becomes an invitation', async () => {
        const { calendar, id } = await harnessWith();

        await receiveMailed(calendar, parsedOf(request([], ORG)), OTHER);

        expect(await calendar.getEventsByUid(UID)).toHaveLength(0);
        expect(await calendar.listResources(id)).toHaveLength(0);
    });

    test('a REQUEST that cancels the whole series cancels the copy', async () => {
        const { calendar } = await harnessWith();
        await receiveMailed(calendar, parsedOf(request()), ORG);

        await receiveMailed(calendar, parsedOf(request(['STATUS:CANCELLED'])), ORG);

        const rows = await calendar.getEventsByUid(UID);
        expect(rows).toHaveLength(1);
        expect(rows[0].status).toBe('cancelled');
    });

    test('a REQUEST that restores a cancelled series confirms the copy', async () => {
        const { calendar } = await harnessWith();
        await receiveMailed(calendar, parsedOf(request(['STATUS:CANCELLED'])), ORG);

        await receiveMailed(calendar, parsedOf(request(['STATUS:CONFIRMED'])), ORG);

        const rows = await calendar.getEventsByUid(UID);
        expect(rows).toHaveLength(1);
        expect(rows[0].status).toBe('confirmed');
    });

    // RFC 5546 § 3.2.3: a REPLY echoes the SEQUENCE of the request it answers.
    test("a guest's delete declines at the SEQUENCE the REQUEST stated", async () => {
        const { harness, calendar } = await harnessWith();
        await receiveMailed(calendar, parsedOf(request().replace('owner@test.local', harness.user.email)), ORG);
        const [copy] = await calendar.getEventsByUid(UID);
        const me = makeSyntheticUser(harness.user.id, harness.user.name, harness.user.email);
        const mailer = await import('../../lib/mailer/mailer');
        const sent = spyOn(mailer, 'sendMail').mockResolvedValue(true);
        sent.mockClear();
        try {
            await calendar.deleteEvent(copy.calendarId, copy.id, me);
            const [reply] = findOrFail(sent.mock.calls, ([mail]) => mail.icalEvent?.method === 'REPLY');
            expect(reply.icalEvent?.content).toContain('\r\nSEQUENCE:2\r\n');
        } finally {
            sent.mockRestore();
        }
    });

    test('a REQUEST the store refuses for its size is dropped, not half-written', async () => {
        const { calendar, id } = await harnessWith();
        const huge = 'x'.repeat(6_000_000);

        await receiveMailed(calendar, parsedOf(request([`DESCRIPTION:${huge}`])), ORG);

        expect(await calendar.getEventsByUid(UID)).toHaveLength(0);
        expect(await calendar.listResources(id)).toHaveLength(0);
    });

    test('two concurrent deliveries of one REQUEST leave one resource', async () => {
        const { calendar, id } = await harnessWith();
        const parsed = parsedOf(request());

        await Promise.all([receiveMailed(calendar, parsed, ORG), receiveMailed(calendar, parsed, ORG)]);

        expect(await calendar.listResources(id)).toHaveLength(1);
        expect(await calendar.getEventsByUid(UID)).toHaveLength(1);
    });
});

// The relay carries the same REQUEST from one Eigen Home to another, so it takes the same decision: the
// link it vouches for is the organizer's Home rather than an address, and nothing else differs.
describe('relayed invitation', () => {
    const ORG_HOME = 'OrganizerHome0123456789abcdefghi';
    const ORG_EVENT = 'organizer-event-id';

    const LINK = {
        organizerEmail: ORG,
        organizerEventId: ORG_EVENT,
        organizerUserId: testRef(ORG_HOME),
        createByUserId: testRef(ORG_HOME),
    };
    const requested = (title = 'Quarterly review', sequence = 2, email = ORG): ParsedEvent => ({
        uid: UID,
        title,
        description: null,
        location: null,
        startTime: new Date('2026-05-01T09:00:00Z'),
        endTime: new Date('2026-05-01T10:00:00Z'),
        allDay: false,
        rrule: null,
        timezone: null,
        status: 'confirmed',
        sequence,
        dtstamp: new Date('2026-01-01T00:00:00Z'),
        recurrenceDate: null,
        recurrenceId: null,
        data: {
            organizer: { userId: testRef(ORG_HOME), email, name: 'Ext Org' },
            attendees: [{ email: 'owner@test.local', status: 'pending', role: 'required' }],
        },
    });

    test('a UID the Home holds in another calendar is never filed a second time', async () => {
        const harness = await makeCalendar();
        const calendar = harness.instance;
        const other = await calendar.createCalendar({ name: 'Work', color: '#aabbcc' });
        expect((await calendar.putResource(other.id, 'mine.ics', stored(null), NO_PRECONDITIONS)).ok).toBe(true);

        await calendar.receiveRequest([requested()], LINK);

        const rows = await calendar.getEventsByUid(UID);
        expect(rows).toHaveLength(1);
        expect(rows[0].data?.organizerEventId).toBeUndefined();
    });

    // The link is the organizer's Home and event, never an address, so only that Home updates the copy.
    test('an update applies by the link it names, whatever address it carries', async () => {
        const { calendar } = await harnessWith();
        await calendar.receiveRequest([requested()], LINK);

        await calendar.receiveRequest([requested('Renamed by the organizer', 3, 'organizer.alias@external.com')], {
            ...LINK,
            organizerEmail: 'organizer.alias@external.com',
        });
        await calendar.receiveRequest([requested('Renamed by a stranger', 4)], {
            ...LINK,
            organizerUserId: testRef('StrangerHome0123456789abcdefghij'),
        });

        expect((await calendar.getEventsByUid(UID)).map((row) => row.title)).toEqual(['Renamed by the organizer']);
    });

    // A Home is never its own organizer. Adopting such a payload would turn its own event into a linked
    // copy of itself, after which every CalDAV PUT on it is reduced to alarms — the hole the iMIP
    // transport already closes on its own sender.
    test('a payload naming this Home as the organizer is dropped', async () => {
        const harness = await makeCalendar();
        const calendar = harness.instance;
        const id = (await calendar.getCalendars())[0].id;
        expect((await calendar.putResource(id, 'mine.ics', stored(harness.user.email), NO_PRECONDITIONS)).ok).toBe(
            true,
        );

        await calendar.receiveRequest([requested('Quarterly review', 2, harness.user.email)], {
            ...LINK,
            organizerEmail: harness.user.email,
            organizerUserId: testRef(harness.user.id),
            createByUserId: testRef(harness.user.id),
        });

        const rows = await calendar.getEventsByUid(UID);
        expect(rows).toHaveLength(1);
        expect(rows[0].data?.organizerEventId).toBeUndefined();
        expect(rows[0].title).toBe('Quarterly review (mine)');
    });

    // An organizer's client restates WHEN the event is in every message, so a REQUEST that moved nothing
    // must leave the stored bounds exactly as they came — a DURATION is not a DTEND.
    test('a REQUEST that moves nothing leaves the stored DURATION alone', async () => {
        const duration = vcal([
            'BEGIN:VEVENT',
            `UID:${UID}`,
            'SUMMARY:Quarterly review (mine)',
            'DTSTART:20260501T090000Z',
            'DURATION:PT1H',
            `ORGANIZER;CN=Ext Org:mailto:${ORG}`,
            'DTSTAMP:20260101T000000Z',
            'END:VEVENT',
        ]);
        const { calendar, id } = await harnessWith(duration);

        await receiveMailed(calendar, parsedOf(request()), ORG);

        const row = (await calendar.getEventsByUid(UID))[0];
        expect(row.data?.organizerEventId).toBe(UID);
        expect(row.title).toBe('Quarterly review');
        const body = await calendar.getResource(id, 'mine.ics');
        const ics = Buffer.from(body!.bytes).toString();
        expect(ics).toContain('DURATION:PT1H');
        expect(ics).not.toContain('DTEND');
    });

    // A file may list its override before its master, so the linked lookup takes the master or a series
    // update would find an exception and read as "an occurrence copy the series now replaces".
    test('a series REQUEST updates the linked series whose file lists its override first', async () => {
        const overrideFirst = `${vcal(
            [
                'BEGIN:VEVENT',
                `UID:${UID}`,
                'SUMMARY:Moved occurrence',
                'RECURRENCE-ID:20260502T090000Z',
                'DTSTART:20260502T110000Z',
                'DTEND:20260502T120000Z',
                `ORGANIZER;CN=Ext Org:mailto:${ORG}`,
                'DTSTAMP:20260101T000000Z',
                'END:VEVENT',
            ],
            [
                'BEGIN:VEVENT',
                `UID:${UID}`,
                'SUMMARY:The series',
                'DTSTART:20260501T090000Z',
                'DTEND:20260501T100000Z',
                'RRULE:FREQ=DAILY;COUNT=5',
                `ORGANIZER;CN=Ext Org:mailto:${ORG}`,
                'DTSTAMP:20260101T000000Z',
                'END:VEVENT',
            ],
        )}\r\n`;
        const { calendar } = await harnessWith(overrideFirst);
        // The first REQUEST adopts the series in place, which links it; the second finds it by that link.
        await receiveMailed(calendar, parsedOf(request(['RRULE:FREQ=DAILY;COUNT=5'])), ORG);

        const series = request(['RRULE:FREQ=DAILY;COUNT=5'])
            .replace('SEQUENCE:2', 'SEQUENCE:3')
            .replace('SUMMARY:Quarterly review', 'SUMMARY:Renamed series');
        await receiveMailed(calendar, parsedOf(series), ORG);

        const rows = await calendar.getEventsByUid(UID);
        expect(rows.find((r) => !r.parentEventId)?.title).toBe('Renamed series');
        expect(rows.find((r) => r.parentEventId)?.title).toBe('Moved occurrence');
    });

    test('the organizer an event in another calendar names adopts it in place', async () => {
        const harness = await makeCalendar();
        const calendar = harness.instance;
        const other = await calendar.createCalendar({ name: 'Work', color: '#aabbcc' });
        expect((await calendar.putResource(other.id, 'mine.ics', stored(ORG), NO_PRECONDITIONS)).ok).toBe(true);

        await calendar.receiveRequest([requested()], LINK);

        const rows = await calendar.getEventsByUid(UID);
        expect(rows).toHaveLength(1);
        expect(rows[0].calendarId).toBe(other.id);
        expect(rows[0].data?.organizerEventId).toBe(ORG_EVENT);
        expect(rows[0].data?.organizer?.userId).toBe(testRef(ORG_HOME));
    });
});

// A REQUEST is one UID's events, decided and written once: a guest added to a series with many moved and cancelled
// occurrences is told once, and a redelivery of it writes nothing.
describe('one REQUEST, one write', () => {
    const LINK = {
        organizerEmail: ORG,
        organizerEventId: 'series-org-event',
        organizerUserId: testRef('SeriesOrgHome0123456789abcdefghi'),
        createByUserId: testRef('SeriesOrgHome0123456789abcdefghi'),
    };
    const START = Date.parse('2026-05-01T09:00:00Z');
    const DAY = 86_400_000;

    // A daily series and `n` of its occurrences: every third one cancelled, the others two hours later.
    function seriesRequest(guest: string, n: number, title = 'Standup', status: Attendee['status'] = 'pending') {
        const base = {
            uid: 'one-write@external.com',
            description: null,
            location: null,
            allDay: false,
            timezone: 'Europe/Amsterdam',
            sequence: 0,
            dtstamp: new Date('2026-04-01T10:00:00Z'),
            recurrenceId: null,
            data: {
                organizer: { userId: LINK.organizerUserId, email: ORG, name: 'Ext Org' },
                attendees: [{ email: guest, status, role: 'required' as const }],
            },
        };
        const master: ParsedEvent = {
            ...base,
            title,
            startTime: new Date(START),
            endTime: new Date(START + 3_600_000),
            rrule: 'FREQ=DAILY',
            status: 'confirmed',
            recurrenceDate: null,
        };
        const exceptions = Array.from({ length: n }, (_, i): ParsedEvent => {
            const day = START + (i + 1) * 2 * DAY;
            const cancelled = (i + 1) % 3 === 0;
            const shift = cancelled ? 0 : 7_200_000;
            return {
                ...base,
                title: cancelled ? title : `${title} moved ${i + 1}`,
                startTime: new Date(day + shift),
                endTime: new Date(day + 3_600_000 + shift),
                rrule: null,
                status: cancelled ? 'cancelled' : 'confirmed',
                recurrenceDate: new Date(day).toISOString().slice(0, 10),
            };
        });
        return [master, ...exceptions];
    }

    const ctagOf = async (calendar: Calendar, id: string) => (await calendar.getCalendarById(id))?.ctag;

    test('a guest added to a series with 30 exceptions gets one copy, one write and one notice', async () => {
        const { harness, calendar, id } = await harnessWith();
        const notify = spyOn(calendar.home, 'notify');
        const before = await ctagOf(calendar, id);
        const broadcasts = harness.broadcasts.length;

        await calendar.receiveRequest(seriesRequest(harness.user.email, 30), LINK);

        const rows = storedEvents(calendar, id);
        expect(rows).toHaveLength(31);
        expect(rows.filter((e) => e.status === 'cancelled')).toHaveLength(10);
        expect(rows.filter((e) => e.title.startsWith('Standup moved'))).toHaveLength(20);
        expect(await ctagOf(calendar, id)).toBe((before ?? 0) + 1);
        expect(notify).toHaveBeenCalledTimes(1);
        expect(notify.mock.calls[0][0].type).toBe('calendar-invite');
        expect(harness.broadcasts).toHaveLength(broadcasts + 2);
    });

    test('a redelivery of that message moves no ctag and tells nobody', async () => {
        const { harness, calendar, id } = await harnessWith();
        await calendar.receiveRequest(seriesRequest(harness.user.email, 30), LINK);
        const notify = spyOn(calendar.home, 'notify');
        const before = await ctagOf(calendar, id);
        const broadcasts = harness.broadcasts.length;

        await calendar.receiveRequest(seriesRequest(harness.user.email, 30), LINK);

        expect(await ctagOf(calendar, id)).toBe(before);
        expect(notify).not.toHaveBeenCalled();
        expect(harness.broadcasts).toHaveLength(broadcasts);
    });

    // The organizer kept the occurrence's own title, which was the series' old one, and the file lists it first.
    test('a rename reaches the overrides before their own events patch them, and its redelivery writes nothing', async () => {
        const { harness, calendar, id } = await harnessWith();
        const [master, moved] = seriesRequest(harness.user.email, 1);
        const kept = { ...moved, title: 'Standup' };
        await calendar.receiveRequest([master, kept], LINK);
        const renamed = [kept, { ...master, title: 'Standup v2' }];

        await calendar.receiveRequest(renamed, LINK);
        const before = await ctagOf(calendar, id);
        await calendar.receiveRequest(renamed, LINK);

        const rows = storedEvents(calendar, id);
        expect(rows.find((e) => !e.parentEventId)?.title).toBe('Standup v2');
        expect(rows.find((e) => e.parentEventId)?.title).toBe('Standup');
        expect(await ctagOf(calendar, id)).toBe(before);
    });

    // A new date that took the series' guests would let a small mail grow the file by the whole list per date.
    test('a new date that lists nobody is not added, and the rest of the message is', async () => {
        const { harness, calendar, id } = await harnessWith();
        const [master, unlisted, listed, cancelled] = seriesRequest(harness.user.email, 3);
        const others = Array.from({ length: 200 }, (_, i): Attendee => {
            return { email: `guest${i}@external.com`, status: 'pending', role: 'required' };
        });
        const attendees = [...(master.data?.attendees ?? []), ...others];
        await calendar.receiveRequest([{ ...master, data: { ...master.data, attendees } }], LINK);

        const nobody = { ...master.data, attendees: undefined };
        const renamed = { ...master, title: 'Standup v2', data: { ...master.data, attendees } };
        await calendar.receiveRequest(
            [renamed, { ...unlisted, data: nobody }, listed, { ...cancelled, data: nobody }],
            LINK,
        );

        const rows = storedEvents(calendar, id);
        expect(rows.map((e) => [e.recurrenceDate, e.title, e.status])).toEqual([
            [null, 'Standup v2', 'confirmed'],
            [cancelled.recurrenceDate, 'Standup v2', 'cancelled'],
            [listed.recurrenceDate, 'Standup moved 2', 'confirmed'],
        ]);
        expect(rows.flatMap((e) => e.data?.attendees ?? [])).toHaveLength(attendees.length + 1);
    });

    // The file names one occurrence twice: the later of two equal revisions stands, and the copy keeps it live.
    test('an occurrence the message cancels and then restates stays a live override', async () => {
        const { harness, calendar, id } = await harnessWith();
        const [master, moved] = seriesRequest(harness.user.email, 1);
        await calendar.receiveRequest([master, moved], LINK);
        const update = { ...moved, sequence: 1, title: 'Standup kept' };

        await calendar.receiveRequest([{ ...master, sequence: 1 }, { ...update, status: 'cancelled' }, update], LINK);

        const rows = storedEvents(calendar, id);
        expect(rows).toHaveLength(2);
        expect(findOrFail(rows, (e) => !!e.parentEventId)).toMatchObject({
            title: 'Standup kept',
            status: 'confirmed',
        });
    });

    // A STATUS:CANCELLED on the copy's own VEVENT is the organizer's word, not the guest's decline.
    test("a series the organizer cancels and restores at one SEQUENCE keeps the guest's answer", async () => {
        const { harness, calendar } = await harnessWith();
        const [master] = seriesRequest(harness.user.email, 0);
        await calendar.receiveRequest([master], LINK);
        const [copy] = await calendar.getEventsByUid(master.uid);
        await calendar.receiveAttendeeStatus(copy.id, { email: harness.user.email }, 'accepted');

        await calendar.receiveRequest([{ ...master, status: 'cancelled' }], LINK);
        await calendar.receiveRequest([master], LINK);

        const [restored] = await calendar.getEventsByUid(master.uid);
        expect(restored.status).toBe('confirmed');
        expect(restored.data?.attendees?.[0]).toMatchObject({ email: harness.user.email, status: 'accepted' });
    });

    const answerOf = (event: { data?: { attendees?: Attendee[] } | null } | undefined, email: string) =>
        event?.data?.attendees?.find((a) => a.email === email)?.status;
    const minutesOn = (minutes: number) => new Date(Date.parse('2026-04-01T10:00:00Z') + minutes * 60_000);

    // The guest answered from another client, and the organizer's next message says so.
    test('a copy with no answer yet takes the answer the message carries', async () => {
        const { harness, calendar } = await harnessWith();
        const email = harness.user.email;
        const [master] = seriesRequest(email, 0);
        await calendar.receiveRequest([master], LINK);

        const [answered] = seriesRequest(email, 0, 'Standup', 'accepted');
        await calendar.receiveRequest([{ ...answered, dtstamp: minutesOn(1) }], LINK);

        expect(answerOf((await calendar.getEventsByUid(master.uid))[0], email)).toBe('accepted');
    });

    test('a needs-action at a higher SEQUENCE asks again on a date the copy held no VEVENT for', async () => {
        const { harness, calendar } = await harnessWith();
        const email = harness.user.email;
        const [master] = seriesRequest(email, 0);
        await calendar.receiveRequest([master], LINK);
        const [copy] = await calendar.getEventsByUid(master.uid);
        await calendar.receiveAttendeeStatus(copy.id, { email: email }, 'accepted');

        const [accepted] = seriesRequest(email, 0, 'Standup', 'accepted');
        const [, moved] = seriesRequest(email, 1);
        await calendar.receiveRequest(
            [
                { ...accepted, dtstamp: minutesOn(1) },
                { ...moved, sequence: 1, dtstamp: minutesOn(1) },
            ],
            LINK,
        );

        const rows = await calendar.getEventsByUid(master.uid);
        expect(
            answerOf(
                findOrFail(rows, (e) => !e.parentEventId),
                email,
            ),
        ).toBe('accepted');
        expect(
            answerOf(
                findOrFail(rows, (e) => e.recurrenceDate === moved.recurrenceDate),
                email,
            ),
        ).toBe('pending');
    });

    // A removed date holds no list of the guest's, so their series answer is no answer to it.
    test('a date the guest removed takes the answer the message carries when it comes back', async () => {
        const { harness, calendar } = await harnessWith();
        const email = harness.user.email;
        const [master] = seriesRequest(email, 0);
        await calendar.receiveRequest([master], LINK);
        const [copy] = await calendar.getEventsByUid(master.uid);
        await calendar.receiveAttendeeStatus(copy.id, { email: email }, 'declined');
        const [, moved] = seriesRequest(email, 1, 'Standup', 'accepted');
        const removal = { status: 'declined' as const, scope: 'this' as const, remove: true };
        const me = makeSyntheticUser(harness.user.id, harness.user.name, email);
        await calendar.rsvp(copy.id, me, { ...removal, recurrenceDate: moved.recurrenceDate ?? '' });

        const [series] = seriesRequest(email, 0, 'Standup', 'declined');
        await calendar.receiveRequest(
            [
                { ...series, dtstamp: minutesOn(1) },
                { ...moved, sequence: 1, dtstamp: minutesOn(1) },
            ],
            LINK,
        );

        const back = findOrFail(
            await calendar.getEventsByUid(master.uid),
            (e) => e.recurrenceDate === moved.recurrenceDate,
        );
        expect(back.status).toBe('confirmed');
        expect(answerOf(back, email)).toBe('accepted');
    });

    test('a master the store refuses files nothing, its occurrences included', async () => {
        const { harness, calendar, id } = await harnessWith();
        const [master, ...exceptions] = seriesRequest(harness.user.email, 3);

        await calendar.receiveRequest([{ ...master, description: 'x'.repeat(6_000_000) }, ...exceptions], LINK);

        expect(storedEvents(calendar, id)).toHaveLength(0);
    });

    test('a guest accepted answer survives adoption at an equal SEQUENCE', async () => {
        const harness = await makeCalendar();
        const calendar = harness.instance;
        const id = (await calendar.getCalendars())[0].id;
        const mine = vcal([
            'BEGIN:VEVENT',
            `UID:${UID}`,
            'SUMMARY:Quarterly review (mine)',
            'DTSTART:20260501T090000Z',
            'DTEND:20260501T100000Z',
            'SEQUENCE:2',
            `ORGANIZER;CN=Ext Org:mailto:${ORG}`,
            `ATTENDEE;PARTSTAT=ACCEPTED:mailto:${harness.user.email}`,
            'DTSTAMP:20260101T000000Z',
            'END:VEVENT',
        ]);
        expect((await calendar.putResource(id, 'mine.ics', mine, NO_PRECONDITIONS)).ok).toBe(true);

        await calendar.receiveRequest([parsedOf(request().replace('owner@test.local', harness.user.email))], {
            organizerEmail: ORG,
            organizerEventId: UID,
            organizerUserId: testRef(ORG),
            createByUserId: testRef(ORG),
        });

        const [adopted] = await calendar.getEventsByUid(UID);
        expect(adopted.data?.organizerEventId).toBe(UID);
        expect(adopted.data?.attendees?.find((a) => a.email === harness.user.email)?.status).toBe('accepted');
    });
});

// A guest's "delete this and following" cuts their copy's rule, and nothing of the series may outlive the cut.
describe('a guest who removes this and following', () => {
    const SERIES = 'cut@external.com';
    const link = {
        organizerEmail: ORG,
        organizerEventId: SERIES,
        organizerUserId: testRef(ORG),
        createByUserId: testRef(ORG),
    };
    const series = (guest: string, title: string, rrule = 'FREQ=DAILY;COUNT=10', start = '20260504'): ParsedEvent[] =>
        parseIcs(
            vcal([
                'BEGIN:VEVENT',
                `UID:${SERIES}`,
                `SUMMARY:${title}`,
                `RRULE:${rrule}`,
                `DTSTART:${start}T090000Z`,
                `DTEND:${start}T093000Z`,
                'EXDATE:20260508T090000Z',
                `ORGANIZER:mailto:${ORG}`,
                `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${guest}`,
                'DTSTAMP:20260101T000000Z',
                'END:VEVENT',
                'BEGIN:VEVENT',
                `UID:${SERIES}`,
                `SUMMARY:${title} moved`,
                'RECURRENCE-ID:20260510T090000Z',
                'DTSTART:20260510T140000Z',
                'DTEND:20260510T143000Z',
                `ORGANIZER:mailto:${ORG}`,
                `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${guest}`,
                'DTSTAMP:20260101T000000Z',
                'END:VEVENT',
            ]),
        ).events;

    // The guest holds the series from 4 May and cuts it from 7 May on.
    async function cutCopy(rrule?: string) {
        const harness = await makeCalendar();
        const calendar = harness.instance;
        await calendar.receiveRequest(series(harness.user.email, 'Standup', rrule), link);
        const master = findOrFail(await calendar.getEventsByUid(SERIES), (e) => !e.parentEventId);
        const me = makeSyntheticUser(harness.user.id, harness.user.name, harness.user.email);
        await calendar.rsvp(master.id, me, {
            status: 'declined',
            scope: 'this-and-following',
            recurrenceDate: '2026-05-07',
            remove: true,
        });
        return { harness, calendar };
    }

    const storedRule = async (calendar: Calendar): Promise<string | null> =>
        findOrFail(await calendar.getEventsByUid(SERIES), (e) => !e.parentEventId).rrule;

    test('keeps no moved or cancelled occurrence past the cut', async () => {
        const { harness, calendar } = await cutCopy();

        const range = await calendar.getEventsInRange(new Date('2026-05-01'), new Date('2026-06-01'));
        expect(range.map((occurrence) => occurrence.occurrenceDate)).toEqual([
            '2026-05-04',
            '2026-05-05',
            '2026-05-06',
        ]);
        expect(await calendar.getEventsByUid(SERIES)).toHaveLength(1);

        await calendar.receiveRequest(series(harness.user.email, 'Standup renamed'), link);

        const after = await calendar.getEventsByUid(SERIES);
        expect(after.map((event) => event.title)).toEqual(['Standup renamed']);
    });

    // The organizer heard the cut as a decline of the series, which is no answer to the dates the guest kept.
    test("a pending answer on the dates kept does not take the organizer's decline", async () => {
        const { harness, calendar } = await cutCopy();
        const echoed = series(harness.user.email, 'Standup').map((event) => ({
            ...event,
            dtstamp: new Date('2026-01-02T00:00:00Z'),
            data: {
                ...event.data,
                attendees: event.data?.attendees?.map((a) => ({ ...a, status: 'declined' as const })),
            },
        }));

        await calendar.receiveRequest(echoed, link);

        for (const event of await calendar.getEventsByUid(SERIES)) {
            expect(event.data?.attendees?.find((a) => a.email === harness.user.email)?.status).toBe('pending');
        }
    });

    test('keeps the cut through an update that ends later', async () => {
        const { harness, calendar } = await cutCopy();

        await calendar.receiveRequest(series(harness.user.email, 'Standup', 'FREQ=DAILY;UNTIL=20260520T235959Z'), link);

        expect(await storedRule(calendar)).toBe('FREQ=DAILY;UNTIL=20260506T235959Z');
    });

    test("takes an organizer's end before the cut as it is", async () => {
        const { harness, calendar } = await cutCopy();

        await calendar.receiveRequest(series(harness.user.email, 'Standup', 'FREQ=DAILY;UNTIL=20260505T090000Z'), link);

        expect(await storedRule(calendar)).toBe('FREQ=DAILY;UNTIL=20260505T090000Z');
    });

    test('keeps the cut, fast, through a rule that never fires from 1900', async () => {
        const { harness, calendar } = await cutCopy();
        const never = series(harness.user.email, 'Standup', 'FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30', '19000102');
        const cpuMs = cpuClock();

        await calendar.receiveRequest(never, link);

        expect(cpuMs()).toBeLessThan(1000);
        const { calendarId } = findOrFail(await calendar.getEventsByUid(SERIES), (e) => !e.parentEventId);
        const resource = findOrFail(await calendar.listResources(calendarId), (r) => r.uid === SERIES);
        const text = await resourceTextOf(calendar, calendarId, resource.uri);
        expect(text).toContain('RRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30;UNTIL=20260506T235959Z');
    });

    test("keeps the cut its own client puts back, whatever cut the client's bytes state", async () => {
        const harness = await makeCalendar();
        const calendar = harness.instance;
        const id = (await calendar.getCalendars())[0].id;
        // The guest's own client filed the invitation, so the copy names the organizer but holds no link.
        const [mine] = series(harness.user.email, 'Standup');
        const body = vcal([
            'BEGIN:VEVENT',
            `UID:${SERIES}`,
            'SUMMARY:Standup',
            'RRULE:FREQ=DAILY;COUNT=10',
            'DTSTART:20260504T090000Z',
            'DTEND:20260504T093000Z',
            `ORGANIZER:mailto:${ORG}`,
            `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${harness.user.email}`,
            'DTSTAMP:20260101T000000Z',
            'END:VEVENT',
        ]);
        expect((await calendar.putResource(id, 'mine.ics', body, NO_PRECONDITIONS)).ok).toBe(true);
        const [held] = await calendar.getEventsByUid(SERIES);
        const me = makeSyntheticUser(harness.user.id, harness.user.name, harness.user.email);
        await calendar.rsvp(held.id, me, {
            status: 'declined',
            scope: 'this-and-following',
            recurrenceDate: '2026-05-07',
            remove: true,
        });

        const cut = await resourceTextOf(calendar, id, 'mine.ics');
        const forged = cut.replace('X-EIGEN-GUEST-CUT:2026-05-07', 'X-EIGEN-GUEST-CUT:2026-05-20');
        expect(forged).not.toBe(cut);
        expect((await calendar.putResource(id, 'mine.ics', forged, NO_PRECONDITIONS)).ok).toBe(true);
        await calendar.receiveRequest([{ ...mine, rrule: 'FREQ=DAILY;UNTIL=20260520T235959Z', sequence: 1 }], link);

        expect(await storedRule(calendar)).toBe('FREQ=DAILY;UNTIL=20260506T235959Z');
    });

    test("an organizer's longer series reaches a guest who never cut it", async () => {
        const harness = await makeCalendar();
        const calendar = harness.instance;
        await calendar.receiveRequest(series(harness.user.email, 'Standup', 'FREQ=DAILY;UNTIL=20260510T235959Z'), link);

        await calendar.receiveRequest(series(harness.user.email, 'Standup', 'FREQ=DAILY;UNTIL=20261231T235959Z'), link);

        expect(await storedRule(calendar)).toBe('FREQ=DAILY;UNTIL=20261231T235959Z');
    });
});

// A RECURRENCE-ID names an instant (RFC 5545), and its occurrence is the one the series' wall clock shows at it.
describe('a lone occurrence named in another zone', () => {
    const SERIES = 'date-line@external.com';
    const link = {
        organizerEmail: ORG,
        organizerEventId: SERIES,
        organizerUserId: testRef(ORG),
        createByUserId: testRef(ORG),
    };
    const vevent = (guest: string, lines: string[]): string[] => [
        'BEGIN:VEVENT',
        `UID:${SERIES}`,
        `ORGANIZER:mailto:${ORG}`,
        `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${guest}`,
        'DTSTAMP:20260101T000000Z',
        ...lines,
        'END:VEVENT',
    ];

    test('replaces the occurrence the series has at that instant', async () => {
        const harness = await makeCalendar();
        const calendar = harness.instance;
        const guest = harness.user.email;
        const daily = [
            'SUMMARY:Auckland standup',
            'RRULE:FREQ=DAILY;COUNT=10',
            'DTSTART;TZID=Pacific/Auckland:20260504T090000',
            'DTEND;TZID=Pacific/Auckland:20260504T093000',
        ];
        await calendar.receiveRequest(parseIcs(vcal(vevent(guest, daily))).events, link);

        // 17:00 on 5 May in New York is 09:00 on 6 May in Auckland.
        const lone = [
            'SUMMARY:Renamed in New York',
            'RECURRENCE-ID;TZID=America/New_York:20260505T170000',
            'DTSTART;TZID=America/New_York:20260505T170000',
            'DTEND;TZID=America/New_York:20260505T173000',
            'SEQUENCE:1',
        ];
        await calendar.receiveRequest(parseIcs(vcal(vevent(guest, lone))).events, link);

        const override = findOrFail(await calendar.getEventsByUid(SERIES), (e) => !!e.parentEventId);
        expect(override.recurrenceDate).toBe('2026-05-06');
        const resource = findOrFail(await calendar.listResources(override.calendarId), (r) => r.uid === SERIES);
        const text = await resourceTextOf(calendar, override.calendarId, resource.uri);
        expect(text).toContain('RECURRENCE-ID;TZID=Pacific/Auckland:20260506T090000\r\n');
        const range = await calendar.getEventsInRange(new Date('2026-05-01'), new Date('2026-06-01'));
        expect(range).toHaveLength(10);
    });

    // A floating RECURRENCE-ID names no instant, so it names the date it is written on.
    test('written floating, replaces the date it is written on', async () => {
        const harness = await makeCalendar();
        const calendar = harness.instance;
        const guest = harness.user.email;
        const daily = [
            'SUMMARY:Auckland standup',
            'RRULE:FREQ=DAILY;COUNT=4',
            'DTSTART;TZID=Pacific/Auckland:20260504T090000',
            'DTEND;TZID=Pacific/Auckland:20260504T093000',
        ];
        await calendar.receiveRequest(parseIcs(vcal(vevent(guest, daily))).events, link);

        const lone = [
            'SUMMARY:Moved to New York',
            'RECURRENCE-ID:20260506T090000',
            'DTSTART;TZID=America/New_York:20260505T180000',
            'DTEND;TZID=America/New_York:20260505T183000',
            'SEQUENCE:1',
        ];
        await calendar.receiveRequest(parseIcs(vcal(vevent(guest, lone))).events, link);

        const override = findOrFail(await calendar.getEventsByUid(SERIES), (e) => !!e.parentEventId);
        expect(override.recurrenceDate).toBe('2026-05-06');
        const resource = findOrFail(await calendar.listResources(override.calendarId), (r) => r.uid === SERIES);
        const text = await resourceTextOf(calendar, override.calendarId, resource.uri);
        expect(text).toContain('RECURRENCE-ID;TZID=Pacific/Auckland:20260506T090000\r\n');
        const range = await calendar.getEventsInRange(new Date('2026-05-01'), new Date('2026-06-01'));
        expect(range.map((o) => [o.occurrenceDate, o.title])).toEqual([
            ['2026-05-04', 'Auckland standup'],
            ['2026-05-05', 'Auckland standup'],
            ['2026-05-06', 'Moved to New York'],
            ['2026-05-07', 'Auckland standup'],
        ]);
    });

    // An all-day series has no clock, so the occurrence is the date the RECURRENCE-ID is written on.
    test('on an all-day series, replaces the date it is written on', async () => {
        const harness = await makeCalendar();
        const calendar = harness.instance;
        const guest = harness.user.email;
        const daily = [
            'SUMMARY:Holiday',
            'RRULE:FREQ=DAILY;COUNT=4',
            'DTSTART;VALUE=DATE:20260504',
            'DTEND;VALUE=DATE:20260505',
        ];
        await calendar.receiveRequest(parseIcs(vcal(vevent(guest, daily))).events, link);

        const lone = [
            'SUMMARY:Moved',
            'RECURRENCE-ID;TZID=Pacific/Auckland:20260506T000000',
            'DTSTART;VALUE=DATE:20260506',
            'DTEND;VALUE=DATE:20260507',
            'SEQUENCE:1',
        ];
        await calendar.receiveRequest(parseIcs(vcal(vevent(guest, lone))).events, link);

        const override = findOrFail(await calendar.getEventsByUid(SERIES), (e) => !!e.parentEventId);
        expect(override.recurrenceDate).toBe('2026-05-06');
        const range = await calendar.getEventsInRange(new Date('2026-05-01'), new Date('2026-06-01'));
        expect(range.map((o) => [o.occurrenceDate, o.title])).toEqual([
            ['2026-05-04', 'Holiday'],
            ['2026-05-05', 'Holiday'],
            ['2026-05-06', 'Moved'],
            ['2026-05-07', 'Holiday'],
        ]);
    });
});

// A copy of single dates holds no master, so the zone its RECURRENCE-ID is written in is the only series zone it knows.
describe('a copy of one date named in another zone than its start', () => {
    const DATE = 'one-date-two-zones@external.com';
    const occurrence = (guest: string, lines: string[]): ParsedEvent[] =>
        parseIcs(
            vcal([
                'BEGIN:VEVENT',
                `UID:${DATE}`,
                'RECURRENCE-ID;TZID=Europe/Amsterdam:20260510T003000',
                `ORGANIZER:mailto:${ORG}`,
                `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${guest}`,
                ...lines,
                'END:VEVENT',
            ]),
        ).events;
    const link = {
        organizerEmail: ORG,
        organizerEventId: DATE,
        organizerUserId: testRef(ORG),
        createByUserId: testRef(ORG),
    };

    async function stored(calendar: Calendar) {
        const events = await calendar.getEventsByUid(DATE);
        const { calendarId } = events[0];
        const resource = findOrFail(await calendar.listResources(calendarId), (r) => r.uid === DATE);
        return { events, text: await resourceTextOf(calendar, calendarId, resource.uri) };
    }

    test('keeps its RECURRENCE-ID and its date through an update', async () => {
        const harness = await makeCalendar();
        const calendar = harness.instance;
        const guest = harness.user.email;
        const inNewYork = (title: string, sequence: number) => [
            `SUMMARY:${title}`,
            'DTSTART;TZID=America/New_York:20260509T183000',
            'DTEND;TZID=America/New_York:20260509T193000',
            `SEQUENCE:${sequence}`,
            `DTSTAMP:2026010${sequence + 1}T000000Z`,
        ];
        await calendar.receiveRequest(occurrence(guest, inNewYork('Late call', 0)), link);
        await calendar.receiveRequest(occurrence(guest, inNewYork('Late call renamed', 1)), link);

        const { events, text } = await stored(calendar);
        expect(events.map((e) => [e.title, e.recurrenceDate])).toEqual([['Late call renamed', '2026-05-10']]);
        expect(text).toContain('RECURRENCE-ID;TZID=Europe/Amsterdam:20260510T003000\r\n');
    });

    test('made all day, still names the timed occurrence', async () => {
        const harness = await makeCalendar();
        const calendar = harness.instance;
        const allDay = [
            'SUMMARY:Day off',
            'DTSTART;VALUE=DATE:20260510',
            'DTEND;VALUE=DATE:20260511',
            'DTSTAMP:20260101T000000Z',
        ];
        await calendar.receiveRequest(occurrence(harness.user.email, allDay), link);

        const { events, text } = await stored(calendar);
        expect(events.map((e) => e.recurrenceDate)).toEqual(['2026-05-10']);
        expect(text).toContain('RECURRENCE-ID;TZID=Europe/Amsterdam:20260510T003000\r\n');
    });
});

// A UTC RECURRENCE-ID states UTC as its zone, so a copy of that one date keys on the UTC date whatever its start says.
describe('a copy of one date named in UTC', () => {
    const DATE = 'one-date-utc@external.com';
    const link = {
        organizerEmail: ORG,
        organizerEventId: DATE,
        organizerUserId: testRef(ORG),
        createByUserId: testRef(ORG),
    };
    const occurrence = (guest: string, title: string, sequence: number, times: string[]): ParsedEvent[] =>
        parseIcs(
            vcal([
                'BEGIN:VEVENT',
                `UID:${DATE}`,
                'RECURRENCE-ID:20260509T223000Z',
                `SUMMARY:${title}`,
                `SEQUENCE:${sequence}`,
                `DTSTAMP:2026010${sequence + 1}T000000Z`,
                `ORGANIZER:mailto:${ORG}`,
                `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${guest}`,
                ...times,
                'END:VEVENT',
            ]),
        ).events;

    // 00:30 on 10 May in Amsterdam is 22:30 on 9 May in UTC.
    async function filed() {
        const harness = await makeCalendar();
        const calendar = harness.instance;
        const guest = harness.user.email;
        const inAmsterdam = [
            'DTSTART;TZID=Europe/Amsterdam:20260510T003000',
            'DTEND;TZID=Europe/Amsterdam:20260510T013000',
        ];
        await calendar.receiveRequest(occurrence(guest, 'Late call', 0, inAmsterdam), link);
        return { calendar, guest };
    }

    async function stored(calendar: Calendar) {
        const events = await calendar.getEventsByUid(DATE);
        const { calendarId } = events[0];
        const resource = findOrFail(await calendar.listResources(calendarId), (r) => r.uid === DATE);
        return { events, text: await resourceTextOf(calendar, calendarId, resource.uri) };
    }

    test('an update that restates its start in UTC updates it in place', async () => {
        const { calendar, guest } = await filed();

        const inUtc = ['DTSTART:20260509T223000Z', 'DTEND:20260509T233000Z'];
        await calendar.receiveRequest(occurrence(guest, 'Renamed', 1, inUtc), link);

        const { events, text } = await stored(calendar);
        expect(events.map((e) => [e.title, e.recurrenceDate])).toEqual([['Renamed', '2026-05-09']]);
        expect(text.match(/BEGIN:VEVENT/g)).toHaveLength(1);
        expect(text).toContain('RECURRENCE-ID:20260509T223000Z\r\n');
    });

    test('a cancel that states its start in UTC removes it', async () => {
        const { calendar, guest } = await filed();

        const [cancel] = occurrence(guest, 'Late call', 1, [
            'STATUS:CANCELLED',
            'DTSTART:20260509T223000Z',
            'DTEND:20260509T233000Z',
        ]);
        const { recurrenceDate } = cancel;
        if (!recurrenceDate) throw new Error('a cancel of one date names that date');
        await calendar.cancelInvitationOccurrence(DATE, link.organizerUserId, { ...cancel, recurrenceDate });

        expect(await calendar.getEventsByUid(DATE)).toEqual([]);
    });

    test('an update that moves it to New York keeps one copy', async () => {
        const { calendar, guest } = await filed();

        const inNewYork = [
            'DTSTART;TZID=America/New_York:20260509T183000',
            'DTEND;TZID=America/New_York:20260509T193000',
        ];
        await calendar.receiveRequest(occurrence(guest, 'Moved', 1, inNewYork), link);

        const { events, text } = await stored(calendar);
        expect(events.map((e) => [e.title, e.recurrenceDate])).toEqual([['Moved', '2026-05-09']]);
        expect(text.match(/BEGIN:VEVENT/g)).toHaveLength(1);
    });

    // Outlook states a zone it can't name only in the file, which Eigen writes back as UTC, so the date keys in UTC.
    test('named in a zone only its file defines, keeps one copy through an update', async () => {
        const harness = await makeCalendar();
        const calendar = harness.instance;
        const guest = harness.user.email;
        const custom = (title: string, sequence: number) =>
            parseIcs(
                vcal(
                    [
                        'BEGIN:VTIMEZONE',
                        'TZID:Customized Time Zone',
                        'BEGIN:STANDARD',
                        'DTSTART:16010101T000000',
                        'TZOFFSETFROM:+1300',
                        'TZOFFSETTO:+1300',
                        'END:STANDARD',
                        'END:VTIMEZONE',
                    ],
                    [
                        'BEGIN:VEVENT',
                        `UID:${DATE}`,
                        'RECURRENCE-ID;TZID=Customized Time Zone:20260510T003000',
                        `SUMMARY:${title}`,
                        `SEQUENCE:${sequence}`,
                        `DTSTAMP:2026010${sequence + 1}T000000Z`,
                        `ORGANIZER:mailto:${ORG}`,
                        `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${guest}`,
                        'DTSTART;TZID=Customized Time Zone:20260510T003000',
                        'DTEND;TZID=Customized Time Zone:20260510T013000',
                        'END:VEVENT',
                    ],
                ),
            ).events;

        await calendar.receiveRequest(custom('Early call', 0), link);
        await calendar.receiveRequest(custom('Renamed', 1), link);

        const { events, text } = await stored(calendar);
        expect(events.map((e) => [e.title, e.recurrenceDate])).toEqual([['Renamed', '2026-05-09']]);
        expect(text).toContain('RECURRENCE-ID:20260509T113000Z\r\n');
    });
});

// A guest's copy names a new occurrence by the series the same message states, never by the one it held before.
describe('a series moved in the same message as a new occurrence', () => {
    const SERIES = 'moved-with-override@external.com';
    const link = {
        organizerEmail: ORG,
        organizerEventId: SERIES,
        organizerUserId: testRef(ORG),
        createByUserId: testRef(ORG),
    };
    const master = (guest: string, hour: string, sequence: number): string[] => [
        'BEGIN:VEVENT',
        `UID:${SERIES}`,
        'SUMMARY:Weekly',
        'RRULE:FREQ=WEEKLY;COUNT=4',
        `DTSTART;TZID=Europe/Amsterdam:20260504T${hour}0000`,
        `DTEND;TZID=Europe/Amsterdam:20260504T${hour}3000`,
        `SEQUENCE:${sequence}`,
        `ORGANIZER:mailto:${ORG}`,
        `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${guest}`,
        `DTSTAMP:2026010${sequence + 1}T000000Z`,
        'END:VEVENT',
    ];

    test("names the override's RECURRENCE-ID at the series' new time", async () => {
        const harness = await makeCalendar();
        const calendar = harness.instance;
        const guest = harness.user.email;
        await calendar.receiveRequest(parseIcs(vcal(master(guest, '09', 0))).events, link);

        const override = [
            'BEGIN:VEVENT',
            `UID:${SERIES}`,
            'SUMMARY:Weekly, longer',
            'RECURRENCE-ID;TZID=Europe/Amsterdam:20260511T100000',
            'DTSTART;TZID=Europe/Amsterdam:20260511T100000',
            'DTEND;TZID=Europe/Amsterdam:20260511T120000',
            'SEQUENCE:1',
            `ORGANIZER:mailto:${ORG}`,
            `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${guest}`,
            'DTSTAMP:20260102T000000Z',
            'END:VEVENT',
        ];
        await calendar.receiveRequest(parseIcs(vcal(master(guest, '10', 1), override)).events, link);

        const { calendarId } = findOrFail(await calendar.getEventsByUid(SERIES), (e) => !e.parentEventId);
        const resource = findOrFail(await calendar.listResources(calendarId), (r) => r.uid === SERIES);
        const text = await resourceTextOf(calendar, calendarId, resource.uri);
        expect(text).toContain('RECURRENCE-ID;TZID=Europe/Amsterdam:20260511T100000\r\n');
    });
});

// Google and Outlook match a reply to their occurrence by the instant its RECURRENCE-ID names, which a copy of one
// date can only take from the organizer's own line: it holds no series to compute that instant from.
describe('a copy of one moved date', () => {
    const DATE = 'one-moved-date@external.com';
    const ORIGINAL = new Date('2028-03-13T08:00:00Z');
    const moved = (guest: string): ParsedEvent =>
        parsedOf(
            vcal([
                'BEGIN:VEVENT',
                `UID:${DATE}`,
                'SUMMARY:Moved standup',
                'RECURRENCE-ID;TZID=Europe/Amsterdam:20280313T090000',
                'DTSTART;TZID=Europe/Amsterdam:20280313T110000',
                'DTEND;TZID=Europe/Amsterdam:20280313T120000',
                `ORGANIZER:mailto:${ORG}`,
                `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${guest}`,
                'DTSTAMP:20280101T000000Z',
                'END:VEVENT',
            ]),
        );
    const recurrenceInstant = (ics: string): Date | null => {
        const prop = parseResource(ics).getFirstSubcomponent('vevent')?.getFirstProperty('recurrence-id');
        const value = prop?.getFirstValue();
        return value instanceof ICAL.Time ? icalTimeToInstant(value, propTzid(prop), null) : null;
    };

    async function filed() {
        const harness = await makeCalendar();
        const calendar = harness.instance;
        await receiveMailed(calendar, moved(harness.user.email), ORG);
        const [copy] = await calendar.getEventsByUid(DATE);
        const me = makeSyntheticUser(harness.user.id, harness.user.name, harness.user.email);
        const mailer = await import('../../lib/mailer/mailer');
        const sent = spyOn(mailer, 'sendMail').mockResolvedValue(true);
        sent.mockClear();
        const reply = () => findOrFail(sent.mock.calls, ([mail]) => mail.icalEvent?.method === 'REPLY')[0];
        return { calendar, copy, me, sent, reply };
    }

    test("keeps the organizer's RECURRENCE-ID, and an answer names it", async () => {
        const { calendar, copy, me, sent, reply } = await filed();
        try {
            const resource = findOrFail(await calendar.listResources(copy.calendarId), (r) => r.uid === DATE);
            expect(recurrenceInstant(await resourceTextOf(calendar, copy.calendarId, resource.uri))).toEqual(ORIGINAL);

            await calendar.rsvp(copy.id, me, { status: 'accepted' });
            expect(recurrenceInstant(reply().icalEvent?.content ?? '')).toEqual(ORIGINAL);
        } finally {
            sent.mockRestore();
        }
    });

    test("a delete declines the organizer's occurrence", async () => {
        const { calendar, copy, me, sent, reply } = await filed();
        try {
            await calendar.deleteEvent(copy.calendarId, copy.id, me);
            expect(reply().icalEvent?.content).toContain('PARTSTAT=DECLINED');
            expect(recurrenceInstant(reply().icalEvent?.content ?? '')).toEqual(ORIGINAL);
        } finally {
            sent.mockRestore();
        }
    });
});
