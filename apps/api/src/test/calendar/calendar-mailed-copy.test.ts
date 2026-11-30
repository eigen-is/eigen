// A copy that came by mail links to its sender's mailbox, an email reference, where a copy from this server links to a
// Home. The link says where the answer goes: a mailbox hears by mail, a Home through the relay. A mailbox has no
// Home, so asking for one is refused.
import type { Mock } from 'bun:test';
import { afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import type { CalendarItem } from '@workspace/lib/types/calendar';
import { processInboundImip } from '../../lib/calendar/imip';
import { ApiError } from '../../lib/core';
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

const calendarMail = (method: 'REQUEST' | 'CANCEL', uid: string, sender: string) => {
    const ics = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        `METHOD:${method}`,
        'BEGIN:VEVENT',
        `UID:${uid}`,
        'SUMMARY:Mailed meeting',
        'DTSTART:20270801T090000Z',
        'DTEND:20270801T100000Z',
        'SEQUENCE:0',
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

describe('a mailbox', () => {
    test('has no Home', async () => {
        const error = await rejectionOf(getHome('jan@other.org'));
        expect(error instanceof ApiError && error.status).toBe(400);
    });
});
