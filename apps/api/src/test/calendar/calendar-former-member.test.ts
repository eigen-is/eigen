import type { Mock } from 'bun:test';
import { afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import type { CalendarEvent, CalendarEventOccurrence, CalendarItem } from '@workspace/lib/types/calendar';
import { PERSON_REFUSALS } from '@workspace/lib/validation';
import { eq } from 'drizzle-orm';
import { mailAddress } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import { processInboundImip } from '../../lib/calendar/imip';
import { getServerConfig } from '../../lib/config/server-config';
import { updateServerSettings } from '../../lib/config/server-settings';
import { getHome } from '../../lib/home';
import { pushToHomes } from '../../lib/home/home-relay';
import * as mailer from '../../lib/mailer/mailer';
import { getEntriesForTarget } from '../../lib/share';
import { deleteUserCompletely } from '../../lib/user/delete-user';
import { restoreEnvAfterEach } from '../env-test-helpers';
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

// A fresh address the default team holds, in place of the one it had.
function teamAddress(): string {
    const address = `former-team-${crypto.randomUUID()}@test.eigen.is`;
    const teamId = getServerConfig()?.defaultTeamId ?? '';
    const db = getAuthDrizzleDb();
    db.delete(mailAddress).where(eq(mailAddress.teamId, teamId)).run();
    db.insert(mailAddress).values({ address, teamId }).run();
    return address;
}

function postEvent(title: string, emails: readonly string[]): Promise<Response> {
    return authedRequest(olivia.sessionToken, eventsUrl(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            title,
            startTime: new Date('2027-06-01T09:00:00Z'),
            endTime: new Date('2027-06-01T10:00:00Z'),
            allDay: false,
            data: { attendees: emails.map(guest) },
        }),
    });
}

async function createEvent(title: string, emails: readonly string[]): Promise<CalendarEvent> {
    return assertJson<CalendarEvent>(await postEvent(title, emails));
}

// An event a phone stores in Olivia's calendar with one guest, as its client writes it.
async function putPhoned(title: string, address: string, rrule?: string): Promise<CalendarEvent> {
    const uid = `former-phoned-${crypto.randomUUID()}`;
    const { calendar } = await getHome(olivia.id);
    const body = vcal([
        'BEGIN:VEVENT',
        `UID:${uid}`,
        'DTSTART:20270601T090000Z',
        'DTEND:20270601T100000Z',
        ...(rrule ? [`RRULE:${rrule}`] : []),
        `SUMMARY:${title}`,
        `ORGANIZER:mailto:${olivia.email}`,
        `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${address}`,
        'END:VEVENT',
    ]);
    expect((await calendar.putResource(calendarId, `${uid}.ics`, body, { ifMatch: null, ifNoneMatch: null })).ok).toBe(
        true,
    );
    const [phoned] = await calendar.getEventsByUid(uid);
    return phoned;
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
    await deleteUserCompletely(anna.id);
    return createTestUser(anna.email, PASSWORD, 'New Anna');
}

// `from` accepts Olivia's event by a mailed iMIP REPLY, as a mail client sends it, the sender verified.
async function mailReply(event: CalendarEvent, from: TestUser): Promise<void> {
    const reply = vcal([
        'METHOD:REPLY',
        'BEGIN:VEVENT',
        `UID:${event.uid}`,
        'DTSTART:20270601T090000Z',
        'DTEND:20270601T100000Z',
        `SUMMARY:${event.title}`,
        `ORGANIZER:mailto:${olivia.email}`,
        `ATTENDEE;PARTSTAT=ACCEPTED:mailto:${from.email}`,
        'END:VEVENT',
    ]);
    const content = new TextEncoder().encode(reply);
    await processInboundImip(
        await getHome(olivia.id),
        {
            attachments: [{ contentType: 'text/calendar; method=REPLY', content, index: 0, size: content.length }],
            from: { text: from.email, value: [{ name: from.name, address: from.email }] },
        },
        { verified: true, reason: 'test' },
    );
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

    test('an answer the new holder mails changes nothing', async () => {
        await mailReply(event, newAnna);
        const { calendar } = await getHome(olivia.id);
        const stored = await calendar.getEventById(calendarId, event.id);
        expect(stored?.data?.attendees?.[0].status).toBe('pending');
    });

    test("the organizer's cancellation tells nobody at the address of a guest who is gone", async () => {
        const bea = await createTestUser(`former-bea-${crypto.randomUUID()}@test.eigen.is`, PASSWORD, 'Bea Former');
        const watcher = control();
        const watched = await createEvent('Cancelled with Bea', [bea.email, watcher]);
        await controlMailed(watcher);
        await deleteUserCompletely(bea.id);
        sent.mockClear();

        const res = await authedRequest(olivia.sessionToken, `${eventsUrl()}/${watched.id}`, { method: 'DELETE' });
        expect(res.status).toBe(200);
        await controlMailed(watcher);
        expect(mailsTo(bea.email)).toBe(0);
    });
});

describe('a deleted guest the organizer swaps for the new holder of her address in one save', () => {
    // Olivia picks new Anna for the line of the deleted one, and changes nothing else.
    async function swapAnna(title: string): Promise<{ anna: TestUser; newAnna: TestUser; event: CalendarEvent }> {
        const anna = await createTestUser(`former-swap-${crypto.randomUUID()}@test.eigen.is`, PASSWORD, 'Anna Swap');
        const event = await createEvent(title, [anna.email]);
        const newAnna = await replaceAnna(anna);
        sent.mockClear();
        const res = await saveEvent(event, {
            data: { ...event.data, attendees: [{ ...guest(anna.email), ref: newAnna.id }] },
        });
        const saved = await assertJson<CalendarEvent>(res);
        expect(saved.data?.attendees).toHaveLength(1);
        expect<string | undefined>(saved.data?.attendees?.[0].ref).toBe(newAnna.id);
        return { anna, newAnna, event };
    }

    test('gives the new holder her copy', async () => {
        const { newAnna, event } = await swapAnna('Swapped Anna');
        const copy = await eventually(
            async () => (await eventsOf(newAnna)).find((e) => e.uid === event.uid),
            "new Anna's copy",
        );
        expect(copy.title).toBe('Swapped Anna');
    });

    test('mails the new holder the notice of a new invitation, not of an update', async () => {
        await updateServerSettings({ notifications: { email: { userOnCalendarInvite: true } } });
        const { anna } = await swapAnna('Swapped Anna, mailed');
        await eventually(async () => mailsTo(anna.email) || undefined, 'the notice mail to new Anna');
        const subjects = sent.mock.calls.filter(([mail]) => mail.to.some((to) => to.address === anna.email));
        expect(subjects.map(([mail]) => mail.subject)).toEqual(['Invitation: Swapped Anna, mailed']);
    });
});

describe('an own-domain address', () => {
    test('that no member ever held is refused on a server that hosts its mailbox', async () => {
        const res = await postEvent('Before her account', [`former-nobody-${crypto.randomUUID()}@test.eigen.is`]);
        expect(res.status).toBe(400);
        expect(await res.text()).toBe(PERSON_REFUSALS.noAccountYetGuest);
    });

    test('that is a role mailbox is refused on a server that hosts its mailbox', async () => {
        const res = await postEvent('With the postmaster', ['postmaster@test.eigen.is']);
        expect(res.status).toBe(400);
        expect(await res.text()).toBe(PERSON_REFUSALS.roleAddress);
    });

    test("that is a team's address is refused with its own sentence", async () => {
        const res = await postEvent('With a team', [teamAddress()]);
        expect(res.status).toBe(400);
        expect(await res.text()).toBe(PERSON_REFUSALS.teamAddressGuest);
    });

    test('that a phone adds with no member behind it gets no mail and no copy, on a server that hosts its mailbox', async () => {
        const address = `former-phoned-nobody-${crypto.randomUUID()}@test.eigen.is`;
        const phoned = await putPhoned('Phoned with nobody', address);
        expect(phoned.data?.attendees?.[0].ref).toBeUndefined();

        const watcher = control();
        const res = await saveEvent(phoned, {
            title: 'Phoned, renamed',
            data: { attendees: [...(phoned.data?.attendees ?? []), guest(watcher)] },
        });
        expect(res.status).toBe(200);
        await controlMailed(watcher);
        expect(mailsTo(address)).toBe(0);

        const late = await createTestUser(address, PASSWORD, 'Late Lena');
        const renamed = await assertJson<CalendarEvent>(res);
        const again = await saveEvent(renamed, { title: 'After her account' });
        expect(again.status).toBe(200);
        expect(mailsTo(address)).toBe(0);
        expect((await eventsOf(late)).filter((e) => e.uid === phoned.uid)).toEqual([]);
    });

    test('that a phone adds refuses the split of its series, which keeps every date', async () => {
        const address = `former-split-${crypto.randomUUID()}@test.eigen.is`;
        const phoned = await putPhoned('Weekly with nobody', address, 'FREQ=WEEKLY;COUNT=4');
        const res = await authedRequest(olivia.sessionToken, eventsUrl(), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                title: 'Weekly with nobody, from the third',
                startTime: new Date('2027-06-15T09:00:00Z'),
                endTime: new Date('2027-06-15T10:00:00Z'),
                allDay: false,
                rrule: 'FREQ=WEEKLY;COUNT=2',
                data: phoned.data,
            }),
        });
        expect(res.status).toBe(400);
        expect(await res.text()).toBe(PERSON_REFUSALS.noAccountYetGuest);

        const { calendar } = await getHome(olivia.id);
        const stored = await calendar.getEventsByUid(phoned.uid);
        expect(stored.map((e) => e.rrule)).toEqual(['FREQ=WEEKLY;COUNT=4']);
        expect((await eventsOf(olivia)).filter((e) => e.title.startsWith('Weekly with nobody'))).toHaveLength(4);
    });

    describe('on a server that sends through a relay', () => {
        restoreEnvAfterEach(['MAIL_ENABLED']);

        test('that never had a stamp gets the invitation by mail and nothing else, and nothing waits for an account', async () => {
            process.env['MAIL_ENABLED'] = '0';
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

        // The address still belongs to a team, whose mailbox this server keeps once hosted mail is on again.
        test("that is a team's address is refused too", async () => {
            process.env['MAIL_ENABLED'] = '0';
            const res = await postEvent('With a team, through a relay', [teamAddress()]);
            expect(res.status).toBe(400);
            expect(await res.text()).toBe(PERSON_REFUSALS.teamAddressGuest);
        });
    });

    test('that a phone adds after its member was deleted names the former member, and reaches nobody', async () => {
        const anna = await createTestUser(`former-phoned-${crypto.randomUUID()}@test.eigen.is`, PASSWORD, 'Anna');
        await deleteUserCompletely(anna.id);
        const phoned = await putPhoned('Phoned with Anna', anna.email);
        expect<string | undefined>(phoned.data?.attendees?.[0].ref).toBe(anna.id);

        const watcher = control();
        const newAnna = await createTestUser(anna.email, PASSWORD, 'New Anna');
        const res = await saveEvent(phoned, {
            title: 'Phoned, renamed',
            data: { attendees: [...(phoned.data?.attendees ?? []), guest(watcher)] },
        });
        expect(res.status).toBe(200);
        await controlMailed(watcher);
        expect(mailsTo(anna.email)).toBe(0);
        expect((await eventsOf(newAnna)).filter((e) => e.uid === phoned.uid)).toEqual([]);
    });

    test('that a rehired member holds again is stamped with the live account', async () => {
        const address = `former-rehired-${crypto.randomUUID()}@test.eigen.is`;
        const first = await createTestUser(address, PASSWORD, 'Rita');
        await deleteUserCompletely(first.id);
        const rehired = await createTestUser(address, PASSWORD, 'Rita');

        const event = await createEvent('Rita is back', [address]);
        expect<string | undefined>(event.data?.attendees?.[0].ref).toBe(rehired.id);
    });
});

describe('a write that copies the people of an event with a deleted guest', () => {
    let anna: TestUser;
    let newAnna: TestUser;
    let event: CalendarEvent;

    beforeAll(async () => {
        anna = await createTestUser(`former-copied-${crypto.randomUUID()}@test.eigen.is`, PASSWORD, 'Anna Copied');
        event = await createEvent('Weekly with Anna', [anna.email]);
        newAnna = await replaceAnna(anna);
    });

    // The rows as the browser holds them, her stamp included, with an outside guest last.
    const copiedPeople = (watcher: string) => ({
        attendees: [...(event.data?.attendees ?? []), guest(watcher)],
    });

    async function expectNothingForNewAnna(saved: CalendarEvent, watcher: string): Promise<void> {
        expect<string | undefined>(saved.data?.attendees?.[0].ref).toBe(anna.id);
        await controlMailed(watcher);
        expect(mailsTo(anna.email)).toBe(0);
        expect((await eventsOf(newAnna)).filter((e) => e.uid === saved.uid)).toEqual([]);
    }

    test('keeps her on the second half of a split, and the new holder gets nothing', async () => {
        const watcher = control();
        const res = await authedRequest(olivia.sessionToken, eventsUrl(), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                title: 'Weekly with Anna, from June',
                startTime: new Date('2027-06-08T09:00:00Z'),
                endTime: new Date('2027-06-08T10:00:00Z'),
                allDay: false,
                rrule: 'FREQ=WEEKLY;COUNT=4',
                data: copiedPeople(watcher),
            }),
        });
        await expectNothingForNewAnna(await assertJson<CalendarEvent>(res), watcher);
    });

    test("keeps her on a move to another owner's calendar, and the new holder gets nothing", async () => {
        const bob = await createTestUser(`former-bob-${crypto.randomUUID()}@test.eigen.is`, PASSWORD, 'Bob');
        const calendars = await assertJson<CalendarItem[]>(
            await authedRequest(bob.sessionToken, `/calendar/${bob.id}/calendars`),
        );
        const bobsCalendar = findOrFail(calendars, (c) => c.isDefault).id;
        const watcher = control();
        const res = await authedRequest(bob.sessionToken, `/calendar/${bob.id}/calendars/${bobsCalendar}/events`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                title: event.title,
                startTime: event.startTime,
                endTime: event.endTime,
                allDay: false,
                data: copiedPeople(watcher),
            }),
        });
        await expectNothingForNewAnna(await assertJson<CalendarEvent>(res), watcher);
    });

    test('keeps her stamp on a phone that moves the event and keeps the parameter', async () => {
        const { calendar } = await getHome(olivia.id);
        const other = await calendar.createCalendar({ name: `Other ${crypto.randomUUID()}` });
        const resource = await calendar.getResource(calendarId, event.uri);
        if (!resource) throw new Error('no stored event');
        const body = new TextDecoder().decode(resource.bytes);
        const uri = `${crypto.randomUUID()}.ics`;
        expect((await calendar.putResource(other.id, uri, body, { ifMatch: null, ifNoneMatch: '*' })).ok).toBe(true);

        const moved = findOrFail(await calendar.getEventsByUid(event.uid), (e) => e.calendarId === other.id);
        expect<string | undefined>(moved.data?.attendees?.[0].ref).toBe(anna.id);
    });

    test('refuses a former member a browser picks for an address that was never theirs', async () => {
        const leaver = await createTestUser(`former-leaver-${crypto.randomUUID()}@test.eigen.is`, PASSWORD, 'Leo');
        await deleteUserCompletely(leaver.id);
        const res = await authedRequest(olivia.sessionToken, eventsUrl(), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                title: 'Picked a leaver',
                startTime: new Date('2027-06-01T09:00:00Z'),
                endTime: new Date('2027-06-01T10:00:00Z'),
                allDay: false,
                data: { attendees: [{ ...guest(anna.email), ref: leaver.id }] },
            }),
        });
        expect(res.status).toBe(400);
    });
});

describe('a member on the event', () => {
    test('who answers by mail sets the status on their own stamped line', async () => {
        const bea = await createTestUser(`former-bea-${crypto.randomUUID()}@test.eigen.is`, PASSWORD, 'Bea Member');
        const event = await createEvent('Planning with Bea', [bea.email]);
        expect<string | undefined>(event.data?.attendees?.[0].ref).toBe(bea.id);

        await mailReply(event, bea);
        const { calendar } = await getHome(olivia.id);
        const stored = await calendar.getEventById(calendarId, event.id);
        expect(stored?.data?.attendees?.[0].status).toBe('accepted');
    });
});
