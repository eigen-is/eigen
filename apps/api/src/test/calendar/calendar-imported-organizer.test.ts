// An imported event keeps its organizer as one inert line, X-EIGEN-IMPORTED-ORGANIZER, so that organizer's own
// invitation can claim it later. When a member holds the address at the import, the line names them with a stamp,
// and only that person may claim the event, or a delegate's save in their calendar: never the next holder of the
// address, and on a team event the member who wrote the line rather than the team.
import { beforeAll, describe, expect, test } from 'bun:test';
import type { CalendarItem } from '@workspace/lib/types/calendar';
import type { Reference } from '@workspace/lib/types/owner';
import { getServerConfig } from '../../lib/config/server-config';
import { getHome } from '../../lib/home';
import { parseIcs } from '../../lib/ical';
import { makeSyntheticUser } from '../../lib/user';
import { deleteUserCompletely } from '../../lib/user/delete-user';
import { receiveMailed } from '../calendar-test-helpers';
import { vcal } from '../ics-test-helpers';
import { testRef } from '../reference-test-helpers';
import type { TestUser } from '../setup';
import { assertJson, authedRequest, createTestUser, ensureServer, eventually, findOrFail } from '../setup';

const PASSWORD = 'testpassword123';

let mira: TestUser;
let olivia: TestUser;
let calendarId: string;

beforeAll(async () => {
    await ensureServer();
    mira = await createTestUser(`imported-mira-${crypto.randomUUID()}@test.eigen.is`, PASSWORD, 'Mira Imported');
    olivia = await createTestUser(`imported-olivia-${crypto.randomUUID()}@test.eigen.is`, PASSWORD, 'Olivia');
    const calendars = await assertJson<CalendarItem[]>(
        await authedRequest(mira.sessionToken, `/calendar/${mira.id}/calendars`),
    );
    calendarId = findOrFail(calendars, (c) => c.isDefault).id;
});

const event = (uid: string, organizer: string) =>
    vcal([
        'BEGIN:VEVENT',
        `UID:${uid}`,
        'DTSTART:20270901T090000Z',
        'DTEND:20270901T100000Z',
        'SUMMARY:Imported meeting',
        'SEQUENCE:1',
        `ORGANIZER:mailto:${organizer}`,
        `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${mira.email}`,
        'END:VEVENT',
    ]);

async function imported(organizer: string): Promise<string> {
    const uid = `imported-${crypto.randomUUID()}`;
    const { calendar } = await getHome(mira.id);
    const result = await calendar.importEvents(calendarId, new TextEncoder().encode(event(uid, organizer)));
    expect(result.imported).toBe(1);
    return uid;
}

async function storedText(uid: string): Promise<string> {
    const { calendar } = await getHome(mira.id);
    const [row] = await calendar.getEventsByUid(uid);
    const resource = await calendar.getResource(row.calendarId, row.uri);
    return new TextDecoder().decode(resource?.bytes).replace(/\r\n[ \t]/g, '');
}

// A REQUEST over the relay, as a Home on this server sends it: its organizer line names the person who wrote it, and
// its envelope the person who sends it, who is the same member unless a body lies.
async function relayed(
    uid: string,
    organizer: { email: string; ref: Reference },
    home: string,
    sender: Reference = organizer.ref,
): Promise<void> {
    const [parsed] = parseIcs(event(uid, organizer.email).replace('SEQUENCE:1', 'SEQUENCE:2')).events;
    const { calendar } = await getHome(mira.id);
    await calendar.receiveRequest(
        [{ ...parsed, data: { ...parsed.data, organizer: { ...organizer, name: 'Organizer' } } }],
        {
            organizerEmail: organizer.email,
            organizerEventId: `org-${uid}`,
            organizerUserId: testRef(home),
            createByUserId: sender,
        },
    );
}

async function claimed(uid: string): Promise<boolean> {
    const { calendar } = await getHome(mira.id);
    const [row] = await calendar.getEventsByUid(uid);
    return !!row.data?.organizerEventId;
}

describe('an imported organizer', () => {
    test('a member holds is stamped on the line the import keeps', async () => {
        const uid = await imported(olivia.email);
        expect(await storedText(uid)).toContain(`X-EIGEN-IMPORTED-ORGANIZER;X-EIGEN-USER=${olivia.id}:${olivia.email}`);
    });

    test('is claimed by the stamped member', async () => {
        const uid = await imported(olivia.email);
        await relayed(uid, { email: olivia.email, ref: testRef(olivia.id) }, olivia.id);
        expect(await claimed(uid)).toBe(true);
    });

    test('is claimed on a team event by the member who wrote the line, not by the team', async () => {
        const uid = await imported(olivia.email);
        await relayed(
            uid,
            { email: olivia.email, ref: testRef(olivia.id) },
            `team_${getServerConfig()?.defaultTeamId}`,
        );
        expect(await claimed(uid)).toBe(true);
    });

    test("is claimed by a delegate's save in the stamped member's calendar", async () => {
        const pia = await createTestUser(`imported-pia-${crypto.randomUUID()}@test.eigen.is`, PASSWORD, 'Pia');
        const uid = await imported(olivia.email);
        const { calendar } = await getHome(olivia.id);
        const oliviasCalendar = findOrFail(await calendar.getCalendars(), (c) => c.isDefault);
        await calendar.createEvent(
            oliviasCalendar.id,
            {
                uid,
                title: 'Saved by Pia',
                startTime: new Date('2027-09-01T09:00:00Z'),
                endTime: new Date('2027-09-01T10:00:00Z'),
                allDay: false,
                data: { attendees: [{ email: mira.email, status: 'pending', role: 'required' }] },
            },
            makeSyntheticUser(pia.id, pia.name, pia.email),
        );
        expect(await eventually(async () => (await claimed(uid)) || undefined, "Pia's save to claim the import")).toBe(
            true,
        );
    });

    test('is not claimed by a sender whose message names the stamped member', async () => {
        const pia = await createTestUser(`imported-pia-${crypto.randomUUID()}@test.eigen.is`, PASSWORD, 'Pia');
        const uid = await imported(olivia.email);
        await relayed(uid, { email: olivia.email, ref: testRef(olivia.id) }, pia.id, testRef(pia.id));
        expect(await claimed(uid)).toBe(false);
    });

    test('is not claimed by the next holder of the address by mail, whatever stamp the mail carries', async () => {
        const anna = await createTestUser(`imported-mailer-${crypto.randomUUID()}@test.eigen.is`, PASSWORD, 'Anna');
        const uid = await imported(anna.email);
        await deleteUserCompletely(anna.id, null);
        await createTestUser(anna.email, PASSWORD, 'New Anna');

        const forged = event(uid, anna.email)
            .replace('SEQUENCE:1', 'SEQUENCE:2')
            .replace(`ORGANIZER:mailto:${anna.email}`, `ORGANIZER;X-EIGEN-USER=${anna.id}:mailto:${anna.email}`);
        const [parsed] = parseIcs(forged).events;
        await receiveMailed((await getHome(mira.id)).calendar, parsed, anna.email);
        expect(await claimed(uid)).toBe(false);
    });

    test('is not claimed by the next holder of the address', async () => {
        const anna = await createTestUser(`imported-anna-${crypto.randomUUID()}@test.eigen.is`, PASSWORD, 'Anna');
        const uid = await imported(anna.email);
        await deleteUserCompletely(anna.id, null);
        const newAnna = await createTestUser(anna.email, PASSWORD, 'New Anna');

        await relayed(uid, { email: anna.email, ref: testRef(newAnna.id) }, newAnna.id);
        expect(await claimed(uid)).toBe(false);
    });

    test('from outside is claimed by its address, as before', async () => {
        const uid = await imported('jan@other.org');
        expect(await storedText(uid)).toContain('X-EIGEN-IMPORTED-ORGANIZER:jan@other.org');
        const [parsed] = parseIcs(event(uid, 'jan@other.org').replace('SEQUENCE:1', 'SEQUENCE:2')).events;
        await receiveMailed((await getHome(mira.id)).calendar, parsed, 'jan@other.org');
        expect(await claimed(uid)).toBe(true);
    });
});
