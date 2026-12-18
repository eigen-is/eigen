import type { Mock } from 'bun:test';
import { afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import type { CalendarEvent, CalendarItem } from '@workspace/lib/types/calendar';
import { getMailDomain, updateServerConfig } from '../../lib/config/server-config';
import { getHome } from '../../lib/home';
import * as mailer from '../../lib/mailer/mailer';
import { davRequest } from '../dav-test-helpers';
import { vcal } from '../ics-test-helpers';
import { testRef } from '../reference-test-helpers';
import type { TestUser } from '../setup';
import { assertJson, authedRequest, createTestUser, ensureServer, eventually, findOrFail } from '../setup';

// One mailbox, as people read it and as a mail server spells it.
const READABLE = 'zoe@münchen.de';
const ENCODED = 'zoe@xn--mnchen-3ya.de';
const SPELLINGS = [READABLE, ENCODED];
const LOOK_ALIKE = 'zoe@munchen.de';

let olivia: TestUser;
let mira: TestUser;
let calendarId: string;
let sent: Mock<typeof mailer.sendMail>;

beforeAll(async () => {
    await ensureServer();
    const slug = crypto.randomUUID().slice(0, 8);
    olivia = await createTestUser(`spelling-olivia-${slug}@test.eigen.is`, 'testpassword123', 'Olivia Spelling');
    mira = await createTestUser(`spelling-mira-${slug}@test.eigen.is`, 'testpassword123', 'Mira Spelling');
    const calendars = await assertJson<CalendarItem[]>(
        await authedRequest(olivia.sessionToken, `/calendar/${olivia.id}/calendars`),
    );
    calendarId = findOrFail(calendars, (c) => c.isDefault).id;
});

beforeEach(() => {
    sent = spyOn(mailer, 'sendMail').mockResolvedValue(true);
});

afterEach(() => {
    sent.mockRestore();
});

const guest = (email: string, name?: string) => ({ email, name, status: 'pending', role: 'required' });

const write = (method: 'POST' | 'PUT', path: string, body: object) =>
    authedRequest(olivia.sessionToken, `/calendar/${olivia.id}/calendars/${calendarId}/events${path}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });

const TIMES = {
    startTime: new Date('2027-08-01T09:00:00Z'),
    endTime: new Date('2027-08-01T10:00:00Z'),
    allDay: false,
};

const createEvent = async (title: string, attendees: object[], extra: object = {}) =>
    assertJson<CalendarEvent>(await write('POST', '', { title, ...TIMES, data: { attendees }, ...extra }));

const eventsOf = async (uid: string): Promise<CalendarEvent[]> =>
    (await getHome(olivia.id)).calendar.getEventsByUid(uid);

// The lines of the stored file that start with one of the names, unfolded.
async function fileLines(uid: string, ...names: string[]): Promise<string[]> {
    const { calendar } = await getHome(olivia.id);
    const [event] = await calendar.getEventsByUid(uid);
    const resource = await calendar.getResource(event.calendarId, event.uri);
    const text = new TextDecoder().decode(resource?.bytes).replace(/\r\n[ \t]/g, '');
    return text.split('\r\n').filter((line) => names.some((name) => line.startsWith(name)));
}

const peopleLines = (uid: string) => fileLines(uid, 'ORGANIZER', 'ATTENDEE');

const vevent = (uid: string, ...lines: string[]) => [
    'BEGIN:VEVENT',
    `UID:${uid}`,
    'DTSTAMP:20260101T000000Z',
    'DTSTART:20270801T090000Z',
    'DTEND:20270801T100000Z',
    ...lines,
    'END:VEVENT',
];

const put = async (uid: string, body: string) => {
    const res = await davRequest('PUT', `/dav/calendars/${olivia.id}/${calendarId}/${uid}.ics`, {
        email: olivia.email,
        headers: { 'Content-Type': 'text/calendar; charset=utf-8' },
        body,
    });
    expect(res.status).toBeLessThan(300);
};

// A message through the delivery route, signed by `signer`, its From in the xn-- form every mail header carries.
async function deliver(method: 'REQUEST' | 'CANCEL' | 'REPLY', from: string, signer: string, ics: string[]) {
    const eml = [
        `Authentication-Results: ${getMailDomain()}; dkim=pass header.d=${signer}`,
        `From: Zoe <${from}>`,
        `To: ${olivia.email}`,
        `Subject: ${method}`,
        'MIME-Version: 1.0',
        `Content-Type: text/calendar; method=${method}; charset=utf-8`,
        '',
        vcal([`METHOD:${method}`], ics),
    ].join('\r\n');
    const res = await authedRequest(olivia.sessionToken, `/mail/deliver/${olivia.email}`, {
        method: 'POST',
        body: new TextEncoder().encode(eml).buffer,
    });
    expect(res.status).toBe(200);
}

const fromZoe = (method: 'REQUEST' | 'CANCEL' | 'REPLY', ics: string[]) =>
    deliver(method, ENCODED, 'xn--mnchen-3ya.de', ics);

const invitation = (uid: string, organizer: string, ...lines: string[]) =>
    vevent(uid, 'SUMMARY:Mailed', `ORGANIZER;CN=Zoe:mailto:${organizer}`, `ATTENDEE:mailto:${olivia.email}`, ...lines);

const subjects = (title: string) =>
    sent.mock.calls.map(([mail]) => mail.subject).filter((subject) => subject.endsWith(title));

describe('mail from an international domain', () => {
    test.each(SPELLINGS)('files an invitation that names its organizer %s, and takes it away', async (organizer) => {
        const uid = crypto.randomUUID();
        await fromZoe('REQUEST', invitation(uid, organizer, 'SEQUENCE:0'));
        expect((await eventsOf(uid)).map((event) => event.data?.organizer?.email)).toEqual([organizer]);

        await fromZoe('CANCEL', invitation(uid, organizer, 'SEQUENCE:1', 'STATUS:CANCELLED'));
        expect(await eventsOf(uid)).toEqual([]);
    });

    test.each(SPELLINGS)('records the answer of a guest the reply names %s', async (attendee) => {
        const { uid } = await createEvent('Answered', [guest(READABLE)]);
        await fromZoe('REPLY', vevent(uid, `ATTENDEE;PARTSTAT=ACCEPTED:mailto:${attendee}`));
        expect((await eventsOf(uid))[0].data?.attendees?.map((a) => a.status)).toEqual(['accepted']);
    });

    test('signed by a look-alike domain, or sent from one, does nothing', async () => {
        const uid = crypto.randomUUID();
        await deliver('REQUEST', ENCODED, 'munchen.de', invitation(uid, ENCODED));
        await deliver('REQUEST', LOOK_ALIKE, 'munchen.de', invitation(uid, ENCODED));
        expect(await eventsOf(uid)).toEqual([]);

        await fromZoe('REQUEST', invitation(uid, ENCODED, 'SEQUENCE:0'));
        await deliver('CANCEL', LOOK_ALIKE, 'munchen.de', invitation(uid, ENCODED, 'SEQUENCE:1'));
        expect(await eventsOf(uid)).toHaveLength(1);

        const event = await createEvent('Not answered', [guest(READABLE)]);
        await deliver('REPLY', LOOK_ALIKE, 'munchen.de', vevent(event.uid, `ATTENDEE;PARTSTAT=ACCEPTED:${READABLE}`));
        expect((await eventsOf(event.uid))[0].data?.attendees?.map((a) => a.status)).toEqual(['pending']);
    });

    test('from another spelling of the user is their own, and files no copy', async () => {
        const uid = crypto.randomUUID();
        const self = `${olivia.email}.`;
        await deliver('REQUEST', self, getMailDomain(), invitation(uid, self));
        expect(await eventsOf(uid)).toEqual([]);

        // A colleague's mail, signed alike, files one, so it was the sender that stopped it.
        await deliver('REQUEST', mira.email, getMailDomain(), invitation(uid, mira.email));
        expect(await eventsOf(uid)).toHaveLength(1);
    });

    test('that invites a look-alike of the user is not for the user', async () => {
        const uid = crypto.randomUUID();
        // The second letter of the domain is a Cyrillic one.
        const lookAlike = olivia.email.replace('@test', '@tеst');
        const ics = vevent(uid, 'SUMMARY:Mailed', `ORGANIZER:mailto:${ENCODED}`, `ATTENDEE:mailto:${lookAlike}`);
        await fromZoe('REQUEST', ics);
        expect(await eventsOf(uid)).toEqual([]);
    });
});

describe('a member on an international domain', () => {
    const DOMAIN = 'xn--mnchen-3ya.de';
    let mia: TestUser;
    let spellings: string[];

    beforeAll(async () => {
        await updateServerConfig({ memberDomains: { [DOMAIN]: true } });
        const local = `mia-${crypto.randomUUID()}`;
        mia = await createTestUser(`${local}@${DOMAIN}`, 'testpassword123', 'Mia');
        spellings = [mia.email, `${local}@münchen.de`];
    });

    test('is invited and answers in either spelling', async () => {
        for (const spelling of spellings) {
            const { uid, data } = await createEvent('Intl', [guest(spelling)]);
            expect(data?.attendees?.map(({ email, ref }) => [email, ref])).toEqual([[mia.email, testRef(mia.id)]]);
            const [copy] = await eventually(async () => {
                const rows = await (await getHome(mia.id)).calendar.getEventsByUid(uid);
                return rows.length ? rows : undefined;
            }, "the invitation to reach Mia's calendar");
            const statusHeld = async () => (await eventsOf(uid))[0].data?.attendees?.map((a) => a.status).join();

            const rsvp = `/calendar/${mia.id}/calendars/${copy.calendarId}/events/${copy.id}/rsvp`;
            const answered = await authedRequest(mia.sessionToken, rsvp, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ status: 'accepted' }),
            });
            expect(answered.status).toBe(200);
            await eventually(async () => (await statusHeld()) === 'accepted' || undefined, 'the answer to arrive');

            const reply = vevent(uid, `ATTENDEE;PARTSTAT=DECLINED:mailto:${spelling}`);
            await deliver('REPLY', mia.email, DOMAIN, reply);
            expect(await statusHeld()).toBe('declined');
        }
    });
});

describe('an event the organizer claims by mail', () => {
    test('keeps the ORGANIZER line a phone wrote', async () => {
        const uid = crypto.randomUUID();
        const organizer = `ORGANIZER;CN=Zoe;SENT-BY="mailto:desk@xn--mnchen-3ya.de":MAILTO:Zoe@XN--Mnchen-3ya.DE`;
        await put(uid, vcal(vevent(uid, 'SUMMARY:Phoned', organizer, `ATTENDEE:mailto:${olivia.email}`)));
        const before = await peopleLines(uid);
        expect(before).toContain(organizer);

        await fromZoe('REQUEST', invitation(uid, READABLE, 'SEQUENCE:1'));
        const [event] = await eventsOf(uid);
        expect(event).toMatchObject({ title: 'Mailed', data: { organizerEventId: uid } });
        expect(await peopleLines(uid)).toEqual(before);
    });

    test('gets an ORGANIZER line in the xn-- form when an import left none', async () => {
        const uid = crypto.randomUUID();
        const { calendar } = await getHome(olivia.id);
        const file = new TextEncoder().encode(vcal(invitation(uid, READABLE)));
        expect((await calendar.importEvents(calendarId, file)).imported).toBe(1);

        await fromZoe('REQUEST', invitation(uid, ENCODED, 'SEQUENCE:1'));
        expect((await peopleLines(uid)).filter((line) => line.startsWith('ORGANIZER'))).toEqual([
            `ORGANIZER;CN=Zoe:mailto:${ENCODED}`,
        ]);
    });
});

describe('a guest the web form adds', () => {
    test('is written in the xn-- form, and a look-alike of a member is nobody here', async () => {
        const lookAlike = mira.email.replace('@test', '@tеst');
        const { data } = await createEvent('Added', [guest('Zoe@MÜNCHEN.de'), guest(lookAlike)]);
        expect(data?.attendees?.map(({ email, ref }) => [email, ref])).toEqual([
            [ENCODED, undefined],
            [mira.email.replace('@test.eigen.is', '@xn--tst-rdd.eigen.is'), undefined],
        ]);
    });

    test('with no @ in what was typed stays as typed', async () => {
        const { data } = await createEvent('Odd', [guest('Meeting Room 4')]);
        expect(data?.attendees?.[0].email).toBe('Meeting Room 4');
    });
});

describe('another spelling of a guest', () => {
    test('on one date of a series is the guest the series invited', async () => {
        const uid = crypto.randomUUID();
        const lines = ['SUMMARY:Weekly', 'RRULE:FREQ=WEEKLY;COUNT=3', `ATTENDEE:mailto:${READABLE}`];
        await put(uid, vcal(vevent(uid, ...lines)));
        const [series] = await eventsOf(uid);
        const created = await write('PUT', `/${series.id}`, {
            title: 'One date',
            startTime: new Date('2027-08-08T11:00:00Z'),
            endTime: new Date('2027-08-08T12:00:00Z'),
            allDay: false,
            data: { attendees: [guest(READABLE)] },
            scope: 'this',
            occurrence: '2027-08-08',
        });
        expect(created.status).toBe(200);
        await eventually(async () => subjects('One date').length || undefined, 'the mail about the date');
        expect(await peopleLines(uid)).toContain(
            `ATTENDEE;CUTYPE=INDIVIDUAL;PARTSTAT=NEEDS-ACTION;ROLE=REQ-PARTICIPANT:mailto:${ENCODED}`,
        );

        // The series and its date spell the guest in two ways, and its end is told once.
        const deleted = await authedRequest(
            olivia.sessionToken,
            `/calendar/${olivia.id}/calendars/${calendarId}/events/${series.id}`,
            { method: 'DELETE' },
        );
        expect(deleted.status).toBe(200);
        await eventually(async () => subjects('Weekly').length || undefined, 'the cancellation');
        expect(subjects('One date')).toEqual(['Updated invitation: One date']);
        expect(subjects('Weekly')).toEqual(['Canceled: Weekly']);
    });

    test.each(['Jan@Other.org', READABLE])('on one date that only gets a color is no news to %s', async (phoned) => {
        const uid = crypto.randomUUID();
        await put(uid, vcal(vevent(uid, 'SUMMARY:Plain', 'RRULE:FREQ=WEEKLY;COUNT=3', `ATTENDEE:mailto:${phoned}`)));
        const [series] = await eventsOf(uid);
        const onDate = { scope: 'this', occurrence: '2027-08-08' };
        const colored = await write('PUT', `/${series.id}`, {
            title: 'Plain',
            startTime: new Date('2027-08-08T09:00:00Z'),
            endTime: new Date('2027-08-08T10:00:00Z'),
            allDay: false,
            data: { ...series.data, color: '#ff0000' },
            ...onDate,
        });
        const date = await assertJson<CalendarEvent>(colored);
        expect(date.data?.color).toBe('#ff0000');

        // A real change made second takes the path the color must not.
        expect((await write('PUT', `/${series.id}`, { title: 'Renamed date', ...onDate })).status).toBe(200);
        await eventually(async () => subjects('Renamed date').length || undefined, 'the mail about the new title');
        expect(sent.mock.calls.map(([mail]) => mail.subject)).toEqual(['Updated invitation: Renamed date']);
    });

    test('on one date leaves that date in the copy of a member', async () => {
        const uid = crypto.randomUUID();
        await put(
            uid,
            vcal(
                vevent(uid, 'SUMMARY:Weekly', 'RRULE:FREQ=WEEKLY;COUNT=3', `ATTENDEE:mailto:${mira.email}`),
                vevent(uid, 'RECURRENCE-ID:20270808T090000Z', 'SUMMARY:Moved', `ATTENDEE:mailto:${mira.email}.`),
            ),
        );
        const series = findOrFail(await eventsOf(uid), (event) => !event.parentEventId);
        expect((await write('PUT', `/${series.id}`, { title: 'Weekly sync' })).status).toBe(200);

        const copies = await eventually(async () => {
            const rows = await (await getHome(mira.id)).calendar.getEventsByUid(uid);
            return rows.length ? rows : undefined;
        }, "the series to reach Mira's calendar");
        expect(copies.map((copy) => [copy.title, copy.status]).sort()).toEqual([
            ['Moved', 'confirmed'],
            ['Weekly sync', 'confirmed'],
        ]);
    });
});

describe("a phone's event", () => {
    test('keeps its ORGANIZER and ATTENDEE lines through a sync, a respelled save and a new title, the only news', async () => {
        const uid = crypto.randomUUID();
        const guests = [
            `ATTENDEE;CUTYPE=ROOM;PARTSTAT=ACCEPTED;CN=Room 4;X-NUM-GUESTS=2:mailto:room@xn--mnchen-3ya.de`,
            `ATTENDEE;ROLE=CHAIR;RSVP=TRUE;CN=Zoe:MAILTO:Zoe@München.DE`,
        ];
        const organizer = `SENT-BY="mailto:desk@xn--mnchen-3ya.de":MAILTO:${olivia.email.toUpperCase()}`;
        await put(uid, vcal(vevent(uid, 'SUMMARY:Phoned', `ORGANIZER;CN=Olivia;${organizer}`, ...guests)));
        const lines = await peopleLines(uid);
        expect(lines).toEqual([
            `ORGANIZER;CN=Olivia;SENT-BY="mailto:desk@xn--mnchen-3ya.de";X-EIGEN-USER=${olivia.id}:MAILTO:${olivia.email.toUpperCase()}`,
            ...guests,
        ]);

        const [event] = await eventsOf(uid);
        const path = `/dav/calendars/${olivia.id}/${calendarId}/${uid}.ics`;
        await put(uid, await (await davRequest('GET', path, { email: olivia.email })).text());
        expect((await eventsOf(uid))[0].etag).toBe(event.etag);

        const respelled = event.data?.attendees?.map((a) => ({
            ...a,
            email: a.email.replace('xn--mnchen-3ya', 'münchen'),
        }));
        const restated = { title: event.title, data: { ...event.data, attendees: respelled } };
        const untouched = await assertJson<CalendarEvent>(await write('PUT', `/${event.id}`, restated));
        expect(untouched.etag).toBe(event.etag);

        expect((await write('PUT', `/${event.id}`, { ...restated, title: 'Renamed' })).status).toBe(200);
        expect((await eventsOf(uid))[0].title).toBe('Renamed');
        expect(await peopleLines(uid)).toEqual(lines);
        await eventually(async () => subjects('Renamed').length === guests.length || undefined, 'the updates');
        expect(sent.mock.calls.map(([mail]) => mail.subject)).toEqual(guests.map(() => 'Updated invitation: Renamed'));
    });

    test('in a series takes a guest the web adds on every date, and a color on one date is no new revision', async () => {
        const uid = crypto.randomUUID();
        const zoe = `ATTENDEE;CUTYPE=ROOM:mailto:${READABLE}`;
        const revision = ['SEQUENCE:3', zoe];
        await put(
            uid,
            vcal(
                vevent(uid, 'SUMMARY:Phoned', 'RRULE:FREQ=WEEKLY;COUNT=3', ...revision),
                vevent(uid, 'RECURRENCE-ID:20270808T090000Z', 'SUMMARY:Moved', ...revision),
            ),
        );
        const series = findOrFail(await eventsOf(uid), (event) => !event.parentEventId);
        const colored = await write('PUT', `/${series.id}`, {
            title: 'Phoned',
            startTime: new Date('2027-08-15T09:00:00Z'),
            endTime: new Date('2027-08-15T10:00:00Z'),
            allDay: false,
            data: { ...series.data, color: '#ff0000' },
            scope: 'this',
            occurrence: '2027-08-15',
        });
        expect(colored.status).toBe(200);
        const onDate = `ATTENDEE;CUTYPE=INDIVIDUAL;PARTSTAT=NEEDS-ACTION;ROLE=REQ-PARTICIPANT:mailto:`;
        expect(await fileLines(uid, 'SEQUENCE', 'ATTENDEE')).toEqual([
            ...revision,
            ...revision,
            'SEQUENCE:3',
            `${onDate}${ENCODED}`,
        ]);

        const attendees = [guest(READABLE), guest('jan@other.org')];
        expect((await write('PUT', `/${series.id}`, { data: { attendees } })).status).toBe(200);
        const jan = `${onDate}jan@other.org`;
        expect(await fileLines(uid, 'SEQUENCE', 'ATTENDEE')).toEqual([
            'SEQUENCE:4',
            zoe,
            jan,
            'SEQUENCE:4',
            zoe,
            jan,
            'SEQUENCE:4',
            `${onDate}${ENCODED}`,
            jan,
        ]);
    });

    test("keeps the two lines it has for one mailbox apart when another guest's answer comes by mail", async () => {
        const uid = crypto.randomUUID();
        const zoe = [
            `ATTENDEE;PARTSTAT=ACCEPTED;CN=Zoe:mailto:${READABLE}`,
            `ATTENDEE;PARTSTAT=DECLINED;ROLE=OPT-PARTICIPANT;CN=Zoe Work:mailto:${ENCODED}`,
        ];
        await put(uid, vcal(vevent(uid, 'SUMMARY:Phoned', ...zoe, 'ATTENDEE:mailto:jan@other.org')));

        const answer = vevent(uid, 'ATTENDEE;PARTSTAT=ACCEPTED:mailto:jan@other.org');
        await deliver('REPLY', 'jan@other.org', 'other.org', answer);
        expect(await peopleLines(uid)).toEqual([...zoe, 'ATTENDEE;PARTSTAT=ACCEPTED:mailto:jan@other.org']);
    });

    test('takes a web change to a guest on the line it has, in its own spelling', async () => {
        const uid = crypto.randomUUID();
        await put(uid, vcal(vevent(uid, 'SUMMARY:Phoned', `ATTENDEE;CUTYPE=ROOM:mailto:${READABLE}`)));
        const [event] = await eventsOf(uid);

        const save = { data: { attendees: [{ ...guest(READABLE), role: 'optional' }] } };
        expect((await write('PUT', `/${event.id}`, save)).status).toBe(200);
        const lines = (await peopleLines(uid)).filter((line) => line.startsWith('ATTENDEE'));
        expect(lines).toEqual([`ATTENDEE;CUTYPE=ROOM;ROLE=OPT-PARTICIPANT:mailto:${READABLE}`]);
    });
});
