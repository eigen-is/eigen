import type { Mock } from 'bun:test';
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { Attendee, CalendarEvent, CalendarItem, EventInRange } from '@workspace/lib/types/calendar';
import type { Calendar } from '../../lib/calendar/calendar';
import { shownEvent } from '../../lib/calendar/mappers';
import { computeResourceEtag } from '../../lib/core/blob-store';
import { getHome } from '../../lib/home';
import { parseIcs } from '../../lib/ical';
import * as mailer from '../../lib/mailer/mailer';
import { calendarPersonOf } from '../../lib/user/references';
import { drawnFrom, eventsUrl, putResource, receiveMailed } from '../calendar-test-helpers';
import { davRequest } from '../dav-test-helpers';
import { vcal } from '../ics-test-helpers';
import type { TestUser } from '../setup';
import { assertJson, authedRequest, call, ensureServer, freshUser, getTestContext } from '../setup';
import { findOrFail } from '../wait-test-helpers';

// Three lists as long as a rule may have run past 500 characters.
const thirtyOne = (first: number) => Array.from({ length: 31 }, (_, i) => first + i);
const MONDAYS = thirtyOne(10).map((week) => `+${week}MO`);
const LONG_RRULE = `FREQ=YEARLY;BYDAY=${MONDAYS};BYYEARDAY=${thirtyOne(-301)};BYSETPOS=${thirtyOne(-130).with(0, 1)}`;
const LONG_TEXT = 'x'.repeat(700);

describe('the REST event bounds against what a CalDAV PUT stores', () => {
    let user: TestUser;
    let calendarId: string;

    beforeAll(async () => {
        await getTestContext();
        user = await freshUser('Cal Bounds');
        calendarId = findOrFail(
            await assertJson<CalendarItem[]>(await authedRequest(user.sessionToken, `/calendar/${user.id}/calendars`)),
            (c) => c.isDefault,
        ).id;
    });

    // Every free-text value past 512 characters and more guests than the REST array took.
    const attendees = Array.from(
        { length: 150 },
        (_, i) => `ATTENDEE;CN=Guest ${i};PARTSTAT=NEEDS-ACTION:mailto:guest${i}@example.com`,
    );
    // One guest whose CN and address are both longer than any bound but the resource ceiling.
    attendees.push(`ATTENDEE;CN=${LONG_TEXT}:mailto:${'l'.repeat(300)}@example.com`);
    const alarms = Array.from({ length: 60 }, () => [
        'BEGIN:VALARM',
        'ACTION:DISPLAY',
        'DESCRIPTION:Reminder',
        'TRIGGER:-PT10M',
        'END:VALARM',
    ]).flat();

    test('the web app can save every event a device stores', async () => {
        const uri = 'wide-event.ics';
        const put = await davRequest('PUT', `/dav/calendars/${user.id}/${calendarId}/${uri}`, {
            email: user.email,
            headers: { 'Content-Type': 'text/calendar' },
            body: vcal([
                'BEGIN:VEVENT',
                'UID:wide-event@device',
                `SUMMARY:${LONG_TEXT}`,
                `LOCATION:${LONG_TEXT}`,
                `URL:https://example.com/${LONG_TEXT}`,
                'DTSTART:20280306T090000Z',
                'DTEND:20280306T100000Z',
                `RRULE:${LONG_RRULE}`,
                'DTSTAMP:20280301T100000Z',
                ...attendees,
                ...alarms,
                'END:VEVENT',
            ]),
        });
        expect(put.status).toBe(201);

        const from = Math.floor(Date.parse('2028-03-01T00:00:00Z') / 1000);
        const to = Math.floor(Date.parse('2028-03-10T00:00:00Z') / 1000);
        const stored = findOrFail(
            await drawnFrom(await authedRequest(user.sessionToken, `/calendar/${user.id}/event-range/${from}/${to}`)),
            (e) => e.uid === 'wide-event@device',
        );
        expect(stored.title.length).toBe(700);
        expect(stored.rrule?.length).toBeGreaterThan(512);
        expect(stored.data?.attendees).toHaveLength(151);
        expect(stored.data?.reminders).toHaveLength(60);

        // The web app's own save: the row as it was loaded, with one field edited.
        const res = await authedRequest(
            user.sessionToken,
            `/calendar/${user.id}/calendars/${calendarId}/events/${stored.id}`,
            {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    title: stored.title,
                    startTime: stored.startTime,
                    endTime: stored.endTime,
                    allDay: stored.allDay,
                    description: 'Edited in the web app',
                    location: stored.location,
                    rrule: stored.rrule,
                    timezone: stored.timezone,
                    data: stored.data,
                }),
            },
        );
        const saved = await assertJson<CalendarEvent>(res);
        expect(saved.description).toBe('Edited in the web app');
        expect(saved.rrule).toBe(stored.rrule);
        expect(saved.title).toBe(stored.title);
        expect(saved.data?.attendees).toHaveLength(151);
        expect(saved.data?.attendees?.at(-1)?.email.length).toBe(312);
        expect(saved.data?.reminders).toHaveLength(60);
    });
});

// Anyone can mail an event with a title of a megabyte or a guest list of thousands. The store keeps it whole and the
// web app gets enough of it to draw.
describe('what the web app is sent of a huge event', () => {
    const SENDER = 'jan@other.org';
    const HUGE = 'x'.repeat(900_000);
    const RANGE = `event-range/${Date.parse('2027-08-01T00:00:00Z') / 1000}/${Date.parse('2027-08-31T00:00:00Z') / 1000}`;
    let owner: TestUser;
    let colleague: TestUser;
    let calendar: Calendar;
    let calendarId: string;
    let sent: Mock<typeof mailer.sendMail>;

    beforeAll(async () => {
        await ensureServer();
        sent = spyOn(mailer, 'sendMail').mockResolvedValue(true);
        owner = await freshUser('Olga Huge');
        colleague = await freshUser('Cas Huge');
        ({ calendar } = await getHome(owner.id));
        calendarId = findOrFail(await calendar.getCalendars(), (c) => c.isDefault).id;
        const shares = [{ targetId: colleague.id, permission: 'read' }];
        await assertJson(await call(owner, 'PUT', `/calendar/${owner.id}/calendars/${calendarId}`, { shares }));
    });
    afterAll(() => sent.mockRestore());

    type Lines = { title?: string; place?: string; organizer?: string; guests?: string[] };

    const fileOf = (uid: string, { title = 'Kick-off', place = 'Utrecht', organizer, guests = [] }: Lines) =>
        vcal([
            'BEGIN:VEVENT',
            `UID:${uid}`,
            `SUMMARY:${title}`,
            `LOCATION:${place}`,
            'DTSTART:20270810T090000Z',
            'DTEND:20270810T100000Z',
            'DTSTAMP:20270101T100000Z',
            ...(organizer ? [`ORGANIZER:mailto:${organizer}`] : []),
            ...guests.map((email) => `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${email}`),
            'END:VEVENT',
        ]);

    const storedOf = async (uid: string) => findOrFail(await calendar.getEventsByUid(uid), (e) => e.uid === uid);

    async function invited(lines: Lines): Promise<CalendarEvent> {
        const uid = `huge-${crypto.randomUUID()}@other.org`;
        await receiveMailed(calendar, parseIcs(fileOf(uid, { organizer: SENDER, ...lines })).events[0], SENDER);
        const stored = await storedOf(uid);
        expect(stored.invitation).toBe(true);
        return stored;
    }

    async function ownEvent(lines: Lines): Promise<CalendarEvent> {
        const uid = `huge-${crypto.randomUUID()}@eigen`;
        const file = fileOf(uid, { organizer: owner.email, ...lines });
        expect((await putResource(calendar, calendarId, `${uid}.ics`, file)).ok).toBe(true);
        const stored = await storedOf(uid);
        expect(stored.invitation).toBe(false);
        return stored;
    }

    // The event as each route that answers one gives it: a calendar's range, the event itself and, for the owner, the
    // range of the whole Home.
    async function answersTo(viewer: TestUser, { id }: CalendarEvent): Promise<CalendarEvent[]> {
        const ranges = [`/calendar/${owner.id}/calendars/${calendarId}/${RANGE}`];
        if (viewer === owner) ranges.push(`/calendar/${owner.id}/${RANGE}`);
        const answers = [
            await assertJson<CalendarEvent>(await call(viewer, 'GET', `${eventsUrl(owner, calendarId)}/${id}`)),
        ];
        for (const range of ranges) {
            answers.push(
                findOrFail(await assertJson<EventInRange[]>(await call(viewer, 'GET', range)), (e) => e.id === id),
            );
        }
        return answers;
    }

    const guestsOf = (event: CalendarEvent) => event.data?.attendees?.map((guest) => guest.email);
    const crowd = (count: number) => Array.from({ length: count }, (_, i) => `guest${i}@example.com`);

    test.each(['the owner', 'a colleague who may read the calendar'])(
        '1,024 characters of its title and of its place, for %s',
        async (who) => {
            const event = await invited({ title: HUGE, place: HUGE });

            const answers = await answersTo(who === 'the owner' ? owner : colleague, event);

            expect(answers).toHaveLength(who === 'the owner' ? 3 : 2);
            for (const { title, location } of answers) expect([title.length, location?.length]).toEqual([1024, 1024]);
        },
    );

    test('500 guests of an invitation, whoever views it and its organizer first, and the count of the others', async () => {
        const others = crowd(597);
        const event = await invited({ guests: [...others, colleague.email, owner.email, SENDER] });

        for (const viewer of [owner, colleague]) {
            for (const answer of await answersTo(viewer, event)) {
                expect(guestsOf(answer)).toEqual([viewer.email, SENDER, ...others.slice(0, 498)]);
                expect(answer.remainingAttendees).toBe(100);
            }
        }
    });

    test("a viewer's line first by their stamp, whatever address it holds", async () => {
        const me = calendarPersonOf(calendar.home.user);
        const mine: Attendee = { email: 'old@example.com', ref: me.ref, status: 'pending', role: 'required' };
        const others = crowd(600).map((email): Attendee => ({ email, status: 'pending', role: 'required' }));
        const event = { ...(await invited({})), data: { attendees: [...others, mine] } };

        expect(shownEvent(event, me).data?.attendees?.[0]).toEqual(mine);
    });

    test('every guest of an invitation of 500, in its own order for who is not one of them', async () => {
        const guests = [...crowd(499), owner.email];
        const event = await invited({ guests });

        const views = [
            { viewer: owner, expected: [owner.email, ...guests.slice(0, 499)] },
            { viewer: colleague, expected: guests },
        ];
        for (const { viewer, expected } of views) {
            for (const answer of await answersTo(viewer, event)) {
                expect(guestsOf(answer)).toEqual(expected);
                expect(answer.remainingAttendees).toBe(0);
            }
        }
    });

    // A save sends back the field that was edited and the whole guest list, so what is missing here would be lost.
    test('all of an event the viewer organizes', async () => {
        const guests = crowd(600);
        const event = await ownEvent({ title: HUGE, place: HUGE, guests });

        for (const answer of await answersTo(owner, event)) {
            expect([answer.title, answer.location]).toEqual([HUGE, HUGE]);
            expect(guestsOf(answer)).toEqual(guests);
        }
    });

    async function deviceCopy(inCalendar: string, uri: string) {
        const got = await davRequest('GET', `/dav/calendars/${owner.id}/${inCalendar}/${uri}`, { email: owner.email });
        expect(got.status).toBe(200);
        const bytes = await got.bytes();
        expect(got.headers.get('ETag')).toBe(`"${computeResourceEtag(bytes)}"`);
        return new TextDecoder()
            .decode(bytes)
            .replace(/\r\n[ \t]/g, '')
            .split('\r\n');
    }

    test('an answer, a reminder and a move of an invitation leave a device the whole event', async () => {
        const event = await invited({ title: HUGE, guests: [...crowd(599), owner.email] });
        const url = `${eventsUrl(owner, calendarId)}/${event.id}`;
        const { id: targetCalendarId } = await calendar.createCalendar({ name: 'Elsewhere' });
        const reminders = [{ type: 'notification', minutes: 25 }];

        await assertJson(await call(owner, 'PUT', `${url}/rsvp`, { status: 'accepted' }));
        const [shown] = await answersTo(owner, event);
        await assertJson(await call(owner, 'PUT', url, { etag: shown.etag, data: { ...shown.data, reminders } }));
        await assertJson(await call(owner, 'PUT', `${url}/move`, { targetCalendarId }));

        const lines = await deviceCopy(targetCalendarId, event.uri);
        const guests = lines.filter((line) => line.startsWith('ATTENDEE'));
        expect(guests).toHaveLength(600);
        expect(findOrFail(guests, (line) => line.endsWith(owner.email))).toContain('PARTSTAT=ACCEPTED');
        expect(lines).toContain('TRIGGER:-PT25M');
        expect(lines.find((line) => line.startsWith('SUMMARY'))?.length).toBe('SUMMARY:'.length + HUGE.length);
    });
});
