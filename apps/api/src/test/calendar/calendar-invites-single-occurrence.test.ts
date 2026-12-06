// A guest invited to ONE occurrence of a series they do not hold: the message names the series plus the
// occurrence key, and the guest has no copy of that series to hang an exception on, so the occurrence
// files as a standalone event of its own. Later messages about that same occurrence — a move, a
// cancellation — find it, and an invitation to the whole series replaces it instead of twinning it.
import { beforeAll, describe, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import type { CalendarEvent, CalendarEventOccurrence, CalendarItem } from '@workspace/lib/types/calendar';
import { getHome } from '../../lib/home';
import { parseIcs } from '../../lib/ical';
import type { ParsedEvent } from '../../lib/ical/ical-parse';
import { makeSyntheticUser } from '../../lib/user';
import { CALENDAR_TEST_ROOT, makeCalendar, receiveMailed, storedEvents } from '../calendar-test-helpers';
import { davRequest } from '../dav-test-helpers';
import { vcal } from '../ics-test-helpers';
import { testRef } from '../reference-test-helpers';
import type { TestContext } from '../setup';
import { assertJson, authedRequest, eventually, findOrFail, getTestContext } from '../setup';

const SERIES_START = '2028-03-06T09:00:00Z';
const SERIES_END = '2028-03-06T10:00:00Z';
const HOUR = 3600_000;
const TZ = 'Europe/Amsterdam';

describe('An invitation to one occurrence of a series the guest does not hold', () => {
    let ctx: TestContext;
    let aliceCalendarId: string;
    let bobCalendarId: string;

    beforeAll(async () => {
        rmSync(CALENDAR_TEST_ROOT, { recursive: true, force: true });
        ctx = await getTestContext();
        aliceCalendarId = findOrFail(
            await assertJson<CalendarItem[]>(
                await authedRequest(ctx.alice.user.sessionToken, `/calendar/${ctx.alice.user.id}/calendars`),
            ),
            (c) => c.isDefault,
        ).id;
        bobCalendarId = findOrFail(
            await assertJson<CalendarItem[]>(
                await authedRequest(ctx.bob.user.sessionToken, `/calendar/${ctx.bob.user.id}/calendars`),
            ),
            (c) => c.isDefault,
        ).id;
    });

    const guests = () => [{ email: ctx.bob.user.email, name: 'Bob', status: 'pending' as const, role: 'required' }];

    // A series Bob is not invited to, so his Home holds nothing under its UID.
    async function createSeries(title: string): Promise<CalendarEvent> {
        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/calendar/${ctx.alice.user.id}/calendars/${aliceCalendarId}/events`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    title,
                    startTime: SERIES_START,
                    endTime: SERIES_END,
                    allDay: false,
                    rrule: 'FREQ=WEEKLY;COUNT=4',
                    timezone: TZ,
                }),
            },
        );
        return assertJson<CalendarEvent>(res);
    }

    async function editOccurrence(
        masterId: string,
        recurrenceDate: string,
        overrides: Record<string, unknown>,
    ): Promise<CalendarEvent> {
        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/calendar/${ctx.alice.user.id}/calendars/${aliceCalendarId}/events`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    startTime: `${recurrenceDate}T09:00:00Z`,
                    endTime: `${recurrenceDate}T10:00:00Z`,
                    allDay: false,
                    rrule: null,
                    timezone: TZ,
                    parentEventId: masterId,
                    recurrenceDate,
                    data: { attendees: guests() },
                    ...overrides,
                }),
            },
        );
        return assertJson<CalendarEvent>(res);
    }

    async function occurrencesOf(token: string, ownerId: string, uid: string): Promise<CalendarEventOccurrence[]> {
        const from = Math.floor(Date.parse('2028-02-01T00:00:00Z') / 1000);
        const to = Math.floor(Date.parse('2028-05-01T00:00:00Z') / 1000);
        const all = await assertJson<CalendarEventOccurrence[]>(
            await authedRequest(token, `/calendar/${ownerId}/event-range/${from}/${to}`),
        );
        return all.filter((e) => e.uid === uid).sort((a, b) => a.occurrenceDate.localeCompare(b.occurrenceDate));
    }

    const bobOccurrences = (uid: string) => occurrencesOf(ctx.bob.user.sessionToken, ctx.bob.user.id, uid);
    const aliceOccurrences = (uid: string) => occurrencesOf(ctx.alice.user.sessionToken, ctx.alice.user.id, uid);

    function untilAlice(uid: string, predicate: (occurrence: CalendarEventOccurrence) => boolean) {
        return eventually(async () => {
            const one = (await aliceOccurrences(uid)).find((e) => e.occurrenceDate === TARGET);
            return one && predicate(one) ? one : undefined;
        }, "the guest's answer to reach Alice's override");
    }

    function untilBob(uid: string, predicate: (occurrences: CalendarEventOccurrence[]) => boolean) {
        return eventually(async () => {
            const occurrences = await bobOccurrences(uid);
            return predicate(occurrences) ? occurrences : undefined;
        }, "the organizer's message to reach Bob's calendar");
    }

    // Bob's stored resource, read the way a CalDAV client reads it.
    async function bobStored(uid: string) {
        const home = await getHome(ctx.bob.user.id);
        const resource = findOrFail(await home.calendar.listResources(bobCalendarId), (r) => r.uid === uid);
        const res = await davRequest('GET', `/dav/calendars/${ctx.bob.user.id}/${bobCalendarId}/${resource.uri}`, {
            email: ctx.bob.user.email,
        });
        expect(res.status).toBe(200);
        return parseIcs(await res.text()).events;
    }

    // The second Monday of the series, the occurrence every test below invites Bob to.
    const TARGET = '2028-03-13';

    test('the guest sees the occurrence they were invited to', async () => {
        const series = await createSeries('Single Occurrence Visible');

        await editOccurrence(series.id, TARGET, { title: 'Just This One' });

        const occurrences = await untilBob(series.uid, (occ) => occ.length > 0);
        expect(occurrences).toHaveLength(1);
        expect(occurrences[0].title).toBe('Just This One');
        expect(occurrences[0].occurrenceDate).toBe(TARGET);
        expect(occurrences[0].rrule).toBeNull();

        const stored = await bobStored(series.uid);
        expect(stored).toHaveLength(1);
        expect(stored[0].title).toBe('Just This One');
    });

    test("the organizer's move of that occurrence moves the guest's copy", async () => {
        const series = await createSeries('Single Occurrence Move');
        await editOccurrence(series.id, TARGET, { title: 'Before The Move' });
        await untilBob(series.uid, (occ) => occ.length === 1);

        const movedStart = new Date(Date.parse(`${TARGET}T09:00:00Z`) + HOUR);
        await editOccurrence(series.id, TARGET, {
            title: 'After The Move',
            startTime: movedStart,
            endTime: new Date(movedStart.getTime() + HOUR),
        });

        const occurrences = await untilBob(series.uid, (occ) => occ.some((e) => e.title === 'After The Move'));
        expect(occurrences).toHaveLength(1);
        expect(new Date(occurrences[0].startTime).toISOString()).toBe(movedStart.toISOString());

        const stored = await bobStored(series.uid);
        expect(stored).toHaveLength(1);
        expect(stored[0].title).toBe('After The Move');
        expect(stored[0].startTime.toISOString()).toBe(movedStart.toISOString());
    });

    test("a copy of a moved occurrence names the organizer's original slot", async () => {
        const series = await createSeries('Single Occurrence Moved Away');

        await editOccurrence(series.id, TARGET, {
            title: 'Moved A Day Later',
            startTime: '2028-03-14T14:00:00Z',
            endTime: '2028-03-14T15:00:00Z',
        });

        await untilBob(series.uid, (occ) => occ.length === 1);
        const home = await getHome(ctx.bob.user.id);
        const resource = findOrFail(await home.calendar.listResources(bobCalendarId), (r) => r.uid === series.uid);
        const res = await davRequest('GET', `/dav/calendars/${ctx.bob.user.id}/${bobCalendarId}/${resource.uri}`, {
            email: ctx.bob.user.email,
        });
        expect(await res.text()).toContain('RECURRENCE-ID;TZID=Europe/Amsterdam:20280313T100000\r\n');
    });

    test('a copy of a date moved into another zone keeps the series zone, its answer and its updates', async () => {
        // 00:30 on Mondays in Amsterdam, which is Sunday evening in New York.
        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/calendar/${ctx.alice.user.id}/calendars/${aliceCalendarId}/events`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    title: 'Near Midnight',
                    startTime: '2028-03-05T23:30:00Z',
                    endTime: '2028-03-06T00:30:00Z',
                    allDay: false,
                    rrule: 'FREQ=WEEKLY;COUNT=4',
                    timezone: TZ,
                }),
            },
        );
        const series = await assertJson<CalendarEvent>(res);
        const inNewYork = { startTime: '2028-03-14T14:00:00Z', endTime: '2028-03-14T15:00:00Z' };
        await editOccurrence(series.id, TARGET, {
            title: 'Moved To New York',
            timezone: 'America/New_York',
            ...inNewYork,
        });
        const copy = await untilBob(series.uid, (occ) => occ.length === 1);

        const home = await getHome(ctx.bob.user.id);
        const resource = findOrFail(await home.calendar.listResources(bobCalendarId), (r) => r.uid === series.uid);
        const stored = await davRequest('GET', `/dav/calendars/${ctx.bob.user.id}/${bobCalendarId}/${resource.uri}`, {
            email: ctx.bob.user.email,
        });
        expect(await stored.text()).toContain('RECURRENCE-ID;TZID=Europe/Amsterdam:20280313T003000\r\n');

        await authedRequest(
            ctx.bob.user.sessionToken,
            `/calendar/${ctx.bob.user.id}/calendars/${bobCalendarId}/events/${copy[0].id}/rsvp`,
            {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ status: 'accepted' }),
            },
        );
        await untilAlice(series.uid, (e) => e.data?.attendees?.[0]?.status === 'accepted');

        await editOccurrence(series.id, TARGET, { title: 'Renamed', timezone: 'America/New_York', ...inNewYork });
        const renamed = await untilBob(series.uid, (occ) => occ.some((e) => e.title === 'Renamed'));
        expect(renamed.map((e) => e.title)).toEqual(['Renamed']);
    });

    test('a copy of a date of a series kept in UTC keys on its UTC date, its answer and its updates', async () => {
        // 23:30 UTC on Mondays, a series stored with no zone, as a CalDAV client can write it.
        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/calendar/${ctx.alice.user.id}/calendars/${aliceCalendarId}/events`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    title: 'UTC Late',
                    startTime: '2028-03-06T23:30:00Z',
                    endTime: '2028-03-07T00:30:00Z',
                    allDay: false,
                    rrule: 'FREQ=WEEKLY;COUNT=4',
                    timezone: null,
                }),
            },
        );
        const series = await assertJson<CalendarEvent>(res);
        expect(series.timezone).toBeNull();
        const inAuckland = { startTime: '2028-03-14T01:00:00Z', endTime: '2028-03-14T02:00:00Z' };
        await editOccurrence(series.id, TARGET, {
            title: 'Moved To Auckland',
            timezone: 'Pacific/Auckland',
            ...inAuckland,
        });
        await untilBob(series.uid, (occ) => occ.length === 1);

        const home = await getHome(ctx.bob.user.id);
        const [copy] = await home.calendar.getEventsByUid(series.uid);
        expect(copy.recurrenceDate).toBe(TARGET);
        const resource = findOrFail(await home.calendar.listResources(bobCalendarId), (r) => r.uid === series.uid);
        const stored = await davRequest('GET', `/dav/calendars/${ctx.bob.user.id}/${bobCalendarId}/${resource.uri}`, {
            email: ctx.bob.user.email,
        });
        expect(await stored.text()).toContain('RECURRENCE-ID:20280313T233000Z\r\n');

        await authedRequest(
            ctx.bob.user.sessionToken,
            `/calendar/${ctx.bob.user.id}/calendars/${bobCalendarId}/events/${copy.id}/rsvp`,
            {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ status: 'accepted' }),
            },
        );
        await untilAlice(series.uid, (e) => e.data?.attendees?.[0]?.status === 'accepted');

        await editOccurrence(series.id, TARGET, { title: 'Renamed', timezone: 'Pacific/Auckland', ...inAuckland });
        const renamed = await untilBob(series.uid, (occ) => occ.some((e) => e.title === 'Renamed'));
        expect(renamed.map((e) => e.title)).toEqual(['Renamed']);
    });

    test("the organizer's cancellation of that occurrence takes the guest's copy away", async () => {
        const series = await createSeries('Single Occurrence Cancel');
        await editOccurrence(series.id, TARGET, { title: 'Doomed' });
        await untilBob(series.uid, (occ) => occ.length === 1);

        await editOccurrence(series.id, TARGET, { title: 'Doomed', status: 'cancelled' });

        const occurrences = await untilBob(series.uid, (occ) => occ.length === 0);
        expect(occurrences).toHaveLength(0);
    });

    // The copy IS the occurrence, so the answer it carries is about that occurrence and lands on the
    // organizer's override for it, never on the guestless master.
    test("the guest's answer to the single occurrence reaches the organizer's override", async () => {
        const series = await createSeries('Single Occurrence Accept');
        await editOccurrence(series.id, TARGET, { title: 'Just This One' });
        const copy = await untilBob(series.uid, (occ) => occ.length === 1);

        const res = await authedRequest(
            ctx.bob.user.sessionToken,
            `/calendar/${ctx.bob.user.id}/calendars/${bobCalendarId}/events/${copy[0].id}/rsvp`,
            {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ status: 'accepted' }),
            },
        );
        expect(res.status).toBe(200);

        const answered = await untilAlice(series.uid, (e) => e.data?.attendees?.[0]?.status === 'accepted');
        expect(answered.title).toBe('Just This One');
        // The series itself stays guestless: nothing was said about the other occurrences.
        for (const other of (await aliceOccurrences(series.uid)).filter((e) => e.occurrenceDate !== TARGET)) {
            expect(other.data?.attendees ?? []).toHaveLength(0);
        }
    });

    test("the guest's delete of the single occurrence declines it on the organizer's override", async () => {
        const series = await createSeries('Single Occurrence Decline');
        await editOccurrence(series.id, TARGET, { title: 'Not For Me' });
        const copy = await untilBob(series.uid, (occ) => occ.length === 1);

        const res = await authedRequest(
            ctx.bob.user.sessionToken,
            `/calendar/${ctx.bob.user.id}/calendars/${bobCalendarId}/events/${copy[0].id}`,
            { method: 'DELETE' },
        );
        expect(res.status).toBe(200);

        const answered = await untilAlice(series.uid, (e) => e.data?.attendees?.[0]?.status === 'declined');
        expect(answered.title).toBe('Not For Me');
    });

    test('an invitation to the whole series replaces the single occurrence instead of twinning it', async () => {
        const series = await createSeries('Single Occurrence Then Series');
        await editOccurrence(series.id, TARGET, { title: 'Only This One' });
        await untilBob(series.uid, (occ) => occ.length === 1);

        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/calendar/${ctx.alice.user.id}/calendars/${aliceCalendarId}/events/${series.id}`,
            {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ title: 'Single Occurrence Then Series', data: { attendees: guests() } }),
            },
        );
        expect(res.status).toBe(200);

        const occurrences = await untilBob(
            series.uid,
            (occ) => occ.length === 4 && occ.some((e) => e.title === 'Only This One'),
        );
        // The occurrence the organizer named keeps its own title; the rest follow the series.
        expect(findOrFail(occurrences, (e) => e.occurrenceDate === TARGET).title).toBe('Only This One');
        expect(occurrences.filter((e) => e.title === 'Single Occurrence Then Series')).toHaveLength(3);
        // One resource, not two: the standalone occurrence gave way to the series.
        const home = await getHome(ctx.bob.user.id);
        const resources = (await home.calendar.listResources(bobCalendarId)).filter((r) => r.uid === series.uid);
        expect(resources).toHaveLength(1);
    });

    // A series carries its exceptions with it: a guest handed only the master would render a moved
    // occurrence at its original slot and render one the organizer deleted at all.
    const DROPPED = '2028-03-20';

    async function inviteToSeries(series: CalendarEvent): Promise<void> {
        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/calendar/${ctx.alice.user.id}/calendars/${aliceCalendarId}/events/${series.id}`,
            {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ title: series.title, data: { attendees: guests() } }),
            },
        );
        expect(res.status).toBe(200);
    }

    test('a guest added to the whole series receives its overrides and its exclusions', async () => {
        const series = await createSeries('Series With Exceptions');
        const movedStart = new Date(Date.parse(`${TARGET}T09:00:00Z`) + 2 * HOUR);
        await editOccurrence(series.id, TARGET, {
            title: 'Series With Exceptions',
            startTime: movedStart,
            endTime: new Date(movedStart.getTime() + HOUR),
            data: { attendees: [] },
        });
        await editOccurrence(series.id, DROPPED, {
            title: 'Series With Exceptions',
            status: 'cancelled',
            data: { attendees: [] },
        });

        await inviteToSeries(series);

        const occurrences = await untilBob(
            series.uid,
            (occ) => occ.length === 3 && occ.some((e) => new Date(e.startTime).getTime() === movedStart.getTime()),
        );
        expect(occurrences.map((e) => e.occurrenceDate)).not.toContain(DROPPED);
        expect(findOrFail(occurrences, (e) => e.occurrenceDate === TARGET).title).toBe('Series With Exceptions');

        const stored = await bobStored(series.uid);
        expect(findOrFail(stored, (e) => e.recurrenceDate === TARGET).startTime.toISOString()).toBe(
            movedStart.toISOString(),
        );
        expect(findOrFail(stored, (e) => e.recurrenceDate === DROPPED).status).toBe('cancelled');
    });

    // The organizer's list for that occurrence is authoritative, and the override that follows the series
    // carries it — so the answer the guest already gave to the occurrence stands.
    test('the series invitation keeps the answer the guest gave to the single occurrence', async () => {
        const series = await createSeries('Series After Answer');
        await editOccurrence(series.id, TARGET, { title: 'Answered' });
        const copy = await untilBob(series.uid, (occ) => occ.length === 1);

        const res = await authedRequest(
            ctx.bob.user.sessionToken,
            `/calendar/${ctx.bob.user.id}/calendars/${bobCalendarId}/events/${copy[0].id}/rsvp`,
            {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ status: 'accepted' }),
            },
        );
        expect(res.status).toBe(200);
        await untilAlice(series.uid, (e) => e.data?.attendees?.[0]?.status === 'accepted');

        await inviteToSeries(series);

        const occurrences = await untilBob(
            series.uid,
            (occ) =>
                occ.length === 4 &&
                occ.find((e) => e.occurrenceDate === TARGET)?.data?.attendees?.[0]?.status === 'accepted',
        );
        expect(findOrFail(occurrences, (e) => e.occurrenceDate === TARGET).title).toBe('Answered');
        expect(occurrences.filter((e) => e.data?.attendees?.[0]?.status === 'pending')).toHaveLength(3);
    });

    // The same message over the other transport: a lone VEVENT with a RECURRENCE-ID for a UID this Home
    // holds nothing under.
    const IMIP_UID = 'single-occurrence@external.com';
    const IMIP_ORG = 'organizer@external.com';

    const imipOccurrence = (summary: string, sequence: number, dtstamp: string, extra: string[] = []): ParsedEvent =>
        parseIcs(
            vcal([
                'BEGIN:VEVENT',
                `UID:${IMIP_UID}`,
                `SUMMARY:${summary}`,
                'RECURRENCE-ID:20280313T090000Z',
                'DTSTART:20280313T110000Z',
                'DTEND:20280313T120000Z',
                `SEQUENCE:${sequence}`,
                `ORGANIZER;CN=Ext Org:mailto:${IMIP_ORG}`,
                'ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:guest@test.local',
                `DTSTAMP:${dtstamp}`,
                ...extra,
                'END:VEVENT',
            ]),
        ).events[0];

    const imipSeries = (summary: string, sequence: number, dtstamp: string, organizer: string[]): ParsedEvent =>
        parseIcs(
            vcal([
                'BEGIN:VEVENT',
                `UID:${IMIP_UID}`,
                `SUMMARY:${summary}`,
                'DTSTART:20280306T090000Z',
                'DTEND:20280306T100000Z',
                'RRULE:FREQ=WEEKLY;COUNT=4',
                `SEQUENCE:${sequence}`,
                ...organizer,
                'ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:guest@test.local',
                `DTSTAMP:${dtstamp}`,
                'END:VEVENT',
            ]),
        ).events[0];

    test('an iMIP REQUEST for one occurrence of an unknown series files a standalone event', async () => {
        const harness = await makeCalendar();
        const calendar = harness.instance;

        await receiveMailed(calendar, imipOccurrence('One Instance Only', 0, '20280301T100000Z'), IMIP_ORG);

        const stored = await calendar.getEventsByUid(IMIP_UID);
        expect(stored).toHaveLength(1);
        expect(stored[0].title).toBe('One Instance Only');
        expect(stored[0].parentEventId).toBeNull();
        expect(stored[0].data?.organizerEventId).toBe(IMIP_UID);
    });

    test('an iMIP REQUEST cancelling the single occurrence cancels the copy', async () => {
        const harness = await makeCalendar();
        const calendar = harness.instance;
        await receiveMailed(calendar, imipOccurrence('One Instance Only', 0, '20280301T100000Z'), IMIP_ORG);

        const cancelled = imipOccurrence('One Instance Only', 1, '20280302T100000Z', ['STATUS:CANCELLED']);
        await receiveMailed(calendar, cancelled, IMIP_ORG);

        const stored = await calendar.getEventsByUid(IMIP_UID);
        expect(stored).toHaveLength(1);
        expect(stored[0].status).toBe('cancelled');
    });

    test('an iMIP REQUEST cancelling another occurrence leaves the single occurrence alone', async () => {
        const harness = await makeCalendar();
        const calendar = harness.instance;
        await receiveMailed(calendar, imipOccurrence('One Instance Only', 0, '20280301T100000Z'), IMIP_ORG);

        const cancelled = imipOccurrence('Another Date', 1, '20280302T100000Z', ['STATUS:CANCELLED']);
        const elsewhere = { ...cancelled, recurrenceDate: '2028-03-20', recurrenceId: null };
        await receiveMailed(calendar, elsewhere, IMIP_ORG);

        const stored = await calendar.getEventsByUid(IMIP_UID);
        expect(stored).toHaveLength(1);
        expect(stored[0].title).toBe('One Instance Only');
        expect(stored[0].status).toBe('confirmed');
    });

    test('an iMIP series REQUEST with no ORGANIZER leaves the single occurrence alone', async () => {
        const harness = await makeCalendar();
        const calendar = harness.instance;
        await receiveMailed(calendar, imipOccurrence('One Instance Only', 0, '20280301T100000Z'), IMIP_ORG);

        await receiveMailed(calendar, imipSeries('Whole Series', 1, '20280302T100000Z', []), IMIP_ORG);

        const stored = await calendar.getEventsByUid(IMIP_UID);
        expect(stored).toHaveLength(1);
        expect(stored[0].title).toBe('One Instance Only');
        expect(stored[0].rrule).toBeNull();
    });

    test('a stale iMIP series REQUEST leaves the newer single occurrence alone', async () => {
        const harness = await makeCalendar();
        const calendar = harness.instance;
        await receiveMailed(calendar, imipOccurrence('One Instance Only', 3, '20280303T100000Z'), IMIP_ORG);

        const organizer = [`ORGANIZER;CN=Ext Org:mailto:${IMIP_ORG}`];
        await receiveMailed(calendar, imipSeries('Stale Series', 1, '20280301T100000Z', organizer), IMIP_ORG);

        const stored = await calendar.getEventsByUid(IMIP_UID);
        expect(stored).toHaveLength(1);
        expect(stored[0].title).toBe('One Instance Only');
        expect(stored[0].rrule).toBeNull();
    });

    test('the series invitation keeps the reminder the guest set on the occurrence', async () => {
        const harness = await makeCalendar();
        const calendar = harness.instance;
        await receiveMailed(calendar, imipOccurrence('One Instance Only', 0, '20280301T100000Z'), IMIP_ORG);
        const occurrenceCopy = (await calendar.getEventsByUid(IMIP_UID))[0];
        await calendar.updateEvent(occurrenceCopy.calendarId, occurrenceCopy.id, {
            data: { ...occurrenceCopy.data, reminders: [{ type: 'notification', minutes: 45 }] },
        });

        const organizer = [`ORGANIZER;CN=Ext Org:mailto:${IMIP_ORG}`];
        await receiveMailed(calendar, imipSeries('Whole Series', 1, '20280302T100000Z', organizer), IMIP_ORG);

        const stored = await calendar.getEventsByUid(IMIP_UID);
        expect(stored).toHaveLength(1);
        expect(stored[0].title).toBe('Whole Series');
        expect(stored[0].data?.reminders).toEqual([{ type: 'notification', minutes: 45 }]);
    });

    test("the series invitation keeps the guest's answer and row for the occurrence they held", async () => {
        const harness = await makeCalendar();
        const calendar = harness.instance;
        const vevent = (lines: string[]) => [
            'BEGIN:VEVENT',
            `UID:${IMIP_UID}`,
            'SEQUENCE:1',
            'DTSTAMP:20280301T100000Z',
            `ORGANIZER;CN=Ext Org:mailto:${IMIP_ORG}`,
            `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${harness.user.email}`,
            ...lines,
            'END:VEVENT',
        ];
        const moved = vevent([
            'SUMMARY:Moved',
            'RECURRENCE-ID:20280313T090000Z',
            'DTSTART:20280313T110000Z',
            'DTEND:20280313T120000Z',
        ]);
        const series = vevent([
            'SUMMARY:Whole Series',
            'DTSTART:20280306T090000Z',
            'DTEND:20280306T100000Z',
            'RRULE:FREQ=WEEKLY;COUNT=4',
        ]);
        await receiveMailed(calendar, parseIcs(vcal(moved)).events[0], IMIP_ORG);
        const [held] = await calendar.getEventsByUid(IMIP_UID);
        await calendar.receiveAttendeeStatus(held.id, { email: harness.user.email }, 'accepted');

        await calendar.receiveRequest(parseIcs(vcal(series, moved)).events, {
            organizerEmail: IMIP_ORG,
            organizerEventId: IMIP_UID,
            organizerUserId: testRef(IMIP_ORG),
            createByUserId: testRef(IMIP_ORG),
        });

        const rows = await calendar.getEventsByUid(IMIP_UID);
        const occurrence = findOrFail(rows, (e) => !!e.parentEventId);
        expect(rows).toHaveLength(2);
        expect(occurrence.id).toBe(held.id);
        expect(occurrence.data?.attendees?.[0]).toMatchObject({ email: harness.user.email, status: 'accepted' });
    });

    // The relay carries the same REQUEST, so it is ordered by the same rule.
    test('a stale relayed series invitation leaves the newer single occurrence alone', async () => {
        const harness = await makeCalendar();
        const calendar = harness.instance;
        const link = {
            organizerEmail: IMIP_ORG,
            organizerEventId: 'organizer-event',
            organizerUserId: testRef('OrganizerHome0123456789abcdefghi'),
            createByUserId: testRef('OrganizerHome0123456789abcdefghi'),
        };
        const requested = (title: string, sequence: number, dtstamp: string, recurrenceDate: string | null) => ({
            uid: IMIP_UID,
            recurrenceDate,
            recurrenceId: null,
            title,
            description: null,
            location: null,
            startTime: new Date(recurrenceDate ? '2028-03-13T11:00:00Z' : '2028-03-06T09:00:00Z'),
            endTime: new Date(recurrenceDate ? '2028-03-13T12:00:00Z' : '2028-03-06T10:00:00Z'),
            allDay: false,
            rrule: recurrenceDate ? null : 'FREQ=WEEKLY;COUNT=4',
            timezone: null,
            status: 'confirmed' as const,
            sequence,
            dtstamp: new Date(dtstamp),
            data: {
                organizer: { userId: testRef('OrganizerHome0123456789abcdefghi'), email: IMIP_ORG, name: 'Ext Org' },
                attendees: [{ email: 'guest@test.local', status: 'pending' as const, role: 'required' as const }],
            },
        });
        await calendar.receiveRequest([requested('One Instance Only', 3, '2028-03-03T10:00:00Z', '2028-03-13')], link);

        await calendar.receiveRequest([requested('Stale Series', 1, '2028-03-01T10:00:00Z', null)], link);

        const stored = await calendar.getEventsByUid(IMIP_UID);
        expect(stored).toHaveLength(1);
        expect(stored[0].title).toBe('One Instance Only');
        expect(stored[0].rrule).toBeNull();
    });
});

// An organizer who invites a guest to several dates of a series sends one message per date. The guest holds them all
// in one copy with no master, as RFC 6638 shapes an attendee of some instances only.
describe('An invitation to several single dates of one series', () => {
    const UID = 'several-dates@external.com';
    const ORG = 'organizer@external.com';
    const LINK = {
        organizerEmail: ORG,
        organizerEventId: UID,
        organizerUserId: testRef(ORG),
        createByUserId: testRef(ORG),
    };

    const vevent = (guest: string, lines: string[], sequence = 0) => [
        'BEGIN:VEVENT',
        `UID:${UID}`,
        `SEQUENCE:${sequence}`,
        'DTSTAMP:20280301T100000Z',
        `ORGANIZER;CN=Ext Org:mailto:${ORG}`,
        `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${guest}`,
        ...lines,
        'END:VEVENT',
    ];
    // One date of the weekly series, moved two hours later.
    const date = (guest: string, day: string, title: string, sequence = 0, extra: string[] = []) =>
        vevent(
            guest,
            [
                `SUMMARY:${title}`,
                `RECURRENCE-ID:2028${day}T090000Z`,
                `DTSTART:2028${day}T110000Z`,
                `DTEND:2028${day}T120000Z`,
                ...extra,
            ],
            sequence,
        );
    const series = (guest: string) =>
        vevent(guest, [
            'SUMMARY:Whole Series',
            'DTSTART:20280306T090000Z',
            'DTEND:20280306T100000Z',
            'RRULE:FREQ=WEEKLY;COUNT=4',
        ]);

    async function invitedToTwoDates() {
        const harness = await makeCalendar();
        const calendar = harness.instance;
        const id = (await calendar.getCalendars())[0].id;
        const guest = harness.user.email;
        await calendar.receiveRequest(parseIcs(vcal(date(guest, '0313', 'First date'))).events, LINK);
        await calendar.receiveRequest(parseIcs(vcal(date(guest, '0320', 'Second date'))).events, LINK);
        const me = makeSyntheticUser(harness.user.id, harness.user.name, guest);
        const rowOf = (day: string) => findOrFail(storedEvents(calendar, id), (e) => e.recurrenceDate === day);
        return { calendar, id, guest, me, rowOf };
    }

    test('the second date joins the first in one copy, each at its own time', async () => {
        const { calendar, id } = await invitedToTwoDates();

        expect(await calendar.listResources(id)).toHaveLength(1);
        const rows = storedEvents(calendar, id).sort((a, b) => a.startTime.getTime() - b.startTime.getTime());
        expect(rows.map((e) => [e.recurrenceDate, e.title, e.parentEventId, e.startTime.toISOString()])).toEqual([
            ['2028-03-13', 'First date', null, '2028-03-13T11:00:00.000Z'],
            ['2028-03-20', 'Second date', null, '2028-03-20T11:00:00.000Z'],
        ]);
        const range = await calendar.getEventsInRange(new Date('2028-03-01'), new Date('2028-04-01'));
        expect(range.map((occurrence) => occurrence.occurrenceDate).sort()).toEqual(['2028-03-13', '2028-03-20']);
    });

    test('each date is answered and cancelled on its own', async () => {
        const { calendar, guest, me, rowOf } = await invitedToTwoDates();

        await calendar.rsvp(rowOf('2028-03-13').id, me, { status: 'accepted' });
        expect(rowOf('2028-03-13').data?.attendees?.[0]).toMatchObject({ email: guest, status: 'accepted' });
        expect(rowOf('2028-03-20').data?.attendees?.[0]).toMatchObject({ email: guest, status: 'pending' });

        const occurrence = {
            recurrenceDate: '2028-03-13',
            recurrenceId: null,
            sequence: 1,
            dtstamp: new Date('2028-03-02T10:00:00Z'),
        };
        await calendar.cancelInvitationOccurrence(UID, LINK.organizerUserId, occurrence);
        expect((await calendar.getEventsByUid(UID)).map((e) => e.recurrenceDate)).toEqual(['2028-03-20']);

        const cancelled = date(guest, '0320', 'Second date', 1, ['STATUS:CANCELLED']);
        await calendar.receiveRequest(parseIcs(vcal(cancelled)).events, LINK);
        expect((await calendar.getEventsByUid(UID)).map((e) => [e.recurrenceDate, e.status])).toEqual([
            ['2028-03-20', 'cancelled'],
        ]);
    });

    test("the guest's delete of one date leaves the other", async () => {
        const { calendar, id, me, rowOf } = await invitedToTwoDates();

        await calendar.deleteEvent(id, rowOf('2028-03-13').id, me);

        expect((await calendar.getEventsByUid(UID)).map((e) => e.recurrenceDate)).toEqual(['2028-03-20']);
    });

    test("the guest's delete of the last date takes the copy with it", async () => {
        const { calendar, id, me, rowOf } = await invitedToTwoDates();

        await calendar.deleteEvent(id, rowOf('2028-03-13').id, me);
        await calendar.deleteEvent(id, rowOf('2028-03-20').id, me);

        expect(await calendar.listResources(id)).toHaveLength(0);
    });

    test('a date delivered again moves no ctag', async () => {
        const { calendar, id, guest } = await invitedToTwoDates();
        const ctag = (await calendar.getCollection(id))?.ctag;

        await calendar.receiveRequest(parseIcs(vcal(date(guest, '0320', 'Second date'))).events, LINK);

        expect((await calendar.getCollection(id))?.ctag).toBe(ctag);
    });

    // A CalDAV client reads the copy, sets a reminder on the second date and puts the file back.
    test('a GET, a PUT back and a REPORT keep both dates and their rows', async () => {
        const { calendar, id, rowOf } = await invitedToTwoDates();
        const ids = [rowOf('2028-03-13').id, rowOf('2028-03-20').id];
        const [{ uri }] = await calendar.listResources(id);
        const served = await calendar.getResource(id, uri);
        if (!served) throw new Error('the copy has no stored bytes');
        const alarm = 'BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT30M\r\nDESCRIPTION:Reminder\r\nEND:VALARM\r\n';
        const body = new TextDecoder()
            .decode(served.bytes)
            .replace(/(SUMMARY:Second date[\s\S]*?)END:VEVENT/, `$1${alarm}END:VEVENT`);

        const put = await calendar.putResource(id, uri, body, { ifMatch: `"${served.etag}"`, ifNoneMatch: null });

        expect(put.ok).toBe(true);
        const reported = await calendar.getResourcesInRange(id, new Date('2028-03-01'), new Date('2028-04-01'));
        expect(reported.map((resource) => resource.uri)).toEqual([uri]);
        expect([rowOf('2028-03-13').id, rowOf('2028-03-20').id]).toEqual(ids);
        expect(rowOf('2028-03-13').data?.reminders).toBeUndefined();
        expect(rowOf('2028-03-20').data?.reminders).toEqual([{ type: 'notification', minutes: 30 }]);
    });

    test('a whole-series message replaces the copy, and each date keeps its row and answer', async () => {
        const { calendar, id, guest, me, rowOf } = await invitedToTwoDates();
        const [first, second] = [rowOf('2028-03-13'), rowOf('2028-03-20')];
        await calendar.rsvp(second.id, me, { status: 'accepted' });

        const whole = vcal(series(guest), date(guest, '0313', 'First date'), date(guest, '0320', 'Second date'));
        await calendar.receiveRequest(parseIcs(whole).events, LINK);

        expect(await calendar.listResources(id)).toHaveLength(1);
        const rows = await calendar.getEventsByUid(UID);
        expect(rows).toHaveLength(3);
        expect(findOrFail(rows, (e) => !e.parentEventId).rrule).toContain('FREQ=WEEKLY');
        expect(rowOf('2028-03-13').id).toBe(first.id);
        expect(rowOf('2028-03-20')).toMatchObject({ id: second.id, parentEventId: expect.any(String) });
        expect(rowOf('2028-03-20').data?.attendees?.[0]).toMatchObject({ email: guest, status: 'accepted' });
        const range = await calendar.getEventsInRange(new Date('2028-03-01'), new Date('2028-04-01'));
        expect(range).toHaveLength(4);
    });

    // The series is at 00:30 on Mondays in Amsterdam, so the date's UTC RECURRENCE-ID falls on the Sunday before.
    test('a whole-series message in another zone than a date was named in keeps that date its row and answer', async () => {
        const harness = await makeCalendar();
        const calendar = harness.instance;
        const id = (await calendar.getCalendars())[0].id;
        const guest = harness.user.email;
        const moved = vevent(guest, [
            'SUMMARY:Moved date',
            'RECURRENCE-ID:20280312T233000Z',
            'DTSTART;TZID=Europe/Amsterdam:20280313T020000',
            'DTEND;TZID=Europe/Amsterdam:20280313T030000',
        ]);
        await calendar.receiveRequest(parseIcs(vcal(moved)).events, LINK);
        const [held] = storedEvents(calendar, id);
        expect(held.recurrenceDate).toBe('2028-03-12');
        await calendar.rsvp(held.id, makeSyntheticUser(harness.user.id, harness.user.name, guest), {
            status: 'accepted',
        });

        const master = vevent(guest, [
            'SUMMARY:Whole Series',
            'DTSTART;TZID=Europe/Amsterdam:20280306T003000',
            'DTEND;TZID=Europe/Amsterdam:20280306T013000',
            'RRULE:FREQ=WEEKLY;COUNT=4',
        ]);
        await calendar.receiveRequest(parseIcs(vcal(master, moved)).events, LINK);

        const date = findOrFail(storedEvents(calendar, id), (e) => !!e.parentEventId);
        expect(date).toMatchObject({ id: held.id, recurrenceDate: '2028-03-13' });
        expect(date.data?.attendees?.[0]).toMatchObject({ email: guest, status: 'accepted' });
    });

    // A date the series doesn't list is an unmoved occurrence of it, so its answer stays with that date.
    test("a whole-series message that lists no date takes neither date's row nor answer", async () => {
        const { calendar, guest, me, rowOf } = await invitedToTwoDates();
        const held = [rowOf('2028-03-13').id, rowOf('2028-03-20').id];
        await calendar.rsvp(held[0], me, { status: 'accepted' });

        await calendar.receiveRequest(parseIcs(vcal(series(guest))).events, LINK);

        const [master] = await calendar.getEventsByUid(UID);
        expect(master.rrule).toContain('FREQ=WEEKLY');
        expect(held).not.toContain(master.id);
        expect(master.data?.attendees?.[0]).toMatchObject({ email: guest, status: 'pending' });
    });
});
