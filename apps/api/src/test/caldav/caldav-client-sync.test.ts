// Client-faithful CalDAV sync flows against WEB-created events (regression net for the
// 2026-07-13 Thunderbird session): real clients PUT to EXISTING resources and do not
// round-trip STATUS:CANCELLED override VEVENTs, so occurrence deletions must be served as
// EXDATE on the master. Sibling nets: caldav-roundtrip.test.ts (client-created series),
// calendar-timezone.test.ts (occurrence keying).
import { beforeAll, describe, expect, test } from 'bun:test';
import type { CalendarEvent, CalendarEventOccurrence } from '@workspace/lib/types/calendar';
import { getHome } from '../../lib/home';
import type { ParsedEvent } from '../../lib/ical/ical-parse';
import { receiveMailed } from '../calendar-test-helpers';
import { basicAuth, davRequest } from '../dav-test-helpers';
import { testRef } from '../reference-test-helpers';
import type { TestContext } from '../setup';
import { app, assertJson, authedRequest, getTestContext } from '../setup';

function epoch(iso: string): number {
    return Math.floor(Date.parse(iso) / 1000);
}

describe('CalDAV client sync on web-created events', () => {
    let ctx: TestContext;
    let userId: string;
    let token: string;
    let calendarId: string;

    const eventPath = (uri: string) => `/dav/calendars/${userId}/${calendarId}/${uri}`;

    async function davPut(uri: string, body: string, ifMatch?: string): Promise<Response> {
        return davRequest('PUT', eventPath(uri), {
            email: ctx.alice.user.email,
            headers: {
                'Content-Type': 'text/calendar; charset=utf-8',
                ...(ifMatch ? { 'If-Match': ifMatch } : {}),
            },
            body,
        });
    }

    async function davSync(token?: string): Promise<string> {
        const tokenEl = token ? `<D:sync-token>${token}</D:sync-token>` : '<D:sync-token/>';
        const body = `<?xml version="1.0" encoding="utf-8"?>
<D:sync-collection xmlns:D="DAV:">
  ${tokenEl}
  <D:prop><D:getetag/></D:prop>
</D:sync-collection>`;
        const res = await davRequest('REPORT', `/dav/calendars/${userId}/${calendarId}/`, {
            email: ctx.alice.user.email,
            headers: { 'Content-Type': 'application/xml' },
            body,
        });
        expect(res.status).toBe(207);
        return res.text();
    }

    async function davGet(uri: string): Promise<{ ics: string; etag: string | null }> {
        const res = await davRequest('GET', eventPath(uri), { email: ctx.alice.user.email });
        expect(res.status).toBe(200);
        return { ics: await res.text(), etag: res.headers.get('ETag') };
    }

    async function occurrenceDays(uid: string, fromIso: string, toIso: string): Promise<string[]> {
        const res = await authedRequest(token, `/calendar/${userId}/event-range/${epoch(fromIso)}/${epoch(toIso)}`);
        const occ = await assertJson<CalendarEventOccurrence[]>(res);
        return occ.filter((o) => o.uid === uid).map((o) => new Date(o.startTime).toISOString().slice(0, 10));
    }

    async function createWebEvent(body: Record<string, unknown>): Promise<CalendarEvent> {
        const res = await authedRequest(token, `/calendar/${userId}/calendars/${calendarId}/events`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        return assertJson<CalendarEvent>(res);
    }

    beforeAll(async () => {
        ctx = await getTestContext();
        userId = ctx.alice.user.id;
        token = ctx.alice.user.sessionToken;
        const res = await app.handle(
            new Request(`http://localhost/dav/calendars/${userId}/`, {
                method: 'PROPFIND',
                headers: { Authorization: basicAuth(ctx.alice.user.email), Depth: '1' },
            }),
        );
        const xml = await res.text();
        const ids = [...xml.matchAll(new RegExp(`/dav/calendars/${userId}/([^/<]+)/`, 'g'))]
            .map((m) => m[1])
            .filter(Boolean);
        calendarId = ids[0];
    });

    test('web move-one-occurrence serializes a linked override', async () => {
        const ev = await createWebEvent({
            title: 'Weekly standup',
            startTime: '2026-07-06T10:00:00.000Z',
            endTime: '2026-07-06T10:30:00.000Z',
            allDay: false,
            timezone: 'Europe/Amsterdam',
            rrule: 'FREQ=WEEKLY',
        });

        // The web "edit this occurrence" flow: a new event with parentEventId + recurrenceDate.
        await createWebEvent({
            title: 'Weekly standup',
            startTime: '2026-07-14T10:00:00.000Z',
            endTime: '2026-07-14T10:30:00.000Z',
            allDay: false,
            timezone: 'Europe/Amsterdam',
            rrule: null,
            parentEventId: ev.id,
            recurrenceDate: '2026-07-13',
        });

        const { ics } = await davGet(ev.uri);
        const vevents = ics.split('BEGIN:VEVENT').slice(1);
        expect(vevents.length).toBe(2);
        const override = vevents.find((v) => v.includes('RECURRENCE-ID'));
        expect(override).toBeDefined();
        // The rid must name the ORIGINAL slot (Monday 12:00 Amsterdam), not the moved time —
        // an unlinked rid makes clients render the original occurrence too.
        const rid = override!.match(/RECURRENCE-ID[^:\r\n]*:([0-9TZ]+)/)?.[1];
        expect(rid).toBe('20260713T120000');
    });

    test('EXDATE added by a client PUT to an existing event cancels the occurrence', async () => {
        const ev = await createWebEvent({
            title: 'Weekly sync',
            startTime: '2026-08-03T10:00:00.000Z',
            endTime: '2026-08-03T10:30:00.000Z',
            allDay: false,
            timezone: 'Europe/Amsterdam',
            rrule: 'FREQ=WEEKLY',
        });

        const { ics, etag } = await davGet(ev.uri);
        // Inject into the VEVENT's RRULE — the VTIMEZONE also carries RRULE lines, so a naive
        // first-match injection would land inside the VTIMEZONE and be ignored.
        const withExdate = ics.replace(
            'RRULE:FREQ=WEEKLY',
            'RRULE:FREQ=WEEKLY\r\nEXDATE;TZID=Europe/Amsterdam:20260810T120000',
        );
        expect(withExdate).not.toBe(ics);
        const put = await davPut(ev.uri, withExdate, etag ?? undefined);
        expect(put.status).toBe(204);

        expect(await occurrenceDays(ev.uid, '2026-08-01T00:00:00Z', '2026-08-31T00:00:00Z')).toEqual([
            '2026-08-03',
            '2026-08-17',
            '2026-08-24',
        ]);
    });

    test('web-deleted occurrence survives a client re-PUT that omits cancelled overrides', async () => {
        const ev = await createWebEvent({
            title: 'Weekly review',
            startTime: '2026-09-07T10:00:00.000Z',
            endTime: '2026-09-07T10:30:00.000Z',
            allDay: false,
            timezone: 'Europe/Amsterdam',
            rrule: 'FREQ=WEEKLY',
        });

        // The web "delete this occurrence" owner flow: a canceled exception row.
        await createWebEvent({
            title: 'Weekly review',
            startTime: '2026-09-14T10:00:00.000Z',
            endTime: '2026-09-14T10:30:00.000Z',
            allDay: false,
            parentEventId: ev.id,
            recurrenceDate: '2026-09-14',
            status: 'cancelled',
        });
        expect(await occurrenceDays(ev.uid, '2026-09-01T00:00:00Z', '2026-09-30T00:00:00Z')).not.toContain(
            '2026-09-14',
        );

        // The deletion must be served as EXDATE on the master; Thunderbird does not round-trip a
        // STATUS:CANCELLED override VEVENT, and the full-replace exception prune would then
        // resurrect the occurrence on TB's next PUT.
        const { ics, etag } = await davGet(ev.uri);
        expect(ics).toContain('EXDATE;TZID=Europe/Amsterdam:20260914T120000');
        expect(ics).not.toContain('STATUS:CANCELLED');

        // TB re-PUT: served bytes minus any canceled override VEVENT.
        const lines = ics.split(/\r?\n/);
        const out: string[] = [];
        let block: string[] | null = null;
        for (const line of lines) {
            if (line === 'BEGIN:VEVENT') {
                block = [line];
            } else if (block) {
                block.push(line);
                if (line === 'END:VEVENT') {
                    if (!block.includes('STATUS:CANCELLED')) out.push(...block);
                    block = null;
                }
            } else {
                out.push(line);
            }
        }
        const put = await davPut(ev.uri, out.join('\r\n'), etag ?? undefined);
        expect(put.status).toBe(204);

        expect(await occurrenceDays(ev.uid, '2026-09-01T00:00:00Z', '2026-09-30T00:00:00Z')).not.toContain(
            '2026-09-14',
        );
    });

    test('delete-then-recreate emits a single href in one sync response (no 200 + 404 duplicate)', async () => {
        const uri = 'recreate-single-href.ics';
        const ics = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'BEGIN:VEVENT',
            'UID:recreate-single-href@eigen',
            'SUMMARY:Recreate Me',
            'DTSTART:20261101T090000Z',
            'DTEND:20261101T100000Z',
            'END:VEVENT',
            'END:VCALENDAR',
        ].join('\r\n');

        const create = await davPut(uri, ics);
        expect([201, 204]).toContain(create.status);

        // The token captured BEFORE the delete: the tombstone and the re-created event both fall after it, so
        // pre-fix this href would come back as both a 200 (changed) and a 404 (deleted).
        const preToken = (await davSync()).match(/<D:sync-token>([^<]+)<\/D:sync-token>/)![1];

        const del = await app.handle(
            new Request(`http://localhost/dav/calendars/${userId}/${calendarId}/${uri}`, {
                method: 'DELETE',
                headers: { Authorization: basicAuth(ctx.alice.user.email) },
            }),
        );
        expect(del.status).toBe(204);
        const recreate = await davPut(uri, ics);
        expect(recreate.status).toBe(201);

        const xml = await davSync(preToken);
        // The href appears exactly once, and never as a 404 tombstone row.
        expect(xml.split(uri).length - 1).toBe(1);
        expect(xml).not.toContain('404 Not Found');
    });

    test('a sync token ahead of the calendar ctag is refused, never answered with an empty delta', async () => {
        // A post-restore client presents a token minted against a higher ctag; an empty delta plus a LOWER
        // token would stall it forever, so the guard must refuse like a malformed token does.
        const current = /urn:eigen:sync:(\d+)/.exec(await davSync());
        expect(current).not.toBeNull();
        const body = `<?xml version="1.0" encoding="utf-8"?>
<D:sync-collection xmlns:D="DAV:">
  <D:sync-token>urn:eigen:sync:${Number(current![1]) + 1000}</D:sync-token>
  <D:prop><D:getetag/></D:prop>
</D:sync-collection>`;
        const res = await app.handle(
            new Request(`http://localhost/dav/calendars/${userId}/${calendarId}/`, {
                method: 'REPORT',
                headers: { Authorization: basicAuth(ctx.alice.user.email), 'Content-Type': 'application/xml' },
                body,
            }),
        );
        expect(res.status).toBe(403);
        expect(await res.text()).toContain('valid-sync-token');
    });

    // Every writer of a linked copy is a write of its file now, so the resource's change tag moves and a
    // CalDAV client sees the organizer's update, a PARTSTAT change and a cancellation (L43). Before the
    // file seam these four paths wrote rows without touching the tag, so no delta ever carried them.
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
                attendees: [{ email: ctx.alice.user.email, status: 'pending', role: 'required' }],
            },
        });

        async function seedInvitation(uid: string, rrule: string | null): Promise<{ uri: string; eventId: string }> {
            const home = await getHome(userId);
            await receiveMailed(home.calendar, request(uid, rrule), ORGANIZER);
            const uri = (await home.calendar.listResources(calendarId)).find((r) => r.uid === uid)!.uri;
            return { uri, eventId: (await home.calendar.getEventsByUid(uid))[0].id };
        }

        const syncToken = async (): Promise<string> =>
            (await davSync()).match(/<D:sync-token>([^<]+)<\/D:sync-token>/)![1];

        const delta = async (token: string): Promise<string> => davSync(token);

        test("an organizer's update reaches the client", async () => {
            const uid = `l43-update-${crypto.randomUUID()}@external.com`;
            const { uri } = await seedInvitation(uid, null);
            const before = await syncToken();

            await receiveMailed(
                (await getHome(userId)).calendar,
                {
                    ...request(uid, null, 1),
                    title: 'Linked series (moved)',
                    startTime: new Date('2026-05-04T11:00:00Z'),
                    endTime: new Date('2026-05-04T12:00:00Z'),
                },
                ORGANIZER,
            );

            expect(await delta(before)).toContain(uri);
            expect((await davGet(uri)).ics).toContain('SUMMARY:Linked series (moved)');
        });

        test('a PARTSTAT change reaches the client, under a new etag', async () => {
            const uid = `l43-partstat-${crypto.randomUUID()}@external.com`;
            const { uri, eventId } = await seedInvitation(uid, null);
            const etagBefore = (await davGet(uri)).etag;
            const before = await syncToken();

            await (await getHome(userId)).calendar.receiveAttendeeStatus(
                eventId,
                { email: ctx.alice.user.email },
                'accepted',
            );

            expect(await delta(before)).toContain(uri);
            expect((await davGet(uri)).etag).not.toBe(etagBefore);
        });

        test('an occurrence RSVP on an existing exception reaches the client', async () => {
            const uid = `l43-occurrence-${crypto.randomUUID()}@external.com`;
            const { uri, eventId } = await seedInvitation(uid, 'FREQ=WEEKLY;COUNT=5');
            const home = await getHome(userId);
            // The first RSVP writes the exception; the second moves the PARTSTAT on the one that exists.
            await home.calendar.receiveRsvpForOccurrence(eventId, { email: ctx.alice.user.email }, 'accepted', {
                recurrenceDate: '2026-05-11',
                recurrenceId: null,
            });
            const before = await syncToken();

            await home.calendar.receiveRsvpForOccurrence(eventId, { email: ctx.alice.user.email }, 'tentative', {
                recurrenceDate: '2026-05-11',
                recurrenceId: null,
            });

            expect(await delta(before)).toContain(uri);
            expect((await davGet(uri)).ics).toContain('PARTSTAT=TENTATIVE');
        });

        test('declining this-and-following reaches the client', async () => {
            const uid = `l43-following-${crypto.randomUUID()}@external.com`;
            const { uri, eventId } = await seedInvitation(uid, 'FREQ=WEEKLY;COUNT=5');
            const before = await syncToken();

            const res = await authedRequest(
                token,
                `/calendar/${userId}/calendars/${calendarId}/events/${eventId}/rsvp`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        status: 'declined',
                        scope: 'this-and-following',
                        recurrenceDate: '2026-05-18',
                        remove: true,
                    }),
                },
            );
            expect(res.status).toBe(200);

            expect(await delta(before)).toContain(uri);
            expect((await davGet(uri)).ics).toContain('UNTIL=');
        });

        test('a cancelled invitation leaves one tombstone and no orphan rows', async () => {
            const uid = `l43-cancel-${crypto.randomUUID()}@external.com`;
            const { uri, eventId } = await seedInvitation(uid, 'FREQ=WEEKLY;COUNT=5');
            const home = await getHome(userId);
            await home.calendar.receiveRsvpForOccurrence(eventId, { email: ctx.alice.user.email }, 'accepted', {
                recurrenceDate: '2026-05-11',
                recurrenceId: null,
            });
            const before = await syncToken();

            await home.calendar.removeInvitation(uid, testRef(ORGANIZER));

            const xml = await delta(before);
            expect(xml).toContain(uri);
            expect(xml).toContain('404 Not Found');
            // The exception row went with its master's file: no row survives the resource it came from.
            expect(await home.calendar.getEventsByUid(uid)).toHaveLength(0);
        });
    });

    test('client drag of a simple event (If-Match PUT of served bytes) sticks', async () => {
        const ev = await createWebEvent({
            title: 'Dentist',
            startTime: '2026-07-20T08:00:00.000Z',
            endTime: '2026-07-20T09:00:00.000Z',
            allDay: false,
            timezone: 'Europe/Amsterdam',
        });

        const { ics, etag } = await davGet(ev.uri);
        expect(etag).toBeTruthy();

        const moved = ics.replace(/20260720T/g, '20260721T');
        const put = await davPut(ev.uri, moved, etag ?? undefined);
        expect(put.status).toBe(204);

        expect(await occurrenceDays(ev.uid, '2026-07-19T00:00:00Z', '2026-07-23T00:00:00Z')).toEqual(['2026-07-21']);
    });
});
