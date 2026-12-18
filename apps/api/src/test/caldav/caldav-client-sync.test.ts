import { beforeAll, describe, expect, test } from 'bun:test';
import type { CalendarEvent, CalendarEventOccurrence } from '@workspace/lib/types/calendar';
import type { Calendar } from '../../lib/calendar/calendar';
import { getHome } from '../../lib/home/get-home';
import type { ParsedEvent } from '../../lib/ical/ical-parse';
import { receiveMailed } from '../calendar-test-helpers';
import { davRequest } from '../dav-test-helpers';
import { testRef } from '../reference-test-helpers';
import type { TestUser } from '../setup';
import { assertJson, call, findOrFail, getTestContext, present } from '../setup';

// Real clients PUT the resources the web app made, and do not send a STATUS:CANCELLED override back: a deleted
// occurrence has to be served as an EXDATE on the master.
describe('CalDAV client sync on web-created events', () => {
    let alice: TestUser;
    let calendar: Calendar;
    let calendarId: string;

    beforeAll(async () => {
        alice = (await getTestContext()).alice.user;
        calendar = (await getHome(alice.id)).calendar;
        calendarId = findOrFail(await calendar.getCalendars(), (c) => c.isDefault).id;
    });

    const dav = (method: string, uri: string, body?: string, headers: Record<string, string> = {}) =>
        davRequest(method, `/dav/calendars/${alice.id}/${calendarId}/${uri}`, { email: alice.email, headers, body });

    const davPut = (uri: string, body: string, headers: Record<string, string> = {}) =>
        dav('PUT', uri, body, { 'Content-Type': 'text/calendar; charset=utf-8', ...headers });

    async function davGet(uri: string): Promise<{ ics: string; etag: string }> {
        const res = await dav('GET', uri);
        expect(res.status).toBe(200);
        return { ics: await res.text(), etag: present(res.headers.get('ETag'), 'the etag') };
    }

    const reportSince = (token: string) =>
        dav(
            'REPORT',
            '',
            `<?xml version="1.0" encoding="utf-8"?>
<D:sync-collection xmlns:D="DAV:">
  <D:sync-token>${token}</D:sync-token>
  <D:prop><D:getetag/></D:prop>
</D:sync-collection>`,
            { 'Content-Type': 'application/xml' },
        );

    async function davSync(token = ''): Promise<string> {
        const res = await reportSince(token);
        expect(res.status).toBe(207);
        return res.text();
    }

    const syncToken = async (): Promise<string> =>
        present((await davSync()).match(/<D:sync-token>([^<]+)<\/D:sync-token>/)?.[1], 'a sync token');

    async function occurrenceDays(uid: string, fromIso: string, toIso: string): Promise<string[]> {
        const [from, to] = [Date.parse(fromIso) / 1000, Date.parse(toIso) / 1000];
        const res = await call(alice, 'GET', `/calendar/${alice.id}/event-range/${from}/${to}`);
        const occurrences = await assertJson<CalendarEventOccurrence[]>(res);
        return occurrences.filter((o) => o.uid === uid).map((o) => o.startTime.toISOString().slice(0, 10));
    }

    // Half an hour at noon in Amsterdam, every week unless the body says otherwise.
    async function createWebEvent(day: string, body: object): Promise<CalendarEvent> {
        const res = await call(alice, 'POST', `/calendar/${alice.id}/calendars/${calendarId}/events`, {
            startTime: `${day}T10:00:00.000Z`,
            endTime: `${day}T10:30:00.000Z`,
            allDay: false,
            timezone: 'Europe/Amsterdam',
            rrule: 'FREQ=WEEKLY',
            ...body,
        });
        return assertJson<CalendarEvent>(res);
    }

    test('web move-one-occurrence serializes a linked override', async () => {
        const ev = await createWebEvent('2026-07-06', { title: 'Weekly standup' });

        // The web "edit this occurrence" flow: a new event with parentEventId + recurrenceDate.
        await createWebEvent('2026-07-14', {
            title: 'Weekly standup',
            rrule: null,
            parentEventId: ev.id,
            recurrenceDate: '2026-07-13',
        });

        const { ics } = await davGet(ev.uri);
        expect(ics.split('BEGIN:VEVENT')).toHaveLength(3);
        // The rid must name the ORIGINAL slot (Monday 12:00 Amsterdam), not the moved time —
        // an unlinked rid makes clients render the original occurrence too.
        expect(ics.match(/RECURRENCE-ID[^\r\n]*/g)).toEqual(['RECURRENCE-ID;TZID=Europe/Amsterdam:20260713T120000']);
        expect(ics).toContain('DTSTART;TZID=Europe/Amsterdam:20260714T120000');
    });

    test('EXDATE added by a client PUT to an existing event cancels the occurrence', async () => {
        const ev = await createWebEvent('2026-08-03', { title: 'Weekly sync' });

        const { ics, etag } = await davGet(ev.uri);
        // Inject into the VEVENT's RRULE — the VTIMEZONE also carries RRULE lines, so a naive
        // first-match injection would land inside the VTIMEZONE and be ignored.
        const withExdate = ics.replace(
            'RRULE:FREQ=WEEKLY',
            'RRULE:FREQ=WEEKLY\r\nEXDATE;TZID=Europe/Amsterdam:20260810T120000',
        );
        expect(withExdate).not.toBe(ics);
        expect((await davPut(ev.uri, withExdate, { 'If-Match': etag })).status).toBe(204);

        expect(await occurrenceDays(ev.uid, '2026-08-01T00:00:00Z', '2026-08-31T00:00:00Z')).toEqual([
            '2026-08-03',
            '2026-08-17',
            '2026-08-24',
        ]);
    });

    test('web-deleted occurrence survives a client re-PUT that omits cancelled overrides', async () => {
        const ev = await createWebEvent('2026-09-07', { title: 'Weekly review' });
        const september = () => occurrenceDays(ev.uid, '2026-09-01T00:00:00Z', '2026-09-30T00:00:00Z');
        expect(await september()).toEqual(['2026-09-07', '2026-09-14', '2026-09-21', '2026-09-28']);

        // The web "delete this occurrence" owner flow: a canceled exception row.
        await createWebEvent('2026-09-14', {
            title: 'Weekly review',
            rrule: null,
            timezone: null,
            parentEventId: ev.id,
            recurrenceDate: '2026-09-14',
            status: 'cancelled',
        });
        expect(await september()).toEqual(['2026-09-07', '2026-09-21', '2026-09-28']);

        // Served as an override, the deletion would be gone with the client's next PUT, which replaces the whole
        // resource. As an EXDATE the client sends it back.
        const { ics, etag } = await davGet(ev.uri);
        expect(ics).toContain('EXDATE;TZID=Europe/Amsterdam:20260914T120000');
        expect(ics).not.toContain('STATUS:CANCELLED');
        expect(ics.split('BEGIN:VEVENT')).toHaveLength(2);

        expect((await davPut(ev.uri, ics, { 'If-Match': etag })).status).toBe(204);
        expect(await september()).toEqual(['2026-09-07', '2026-09-21', '2026-09-28']);
    });

    test('delete-then-recreate emits a single href in one sync response (no 200 + 404 duplicate)', async () => {
        const uid = crypto.randomUUID();
        const uri = `${uid}.ics`;
        const ics = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'BEGIN:VEVENT',
            `UID:${uid}`,
            'SUMMARY:Recreate Me',
            'DTSTART:20261101T090000Z',
            'DTEND:20261101T100000Z',
            'END:VEVENT',
            'END:VCALENDAR',
        ].join('\r\n');
        expect((await davPut(uri, ics)).status).toBe(201);

        // The token of before the delete: the tombstone and the event made again are both after it, so the href
        // could come back as both a 200 (changed) and a 404 (deleted).
        const token = await syncToken();
        expect((await dav('DELETE', uri)).status).toBe(204);
        expect((await davPut(uri, ics)).status).toBe(201);

        const xml = await davSync(token);
        expect(xml.split(uri)).toHaveLength(2);
        expect(xml).not.toContain('404 Not Found');
    });

    test('a sync token ahead of the calendar ctag is refused, never answered with an empty delta', async () => {
        // A post-restore client presents a token minted against a higher ctag; an empty delta plus a LOWER
        // token would stall it forever, so the guard must refuse like a malformed token does.
        const { syncGen, ctag } = present(await calendar.getCollection(calendarId), 'the collection');
        expect(await syncToken()).toBe(`urn:eigen:sync:${syncGen}-${ctag}`);

        const res = await reportSince(`urn:eigen:sync:${syncGen}-${ctag + 1}`);
        expect(res.status).toBe(403);
        expect(await res.text()).toContain('valid-sync-token');
    });

    // A CalDAV client learns of a change from the change tag alone.
    describe('an invitation writer moves the change tag', () => {
        const ORGANIZER = 'l43.organizer@external.com';

        const request = (uid: string, rrule: string | null, sequence = 0): ParsedEvent => ({
            uid,
            title: 'Linked series',
            description: null,
            location: null,
            startTime: new Date('2026-05-04T09:00:00Z'),
            endTime: new Date('2026-05-04T10:00:00Z'),
            allDay: false,
            rrule,
            timezone: null,
            status: 'confirmed',
            sequence,
            dtstamp: null,
            recurrenceDate: null,
            recurrenceId: null,
            data: {
                organizer: { email: ORGANIZER, name: 'Org' },
                attendees: [{ email: alice.email, status: 'pending', role: 'required' }],
            },
        });

        async function seedInvitation(rrule: string | null): Promise<{ uid: string; uri: string; eventId: string }> {
            const uid = `${crypto.randomUUID()}@external.com`;
            await receiveMailed(calendar, request(uid, rrule), ORGANIZER);
            const { uri } = findOrFail(await calendar.listResources(calendarId), (r) => r.uid === uid);
            const { id } = findOrFail(await calendar.getEventsByUid(uid), (e) => !e.parentEventId);
            return { uid, uri, eventId: id };
        }

        const answerOccurrence = (eventId: string, status: 'accepted' | 'tentative') =>
            calendar.receiveRsvpForOccurrence(eventId, { email: alice.email }, status, {
                recurrenceDate: '2026-05-11',
                recurrenceId: null,
            });

        test("an organizer's update reaches the client", async () => {
            const { uid, uri } = await seedInvitation(null);
            const before = await syncToken();

            await receiveMailed(
                calendar,
                {
                    ...request(uid, null, 1),
                    title: 'Linked series (moved)',
                    startTime: new Date('2026-05-04T11:00:00Z'),
                    endTime: new Date('2026-05-04T12:00:00Z'),
                },
                ORGANIZER,
            );

            expect(await davSync(before)).toContain(uri);
            const { ics } = await davGet(uri);
            expect(ics).toContain('SUMMARY:Linked series (moved)');
            expect(ics).toContain('DTSTART:20260504T110000Z');
        });

        test('a PARTSTAT change reaches the client, under a new etag', async () => {
            const { uri, eventId } = await seedInvitation(null);
            const { ics, etag } = await davGet(uri);
            expect(ics).not.toContain('PARTSTAT=ACCEPTED');
            const before = await syncToken();

            await calendar.receiveAttendeeStatus(eventId, { email: alice.email }, 'accepted');

            expect(await davSync(before)).toContain(uri);
            const answered = await davGet(uri);
            expect(answered.ics).toContain('PARTSTAT=ACCEPTED');
            expect(answered.etag).not.toBe(etag);
        });

        test('an occurrence RSVP on an existing exception reaches the client', async () => {
            const { uri, eventId } = await seedInvitation('FREQ=WEEKLY;COUNT=5');
            // The first RSVP writes the exception; the second moves the PARTSTAT on the one that exists.
            await answerOccurrence(eventId, 'accepted');
            const before = await syncToken();

            await answerOccurrence(eventId, 'tentative');

            expect(await davSync(before)).toContain(uri);
            expect((await davGet(uri)).ics).toContain('PARTSTAT=TENTATIVE');
        });

        test('declining this-and-following reaches the client', async () => {
            const { uid, uri, eventId } = await seedInvitation('FREQ=WEEKLY;COUNT=5');
            const before = await syncToken();

            const path = `/calendar/${alice.id}/calendars/${calendarId}/events/${eventId}/rsvp`;
            const res = await call(alice, 'PUT', path, {
                status: 'declined',
                scope: 'this-and-following',
                recurrenceDate: '2026-05-18',
                remove: true,
            });
            expect(res.status).toBe(200);

            expect(await davSync(before)).toContain(uri);
            expect((await davGet(uri)).ics).toContain('UNTIL=');
            expect(await occurrenceDays(uid, '2026-05-01T00:00:00Z', '2026-07-01T00:00:00Z')).toEqual([
                '2026-05-04',
                '2026-05-11',
            ]);
        });

        test('a cancelled invitation leaves one tombstone and no orphan rows', async () => {
            const { uid, uri, eventId } = await seedInvitation('FREQ=WEEKLY;COUNT=5');
            await answerOccurrence(eventId, 'accepted');
            expect(await calendar.getEventsByUid(uid)).toHaveLength(2);
            const before = await syncToken();

            await calendar.removeInvitation(uid, testRef(ORGANIZER));

            const xml = await davSync(before);
            expect(xml.split(uri)).toHaveLength(2);
            expect(xml.match(/404 Not Found/g)).toHaveLength(1);
            // The exception row went with its master's file: no row survives the resource it came from.
            expect(await calendar.getEventsByUid(uid)).toEqual([]);
        });
    });

    test('client drag of a simple event (If-Match PUT of served bytes) sticks', async () => {
        const ev = await createWebEvent('2026-07-20', { title: 'Dentist', rrule: null });

        const { ics, etag } = await davGet(ev.uri);
        const moved = ics.replace(/20260720T/g, '20260721T');
        expect((await davPut(ev.uri, moved, { 'If-Match': etag })).status).toBe(204);

        expect(await occurrenceDays(ev.uid, '2026-07-19T00:00:00Z', '2026-07-23T00:00:00Z')).toEqual(['2026-07-21']);
    });
});
