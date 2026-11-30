// New Anna gets nothing. A member who was on an event is deleted and someone new gets the address: the organizer's
// edits, cancellations and answers follow the stamp on the line, so none of them reaches the new holder, by copy or by
// mail. An own-domain address that never had a stamp gets the invitation by mail and nothing else, and no invitation
// waits for an account.
import type { Mock } from 'bun:test';
import { afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import type { CalendarEvent, CalendarEventOccurrence, CalendarItem } from '@workspace/lib/types/calendar';
import { getHome } from '../../lib/home';
import { pushToHomes } from '../../lib/home/home-relay';
import * as mailer from '../../lib/mailer/mailer';
import { getEntriesForTarget } from '../../lib/share';
import { deleteUserCompletely } from '../../lib/user/delete-user';
import { vcal } from '../ics-test-helpers';
import { testRef } from '../reference-test-helpers';
import type { TestUser } from '../setup';
import { assertJson, authedRequest, createTestUser, ensureServer, eventually, findOrFail } from '../setup';

const PASSWORD = 'testpassword123';

let olivia: TestUser;
let calendarId: string;
let sent: Mock<typeof mailer.sendMail>;

beforeAll(async () => {
    await ensureServer();
    olivia = await createTestUser(`former-olivia-${crypto.randomUUID()}@test.eigen.is`, PASSWORD, 'Olivia Former');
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

const eventsUrl = () => `/calendar/${olivia.id}/calendars/${calendarId}/events`;
const guest = (email: string) => ({ email, status: 'pending', role: 'required' });
const mailsTo = (address: string) =>
    sent.mock.calls.filter(([mail]) => mail.to.some((to) => to.address.toLowerCase() === address)).length;

// A guest outside the server, listed last: once its mail went out, the fan-out has decided for every guest before it.
const control = () => `control-${crypto.randomUUID()}@other.org`;
async function controlMailed(address: string): Promise<void> {
    await eventually(async () => mailsTo(address) || undefined, 'the mail to the control guest');
}

async function createEvent(title: string, emails: readonly string[]): Promise<CalendarEvent> {
    return assertJson<CalendarEvent>(
        await authedRequest(olivia.sessionToken, eventsUrl(), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                title,
                startTime: new Date('2027-06-01T09:00:00Z'),
                endTime: new Date('2027-06-01T10:00:00Z'),
                allDay: false,
                data: { attendees: emails.map(guest) },
            }),
        }),
    );
}

async function saveEvent(event: CalendarEvent, body: object): Promise<Response> {
    return authedRequest(olivia.sessionToken, `${eventsUrl()}/${event.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
}

async function eventsOf(user: TestUser): Promise<CalendarEventOccurrence[]> {
    const from = Date.parse('2027-01-01T00:00:00Z') / 1000;
    const to = Date.parse('2028-01-01T00:00:00Z') / 1000;
    return assertJson(await authedRequest(user.sessionToken, `/calendar/${user.id}/event-range/${from}/${to}`));
}

// Anna is deleted, and an admin gives her address to a new account.
async function replaceAnna(anna: TestUser): Promise<TestUser> {
    await deleteUserCompletely(anna.id, null);
    return createTestUser(anna.email, PASSWORD, 'New Anna');
}

describe('a guest whose account was deleted', () => {
    let anna: TestUser;
    let newAnna: TestUser;
    let event: CalendarEvent;

    beforeAll(async () => {
        anna = await createTestUser(`former-anna-${crypto.randomUUID()}@test.eigen.is`, PASSWORD, 'Anna Former');
        event = await createEvent('Planning with Anna', [anna.email]);
        expect<string | undefined>(event.data?.attendees?.[0].ref).toBe(anna.id);
        newAnna = await replaceAnna(anna);
    });

    test("stays on the organizer's edit, which hands the new holder of her address nothing", async () => {
        const watcher = control();
        const res = await saveEvent(event, {
            title: 'Planning, moved',
            startTime: new Date('2027-06-02T09:00:00Z'),
            endTime: new Date('2027-06-02T10:00:00Z'),
            data: { ...event.data, attendees: [...(event.data?.attendees ?? []), guest(watcher)] },
        });
        const saved = await assertJson<CalendarEvent>(res);
        expect(saved.data?.attendees?.map((a) => [a.email, a.ref])).toEqual([
            [anna.email, anna.id],
            [watcher, undefined],
        ]);
        await controlMailed(watcher);

        expect(mailsTo(anna.email)).toBe(0);
        expect((await eventsOf(newAnna)).filter((e) => e.uid === event.uid)).toEqual([]);
    });

    test('an answer the new holder sends over the relay changes nothing', async () => {
        await pushToHomes([olivia.id], {
            type: 'calendar:rsvp',
            eventId: event.id,
            attendee: testRef(newAnna.id),
            status: 'accepted',
        });
        const { calendar } = await getHome(olivia.id);
        const stored = await calendar.getEventById(calendarId, event.id);
        expect(stored?.data?.attendees?.[0].status).toBe('pending');
    });

    test("the organizer's cancellation tells nobody at the address of a guest who is gone", async () => {
        const bea = await createTestUser(`former-bea-${crypto.randomUUID()}@test.eigen.is`, PASSWORD, 'Bea Former');
        const watcher = control();
        const watched = await createEvent('Cancelled with Bea', [bea.email, watcher]);
        await controlMailed(watcher);
        await deleteUserCompletely(bea.id, null);
        sent.mockClear();

        const res = await authedRequest(olivia.sessionToken, `${eventsUrl()}/${watched.id}`, { method: 'DELETE' });
        expect(res.status).toBe(200);
        await controlMailed(watcher);
        expect(mailsTo(bea.email)).toBe(0);
    });
});

describe('an own-domain address', () => {
    test('that never had a stamp gets the invitation by mail and nothing else, and nothing waits for an account', async () => {
        const address = `former-nobody-${crypto.randomUUID()}@test.eigen.is`;
        const watcher = control();
        const event = await createEvent('Before her account', [address, watcher]);
        expect(event.data?.attendees?.[0].ref).toBeUndefined();
        await controlMailed(watcher);
        expect(mailsTo(address)).toBe(1);
        expect(await getEntriesForTarget(address)).toEqual([]);

        const late = await createTestUser(address, PASSWORD, 'Late Lena');
        const res = await saveEvent(event, { title: 'After her account' });
        expect(res.status).toBe(200);
        expect((await eventsOf(late)).filter((e) => e.uid === event.uid)).toEqual([]);
    });

    test('that a phone adds after its member was deleted names the former member, and reaches nobody', async () => {
        const anna = await createTestUser(`former-phoned-${crypto.randomUUID()}@test.eigen.is`, PASSWORD, 'Anna');
        await deleteUserCompletely(anna.id, null);
        const watcher = control();
        const uid = `former-phoned-${crypto.randomUUID()}`;
        const { calendar } = await getHome(olivia.id);
        const body = vcal([
            'BEGIN:VEVENT',
            `UID:${uid}`,
            'DTSTART:20270701T090000Z',
            'DTEND:20270701T100000Z',
            'SUMMARY:Phoned with Anna',
            `ORGANIZER:mailto:${olivia.email}`,
            `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${anna.email}`,
            'END:VEVENT',
        ]);
        expect(
            (await calendar.putResource(calendarId, `${uid}.ics`, body, { ifMatch: null, ifNoneMatch: null })).ok,
        ).toBe(true);
        const [phoned] = await calendar.getEventsByUid(uid);
        expect<string | undefined>(phoned.data?.attendees?.[0].ref).toBe(anna.id);

        const newAnna = await createTestUser(anna.email, PASSWORD, 'New Anna');
        const res = await saveEvent(phoned, {
            title: 'Phoned, renamed',
            data: { attendees: [...(phoned.data?.attendees ?? []), guest(watcher)] },
        });
        expect(res.status).toBe(200);
        await controlMailed(watcher);
        expect(mailsTo(anna.email)).toBe(0);
        expect((await eventsOf(newAnna)).filter((e) => e.uid === uid)).toEqual([]);
    });

    test('that a rehired member holds again is stamped with the live account', async () => {
        const address = `former-rehired-${crypto.randomUUID()}@test.eigen.is`;
        const first = await createTestUser(address, PASSWORD, 'Rita');
        await deleteUserCompletely(first.id, null);
        const rehired = await createTestUser(address, PASSWORD, 'Rita');

        const event = await createEvent('Rita is back', [address]);
        expect<string | undefined>(event.data?.attendees?.[0].ref).toBe(rehired.id);
    });
});
