// "Is this event mine?" on the server: an event is the calendar owner's own when its organizer's stamp is their id, and
// an organizer with no stamp is an outsider, so the event is an invitation. The REST event carries the answer as
// `invitation`, and an override is judged by its series.
import { beforeAll, describe, expect, test } from 'bun:test';
import type { CalendarEvent, CalendarEventOccurrence, CalendarItem } from '@workspace/lib/types/calendar';
import { eq } from 'drizzle-orm';
import { user as userSchema } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import { getHome } from '../../lib/home';
import { evictHome } from '../../lib/home/get-home';
import { vcal } from '../ics-test-helpers';
import type { TestUser } from '../setup';
import { assertJson, authedRequest, createTestUser, ensureServer, eventually, findOrFail } from '../setup';

const slug = crypto.randomUUID().slice(0, 8);

let sara: TestUser;
let mira: TestUser;
let ada: TestUser;

beforeAll(async () => {
    await ensureServer();
    sara = await createTestUser(`whose-sara-${slug}@test.eigen.is`, 'testpassword123', 'Sara Whose');
    mira = await createTestUser(`whose-mira-${slug}@test.eigen.is`, 'testpassword123', 'Mira Whose');
    ada = await createTestUser(`whose-ada-${slug}@test.eigen.is`, 'testpassword123', 'Ada Whose');
});

async function defaultCalendar(user: TestUser): Promise<string> {
    const calendars = await assertJson<CalendarItem[]>(
        await authedRequest(user.sessionToken, `/calendar/${user.id}/calendars`),
    );
    return findOrFail(calendars, (c) => c.isDefault).id;
}

const eventsUrl = (user: TestUser, calendarId: string) => `/calendar/${user.id}/calendars/${calendarId}/events`;

async function rangeOf(user: TestUser): Promise<CalendarEventOccurrence[]> {
    const from = Date.parse('2026-01-01T00:00:00Z') / 1000;
    const to = Date.parse('2028-01-01T00:00:00Z') / 1000;
    return assertJson(await authedRequest(user.sessionToken, `/calendar/${user.id}/event-range/${from}/${to}`));
}

describe('an event is mine by its organizer stamp', () => {
    test("Sara's own event stays hers after her address changes", async () => {
        const calendarId = await defaultCalendar(sara);
        const created = await assertJson<CalendarEvent>(
            await authedRequest(sara.sessionToken, eventsUrl(sara, calendarId), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    title: 'Planning',
                    startTime: new Date('2027-03-01T09:00:00Z'),
                    endTime: new Date('2027-03-01T10:00:00Z'),
                    allDay: false,
                    data: { attendees: [{ email: mira.email, status: 'pending', role: 'required' }] },
                }),
            }),
        );
        expect(created.invitation).toBe(false);

        const moved = `whose-sara-moved-${slug}@test.eigen.is`;
        getAuthDrizzleDb().update(userSchema).set({ email: moved }).where(eq(userSchema.id, sara.id)).run();
        await evictHome(sara.id);

        const read = await assertJson<CalendarEvent>(
            await authedRequest(sara.sessionToken, `${eventsUrl(sara, calendarId)}/${created.id}`),
        );
        expect(read.invitation).toBe(false);
        const renamed = await assertJson<CalendarEvent>(
            await authedRequest(sara.sessionToken, `${eventsUrl(sara, calendarId)}/${created.id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ title: 'Planning, renamed' }),
            }),
        );
        // A guest's save keeps only reminders and color, so a new title is the organizer's write.
        expect(renamed.title).toBe('Planning, renamed');
    });

    test("the copy in a guest's calendar is an invitation, and the organizer's event is not", async () => {
        const calendarId = await defaultCalendar(mira);
        const created = await assertJson<CalendarEvent>(
            await authedRequest(mira.sessionToken, eventsUrl(mira, calendarId), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    title: 'Review with Ada',
                    startTime: new Date('2027-04-01T09:00:00Z'),
                    endTime: new Date('2027-04-01T10:00:00Z'),
                    allDay: false,
                    data: { attendees: [{ email: ada.email, status: 'pending', role: 'required' }] },
                }),
            }),
        );
        expect(created.invitation).toBe(false);
        const copy = await eventually(
            async () => (await rangeOf(ada)).find((e) => e.uid === created.uid),
            "the copy to reach Ada's calendar",
        );
        expect(copy.invitation).toBe(true);
    });

    test('an organizer with no stamp is an outsider, and an override is judged by its series', async () => {
        const calendarId = await defaultCalendar(mira);
        const uid = `whose-phoned-${slug}`;
        const body = vcal(
            [
                'BEGIN:VEVENT',
                `UID:${uid}`,
                'DTSTART:20270510T090000Z',
                'DTEND:20270510T100000Z',
                'RRULE:FREQ=WEEKLY;COUNT=3',
                'SUMMARY:Phoned series',
                'ORGANIZER:mailto:jan@other.org',
                `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${mira.email}`,
                'END:VEVENT',
            ],
            [
                'BEGIN:VEVENT',
                `UID:${uid}`,
                'RECURRENCE-ID:20270517T090000Z',
                'DTSTART:20270517T110000Z',
                'DTEND:20270517T120000Z',
                'SUMMARY:Phoned series, moved',
                'END:VEVENT',
            ],
        );
        const { calendar } = await getHome(mira.id);
        expect(
            (await calendar.putResource(calendarId, `${uid}.ics`, body, { ifMatch: null, ifNoneMatch: null })).ok,
        ).toBe(true);

        const occurrences = (await rangeOf(mira)).filter((e) => e.uid === uid);
        expect(occurrences.map((e) => [e.title, e.invitation])).toEqual([
            ['Phoned series', true],
            ['Phoned series, moved', true],
            ['Phoned series', true],
        ]);
    });
});
