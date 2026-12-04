// A copy that came by mail links to its sender's mailbox, an email reference, where a copy from this server links to a
// Home. The link says where the answer goes: a mailbox hears by mail, a Home through the relay. A mailbox has no
// Home, so asking for one is refused.
import type { Mock } from 'bun:test';
import { afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import type { CalendarItem } from '@workspace/lib/types/calendar';
import { processInboundImip } from '../../lib/calendar/imip';
import { ApiError } from '../../lib/core';
import type { Home } from '../../lib/home';
import { getHome } from '../../lib/home';
import * as relay from '../../lib/home/home-relay';
import * as mailer from '../../lib/mailer/mailer';
import { testRef } from '../reference-test-helpers';
import type { TestUser } from '../setup';
import { assertJson, authedRequest, createTestUser, ensureServer, eventually, findOrFail, rejectionOf } from '../setup';

const VERIFIED = { verified: true, reason: 'dkim=pass' };

let mira: TestUser;
let calendarId: string;
let sent: Mock<typeof mailer.sendMail>;

beforeAll(async () => {
    await ensureServer();
    mira = await createTestUser(`mailed-mira-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123', 'Mira Mailed');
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

async function mailedCopy(sender: string) {
    const uid = `mailed-${crypto.randomUUID()}@other.org`;
    const home = await getHome(mira.id);
    await processInboundImip(home, calendarMail('REQUEST', uid, sender), VERIFIED);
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
        const error = await rejectionOf(getHome('jan@other.org'));
        expect(error instanceof ApiError && error.status).toBe(400);
    });
});
