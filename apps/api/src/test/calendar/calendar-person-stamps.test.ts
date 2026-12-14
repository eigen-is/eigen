import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { CalendarEvent, CalendarItem } from '@workspace/lib/types/calendar';
import { eq } from 'drizzle-orm';
import { user as userSchema } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import { getHome } from '../../lib/home';
import { evictHome } from '../../lib/home/get-home';
import * as mailer from '../../lib/mailer/mailer';
import { vcal } from '../ics-test-helpers';
import { lyingReferences } from '../lying-references';
import type { TestUser } from '../setup';
import { assertJson, authedRequest, createTestUser, ensureServer, eventually, findOrFail } from '../setup';

const slug = crypto.randomUUID().slice(0, 8);
const unfold = (ics: string) => ics.replace(/\r\n[ \t]/g, '');

let olivia: TestUser;
let mira: TestUser;
let calendarId: string;

beforeAll(async () => {
    await ensureServer();
    olivia = await createTestUser(`stamp-olivia-${slug}@test.eigen.is`, 'testpassword123', 'Olivia Stamp');
    mira = await createTestUser(`stamp-mira-${slug}@test.eigen.is`, 'testpassword123', 'Mira Stamp');
    const calendars = await assertJson<CalendarItem[]>(
        await authedRequest(olivia.sessionToken, `/calendar/${olivia.id}/calendars`),
    );
    calendarId = findOrFail(calendars, (c) => c.isDefault).id;
});

const eventsUrl = () => `/calendar/${olivia.id}/calendars/${calendarId}/events`;

const createEvent = (title: string, data: object) =>
    authedRequest(olivia.sessionToken, eventsUrl(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            title,
            startTime: new Date(Date.now() + 3600_000),
            endTime: new Date(Date.now() + 7200_000),
            allDay: false,
            data,
        }),
    });

// The person stamp on the first `property` line of `address`, null on a line that carries none.
function stampOn(text: string, property: 'ORGANIZER' | 'ATTENDEE', address: string): string | null {
    const line = text.split('\r\n').find((l) => l.startsWith(property) && l.endsWith(`:mailto:${address}`));
    if (!line) throw new Error(`no ${property} line for ${address}`);
    return line.match(/X-EIGEN-USER=([^;:]+)/)?.[1] ?? null;
}

const guest = (email: string, ref?: string) => ({ email, ref, status: 'pending', role: 'required' });

async function storedText(ownerId: string, uid: string): Promise<string> {
    const { calendar } = await getHome(ownerId);
    const [event] = await calendar.getEventsByUid(uid);
    const resource = await calendar.getResource(event.calendarId, event.uri);
    if (!resource) throw new Error(`no resource for ${uid}`);
    return unfold(new TextDecoder().decode(resource.bytes));
}

describe('a web save', () => {
    test("stamps a member's address it adds, and the organizer it writes", async () => {
        const event = await assertJson<CalendarEvent>(await createEvent('Stamped', { attendees: [guest(mira.email)] }));

        expect<string | undefined>(event.data?.attendees?.[0].ref).toBe(mira.id);
        expect<string | undefined>(event.data?.organizer?.ref).toBe(olivia.id);
        const text = await storedText(olivia.id, event.uid);
        expect(stampOn(text, 'ATTENDEE', mira.email)).toBe(mira.id);
        expect(stampOn(text, 'ORGANIZER', olivia.email)).toBe(olivia.id);
    });

    test("stores a member's address in the one spelling they have, so the event can be copied", async () => {
        const event = await assertJson<CalendarEvent>(
            await createEvent('Dotted', { attendees: [guest(`${mira.email}.`)] }),
        );
        expect(event.data?.attendees?.[0]).toMatchObject({ email: mira.email, ref: mira.id });
        const outside = await assertJson<CalendarEvent>(
            await createEvent('Dotted outsider', { attendees: [guest('jan@other.org.')] }),
        );
        expect(outside.data?.attendees?.[0].email).toBe('jan@other.org.');
    });

    // A phone, or a save before addresses were folded, can leave any spelling on an event, with or without a stamp.
    test('keeps the spelling of a guest the event already has, also one nobody holds', async () => {
        const { calendar } = await getHome(olivia.id);
        const uid = `spelled-${crypto.randomUUID()}`;
        const spelled = [`${mira.email}.`, `nobody-${slug}@test.eigen.is.`];
        const body = vcal([
            'BEGIN:VEVENT',
            `UID:${uid}`,
            'DTSTART:20261201T090000Z',
            'DTEND:20261201T100000Z',
            'SUMMARY:Spelled',
            `ORGANIZER:mailto:${olivia.email}`,
            ...spelled.map((email) => `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${email}`),
            'END:VEVENT',
        ]);
        await calendar.putResource(calendarId, `${uid}.ics`, body, { ifMatch: null, ifNoneMatch: null });
        const [event] = await calendar.getEventsByUid(uid);

        const res = await authedRequest(olivia.sessionToken, `${eventsUrl()}/${event.id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title: 'Saved again', data: { attendees: spelled.map((email) => guest(email)) } }),
        });

        const saved = await assertJson<CalendarEvent>(res);
        expect(saved.data?.attendees?.map((a) => a.email)).toEqual(spelled);
        expect<string | undefined>(saved.data?.attendees?.[0].ref).toBe(mira.id);
    });

    test('leaves an outside address without a stamp', async () => {
        const event = await assertJson<CalendarEvent>(
            await createEvent('Outsider', { attendees: [guest('jan@other.org')] }),
        );
        expect(event.data?.attendees?.[0].ref).toBeUndefined();
    });

    test('refuses every lying reference a browser picks for a guest', async () => {
        for (const { what, value } of await lyingReferences()) {
            const res = await createEvent('Lying guest', { attendees: [guest(mira.email, value)] });
            expect({ what, status: res.status }).toEqual({ what, status: 400 });
        }
    });

    // No route takes an organizer: the server names the saver, so a reference a browser puts there goes nowhere.
    test('writes no organizer a browser names, whatever reference it carries', async () => {
        for (const { what, value } of await lyingReferences()) {
            const event = await assertJson<CalendarEvent>(
                await createEvent('Lying organizer', {
                    organizer: { email: 'mallory@test.eigen.is', ref: value },
                    attendees: [guest(mira.email)],
                }),
            );
            const text = await storedText(olivia.id, event.uid);
            expect({ what, stamp: stampOn(text, 'ORGANIZER', olivia.email) }).toEqual({ what, stamp: olivia.id });
        }
    });

    test('refuses a member picked for an address that is not theirs', async () => {
        const res = await createEvent('Wrong address', { attendees: [guest('someone-else@test.eigen.is', mira.id)] });
        expect(res.status).toBe(400);
    });

    test('takes a member picked for their own address', async () => {
        const event = await assertJson<CalendarEvent>(
            await createEvent('Picked', { attendees: [guest(mira.email, mira.id)] }),
        );
        expect<string | undefined>(event.data?.attendees?.[0].ref).toBe(mira.id);
    });
});

describe('a CalDAV PUT', () => {
    test("stamps a member's address it adds, through the re-stamp alone", async () => {
        const { calendar } = await getHome(olivia.id);
        const uid = `phone-${crypto.randomUUID()}`;
        const body = vcal([
            'BEGIN:VEVENT',
            `UID:${uid}`,
            'DTSTART:20261201T090000Z',
            'DTEND:20261201T100000Z',
            'SUMMARY:From the phone',
            `ORGANIZER:mailto:${olivia.email}`,
            `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${mira.email}`,
            'ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:jan@other.org',
            'END:VEVENT',
        ]);
        const put = await calendar.putResource(calendarId, `${uid}.ics`, body, { ifMatch: null, ifNoneMatch: null });
        expect(put.ok).toBe(true);

        const text = await storedText(olivia.id, uid);
        expect(stampOn(text, 'ORGANIZER', olivia.email)).toBe(olivia.id);
        expect(stampOn(text, 'ATTENDEE', mira.email)).toBe(mira.id);
        expect(stampOn(text, 'ATTENDEE', 'jan@other.org')).toBeNull();
    });
});

describe('the copy an attendee on this server gets', () => {
    test('carries the stamps of the guests and the organizer', async () => {
        const event = await assertJson<CalendarEvent>(
            await createEvent('Relayed stamps', { attendees: [guest(mira.email)] }),
        );
        const text = await eventually(
            async () => (await getHome(mira.id)).calendar.getEventsByUid(event.uid).then((rows) => rows.at(0)),
            "the copy to reach Mira's calendar",
        ).then(() => storedText(mira.id, event.uid));

        expect(stampOn(text, 'ORGANIZER', olivia.email)).toBe(olivia.id);
        expect(stampOn(text, 'ATTENDEE', mira.email)).toBe(mira.id);
    });
});

describe('a web save that races another write', () => {
    test('keeps the stamp it read for a guest the other write took off', async () => {
        const event = await assertJson<CalendarEvent>(await createEvent('Raced', { attendees: [guest(mira.email)] }));
        const { calendar } = await getHome(olivia.id);
        const saving = calendar.updateEvent(calendarId, event.id, {
            title: 'Raced, renamed',
            data: { attendees: [{ email: mira.email, status: 'pending', role: 'required' }] },
        });
        // A PUT takes the lock at once, so the save writes over a file that no longer lists Mira.
        const without = vcal([
            'BEGIN:VEVENT',
            `UID:${event.uid}`,
            'DTSTART:20261201T090000Z',
            'DTEND:20261201T100000Z',
            'SUMMARY:Raced, without Mira',
            `ORGANIZER:mailto:${olivia.email}`,
            'END:VEVENT',
        ]);
        const put = calendar.putResource(calendarId, event.uri, without, { ifMatch: null, ifNoneMatch: null });
        expect((await put).ok).toBe(true);
        await saving;

        expect(stampOn(await storedText(olivia.id, event.uid), 'ATTENDEE', mira.email)).toBe(mira.id);
    });
});

describe('the organizer whose address changed', () => {
    // Sam saves an event with an outside guest, then his address moves.
    async function movedOrganizer(name: string) {
        const sam = await createTestUser(`stamp-${name}-${slug}@test.eigen.is`, 'testpassword123', 'Sam Stamp');
        const calendars = await assertJson<CalendarItem[]>(
            await authedRequest(sam.sessionToken, `/calendar/${sam.id}/calendars`),
        );
        const samsUrl = `/calendar/${sam.id}/calendars/${findOrFail(calendars, (c) => c.isDefault).id}/events`;
        const event = await assertJson<CalendarEvent>(
            await authedRequest(sam.sessionToken, samsUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    title: 'Before the move',
                    startTime: new Date('2027-02-01T09:00:00Z'),
                    endTime: new Date('2027-02-01T10:00:00Z'),
                    allDay: false,
                    data: { attendees: [guest('jan@other.org')] },
                }),
            }),
        );
        const moved = `stamp-${name}-moved-${slug}@test.eigen.is`;
        getAuthDrizzleDb().update(userSchema).set({ email: moved }).where(eq(userSchema.id, sam.id)).run();
        await evictHome(sam.id);
        return { sam, samsUrl, event, moved };
    }

    test('is named by the address they hold today in the mail and the invitation a save sends', async () => {
        const { sam, samsUrl, event, moved } = await movedOrganizer('sam');

        const sent = spyOn(mailer, 'sendMail').mockResolvedValue(true);
        try {
            const res = await authedRequest(sam.sessionToken, `${samsUrl}/${event.id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    title: 'After the move',
                    data: { attendees: [guest('jan@other.org'), guest(mira.email)] },
                }),
            });
            expect(res.status).toBe(200);
            const [mail] = await eventually(
                async () => sent.mock.calls.find(([m]) => m.subject.endsWith('After the move')),
                'the update to the outside guest',
            );
            expect(mail.from?.address).toBe(moved);
            expect(unfold(mail.icalEvent?.content ?? '')).toContain(`:mailto:${moved}`);
        } finally {
            sent.mockRestore();
        }
        const copy = await eventually(
            async () =>
                (await getHome(mira.id)).calendar
                    .getEventsByUid(event.uid)
                    .then((rows) => rows.find((row) => row.title === 'After the move')),
            "the invitation to reach Mira's calendar",
        );
        expect(copy.data?.organizer?.email).toBe(moved);
    });

    test('is named by the address they hold today in the cancellation a delete sends', async () => {
        const { sam, samsUrl, event, moved } = await movedOrganizer('sam-cancel');

        const sent = spyOn(mailer, 'sendMail').mockResolvedValue(true);
        try {
            const res = await authedRequest(sam.sessionToken, `${samsUrl}/${event.id}`, { method: 'DELETE' });
            expect(res.ok).toBe(true);
            const [mail] = await eventually(
                async () => sent.mock.calls.find(([m]) => m.subject === 'Canceled: Before the move'),
                'the cancellation to the outside guest',
            );
            expect(mail.from?.address).toBe(moved);
            expect(unfold(mail.icalEvent?.content ?? '')).toContain(`:mailto:${moved}`);
        } finally {
            sent.mockRestore();
        }
    });
});
