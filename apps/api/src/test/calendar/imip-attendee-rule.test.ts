import { beforeAll, describe, expect, test } from 'bun:test';
import { processInboundImip } from '../../lib/calendar/imip';
import type { Home } from '../../lib/home';
import { getHome } from '../../lib/home';
import type { TestUser } from '../setup';
import { createTestUser, ensureServer } from '../setup';

const VERIFIED = { verified: true, reason: 'dkim=pass' };
const ORGANIZER = 'jan@other.org';

let mira: TestUser;
let home: Home;

beforeAll(async () => {
    await ensureServer();
    mira = await createTestUser(`attendee-mira-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123', 'Mira');
    home = await getHome(mira.id);
});

const calendarMail = (method: 'REQUEST' | 'CANCEL', uid: string, attendees: readonly string[]) => {
    const ics = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        `METHOD:${method}`,
        'BEGIN:VEVENT',
        `UID:${uid}`,
        'DTSTART:20270801T090000Z',
        'DTEND:20270801T100000Z',
        'SUMMARY:Mailed meeting',
        'SEQUENCE:0',
        `STATUS:${method === 'CANCEL' ? 'CANCELLED' : 'CONFIRMED'}`,
        `ORGANIZER;CN=Jan:mailto:${ORGANIZER}`,
        ...attendees.map((address) => `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${address}`),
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
        from: { text: ORGANIZER, value: [{ name: '', address: ORGANIZER }] },
    };
};

const receive = (method: 'REQUEST' | 'CANCEL', uid: string, attendees: readonly string[]) =>
    processInboundImip(home, calendarMail(method, uid, attendees), VERIFIED);

const newUid = () => `attendee-${crypto.randomUUID()}@other.org`;

async function invited(): Promise<string> {
    const uid = newUid();
    await receive('REQUEST', uid, [mira.email, 'sales@other.org']);
    expect(await home.calendar.getEventsByUid(uid)).toHaveLength(1);
    return uid;
}

describe('a mailed REQUEST', () => {
    test('that does not list this Home files nothing', async () => {
        const uid = newUid();
        await receive('REQUEST', uid, ['sales@other.org']);
        expect(await home.calendar.getEventsByUid(uid)).toEqual([]);
    });

    test('that lists this Home, in any case, files its copy', async () => {
        const uid = newUid();
        await receive('REQUEST', uid, ['sales@other.org', mira.email.toUpperCase()]);
        expect(await home.calendar.getEventsByUid(uid)).toHaveLength(1);
    });
});

describe('a mailed series', () => {
    test('whose master lists nobody but whose override lists this Home files', async () => {
        const uid = newUid();
        const vevent = (lines: string[]) => [
            'BEGIN:VEVENT',
            `UID:${uid}`,
            'SEQUENCE:0',
            `ORGANIZER;CN=Jan:mailto:${ORGANIZER}`,
            ...lines,
            'END:VEVENT',
        ];
        const ics = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'METHOD:REQUEST',
            ...vevent([
                'DTSTART:20270801T090000Z',
                'DTEND:20270801T100000Z',
                'SUMMARY:Weekly',
                'RRULE:FREQ=WEEKLY;COUNT=3',
            ]),
            ...vevent([
                'RECURRENCE-ID:20270808T090000Z',
                'DTSTART:20270808T110000Z',
                'DTEND:20270808T120000Z',
                'SUMMARY:Weekly moved',
                `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${mira.email}`,
            ]),
            'END:VCALENDAR',
        ].join('\r\n');
        await processInboundImip(
            home,
            {
                attachments: [
                    {
                        contentType: 'text/calendar; method=REQUEST',
                        content: new TextEncoder().encode(ics),
                        index: 0,
                        size: ics.length,
                    },
                ],
                from: { text: ORGANIZER, value: [{ name: '', address: ORGANIZER }] },
            },
            VERIFIED,
        );
        expect(await home.calendar.getEventsByUid(uid)).toHaveLength(2);
    });
});

describe('a mailed CANCEL', () => {
    test('that lists only another attendee leaves this Home’s copy', async () => {
        const uid = await invited();
        await receive('CANCEL', uid, ['sales@other.org']);
        expect(await home.calendar.getEventsByUid(uid)).toHaveLength(1);
    });

    test('that lists nobody removes the copy', async () => {
        const uid = await invited();
        await receive('CANCEL', uid, []);
        expect(await home.calendar.getEventsByUid(uid)).toEqual([]);
    });

    test('that lists this Home removes the copy', async () => {
        const uid = await invited();
        await receive('CANCEL', uid, [mira.email]);
        expect(await home.calendar.getEventsByUid(uid)).toEqual([]);
    });
});
