import { beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import type { CalendarEvent, CalendarEventOccurrence, ImipMethod } from '@workspace/lib/types/calendar';
import { SSEventType } from '@workspace/lib/types/sse';
import {
    composeCancelEmail,
    composeInviteEmail,
    composeInviteRequest,
    composeRsvpReply,
    processInboundImip,
    summarizeCalendarInvite,
} from '../../lib/calendar/imip';
import { dateOf } from '../../lib/calendar/series';
import { getMailDomain } from '../../lib/config/server-config';
import { getHome } from '../../lib/home/get-home';
import { buildResource, parseIcs, serializeEventForImip, serializeResource } from '../../lib/ical';
import * as icalParse from '../../lib/ical/ical-parse';
import * as vtimezone from '../../lib/ical/vtimezone';
import { verifyImipSender } from '../../lib/mail/imip-auth';
import type { OutboundMail } from '../../lib/mailer/mailer';
import * as mailer from '../../lib/mailer/mailer';
import { ctagOf, receiveMailed, storedEvents } from '../calendar-test-helpers';
import { davRequest } from '../dav-test-helpers';
import { restoreEnvAfterEach } from '../env-test-helpers';
import { VTIMEZONE_NEW_YORK, vcal, veventOf } from '../ics-test-helpers';
import { testRef } from '../reference-test-helpers';
import type { TestUser } from '../setup';
import { assertJson, authedRequest, call, collectSSE, freshUser, getTestContext } from '../setup';
import { eventually, findOrFail, present } from '../wait-test-helpers';

// Inbound iMIP acts only on a message our verifying MTA authenticated. This stands in for the
// Authentication-Results header OpenDKIM would prepend: a DKIM pass aligned with the sender's domain.
const arHeaderLine = (from: string) =>
    `Authentication-Results: ${getMailDomain()}; dkim=pass header.d=${from.split('@')[1]}`;

const MOCK_EVENT: CalendarEvent = {
    id: 'evt-1',
    calendarId: 'cal-1',
    uid: 'uid-123@eigen',
    uri: 'uid-123.ics',
    title: 'Team Standup',
    description: 'Daily sync',
    location: 'Room 42',
    startTime: new Date('2026-04-15T10:00:00Z'),
    endTime: new Date('2026-04-15T11:00:00Z'),
    allDay: false,
    rrule: null,
    timezone: null,
    parentEventId: null,
    recurrenceDate: null,
    status: 'confirmed',
    sequence: 0,
    etag: 'abc',
    data: {
        attendees: [{ email: 'bob@external.com', name: 'Bob', status: 'pending', role: 'required' }],
        organizer: { userId: testRef('alice0123456789abcdefghijklmnopq'), email: 'alice@eigen.example', name: 'Alice' },
    },
    createByUserId: testRef('alice0123456789abcdefghijklmnopq'),
    invitation: false,
    createdAt: new Date(),
    updatedAt: new Date(),
};

describe('iMIP Serialization', () => {
    test('serializeEventForImip includes METHOD:REQUEST and RSVP=TRUE', () => {
        const ics = serializeEventForImip(MOCK_EVENT, 'REQUEST');
        // Unfold RFC 5545 line folding before checking content
        const unfolded = ics.replace(/\r\n[ \t]/g, '');
        expect(unfolded).toContain('METHOD:REQUEST');
        expect(unfolded).toContain('SUMMARY:Team Standup');
        expect(unfolded).toContain('RSVP=TRUE');
        expect(unfolded).toContain('CUTYPE=INDIVIDUAL');
        expect(unfolded).toContain('ORGANIZER');
    });

    test('serializeEventForImip with METHOD:CANCEL omits RSVP', () => {
        const ics = serializeEventForImip(MOCK_EVENT, 'CANCEL').replace(/\r\n[ \t]/g, '');
        expect(ics).toContain('METHOD:CANCEL');
        expect(ics).not.toContain('RSVP=TRUE');
    });

    test('serializeEventForImip with METHOD:REPLY omits RSVP', () => {
        const ics = serializeEventForImip(MOCK_EVENT, 'REPLY').replace(/\r\n[ \t]/g, '');
        expect(ics).toContain('METHOD:REPLY');
        expect(ics).not.toContain('RSVP=TRUE');
    });

    test('serializeEventForImip keeps a valid IANA TZID as local wall-clock time', () => {
        const ics = serializeEventForImip({ ...MOCK_EVENT, timezone: 'Europe/Amsterdam' }, 'REQUEST');
        // 10:00Z on Apr 15 is 12:00 CEST — the TZID degrade must not touch valid zones.
        expect(ics).toContain('DTSTART;TZID=Europe/Amsterdam:20260415T120000');
        expect(ics).toContain('DTEND;TZID=Europe/Amsterdam:20260415T130000');
    });

    test('a stored resource does NOT include METHOD (CalDAV compat)', () => {
        const ics = serializeResource(buildResource([MOCK_EVENT]));
        expect(ics).not.toContain('METHOD:');
        expect(ics).toContain('BEGIN:VCALENDAR');
    });

    test('a C0 control byte in SUMMARY/DESCRIPTION is stripped from the serialized ICS', () => {
        // A vertical tab (0x0B) pasted into an event title is not valid XML character data; echoed into a
        // calendar-data REPORT it invalidates the XML. The shared content-line escape seam strips it (TAB stays).
        const vt = String.fromCharCode(0x0b);
        const ics = serializeResource(
            buildResource([{ ...MOCK_EVENT, title: `Stand${vt}up`, description: `daily${vt}sync` }]),
        );
        expect(ics).toContain('SUMMARY:Standup');
        expect(ics).toContain('DESCRIPTION:dailysync');
        const hasC0 = [...ics].some((ch) => {
            const c = ch.charCodeAt(0);
            return c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d;
        });
        expect(hasC0).toBe(false);
    });
});

describe('iMIP Parsing', () => {
    test('parseIcs extracts METHOD:REQUEST', () => {
        const ics = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'METHOD:REQUEST',
            'PRODID:-//Test//Test//EN',
            'BEGIN:VEVENT',
            'UID:test-uid-1@external',
            'SUMMARY:External Meeting',
            'DTSTART:20260415T100000Z',
            'DTEND:20260415T110000Z',
            'SEQUENCE:0',
            'STATUS:CONFIRMED',
            'ORGANIZER;CN="External Bob":mailto:bob@external.com',
            'ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;CN="Alice":mailto:alice@eigen.example',
            'END:VEVENT',
            'END:VCALENDAR',
        ].join('\r\n');

        const result = parseIcs(ics);
        expect(result.method).toBe('REQUEST');
        expect(result.events).toHaveLength(1);
        expect(result.events[0].uid).toBe('test-uid-1@external');
        expect(result.events[0].data?.organizer?.email).toBe('bob@external.com');
        expect(result.events[0].data?.attendees).toHaveLength(1);
    });

    test('parseIcs extracts METHOD:REPLY', () => {
        const ics = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'METHOD:REPLY',
            'BEGIN:VEVENT',
            'UID:uid-123@eigen',
            'SUMMARY:Team Standup',
            'DTSTART:20260415T100000Z',
            'DTEND:20260415T110000Z',
            'ATTENDEE;PARTSTAT=ACCEPTED;CN="Bob":mailto:bob@external.com',
            'ORGANIZER;CN="Alice":mailto:alice@eigen.example',
            'END:VEVENT',
            'END:VCALENDAR',
        ].join('\r\n');

        const result = parseIcs(ics);
        expect(result.method).toBe('REPLY');
        expect(result.events[0].data?.attendees?.[0].status).toBe('accepted');
    });

    test('parseIcs extracts METHOD:CANCEL', () => {
        const ics = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'METHOD:CANCEL',
            'BEGIN:VEVENT',
            'UID:uid-123@eigen',
            'SUMMARY:Team Standup',
            'DTSTART:20260415T100000Z',
            'DTEND:20260415T110000Z',
            'STATUS:CANCELLED',
            'END:VEVENT',
            'END:VCALENDAR',
        ].join('\r\n');

        const result = parseIcs(ics);
        expect(result.method).toBe('CANCEL');
        expect(result.events[0].status).toBe('cancelled');
    });

    test('parseIcs returns undefined method when not present', () => {
        const ics = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'BEGIN:VEVENT',
            'UID:uid-no-method',
            'SUMMARY:No Method',
            'DTSTART:20260415T100000Z',
            'DTEND:20260415T110000Z',
            'END:VEVENT',
            'END:VCALENDAR',
        ].join('\r\n');

        const result = parseIcs(ics);
        expect(result.method).toBeUndefined();
        expect(result.events).toHaveLength(1);
    });
});

// The calendar file of a mail, its folded lines joined (RFC 5545 § 3.1).
const unfold = (mail: OutboundMail) => present(mail.icalEvent, 'the calendar file').content.replace(/\r\n[ \t]/g, '');

const invite = (
    event: CalendarEvent,
    organizer: Parameters<typeof composeInviteEmail>[1],
    series?: CalendarEvent,
    updated = false,
) =>
    composeInviteEmail(
        event,
        organizer,
        [{ email: 'bob@external.com', name: 'Bob', status: 'pending', role: 'required' }],
        composeInviteRequest(event, organizer, series),
        updated,
    );

describe('iMIP Outbound Email Composition', () => {
    const organizer = {
        userId: testRef('alice0123456789abcdefghijklmnopq'),
        email: 'alice@eigen.example',
        name: 'Alice',
    };
    const attendee = { email: 'bob@external.com', name: 'Bob', status: 'pending' as const, role: 'required' as const };

    // The organizer is local here, so the mail goes out as her.
    restoreEnvAfterEach(['MAIL_DOMAIN']);
    beforeEach(() => {
        process.env['MAIL_DOMAIN'] = 'eigen.example';
    });

    test('composeInviteEmail creates proper OutboundMail with icalEvent', () => {
        const mail = invite(MOCK_EVENT, organizer);
        expect(mail.from?.address).toBe('alice@eigen.example');
        expect(mail.from?.name).toBe('Alice');
        expect(mail.to[0].address).toBe('bob@external.com');
        expect(mail.subject).toBe('Invitation: Team Standup');
        expect(mail.html).not.toContain('This event has been updated');
        expect(mail.text).toContain('Team Standup');
        expect(mail.text).toContain('Room 42');
        expect(mail.icalEvent?.method).toBe('REQUEST');
        expect(mail.icalEvent?.content).toContain('METHOD:REQUEST');
        expect(mail.icalEvent?.content).toContain('ATTENDEE');
    });

    test('invitation mail labels a zone-less event UTC instead of guessing the server zone', () => {
        const mail = invite(MOCK_EVENT, organizer);
        expect(mail.text).toContain('10:00 – 11:00 (UTC)');
        expect(mail.html).toContain('(UTC)');
    });

    test('invitation mail renders a stored zone as its own wall clock and names it', () => {
        const mail = invite({ ...MOCK_EVENT, timezone: 'Europe/Amsterdam' }, organizer);
        expect(mail.text).toContain('12:00 – 13:00 (Europe/Amsterdam)');
        expect(mail.html).toContain('12:00 – 13:00 (Europe/Amsterdam)');
    });

    test('invitation mail says how a series repeats, right after when', () => {
        const mail = invite({ ...MOCK_EVENT, rrule: 'FREQ=WEEKLY;BYDAY=WE' }, organizer);
        expect(mail.text).toContain('(UTC)\nRepeats: Every week on Wednesday\nWhere: Room 42');
        expect(mail.html).toMatch(
            /\(UTC\)<\/div>\s*<\/div>\s*<div[^>]*>\s*<div[^>]*>Repeats<\/div>\s*<div[^>]*>Every week on Wednesday</,
        );
        expect(invite(MOCK_EVENT, organizer).text).not.toContain('Repeats');
    });

    test('invitation mail names no zone for an all-day event', () => {
        const day = { startTime: new Date('2026-04-15T00:00:00Z'), endTime: new Date('2026-04-16T00:00:00Z') };
        const mail = invite({ ...MOCK_EVENT, ...day, allDay: true, timezone: 'Europe/Amsterdam' }, organizer);
        expect(mail.text).toContain('When: Wednesday, 15 Apr 2026\n');
    });

    test('the footer names an organizer without a name by the address people read', () => {
        const nameless = { ...organizer, name: undefined, email: 'zoe@xn--mnchen-3ya.de' };
        expect(invite(MOCK_EVENT, nameless).html).toContain('Invitation from zoe@münchen.de');
        expect(composeCancelEmail(MOCK_EVENT, nameless, [attendee]).html).toContain('Invitation from zoe@münchen.de');
    });

    test('an updated invitation uses the updated subject and method', () => {
        const updatedEvent = { ...MOCK_EVENT, sequence: 1 };
        const mail = invite(updatedEvent, organizer, undefined, true);
        expect(mail.subject).toBe('Updated invitation: Team Standup');
        expect(mail.html).toContain('This event has been updated');
        expect(mail.icalEvent?.method).toBe('REQUEST');
        expect(mail.icalEvent?.content).toContain('SEQUENCE:1');
    });

    test('composeCancelEmail uses METHOD:CANCEL', () => {
        const mail = composeCancelEmail(MOCK_EVENT, organizer, [attendee]);
        expect(mail.subject).toBe('Canceled: Team Standup');
        expect(mail.icalEvent?.method).toBe('CANCEL');
        expect(mail.icalEvent?.content).toContain('METHOD:CANCEL');
    });

    test('an accepted RSVP mails the organizer a METHOD:REPLY that says ACCEPTED', () => {
        const mail = composeRsvpReply(MOCK_EVENT, 'bob@external.com', 'Bob', 'accepted');
        expect(mail.to[0].address).toBe('alice@eigen.example');
        expect(mail.subject).toContain('Accepted');
        expect(mail.icalEvent?.method).toBe('REPLY');
        expect(mail.icalEvent?.content).toContain('METHOD:REPLY');
        expect(mail.icalEvent?.content).toContain('ACCEPTED');
    });

    // A scope:'this' RSVP answers ONE occurrence of a recurring series. The REPLY must carry a
    // RECURRENCE-ID for the ORIGINAL occurrence (RFC 5546), or an external organizer (Google/Outlook)
    // applies the PARTSTAT to the whole series — the outbound mirror of the inbound occurrence-scoping fix.
    const RECURRING_EVENT: CalendarEvent = {
        ...MOCK_EVENT,
        startTime: new Date('2026-04-01T14:00:00Z'), // 10:00 America/New_York
        endTime: new Date('2026-04-01T15:00:00Z'),
        rrule: 'FREQ=WEEKLY;COUNT=8',
        timezone: 'America/New_York',
    };

    test('composeRsvpReply scopes a scope:this reply to the original occurrence via RECURRENCE-ID', () => {
        const mail = composeRsvpReply(
            dateOf({ master: RECURRING_EVENT, dates: [] }, '2026-04-08'),
            'bob@external.com',
            'Bob',
            'declined',
        );
        const ics = unfold(mail);
        // Apr 8 2026 10:00 America/New_York (EDT) is the original occurrence instant.
        expect(ics).toContain('RECURRENCE-ID;TZID=America/New_York:20260408T100000');
        // A single instance must not carry the series RRULE alongside the RECURRENCE-ID
        // (the VTIMEZONE block's own FREQ=YEARLY observances are unrelated).
        expect(ics).not.toContain('RRULE:FREQ=WEEKLY');
        expect(ics).toContain('DECLINED');
    });

    test("a one-date reply's mail names that date and no repeat rule", () => {
        const mail = composeRsvpReply(
            dateOf({ master: RECURRING_EVENT, dates: [] }, '2026-04-08'),
            'bob@external.com',
            'Bob',
            'declined',
        );
        expect(mail.html).toContain('8 Apr 2026');
        expect(mail.html).not.toContain('1 Apr 2026');
        expect(mail.html).not.toContain('Repeats');
        expect(mail.text).toContain('8 Apr 2026');
        expect(mail.text).not.toContain('Repeats');
    });

    test('composeRsvpReply for the whole series sends no RECURRENCE-ID (RFC 5546)', () => {
        const mail = composeRsvpReply(RECURRING_EVENT, 'bob@external.com', 'Bob', 'accepted');
        expect(mail.icalEvent?.content).not.toContain('RECURRENCE-ID');
    });

    // An organizer moving ONE occurrence mails a message about that instance: RECURRENCE-ID names the
    // ORIGINAL slot, which only the series knows once the override has moved — echo back the moved start
    // and the guest's client matches no occurrence and renders a second event beside the original.
    const MOVED_OCCURRENCE: CalendarEvent = {
        ...RECURRING_EVENT,
        id: 'evt-override',
        title: 'Moved Standup',
        rrule: null,
        parentEventId: RECURRING_EVENT.id,
        recurrenceDate: '2026-04-08',
        startTime: new Date('2026-04-08T15:00:00Z'),
        endTime: new Date('2026-04-08T16:00:00Z'),
    };

    const ORIGINAL_SLOT = 'RECURRENCE-ID;TZID=America/New_York:20260408T100000';

    test('an occurrence invite names the original instant, not the moved start', () => {
        const ics = unfold(invite(MOVED_OCCURRENCE, organizer, RECURRING_EVENT));
        expect(ics).toContain(ORIGINAL_SLOT);
        expect(ics).toContain('DTSTART;TZID=America/New_York:20260408T110000');
        expect(ics).not.toContain('RRULE:FREQ=WEEKLY');
    });

    // A guest invited to ONE occurrence holds a standalone copy that keeps the organizer's RECURRENCE-ID, so the
    // reply names that original slot and the organizer answers it on their override, not on the series.
    test('a reply from a standalone single-occurrence copy names that occurrence', () => {
        const standalone = {
            ...MOVED_OCCURRENCE,
            parentEventId: null,
            recurrenceId: { instant: new Date('2026-04-08T14:00:00Z'), timezone: 'America/New_York' },
        };
        const ics = unfold(composeRsvpReply(standalone, 'bob@external.com', 'Bob', 'accepted'));
        expect(ics).toContain(ORIGINAL_SLOT);
        expect(ics).toContain('ACCEPTED');
    });

    test('an occurrence update and an occurrence cancel carry the same RECURRENCE-ID', () => {
        expect(unfold(invite(MOVED_OCCURRENCE, organizer, RECURRING_EVENT, true))).toContain(ORIGINAL_SLOT);
        expect(unfold(composeCancelEmail(MOVED_OCCURRENCE, organizer, [attendee], RECURRING_EVENT))).toContain(
            ORIGINAL_SLOT,
        );
    });

    // RFC 5546 § 3.2.5: a CANCEL lists the attendees it cancels. A cancelled occurrence's row holds no guest list,
    // and a removed guest is no longer on the event's.
    test('a CANCEL names exactly the guests it goes to', () => {
        const attendeeLines = (ics: string) => ics.split('\r\n').filter((line) => line.startsWith('ATTENDEE'));
        const exclusion: CalendarEvent = { ...MOVED_OCCURRENCE, status: 'cancelled', data: null };
        const occurrence = attendeeLines(unfold(composeCancelEmail(exclusion, organizer, [attendee], RECURRING_EVENT)));
        expect(occurrence).toHaveLength(1);
        expect(occurrence[0]).toEndWith(':mailto:bob@external.com');

        const carol = { ...attendee, email: 'carol@external.com', name: 'Carol' };
        const remaining: CalendarEvent = { ...MOCK_EVENT, data: { ...MOCK_EVENT.data, attendees: [carol] } };
        const removal = attendeeLines(unfold(composeCancelEmail(remaining, organizer, [attendee])));
        expect(removal).toHaveLength(1);
        expect(removal[0]).toEndWith(':mailto:bob@external.com');
    });
});

describe("iMIP mail on a user's behalf", () => {
    const external = { userId: testRef('alice0123456789abcdefghijklmnopq'), email: 'alice@gmail.com', name: 'Alice' };
    const attendee = { email: 'bob@external.com', name: 'Bob', status: 'pending' as const, role: 'required' as const };
    type Organizer = typeof external;
    const composers: [string, (organizer: Organizer) => ReturnType<typeof composeInviteEmail>][] = [
        ['invite', (organizer) => invite(MOCK_EVENT, organizer)],
        ['update', (organizer) => invite(MOCK_EVENT, organizer, undefined, true)],
        ['cancel', (organizer) => composeCancelEmail(MOCK_EVENT, organizer, [attendee])],
        [
            'RSVP reply',
            (attendeeUser) => composeRsvpReply(MOCK_EVENT, attendeeUser.email, attendeeUser.name, 'accepted'),
        ],
    ];

    // Whether that goes out as her own address or "via" the system sender is the mailer's rule (mailer.test.ts).
    test.each(composers)('%s is from the user', (_name, compose) => {
        expect(compose(external).from).toEqual({ name: 'Alice', address: 'alice@gmail.com' });
    });

    test('an invite from an external organizer keeps her own address as ORGANIZER', () => {
        const ics = unfold(invite(MOCK_EVENT, external));
        expect(ics).toMatch(/^ORGANIZER[^\r\n]*:mailto:alice@gmail\.com\r?$/m);
    });

    test('an RSVP reply from an external attendee keeps her own address as ATTENDEE', () => {
        const ics = unfold(composeRsvpReply(MOCK_EVENT, 'alice@gmail.com', 'Alice', 'accepted'));
        expect(ics).toMatch(/^ATTENDEE[^\r\n]*:mailto:alice@gmail\.com\r?$/m);
    });
});

let alice: TestUser;

beforeAll(async () => {
    alice = (await getTestContext()).alice.user;
});

const ORG = 'organizer@external.com';

const vevent = (uid: string, lines: string[]) => veventOf(uid, ['DTSTAMP:20260101T000000Z', ...lines]);
const message = (method: ImipMethod, ...vevents: string[][]) => vcal([`METHOD:${method}`, ...vevents.flat()]);

// The lines that make a VEVENT an invitation from `organizer` to this guest.
const inviting = (guest: TestUser, organizer = ORG) => [
    `ORGANIZER;CN=Ext Org:mailto:${organizer}`,
    `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${guest.email}`,
];
const span = (start: string, end: string) => [`DTSTART:${start}`, `DTEND:${end}`];

// Mails a calendar file to `to`, with the verdict our MTA writes for a verified `from`. The file is an attachment
// beside a text, the only part of a multipart mail, or the whole mail.
async function deliver(to: TestUser, from: string, ics: string, shape: 'attached' | 'inline' | 'bare' = 'attached') {
    const method = ics.match(/METHOD:(\w+)/)?.[1];
    const type = `Content-Type: text/calendar; method=${method}; charset=utf-8`;
    const part = (...lines: string[]) => ['--part', ...lines];
    const multipart = 'Content-Type: multipart/mixed; boundary="part"';
    const body = {
        attached: [
            multipart,
            '',
            ...part('Content-Type: text/plain', '', 'Open the file to see the event.'),
            ...part(type, 'Content-Disposition: attachment; filename="invite.ics"', '', ics),
            '--part--',
        ],
        inline: [multipart, '', ...part(type, '', ics), '--part--'],
        bare: [type, '', ics],
    }[shape];
    const mail = [
        `From: ${from}`,
        arHeaderLine(from),
        `To: ${to.email}`,
        'Subject: Calendar',
        'MIME-Version: 1.0',
        ...body,
    ].join('\r\n');
    const res = await authedRequest(to.sessionToken, `/mail/deliver/${to.email}`, { method: 'POST', body: mail });
    expect(res.status).toBe(200);
}

const storedOf = async (who: TestUser, uid: string) => (await getHome(who.id)).calendar.getEventsByUid(uid);

// What these days draw of one event over the route the app reads.
async function drawnOf(who: TestUser, uid: string, from: string, to: string) {
    const [start, end] = [Date.parse(from) / 1000, Date.parse(to) / 1000];
    const res = await call(who, 'GET', `/calendar/${who.id}/event-range/${start}/${end}`);
    return (await assertJson<CalendarEventOccurrence[]>(res)).filter((e) => e.uid === uid);
}

async function calendarOf(who: TestUser) {
    const { calendar } = await getHome(who.id);
    const { id: calendarId } = findOrFail(await calendar.getCalendars(), (c) => c.isDefault);
    return { calendar, calendarId, eventsUrl: `/calendar/${who.id}/calendars/${calendarId}/events` };
}

describe('iMIP Inbound Processing (integration)', () => {
    const LUNCH = span('20260420T120000Z', '20260420T130000Z');

    test('delivering email with METHOD:REQUEST creates calendar event', async () => {
        const uid = crypto.randomUUID();
        await deliver(
            alice,
            ORG,
            message('REQUEST', vevent(uid, ['SUMMARY:External Lunch', ...LUNCH, ...inviting(alice)])),
        );

        const [event] = await drawnOf(alice, uid, '2026-04-19', '2026-04-21');
        expect([event.title, event.startTime, event.endTime]).toEqual([
            'External Lunch',
            new Date('2026-04-20T12:00:00Z'),
            new Date('2026-04-20T13:00:00Z'),
        ]);
        expect(event.data?.organizer?.email).toBe(ORG);
    });

    test('a REQUEST whose rule names no frequency lands as one event', async () => {
        const uid = crypto.randomUUID();
        const lines = [...LUNCH, 'RRULE:COUNT=3;BYDAY=WE', ...inviting(alice)];
        await deliver(alice, ORG, message('REQUEST', vevent(uid, lines)), 'bare');

        const drawn = await drawnOf(alice, uid, '2026-04-01', '2026-05-31');
        expect(drawn.map((e) => e.occurrenceDate)).toEqual(['2026-04-20']);
    });

    test('delivering email with METHOD:CANCEL removes calendar event', async () => {
        const uid = crypto.randomUUID();
        await deliver(alice, ORG, message('REQUEST', vevent(uid, [...LUNCH, ...inviting(alice)])));
        expect(await storedOf(alice, uid)).toHaveLength(1);

        const cancel = [...LUNCH, 'STATUS:CANCELLED', 'SEQUENCE:1', `ORGANIZER:mailto:${ORG}`];
        await deliver(alice, ORG, message('CANCEL', vevent(uid, cancel)));

        expect(await storedOf(alice, uid)).toEqual([]);
    });

    // A malformed external invite (DTEND < DTSTART) must still land, clamped to zero-duration, never a
    // negative-duration row and never silently dropped.
    test('delivering a REQUEST with a reversed interval clamps it to zero-duration', async () => {
        const uid = crypto.randomUUID();
        const reversed = span('20260420T130000Z', '20260420T120000Z');
        await deliver(alice, ORG, message('REQUEST', vevent(uid, [...reversed, ...inviting(alice)])));

        const [landed] = await drawnOf(alice, uid, '2026-04-19', '2026-04-21');
        expect([landed.startTime, landed.endTime]).toEqual([
            new Date('2026-04-20T13:00:00Z'),
            new Date('2026-04-20T13:00:00Z'),
        ]);
    });

    test('incoming REPLY email updates attendee status on organizer event', async () => {
        const { calendar, calendarId } = await calendarOf(alice);
        const guest = `guest-${crypto.randomUUID()}@external.com`;
        const event = await calendar.createEvent(calendarId, {
            title: 'Reply Flow Test',
            startTime: new Date('2026-04-15T10:00:00Z'),
            endTime: new Date('2026-04-15T11:00:00Z'),
            allDay: false,
            data: { attendees: [{ email: guest, status: 'pending', role: 'required' }] },
        });

        const sse = await collectSSE(alice.id);
        try {
            const reply = [
                ...span('20260415T100000Z', '20260415T110000Z'),
                `ATTENDEE;PARTSTAT=ACCEPTED;CN="Reply Tester":mailto:${guest}`,
                `ORGANIZER;CN="Alice":mailto:${alice.email}`,
            ];
            await deliver(alice, guest, message('REPLY', vevent(event.uid, reply)));
            // Alice's open tabs hear the answer, as they do one relayed from a guest on this server.
            expect(sse.events.map((e) => e.type)).toContain(SSEventType.CALENDAR_EVENT_UPDATED);
        } finally {
            sse.stop();
        }

        const [answered] = await drawnOf(alice, event.uid, '2026-04-14', '2026-04-16');
        expect(answered.data?.attendees?.map((a) => a.status)).toEqual(['accepted']);
    });

    test('an answer to a mailed invitation goes back to its organizer as a REPLY', async () => {
        const uid = crypto.randomUUID();
        const organizer = `organizer-${uid}@external.com`;
        await deliver(alice, organizer, message('REQUEST', vevent(uid, [...LUNCH, ...inviting(alice, organizer)])));
        const { eventsUrl } = await calendarOf(alice);
        const [{ id }] = await storedOf(alice, uid);

        const sent = spyOn(mailer, 'sendMail').mockResolvedValue(true);
        try {
            expect((await call(alice, 'PUT', `${eventsUrl}/${id}/rsvp`, { status: 'accepted' })).status).toBe(200);
            const reply = await eventually(
                async () => sent.mock.calls.map(([mail]) => mail).find((mail) => mail.to[0]?.address === organizer),
                'the reply to reach the organizer',
            );
            expect(reply.icalEvent?.method).toBe('REPLY');
            expect(unfold(reply)).toMatch(
                new RegExp(`^ATTENDEE[^\\r]*PARTSTAT=ACCEPTED[^\\r]*:mailto:${alice.email}\\r$`, 'm'),
            );
        } finally {
            sent.mockRestore();
        }
        expect((await storedOf(alice, uid))[0].data?.attendees?.map((a) => a.status)).toEqual(['accepted']);
    });
});

describe('The zone parseIcs reads off a TZID', () => {
    // Stored verbatim, a name Intl rejects later reaches Intl.DateTimeFormat({ timeZone }), which throws.
    test.each([
        ['a name Intl rejects', 'Customer Standard Time', null],
        ['a Windows zone name', '"W. Europe Standard Time"', 'Europe/Berlin'],
        ['an IANA name', 'Europe/Amsterdam', 'Europe/Amsterdam'],
    ])('%s', (_what, tzid, zone) => {
        const lines = [`DTSTART;TZID=${tzid}:20260420T120000`, `DTEND;TZID=${tzid}:20260420T130000`];
        expect(parseIcs(vcal(vevent('zone@external.com', lines))).events[0].timezone).toBe(zone);
    });
});

// A rule read from a stranger's file is expanded on every range read, so one that would fire without end costs the
// event its repeats and not the server its event loop.
describe('The repeat rules parseIcs keeps', () => {
    const ruleOf = (rrule: string, year = '2026') =>
        parseIcs(
            vcal(
                vevent('rule@external.com', [...span(`${year}0101T090000Z`, `${year}0101T100000Z`), `RRULE:${rrule}`]),
            ),
        ).events[0].rrule;

    test('parseIcs strips a sub-daily RRULE (unbounded-expansion DoS vector)', () => {
        expect(ruleOf('FREQ=SECONDLY')).toBeNull();
        expect(ruleOf('FREQ=MINUTELY;INTERVAL=10')).toBeNull();
        expect(ruleOf('FREQ=HOURLY')).toBeNull();
    });

    test('parseIcs preserves a daily-or-coarser RRULE', () => {
        expect(ruleOf('FREQ=DAILY;COUNT=5')).toBe('FREQ=DAILY;COUNT=5');
        expect(ruleOf('FREQ=WEEKLY;BYDAY=WE')).toBe('FREQ=WEEKLY;BYDAY=WE');
    });

    // An allowed frequency with a pathological start still steps from that start to the window.
    test('parseIcs strips the RRULE from an event whose DTSTART is far out of range', () => {
        expect(ruleOf('FREQ=DAILY', '1000')).toBeNull();
        expect(ruleOf('FREQ=DAILY', '9999')).toBeNull();
    });
});

describe('A zone name Intl rejects', () => {
    const BAD_ZONE = 'Customer Standard Time';

    test('creating a recurring event with an invalid TZID stores null and does not crash range fetch', async () => {
        const { eventsUrl } = await calendarOf(alice);
        const created = await assertJson<CalendarEvent>(
            await call(alice, 'POST', eventsUrl, {
                title: 'Bad TZID Event',
                startTime: '2026-05-01T10:00:00Z',
                endTime: '2026-05-01T11:00:00Z',
                allDay: false,
                rrule: 'FREQ=DAILY;COUNT=3',
                timezone: BAD_ZONE,
            }),
        );
        // Degraded at the create boundary so no stored value can crash a downstream Intl consumer.
        expect(created.timezone).toBeNull();
        expect(await drawnOf(alice, created.uid, '2026-04-30', '2026-05-05')).toHaveLength(3);
    });

    test('delivering an iMIP invite with an invalid TZID does not crash range fetch', async () => {
        const uid = crypto.randomUUID();
        const lines = [
            `DTSTART;TZID=${BAD_ZONE}:20260610T090000`,
            `DTEND;TZID=${BAD_ZONE}:20260610T100000`,
            'RRULE:FREQ=WEEKLY;COUNT=3',
            ...inviting(alice),
        ];
        await deliver(alice, ORG, message('REQUEST', vevent(uid, lines)), 'inline');

        const drawn = await drawnOf(alice, uid, '2026-06-09', '2026-06-30');
        expect(drawn.map((e) => e.timezone)).toEqual([null, null, null]);
    });

    // A row an older build stored with such a name must still be read. A REQUEST whose parsed zone is that name stands
    // in for it, in the calendar of a user of its own, for one test lists a whole collection.
    describe('in a row an older build stored', () => {
        async function poisoned() {
            const user = await freshUser('Poisoned');
            const home = await calendarOf(user);
            const uid = crypto.randomUUID();
            await receiveMailed(
                home.calendar,
                {
                    uid,
                    title: 'Poisoned',
                    description: null,
                    location: null,
                    startTime: new Date('2026-09-10T09:00:00Z'),
                    endTime: new Date('2026-09-10T10:00:00Z'),
                    allDay: false,
                    rrule: 'FREQ=WEEKLY;COUNT=3',
                    timezone: BAD_ZONE,
                    status: 'confirmed',
                    sequence: 0,
                    dtstamp: null,
                    recurrenceDate: null,
                    recurrenceId: null,
                    data: { organizer: { email: ORG, name: 'Outlook' } },
                },
                ORG,
            );
            const [{ id }] = await home.calendar.getEventsByUid(uid);
            return { ...home, user, uid, id };
        }

        test('is drawn by the range fetch', async () => {
            const { user, uid } = await poisoned();
            const drawn = await drawnOf(user, uid, '2026-09-09', '2026-10-01');
            expect(drawn.map((e) => e.occurrenceDate)).toEqual(['2026-09-10', '2026-09-17', '2026-09-24']);
        });

        test('is served by the CalDAV REPORT of its collection, in UTC', async () => {
            const { user, calendarId, uid } = await poisoned();
            const res = await davRequest('REPORT', `/dav/calendars/${user.id}/${calendarId}/`, {
                email: user.email,
                headers: { 'Content-Type': 'application/xml' },
                body: `<?xml version="1.0" encoding="utf-8"?>
<C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:prop><D:getetag/><C:calendar-data/></D:prop>
</C:calendar-query>`,
            });
            expect(res.status).toBe(207);
            const xml = await res.text();
            // An Eigen-minted resource name is a uuid, so the UID travels in the body, not in the href.
            expect(xml).toContain(`UID:${uid}`);
            expect(xml).not.toContain(BAD_ZONE);
            expect(xml).toContain('DTSTART:20260910T090000Z');
        });

        // The delete answers the organizer, and that mail writes the time in words.
        test('is deleted', async () => {
            const { user, calendar, calendarId, eventsUrl, id } = await poisoned();
            expect((await call(user, 'DELETE', `${eventsUrl}/${id}`)).status).toBe(200);
            expect(storedEvents(calendar, calendarId)).toEqual([]);
        });
    });
});

const calendarMail = (ics: string, sender: string) => ({
    attachments: [
        {
            contentType: 'text/calendar; method=REQUEST',
            content: new TextEncoder().encode(ics),
            index: 0,
            size: ics.length,
        },
    ],
    from: { text: sender, value: [{ name: '', address: sender }] },
});

// A daily series from 1 April 2026 without its first `n` later dates, in a zone only the file defines.
const thinned = (uid: string, n: number, lines: string[] = []) => {
    const at = (i: number) =>
        `${new Date(Date.UTC(2026, 3, 1 + i)).toISOString().slice(0, 10).replace(/-/g, '')}T100000`;
    const deleted = Array.from({ length: n }, (_, i) => at(i + 1));
    const zone = VTIMEZONE_NEW_YORK.map((line) => line.replace('America/New_York', 'Custom'));
    const series = vevent(uid, [
        `DTSTART;TZID=Custom:${at(0)}`,
        'RRULE:FREQ=DAILY',
        `EXDATE;TZID=Custom:${deleted.join(',')}`,
        ...inviting(alice),
        ...lines,
    ]);
    return { zone, series, at };
};

describe('The card of a mailed invitation', () => {
    test('reads none of the dates its series deleted', () => {
        const { zone, series } = thinned(crypto.randomUUID(), 3_000, ['SUMMARY:Standup']);
        const [attachment] = calendarMail(message('REQUEST', zone, series), ORG).attachments;
        const offsets = spyOn(vtimezone, 'vtimezoneOffset');
        offsets.mockClear();
        try {
            const invite = summarizeCalendarInvite(attachment, { email: alice.email });
            expect(invite?.summary).toBe('Standup');
            expect(offsets.mock.calls.length).toBeLessThan(10);
        } finally {
            offsets.mockRestore();
        }
    });
});

describe('What one verified mail writes', () => {
    const VERIFIED = { verified: true, reason: 'dkim pass' };

    const process = async (ics: string, sender: string, verdict = VERIFIED) =>
        processInboundImip(await getHome(alice.id), calendarMail(ics, sender), verdict);

    // A meeting of Alice's on 4 May at 10:00 with one guest, who has not answered.
    async function meetingWith(rrule: string | null = null) {
        const { calendar, calendarId } = await calendarOf(alice);
        const guest = `guest-${crypto.randomUUID()}@external.com`;
        const { uid } = await calendar.createEvent(calendarId, {
            title: 'Answered',
            startTime: new Date('2026-05-04T10:00:00Z'),
            endTime: new Date('2026-05-04T11:00:00Z'),
            allDay: false,
            rrule,
            data: { attendees: [{ email: guest, status: 'pending', role: 'required' }] },
        });
        const ctag = () => ctagOf(calendar, calendarId);
        return { uid, guest, ctag };
    }

    test('an unverified sender returns before the calendar part is parsed', async () => {
        const parse = spyOn(icalParse, 'parseIcs');
        parse.mockClear();
        try {
            await process('NOT AN ICS FILE', ORG, { verified: false, reason: 'no DKIM pass' });
            expect(parse).not.toHaveBeenCalled();

            await process(message('REQUEST'), ORG);
            expect(parse).toHaveBeenCalledTimes(1);
        } finally {
            parse.mockRestore();
        }
    });

    test('a REPLY listing its sender more than once answers once, with the first listing', async () => {
        const { uid, guest, ctag } = await meetingWith();
        const before = ctag();

        const reply = vevent(uid, [
            'DTSTART:20260504T100000Z',
            `ATTENDEE;PARTSTAT=ACCEPTED:mailto:${guest}`,
            `ATTENDEE;PARTSTAT=DECLINED:mailto:${guest}`,
            `ATTENDEE;PARTSTAT=TENTATIVE:mailto:${guest.toUpperCase()}`,
        ]);
        await process(message('REPLY', reply), guest);

        const [stored] = await storedOf(alice, uid);
        expect(stored.data?.attendees?.map((attendee) => attendee.status)).toEqual(['accepted']);
        expect(ctag()).toBe(before + 1);
    });

    test('a REPLY answers for the whole event once, with its first answer', async () => {
        const { uid, guest, ctag } = await meetingWith();
        const before = ctag();
        const answer = (partstat: string) =>
            vevent(uid, ['DTSTART:20260504T100000Z', `ATTENDEE;PARTSTAT=${partstat}:mailto:${guest}`]);

        await process(message('REPLY', answer('ACCEPTED'), answer('DECLINED'), answer('TENTATIVE')), guest);

        const [stored] = await storedOf(alice, uid);
        expect(stored.data?.attendees?.map((attendee) => attendee.status)).toEqual(['accepted']);
        expect(ctag()).toBe(before + 1);
    });

    test('a REPLY without DTSTART answers nothing and is logged', async () => {
        const { uid, guest } = await meetingWith();
        const info = spyOn(console, 'info').mockImplementation(() => {});
        try {
            await process(message('REPLY', vevent(uid, [`ATTENDEE;PARTSTAT=ACCEPTED:mailto:${guest}`])), guest);
            expect(info.mock.calls.flat()).toContain(
                `iMIP: skipped 1 events from ${guest}, unreadable or past the first 50`,
            );
        } finally {
            info.mockRestore();
        }
        const [stored] = await storedOf(alice, uid);
        expect(stored.data?.attendees?.map((attendee) => attendee.status)).toEqual(['pending']);
    });

    test('a REPLY answers its first five dates of a series', async () => {
        const { uid, guest } = await meetingWith('FREQ=DAILY');
        const days = Array.from({ length: 7 }, (_, i) => `2026051${i}`);
        const answers = days.map((day) =>
            vevent(uid, [
                `RECURRENCE-ID:${day}T100000Z`,
                `DTSTART:${day}T100000Z`,
                `ATTENDEE;PARTSTAT=ACCEPTED:mailto:${guest}`,
            ]),
        );

        await process(message('REPLY', ...answers), guest);

        const answered = (await storedOf(alice, uid)).flatMap((row) => row.recurrenceDate ?? []);
        expect(answered.sort()).toEqual(['2026-05-10', '2026-05-11', '2026-05-12', '2026-05-13', '2026-05-14']);
    });

    test('a REPLY that repeats the deleted dates of its series keeps the answer for one date', async () => {
        const { uid, guest } = await meetingWith('FREQ=DAILY;COUNT=20');
        const answer = (partstat: string, lines: string[]) =>
            vevent(uid, [...lines, `ATTENDEE;PARTSTAT=${partstat}:mailto:${guest}`]);
        const deleted = Array.from({ length: 6 }, (_, i) => `2026050${i + 4}T100000Z`);
        const series = ['DTSTART:20260504T100000Z', 'RRULE:FREQ=DAILY;COUNT=20', `EXDATE:${deleted.join(',')}`];
        const date = ['RECURRENCE-ID:20260515T100000Z', 'DTSTART:20260515T100000Z'];

        await process(message('REPLY', answer('ACCEPTED', series), answer('DECLINED', date)), guest);

        const answers = (await storedOf(alice, uid)).map((e) => [e.recurrenceDate, e.data?.attendees?.[0]?.status]);
        expect(answers.sort()).toEqual([
            [null, 'accepted'],
            ['2026-05-15', 'declined'],
        ]);
    });

    // The series' answer is the sender's answer on every date, so it goes first and a date's own answer stands.
    test("a REPLY's answer for one date stands whichever of its events the file lists first", async () => {
        const { uid, guest } = await meetingWith('FREQ=DAILY;COUNT=5');
        const answer = (partstat: string, recurrenceId: string[]) =>
            vevent(uid, [...recurrenceId, 'DTSTART:20260505T100000Z', `ATTENDEE;PARTSTAT=${partstat}:mailto:${guest}`]);

        await process(
            message('REPLY', answer('DECLINED', ['RECURRENCE-ID:20260505T100000Z']), answer('ACCEPTED', [])),
            guest,
        );

        const rows = await storedOf(alice, uid);
        const statusOn = (date: string | null) =>
            rows.find((row) => row.recurrenceDate === date)?.data?.attendees?.[0]?.status;
        expect([statusOn(null), statusOn('2026-05-05')]).toEqual(['accepted', 'declined']);
    });

    // Alice's copy of a daily series from 1 May, and what a CANCEL of some of it does.
    describe('of a CANCEL', () => {
        const day = (i: number) => `2026050${i}`;
        const dated = (uid: string, i: number, sequence = 1) =>
            vevent(uid, [
                `RECURRENCE-ID:${day(i)}T090000Z`,
                ...span(`${day(i)}T090000Z`, `${day(i)}T100000Z`),
                `SEQUENCE:${sequence}`,
                ...inviting(alice),
            ]);
        const whole = (uid: string, sequence = 1) =>
            vevent(uid, [
                'RRULE:FREQ=DAILY;COUNT=5',
                ...span(`${day(1)}T090000Z`, `${day(1)}T100000Z`),
                `SEQUENCE:${sequence}`,
                ...inviting(alice),
            ]);

        async function told(run: () => Promise<void>) {
            const home = await getHome(alice.id);
            const { calendar, calendarId } = await calendarOf(alice);
            const notify = spyOn(home, 'notify');
            const broadcast = spyOn(home, 'broadcast');
            const before = ctagOf(calendar, calendarId);
            try {
                await run();
                return {
                    writes: ctagOf(calendar, calendarId) - before,
                    notices: notify.mock.calls.map(([notice]) => notice.tag),
                    broadcasts: broadcast.mock.calls
                        .map(([event]) => event.type)
                        .filter((type) => type.startsWith('calendar:')),
                };
            } finally {
                notify.mockRestore();
                broadcast.mockRestore();
            }
        }
        const statusesOf = async (uid: string) =>
            (await storedOf(alice, uid)).map((e) => [e.recurrenceDate, e.status]).sort();

        test('for several dates of a series is one write, with a notice for each date', async () => {
            const uid = crypto.randomUUID();
            await process(message('REQUEST', whole(uid), dated(uid, 2, 3)), ORG);

            // The whole event and 2 May are canceled at an older SEQUENCE than the copy holds, so both stay, and 4 May is
            // named twice, the newest first.
            const stale = [whole(uid, 0), dated(uid, 2)];
            const cancel = message('CANCEL', ...stale, dated(uid, 3), dated(uid, 4, 2), dated(uid, 4));
            const { writes, notices, broadcasts } = await told(() => process(cancel, ORG));

            expect(await statusesOf(uid)).toEqual([
                [null, 'confirmed'],
                ['2026-05-02', 'confirmed'],
                ['2026-05-03', 'cancelled'],
                ['2026-05-04', 'cancelled'],
            ]);
            const twice = findOrFail(await storedOf(alice, uid), (e) => e.recurrenceDate === '2026-05-04');
            expect(twice.sequence).toBe(2);
            expect(writes).toBe(1);
            expect(new Set(notices).size).toBe(2);
            expect(notices).toHaveLength(2);
            expect(broadcasts).toEqual([SSEventType.CALENDAR_INVITE_CANCELLED, SSEventType.CALENDAR_EVENT_UPDATED]);
        });

        test('delivered twice is one write and one notice, and a newer one still counts', async () => {
            const uid = crypto.randomUUID();
            await process(message('REQUEST', whole(uid)), ORG);
            const cancel = (sequence: number) =>
                told(() => process(message('CANCEL', dated(uid, 2, sequence)), ORG)).then((did) => [
                    did.writes,
                    did.notices.length,
                ]);

            expect([await cancel(2), await cancel(2), await cancel(3)]).toEqual([
                [1, 1],
                [0, 0],
                [1, 1],
            ]);
            expect(await statusesOf(uid)).toEqual([
                [null, 'confirmed'],
                ['2026-05-02', 'cancelled'],
            ]);
        });

        test('for dates of a copy that holds no series is one write, and the last date takes the copy', async () => {
            const uid = crypto.randomUUID();
            await process(message('REQUEST', dated(uid, 2)), ORG);
            await process(message('REQUEST', dated(uid, 3)), ORG);
            await process(message('REQUEST', dated(uid, 4)), ORG);

            // The copy never held 5 May.
            const none = await told(() => process(message('CANCEL', dated(uid, 5)), ORG));
            expect(none).toEqual({ writes: 0, notices: [], broadcasts: [] });
            const two = await told(() => process(message('CANCEL', dated(uid, 2), dated(uid, 5), dated(uid, 3)), ORG));
            expect(await statusesOf(uid)).toEqual([['2026-05-04', 'confirmed']]);
            expect([two.writes, two.notices.length]).toEqual([1, 2]);

            const last = await told(() => process(message('CANCEL', dated(uid, 4)), ORG));
            expect(await statusesOf(uid)).toEqual([]);
            expect([last.writes, last.notices.length]).toEqual([1, 1]);
            const { calendar, calendarId } = await calendarOf(alice);
            expect((await calendar.listResources(calendarId)).filter((resource) => resource.uid === uid)).toEqual([]);
        });

        test('for the whole series and a date of it is one removal, by the newest it states', async () => {
            const uid = crypto.randomUUID();
            await process(message('REQUEST', whole(uid, 2)), ORG);

            const cancel = message(
                'CANCEL',
                dated(uid, 2, 1),
                whole(uid, 1),
                whole(uid, 3),
                whole(uid, 1),
                dated(uid, 3, 3),
            );
            const { writes, notices } = await told(() => process(cancel, ORG));

            expect(await statusesOf(uid)).toEqual([]);
            expect([writes, notices.length]).toEqual([1, 1]);
        });
    });

    test('is every date the series still has, however many it deleted', async () => {
        const uid = crypto.randomUUID();
        const { zone, series, at } = thinned(uid, 60);
        const moved = vevent(uid, [
            `RECURRENCE-ID;TZID=Custom:${at(65)}`,
            `DTSTART;TZID=Custom:${at(65).replace('T10', 'T15')}`,
            'SUMMARY:Moved',
            ...inviting(alice),
        ]);

        await process(message('REQUEST', zone, series, moved), ORG);

        const drawn = await drawnOf(alice, uid, '2026-04-02', '2026-06-08');
        expect(drawn.map((e) => [e.occurrenceDate, e.title])).toEqual([
            ['2026-06-01', ''],
            ['2026-06-02', ''],
            ['2026-06-03', ''],
            ['2026-06-04', ''],
            ['2026-06-05', 'Moved'],
            ['2026-06-06', ''],
            ['2026-06-07', ''],
        ]);
    });

    test('is a thousand deleted dates at most, which repeat no text of the event', async () => {
        const uid = crypto.randomUUID();
        const { zone, series } = thinned(uid, 3_000, ['SUMMARY:Standup']);

        await process(message('REQUEST', zone, series), ORG);

        const deleted = (await storedOf(alice, uid)).filter((e) => e.status === 'cancelled');
        expect(deleted).toHaveLength(1_000);
        expect(new Set(deleted.map((e) => e.title))).toEqual(new Set(['']));
    });

    test('is nothing for a UID no calendar client could store', async () => {
        const [long, longest] = ['u'.repeat(256), 'u'.repeat(255)];
        const request = (uid: string) => vevent(uid, ['DTSTART:20260420T120000Z', ...inviting(alice)]);

        await process(message('REQUEST', request(long), request(longest)), ORG);

        expect(await storedOf(alice, long)).toEqual([]);
        expect(await storedOf(alice, longest)).toHaveLength(1);
    });

    test('lets the event loop turn between two series', async () => {
        const [first, second] = [crypto.randomUUID(), crypto.randomUUID()];
        const { calendar } = await calendarOf(alice);
        const order: string[] = [];
        const { receiveRequest } = calendar;
        const received = spyOn(calendar, 'receiveRequest').mockImplementation(async (requested, link) => {
            order.push(requested[0].uid);
            if (requested[0].uid === first) setImmediate(() => order.push('turn'));
            await receiveRequest.call(calendar, requested, link);
        });
        try {
            const request = (uid: string) => vevent(uid, ['DTSTART:20260420T120000Z', ...inviting(alice)]);
            await process(message('REQUEST', request(first), request(second)), ORG);
        } finally {
            received.mockRestore();
        }
        expect(order).toEqual([first, 'turn', second]);
    });

    test('a verified sender with a part past the mail size limit writes nothing', async () => {
        const request = (uid: string, padding: number) =>
            message(
                'REQUEST',
                vevent(uid, ['DTSTART:20260420T120000Z', ...inviting(alice), `X-PAD:${'p'.repeat(padding)}`]),
            );
        const [large, small] = [crypto.randomUUID(), crypto.randomUUID()];

        await process(request(large, 1_048_576), ORG);
        await process(request(small, 1), ORG);

        expect(await storedOf(alice, large)).toEqual([]);
        expect(await storedOf(alice, small)).toHaveLength(1);
    });

    // A mail is decided per UID, not per VEVENT, so neither the order of its events nor a second UID beside them matters.
    test('a mail listing an override before its master keeps the override, and a second UID files too', async () => {
        const [uid, beside] = [crypto.randomUUID(), crypto.randomUUID()];
        const invitation = (of: string, lines: string[]) => vevent(of, [...inviting(alice), ...lines]);

        await process(
            message(
                'REQUEST',
                invitation(uid, [
                    'SUMMARY:Moved',
                    'RECURRENCE-ID:20260502T090000Z',
                    ...span('20260502T110000Z', '20260502T120000Z'),
                ]),
                invitation(uid, [
                    'SUMMARY:Series',
                    'RRULE:FREQ=DAILY;COUNT=5',
                    ...span('20260501T090000Z', '20260501T100000Z'),
                ]),
                invitation(beside, ['SUMMARY:Lunch', ...span('20260503T120000Z', '20260503T130000Z')]),
            ),
            ORG,
        );

        const rows = await storedOf(alice, uid);
        const master = findOrFail(rows, (e) => !e.parentEventId);
        expect(master.title).toBe('Series');
        expect(rows.find((e) => e.parentEventId === master.id)?.title).toBe('Moved');
        expect(rows).toHaveLength(2);
        expect((await storedOf(alice, beside)).map((e) => e.title)).toEqual(['Lunch']);
    });
});

// A verified mail says who sent it, and only the organizer may change an event and only a guest his own answer. The
// mail itself is delivered all the same.
describe('A forged calendar mail', () => {
    const ATTACKER = 'attacker@evil.com';
    const REVIEW = span('20260815T090000Z', '20260815T100000Z');

    test('forged REPLY (envelope From != attendee) does not change the attendee status', async () => {
        const { calendar, calendarId } = await calendarOf(alice);
        const victim = `victim-${crypto.randomUUID()}@external.com`;
        const { uid } = await calendar.createEvent(calendarId, {
            title: 'Forged Reply Target',
            startTime: new Date('2026-04-15T10:00:00Z'),
            endTime: new Date('2026-04-15T11:00:00Z'),
            allDay: false,
            data: { attendees: [{ email: victim, status: 'pending', role: 'required' }] },
        });
        const statusAfter = async (sender: string) => {
            const lines = [
                ...span('20260415T100000Z', '20260415T110000Z'),
                `ATTENDEE;PARTSTAT=ACCEPTED:mailto:${victim}`,
                `ORGANIZER;CN="Alice":mailto:${alice.email}`,
            ];
            await deliver(alice, sender, message('REPLY', vevent(uid, lines)), 'inline');
            return (await storedOf(alice, uid))[0].data?.attendees?.[0].status;
        };

        // Every attendee gets the UID, so the attacker knows it. The same file from the guest himself is taken.
        expect(await statusAfter(ATTACKER)).toBe('pending');
        expect(await statusAfter(victim)).toBe('accepted');
    });

    test('forged REQUEST (envelope From != organizer) is not injected', async () => {
        const uid = crypto.randomUUID();
        const request = message('REQUEST', vevent(uid, [...REVIEW, ...inviting(alice)]));
        await deliver(alice, ATTACKER, request, 'inline');
        expect(await storedOf(alice, uid)).toEqual([]);

        await deliver(alice, ORG, request, 'inline');
        expect(await storedOf(alice, uid)).toHaveLength(1);
    });

    test('forged REQUEST update (envelope From != stored organizer) does not modify the linked invite', async () => {
        const uid = crypto.randomUUID();
        const invitation = ['SUMMARY:Quarterly Review', 'LOCATION:Boardroom', ...REVIEW, ...inviting(alice)];
        await deliver(alice, ORG, message('REQUEST', vevent(uid, invitation)), 'inline');

        // A guest who knows the UID sends an update under an ORGANIZER of her own, with a huge SEQUENCE.
        const forged = [
            'SUMMARY:HIJACKED',
            'LOCATION:Evil Lair',
            ...span('20260815T150000Z', '20260815T160000Z'),
            'SEQUENCE:2000000000',
            ...inviting(alice, ATTACKER),
        ];
        await deliver(alice, ATTACKER, message('REQUEST', vevent(uid, forged)), 'inline');

        const stored = await storedOf(alice, uid);
        expect(stored.map((e) => [e.title, e.location, e.sequence, e.startTime.toISOString()])).toEqual([
            ['Quarterly Review', 'Boardroom', 0, '2026-08-15T09:00:00.000Z'],
        ]);
    });

    test('genuine REQUEST update from the real organizer still applies', async () => {
        const uid = crypto.randomUUID();
        await deliver(
            alice,
            ORG,
            message('REQUEST', vevent(uid, ['SUMMARY:Team Sync', ...REVIEW, ...inviting(alice)])),
        );
        const moved = [
            'SUMMARY:Team Sync (rescheduled)',
            ...span('20260815T110000Z', '20260815T120000Z'),
            'SEQUENCE:1',
            ...inviting(alice),
        ];
        await deliver(alice, ORG, message('REQUEST', vevent(uid, moved)), 'inline');

        const drawn = await drawnOf(alice, uid, '2026-08-14', '2026-08-16');
        expect(drawn.map((e) => [e.title, e.sequence, e.startTime.toISOString()])).toEqual([
            ['Team Sync (rescheduled)', 1, '2026-08-15T11:00:00.000Z'],
        ]);
    });
});

// What mailboxDeliver does with a message that carries a calendar part: read our MTA's verdict out of
// the headers it delivered, then hand mail and verdict to the calendar.
async function receive(who: TestUser, from: string, method: ImipMethod, ics: string): Promise<void> {
    const authenticationResults = [`${getMailDomain()}; dkim=pass header.d=${from.split('@')[1]}`];
    const mail = {
        attachments: [
            {
                contentType: 'text/calendar',
                filename: 'invite.ics',
                content: Buffer.from(ics),
                index: 0,
                size: ics.length,
                calendarMethod: method,
            },
        ],
        from: { value: [{ address: from, name: 'Ext Org' }], text: '' },
        authenticationResults,
    };
    const verdict = verifyImipSender(authenticationResults, getMailDomain(), from.split('@')[1].toLowerCase());
    await processInboundImip(await getHome(who.id), mail, verdict);
}

// An organizer who changes or cancels ONE occurrence of a series sends a lone VEVENT with a RECURRENCE-ID. It reaches
// that occurrence of the guest's copy alone, and the newest SEQUENCE for it wins.
describe('A message about one occurrence of a series', () => {
    const inNewYork = (day: string, hour: number) => [
        `DTSTART;TZID=America/New_York:${day}T${String(hour).padStart(2, '0')}0000`,
        `DTEND;TZID=America/New_York:${day}T${String(hour + 1).padStart(2, '0')}0000`,
    ];

    // Eight Wednesdays at 10:00 in New York from 1 April, which Alice is invited to. `change` sends word about the
    // second one, 8 April, each message stamped later than the last.
    async function invitedSeries(hour = 10) {
        const uid = crypto.randomUUID();
        let minute = 0;
        const send = (method: ImipMethod, lines: string[]) => {
            const stamp = `DTSTAMP:20260102T00${String(minute++).padStart(2, '0')}00Z`;
            const event = ['BEGIN:VEVENT', `UID:${uid}`, stamp, ...lines, 'END:VEVENT'];
            return receive(alice, ORG, method, vcal([`METHOD:${method}`, ...VTIMEZONE_NEW_YORK, ...event]));
        };
        await send('REQUEST', [
            'SUMMARY:Weekly',
            ...inNewYork('20260401', hour),
            'RRULE:FREQ=WEEKLY;COUNT=8',
            'SEQUENCE:0',
            ...inviting(alice),
        ]);
        expect((await storedOf(alice, uid)).map((e) => e.rrule)).toEqual(['FREQ=WEEKLY;COUNT=8']);

        const about = [`RECURRENCE-ID;TZID=America/New_York:20260408T${hour}0000`];
        const move = (sequence: number, to: number) =>
            send('REQUEST', [
                `SUMMARY:Moved to ${to}`,
                ...about,
                ...inNewYork('20260408', to),
                `SEQUENCE:${sequence}`,
                ...inviting(alice),
            ]);
        const cancel = (sequence: number) =>
            send('CANCEL', [
                'SUMMARY:Weekly',
                ...about,
                ...inNewYork('20260408', hour),
                'STATUS:CANCELLED',
                `SEQUENCE:${sequence}`,
                `ORGANIZER;CN=Ext Org:mailto:${ORG}`,
            ]);
        // The series as it was sent, and the one exception it holds: its date, status, SEQUENCE and start.
        const exception = async () => {
            const rows = await storedOf(alice, uid);
            const master = findOrFail(rows, (e) => !e.parentEventId);
            expect([master.title, master.rrule, master.sequence]).toEqual(['Weekly', 'FREQ=WEEKLY;COUNT=8', 0]);
            const exceptions = rows.filter((e) => e.parentEventId);
            expect(exceptions).toHaveLength(1);
            return exceptions[0];
        };
        return { uid, move, cancel, send, exception };
    }

    test('a REQUEST moves that occurrence, and the series keeps its start and its rule', async () => {
        const series = await invitedSeries();
        await series.move(1, 11);

        const moved = await series.exception();
        expect([moved.recurrenceDate, moved.status, moved.startTime.toISOString()]).toEqual([
            '2026-04-08',
            'confirmed',
            '2026-04-08T15:00:00.000Z',
        ]);
        const master = findOrFail(await storedOf(alice, series.uid), (e) => !e.parentEventId);
        expect(master.startTime.toISOString()).toBe('2026-04-01T14:00:00.000Z');
    });

    test('a CANCEL cancels that occurrence, and the series stays', async () => {
        const series = await invitedSeries();
        await series.cancel(1);

        const cancelled = await series.exception();
        expect([cancelled.recurrenceDate, cancelled.status]).toEqual(['2026-04-08', 'cancelled']);
    });

    // An Exchange organizer writes the RECURRENCE-ID in UTC and sends no VTIMEZONE, so only the stored series knows the
    // zone. At 21:00 in New York the UTC date is the next day, and a key on it would move the wrong occurrence.
    test('a RECURRENCE-ID in UTC is read in the zone of the stored series', async () => {
        const series = await invitedSeries(21);
        const moved = vevent(series.uid, [
            'SUMMARY:Moved Evening',
            'RECURRENCE-ID:20260409T010000Z',
            ...span('20260409T020000Z', '20260409T030000Z'),
            'SEQUENCE:1',
            ...inviting(alice),
        ]);
        await receive(alice, ORG, 'REQUEST', message('REQUEST', moved));

        const exception = await series.exception();
        expect([exception.recurrenceDate, exception.title]).toEqual(['2026-04-08', 'Moved Evening']);
    });

    test('a REQUEST with an older SEQUENCE than the last one changes nothing', async () => {
        const series = await invitedSeries();
        await series.move(5, 15);
        await series.move(3, 9);

        const exception = await series.exception();
        expect([exception.title, exception.sequence, exception.startTime.toISOString()]).toEqual([
            'Moved to 15',
            5,
            '2026-04-08T19:00:00.000Z',
        ]);
    });

    test('a CANCEL that arrives late does not cancel an occurrence reinstated since', async () => {
        const series = await invitedSeries();
        await series.cancel(1);
        await series.move(2, 11);
        expect((await series.exception()).status).toBe('confirmed');

        await series.cancel(1);

        expect((await series.exception()).status).toBe('confirmed');
    });

    // Clients may cancel an occurrence without a new SEQUENCE.
    test('a CANCEL with the same SEQUENCE as the last move still cancels', async () => {
        const series = await invitedSeries();
        await series.move(1, 11);
        expect((await series.exception()).status).toBe('confirmed');

        await series.cancel(1);

        expect((await series.exception()).status).toBe('cancelled');
    });

    // The cancelled occurrence keeps the SEQUENCE of its CANCEL, whether it stood as it was or had been moved.
    test.each([
        ['as it was', false],
        ['moved', true],
    ])('a REQUEST older than the CANCEL of an occurrence %s does not bring it back', async (_what, movedFirst) => {
        const series = await invitedSeries();
        if (movedFirst) await series.move(1, 11);
        await series.cancel(5);
        await series.move(3, 9);

        const exception = await series.exception();
        expect([exception.status, exception.sequence]).toEqual(['cancelled', 5]);
    });
});

// A REPLY moves one guest's PARTSTAT and nothing else of the event (RFC 5546).
describe('A REPLY for one occurrence of a series', () => {
    const REGULAR = 'regular@external.com';
    const guest = (email: string) => ({ email, status: 'pending' as const, role: 'required' as const });

    // Eight Wednesdays of Alice's at 10:00 in New York with one guest, and what she makes of the second one, 8 April.
    async function ownSeries(exception?: { status?: 'cancelled'; guests?: string[] }) {
        const { calendar, calendarId } = await calendarOf(alice);
        const event = await calendar.createEvent(calendarId, {
            title: 'Own Weekly',
            startTime: new Date('2026-04-01T14:00:00.000Z'),
            endTime: new Date('2026-04-01T15:00:00.000Z'),
            allDay: false,
            rrule: 'FREQ=WEEKLY;COUNT=8',
            timezone: 'America/New_York',
            data: { attendees: [guest(REGULAR)] },
        });
        if (exception) {
            await calendar.updateEvent(calendarId, event.id, {
                title: 'Own Weekly',
                startTime: new Date('2026-04-08T14:00:00.000Z'),
                endTime: new Date('2026-04-08T15:00:00.000Z'),
                allDay: false,
                timezone: 'America/New_York',
                status: exception.status,
                data: exception.guests && { attendees: exception.guests.map(guest) },
                scope: 'this',
                occurrence: '2026-04-08',
            });
        }
        return event.uid;
    }

    const answer = (uid: string, sender: string, partstat: string) =>
        receive(
            alice,
            sender,
            'REPLY',
            vcal([
                'METHOD:REPLY',
                ...VTIMEZONE_NEW_YORK,
                ...vevent(uid, [
                    'RECURRENCE-ID;TZID=America/New_York:20260408T100000',
                    'DTSTART;TZID=America/New_York:20260408T100000',
                    'DTEND;TZID=America/New_York:20260408T110000',
                    `ATTENDEE;PARTSTAT=${partstat}:mailto:${sender}`,
                    `ORGANIZER;CN=Alice:mailto:${alice.email}`,
                ]),
            ]),
        );

    // Each stored row of the series: its date (null for the series itself), its status, and what its guests answered.
    const rowsOf = async (uid: string) =>
        (await storedOf(alice, uid))
            .map((e) => [e.recurrenceDate, e.status, e.data?.attendees?.map((a) => a.status) ?? null])
            .sort(([a], [b]) => String(b).localeCompare(String(a)));

    test('a REPLY with a RECURRENCE-ID scopes the PARTSTAT to that occurrence', async () => {
        const uid = await ownSeries();
        await answer(uid, REGULAR, 'DECLINED');
        expect(await rowsOf(uid)).toEqual([
            [null, 'confirmed', ['pending']],
            ['2026-04-08', 'confirmed', ['declined']],
        ]);
    });

    // A deleted occurrence is an EXDATE and carries no guest list, so the reply records nothing, least of all on the
    // series the guest did not answer for.
    test('a REPLY to an organizer-deleted occurrence does not resurrect it', async () => {
        const uid = await ownSeries({ status: 'cancelled' });
        await answer(uid, REGULAR, 'DECLINED');
        expect(await rowsOf(uid)).toEqual([
            [null, 'confirmed', ['pending']],
            ['2026-04-08', 'cancelled', null],
        ]);
    });

    test("an occurrence-only invitee's REPLY lands on that occurrence", async () => {
        const occasional = 'occasional@external.com';
        const uid = await ownSeries({ guests: [occasional] });
        await answer(uid, occasional, 'ACCEPTED');
        expect(await rowsOf(uid)).toEqual([
            [null, 'confirmed', ['pending']],
            ['2026-04-08', 'confirmed', ['accepted']],
        ]);
    });

    test('an uninvited occurrence REPLY does not materialise an exception row', async () => {
        const uid = await ownSeries();
        await answer(uid, 'stranger@external.com', 'ACCEPTED');
        expect(await rowsOf(uid)).toEqual([[null, 'confirmed', ['pending']]]);
    });
});

// An invitee address that forwards back to the organizer delivers the organizer's own REQUEST to their own
// Home: acting on it would stamp their own event as somebody else's copy, after which every CalDAV PUT on
// it is reduced to alarms.
describe('iMIP inbound self-addressed messages', () => {
    const STANDUP = span('20260901T090000Z', '20260901T100000Z');

    test('a REQUEST from the recipient themselves does not seize their own event', async () => {
        const uid = crypto.randomUUID();
        const { calendar, calendarId } = await calendarOf(alice);
        await calendar.createEvent(calendarId, {
            title: 'My own meeting',
            startTime: new Date('2026-09-01T09:00:00Z'),
            endTime: new Date('2026-09-01T10:00:00Z'),
            allDay: false,
            uid,
            data: {
                organizer: { userId: testRef(alice.id), email: alice.email, name: 'Alice' },
                attendees: [{ email: 'guest@external.com', status: 'pending', role: 'required' }],
            },
        });

        const request = ['SUMMARY:Seized', ...STANDUP, 'SEQUENCE:7', ...inviting(alice, alice.email)];
        await receive(alice, alice.email.toUpperCase(), 'REQUEST', message('REQUEST', vevent(uid, request)));

        const rows = await storedOf(alice, uid);
        expect(rows.map((e) => [e.title, e.data?.organizerEventId])).toEqual([['My own meeting', undefined]]);
    });

    test('a CANCEL from the recipient themselves does not delete their own event', async () => {
        const uid = crypto.randomUUID();
        const { calendar } = await calendarOf(alice);
        // The link a CANCEL binds to, as an earlier self-addressed REQUEST would have left it.
        const request = message('REQUEST', vevent(uid, [...STANDUP, ...inviting(alice, alice.email)]));
        await receiveMailed(calendar, parseIcs(request).events[0], alice.email);

        const cancel = [...STANDUP, 'SEQUENCE:1', `ORGANIZER;CN=Self:mailto:${alice.email}`];
        await receive(alice, alice.email, 'CANCEL', message('CANCEL', vevent(uid, cancel)));

        expect(await storedOf(alice, uid)).toHaveLength(1);
    });
});
