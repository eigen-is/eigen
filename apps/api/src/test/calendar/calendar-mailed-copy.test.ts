import type { Mock } from 'bun:test';
import { afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { testRef } from '@workspace/lib/test/reference';
import type { CalendarEvent, CalendarItem } from '@workspace/lib/types/calendar';
import type { Notification } from '@workspace/lib/types/notification';
import { processInboundImip } from '../../lib/calendar/imip';
import type { Home } from '../../lib/home';
import { getHome } from '../../lib/home';
import * as relay from '../../lib/home/home-relay';
import * as mailer from '../../lib/mailer/mailer';
import { statusOf } from '../rejection-test-helpers';
import type { TestUser } from '../setup';
import { assertJson, authedRequest, call, ensureServer, freshUser } from '../setup';
import { eventually, findOrFail } from '../wait-test-helpers';

const VERIFIED = { verified: true, reason: 'dkim=pass' };

let mira: TestUser;
let calendarId: string;
let sent: Mock<typeof mailer.sendMail>;

beforeAll(async () => {
    await ensureServer();
    mira = await freshUser('Mira Mailed');
    const calendars = await assertJson<CalendarItem[]>(
        await authedRequest(mira.sessionToken, `/calendar/${mira.id}/calendars`),
    );
    calendarId = findOrFail(calendars, (c) => c.isDefault).id;
});

beforeEach(() => {
    sent = spyOn(mailer, 'sendMail').mockResolvedValue(true);
});

afterEach(() => {
    sent.mockRestore();
});

// `stated` are the lines a test varies, such as the title, the revision or a RECURRENCE-ID.
const calendarMail = (
    method: 'REQUEST' | 'CANCEL',
    uid: string,
    sender: string,
    stated = ['SUMMARY:Mailed meeting', 'SEQUENCE:0'],
) => {
    const ics = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        `METHOD:${method}`,
        'BEGIN:VEVENT',
        `UID:${uid}`,
        'DTSTART:20270801T090000Z',
        'DTEND:20270801T100000Z',
        ...stated,
        `STATUS:${method === 'CANCEL' ? 'CANCELLED' : 'CONFIRMED'}`,
        `ORGANIZER;CN=Sender:mailto:${sender}`,
        `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${mira.email}`,
        'END:VEVENT',
        'END:VCALENDAR',
    ].join('\r\n');
    return {
        attachments: [
            {
                contentType: `text/calendar; method=${method}`,
                content: new TextEncoder().encode(ics),
                index: 0,
                size: ics.length,
            },
        ],
        from: { text: sender, value: [{ name: '', address: sender }] },
    };
};

// The request waits for every mail still going out, so the notice of an answer is in the list.
async function unsentNotices(title: string) {
    const all = await assertJson<Notification[]>(await call(mira, 'GET', `/notifications/${mira.id}?limit=100`));
    return all.filter((notice) => notice.title.endsWith(`: ${title}`)).map((n) => [n.type, n.title, n.body, n.tag]);
}

async function mailedCopy(sender: string, title = 'Mailed meeting') {
    const uid = `mailed-${crypto.randomUUID()}@other.org`;
    const home = await getHome(mira.id);
    await processInboundImip(home, calendarMail('REQUEST', uid, sender, [`SUMMARY:${title}`, 'SEQUENCE:0']), VERIFIED);
    const [copy] = await home.calendar.getEventsByUid(uid);
    return { home, uid, copy };
}

describe('a copy that came by mail', () => {
    // An own-domain sender is no exception: the server cannot prove who sent a mail, so it stays a mailbox.
    for (const sender of ['jan@other.org', 'colleague-by-mail@test.eigen.is']) {
        test(`links to its sender ${sender} as an email reference`, async () => {
            const { copy } = await mailedCopy(sender);
            expect(copy.data?.organizer?.userId).toBe(testRef(sender));
            expect(copy.createByUserId).toBe(testRef(sender));
            expect(copy.invitation).toBe(true);
        });
    }

    test('answers by mail, to the mailbox it came from, and tells no Home', async () => {
        const pushed = spyOn(relay, 'pushToHomes');
        try {
            const { copy } = await mailedCopy('jan@other.org');
            const res = await authedRequest(
                mira.sessionToken,
                `/calendar/${mira.id}/calendars/${calendarId}/events/${copy.id}/rsvp`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ status: 'accepted' }),
                },
            );
            expect(res.status).toBe(200);
            const reply = await eventually(
                async () => sent.mock.calls.map(([mail]) => mail).find((mail) => mail.icalEvent?.method === 'REPLY'),
                'the mailed reply',
            );
            expect(reply.to.map((to) => to.address)).toEqual(['jan@other.org']);
            expect(pushed.mock.calls.filter(([, message]) => message.type === 'calendar:rsvp')).toEqual([]);
        } finally {
            pushed.mockRestore();
        }
    });

    test('is found by its sender’s CANCEL', async () => {
        const { home, uid } = await mailedCopy('jan@other.org');
        await processInboundImip(home, calendarMail('CANCEL', uid, 'jan@other.org'), VERIFIED);
        expect(await home.calendar.getEventsByUid(uid)).toEqual([]);
    });
});

describe('an answer whose mail does not leave', () => {
    const mailedToday = () => mailedCopy('jan@other.org', `Meeting ${crypto.randomUUID()}`);
    const urlOf = (copy: CalendarEvent) => `/calendar/${mira.id}/calendars/${calendarId}/events/${copy.id}`;

    const unsent = ({ title }: CalendarEvent, tag: string | null) => [
        'calendar-invite-unsent',
        `Answer not sent: ${title}`,
        'Sender',
        tag,
    ];

    test('is told to the guest, once for each answer, in a row that opens their own copy', async () => {
        const { copy } = await mailedToday();
        expect((await call(mira, 'PUT', `${urlOf(copy)}/rsvp`, { status: 'accepted' })).status).toBe(200);
        expect(await unsentNotices(copy.title)).toEqual([]);

        sent.mockResolvedValue(false);
        for (const status of ['tentative', 'declined']) {
            expect((await call(mira, 'PUT', `${urlOf(copy)}/rsvp`, { status })).status).toBe(200);
        }
        const tag = expect.stringContaining(`calendar-unsent:${copy.id}:${copy.startTime.getTime()}:`);
        expect(await unsentNotices(copy.title)).toEqual([unsent(copy, tag), unsent(copy, tag)]);
    });

    test('opens nothing when the answer came from deleting the event', async () => {
        const { copy } = await mailedToday();
        sent.mockResolvedValue(false);
        expect((await call(mira, 'DELETE', urlOf(copy))).status).toBe(200);
        expect(await unsentNotices(copy.title)).toEqual([unsent(copy, null)]);
    });

    test('holds up the next answer, so the organizer keeps the last one', async () => {
        const { home, copy } = await mailedToday();
        const first = Promise.withResolvers<boolean>();
        sent.mockReturnValueOnce(first.promise);
        await home.calendar.rsvp(copy.id, home.user, { status: 'accepted' });
        await home.calendar.rsvp(copy.id, home.user, { status: 'declined' });
        const subjects = () => sent.mock.calls.map(([mail]) => mail.subject);
        expect(subjects()).toEqual([`Accepted: ${copy.title}`]);
        first.resolve(true);
        await relay.drainHomeDeliveries();
        expect(subjects()).toEqual([`Accepted: ${copy.title}`, `Declined: ${copy.title}`]);
    });
});

// The organizer moved 9 August to 14:00 and renamed it, so an answer for that date names the date as the guest sees it,
// while its RECURRENCE-ID still names the slot the series gives it.
describe('a reply for one date of a mailed series', () => {
    const ORGANIZER = 'jan@other.org';
    const vevent = (lines: string[]) => [
        'BEGIN:VEVENT',
        'DTSTAMP:20260401T100000Z',
        `ORGANIZER:mailto:${ORGANIZER}`,
        `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${mira.email}`,
        ...lines,
        'END:VEVENT',
    ];

    async function invitedToSeries() {
        const uid = `mailed-${crypto.randomUUID()}@other.org`;
        const ics = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'METHOD:REQUEST',
            ...vevent([
                `UID:${uid}`,
                'SUMMARY:Weekly sync',
                'SEQUENCE:1',
                'DTSTART:20270802T090000Z',
                'DTEND:20270802T100000Z',
                'RRULE:FREQ=WEEKLY;COUNT=4',
            ]),
            ...vevent([
                `UID:${uid}`,
                'SUMMARY:Weekly sync moved',
                'SEQUENCE:3',
                'RECURRENCE-ID:20270809T090000Z',
                'DTSTART:20270809T140000Z',
                'DTEND:20270809T150000Z',
            ]),
            'END:VCALENDAR',
        ].join('\r\n');
        const content = new TextEncoder().encode(ics);
        const attachment = { contentType: 'text/calendar; method=REQUEST', content, index: 0, size: ics.length };
        const home = await getHome(mira.id);
        await processInboundImip(
            home,
            { attachments: [attachment], from: { text: ORGANIZER, value: [{ name: '', address: ORGANIZER }] } },
            VERIFIED,
        );
        return findOrFail(await home.calendar.getEventsByUid(uid), (e) => !e.parentEventId);
    }

    async function replyFor(recurrenceDate: string, remove = false) {
        const master = await invitedToSeries();
        const res = await authedRequest(
            mira.sessionToken,
            `/calendar/${mira.id}/calendars/${calendarId}/events/${master.id}/rsvp`,
            {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    status: remove ? 'declined' : 'accepted',
                    scope: 'this',
                    recurrenceDate,
                    remove,
                }),
            },
        );
        expect(res.status).toBe(200);
        const reply = findOrFail(
            sent.mock.calls.map(([mail]) => mail),
            (mail) => mail.icalEvent?.method === 'REPLY',
        );
        return { text: reply.text, ics: reply.icalEvent?.content.replace(/\r\n[ \t]/g, '') ?? '' };
    }

    test.each([
        ['a moved date names its own time, title and revision', '2027-08-09', 'Weekly sync moved', '14', '3'],
        ['an unmoved date names the series', '2027-08-16', 'Weekly sync', '09', '1'],
    ])('%s', async (_name, date, title, hour, sequence) => {
        const { text, ics } = await replyFor(date);
        const day = date.replaceAll('-', '');
        expect(text).toContain(`What: ${title}\n`);
        expect(text).toContain(`${hour}:00 – `);
        expect(ics).toContain(`SUMMARY:${title}\r\n`);
        expect(ics).toContain(`DTSTART:${day}T${hour}0000Z`);
        expect(ics).toContain(`SEQUENCE:${sequence}\r\n`);
        expect(ics).toContain(`RECURRENCE-ID:${day}T090000Z`);
    });

    test('a reply that does not leave gives a notice that opens the date as the guest sees it', async () => {
        sent.mockResolvedValue(false);
        await replyFor('2027-08-09');
        const at = Date.parse('2027-08-09T14:00:00.000Z');
        expect(await unsentNotices('Weekly sync moved')).toEqual([
            [
                'calendar-invite-unsent',
                'Answer not sent: Weekly sync moved',
                ORGANIZER,
                expect.stringMatching(new RegExp(`^calendar-unsent:[^:]+:${at}:`)),
            ],
        ]);
    });

    test('a guest who removes a moved date declines it as they saw it', async () => {
        const { text, ics } = await replyFor('2027-08-09', true);
        expect(text).toContain('What: Weekly sync moved\n');
        expect(text).toContain('14:00 – 15:00');
        expect(ics).toContain('PARTSTAT=DECLINED');
        expect(ics).toContain('DTSTART:20270809T140000Z');
        expect(ics).toContain('SEQUENCE:3\r\n');
        expect(ics).toContain('RECURRENCE-ID:20270809T090000Z');
    });

    // The answer states the revision the decline did, or the organizer's app can take it for an older one.
    test.each([
        ['an unmoved date', '2027-08-16', '1'],
        ['a moved date', '2027-08-09', '3'],
    ])('a guest who accepts %s they removed mails that answer too', async (_name, date, sequence) => {
        const master = await invitedToSeries();
        const path = `/calendar/${mira.id}/calendars/${calendarId}/events/${master.id}`;
        expect((await call(mira, 'DELETE', `${path}?scope=this&occurrence=${date}`)).status).toBe(200);
        const answer = { status: 'accepted', scope: 'this', recurrenceDate: date };
        expect((await call(mira, 'PUT', `${path}/rsvp`, answer)).status).toBe(200);

        // An answer leaves once the one before it has.
        const replies = await eventually(async () => {
            const mails = sent.mock.calls.map(([mail]) => mail);
            return mails.length === 2 ? mails.map((mail) => mail.icalEvent?.content ?? '') : undefined;
        }, 'both answers to leave');
        expect(replies[0]).toContain('PARTSTAT=DECLINED');
        expect(replies[1]).toContain('PARTSTAT=ACCEPTED');
        expect(replies[1]).toContain('SUMMARY:Weekly sync\r\n');
        for (const reply of replies) {
            expect(reply).toContain(`SEQUENCE:${sequence}\r\n`);
            expect(reply).toContain(`RECURRENCE-ID:${date.replaceAll('-', '')}T090000Z`);
        }
    });
});

// A whole-series CANCEL is ordered against the copy's master, as an update is (RFC 5546 § 2.1.5), so a greylisted
// one landing behind the re-invite changes nothing.
describe('a CANCEL for the whole series', () => {
    const ORGANIZER = 'jan@other.org';
    const mail = (home: Home, method: 'REQUEST' | 'CANCEL', uid: string, stated: string[]) =>
        processInboundImip(home, calendarMail(method, uid, ORGANIZER, stated), VERIFIED);

    async function invited(sequence: number) {
        const uid = `mailed-${crypto.randomUUID()}@other.org`;
        const home = await getHome(mira.id);
        await mail(home, 'REQUEST', uid, ['SUMMARY:First', 'SEQUENCE:0', 'DTSTAMP:20260401T100000Z']);
        if (sequence > 0) {
            await mail(home, 'REQUEST', uid, ['SUMMARY:Moved', `SEQUENCE:${sequence}`, 'DTSTAMP:20260401T120000Z']);
        }
        return { home, uid };
    }

    test('arriving behind the re-invite leaves the re-invite, and a newer one removes the copy', async () => {
        const { home, uid } = await invited(1);

        await mail(home, 'CANCEL', uid, ['SEQUENCE:0', 'DTSTAMP:20260401T110000Z']);
        const kept = await home.calendar.getEventsByUid(uid);
        expect(kept.map((e) => [e.title, e.status])).toEqual([['Moved', 'confirmed']]);

        await mail(home, 'CANCEL', uid, ['SEQUENCE:1', 'DTSTAMP:20260401T130000Z']);
        expect(await home.calendar.getEventsByUid(uid)).toEqual([]);
    });

    test('without a SEQUENCE reads as 0, so it leaves a copy at SEQUENCE 1', async () => {
        const { home, uid } = await invited(1);

        await mail(home, 'CANCEL', uid, ['DTSTAMP:20260401T130000Z']);

        expect((await home.calendar.getEventsByUid(uid)).map((e) => e.title)).toEqual(['Moved']);
    });

    test('without a SEQUENCE removes a copy at SEQUENCE 0 when its DTSTAMP is not older', async () => {
        const { home, uid } = await invited(0);

        await mail(home, 'CANCEL', uid, ['DTSTAMP:20260401T100000Z']);

        expect(await home.calendar.getEventsByUid(uid)).toEqual([]);
    });

    test('without a SEQUENCE leaves a copy at SEQUENCE 0 when its DTSTAMP is older', async () => {
        const { home, uid } = await invited(0);

        await mail(home, 'CANCEL', uid, ['DTSTAMP:20260401T090000Z']);

        expect((await home.calendar.getEventsByUid(uid)).map((e) => e.title)).toEqual(['First']);
    });

    // Another organizer may number its dates on their own, so a copy of single dates has no series number to order
    // a CANCEL against.
    test('removes a copy of single dates whatever its SEQUENCE', async () => {
        const uid = `mailed-${crypto.randomUUID()}@other.org`;
        const home = await getHome(mira.id);
        const date = ['RECURRENCE-ID:20270801T090000Z', 'SUMMARY:One date', 'SEQUENCE:3', 'DTSTAMP:20260401T120000Z'];
        await mail(home, 'REQUEST', uid, date);
        expect(await home.calendar.getEventsByUid(uid)).toHaveLength(1);

        await mail(home, 'CANCEL', uid, ['SEQUENCE:0', 'DTSTAMP:20260401T100000Z']);

        expect(await home.calendar.getEventsByUid(uid)).toEqual([]);
    });
});

describe('a mailbox', () => {
    test('has no Home', async () => {
        expect(await statusOf(getHome('jan@other.org'))).toBe(400);
    });
});
