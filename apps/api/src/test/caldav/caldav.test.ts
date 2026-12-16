import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { CalendarEventOccurrence } from '@workspace/lib/types/calendar';
import { handleDeleteCalendar } from '../../lib/caldav/proppatch';
import { Calendar } from '../../lib/calendar/calendar';
import { EVENT_MAX_BYTES } from '../../lib/calendar/resource-store';
import { ApiError } from '../../lib/core';
import { REPORT_DATA_BUDGET_BYTES } from '../../lib/dav/report-row';
import { getHome } from '../../lib/home/get-home';
import { putResource, receiveMailed, resourceTextOf, storedEvents } from '../calendar-test-helpers';
import { davRequest } from '../dav-test-helpers';
import { rejectionOf } from '../rejection-test-helpers';
import type { TestUser } from '../setup';
import { app, assertJson, call, findOrFail, freshUser, getTestContext, present } from '../setup';

describe('CalDAV', () => {
    let alice: TestUser;
    let bob: TestUser;
    let userId: string;
    let defaultCalendarId: string;

    beforeAll(async () => {
        const ctx = await getTestContext();
        [alice, bob] = [ctx.alice.user, ctx.bob.user];
        userId = alice.id;
        defaultCalendarId = findOrFail(await (await getHome(userId)).calendar.getCalendars(), (c) => c.isDefault).id;
    });

    // A request as Alice; a path that does not start at the root is in her calendar home.
    const dav = (method: string, path: string, body?: BodyInit, headers: Record<string, string> = {}) =>
        davRequest(method, path.startsWith('/') ? path : `/dav/calendars/${userId}/${path}`, {
            email: alice.email,
            headers,
            body,
        });

    const hrefOf = (uri: string) => `/dav/calendars/${userId}/${defaultCalendarId}/${uri}`;

    const putIcs = (uri: string, body: string, headers: Record<string, string> = {}, calendarId = defaultCalendarId) =>
        dav('PUT', `${calendarId}/${uri}`, body, { 'Content-Type': 'text/calendar', ...headers });

    const getResource = async (uri: string): Promise<Response> => {
        const res = await dav('GET', hrefOf(uri));
        expect(res.status).toBe(200);
        return res;
    };
    const getIcs = async (uri: string): Promise<string> => (await getResource(uri)).text();

    // Eigen stamps every stored resource with its own lines, so a PUT hands back no validator (RFC 4791
    // § 5.3.4): the etag of the bytes the server kept comes from reading them.
    const etagOf = async (uri: string): Promise<string> =>
        present((await getResource(uri)).headers.get('ETag'), 'the etag');

    // A multistatus answer, whose status is 207 (RFC 4918 § 13).
    const multistatus = async (res: Response): Promise<string> => {
        expect(res.status).toBe(207);
        return res.text();
    };

    const propfind = (path: string, body?: string, headers: Record<string, string> = {}) =>
        dav('PROPFIND', path, body, { Depth: '0', ...headers });
    // Every calendar of the home, as a client lists them.
    const listHome = async () => multistatus(await propfind('', undefined, { Depth: '1' }));
    const collection = () => `${defaultCalendarId}/`;

    const report = (body: string, calendarId = defaultCalendarId) =>
        dav('REPORT', `${calendarId}/`, body, { 'Content-Type': 'application/xml' });

    const query = (filter: string, calendarId?: string) =>
        report(
            `<?xml version="1.0" encoding="utf-8"?>
<C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:prop><D:getetag/><C:calendar-data/></D:prop>
  <C:filter>${filter}</C:filter>
</C:calendar-query>`,
            calendarId,
        );
    // The bounds are in the BASIC format of RFC 5545, which new Date() cannot read.
    const queryRange = async (start: string, end: string) =>
        multistatus(
            await query(
                `<C:comp-filter name="VCALENDAR"><C:comp-filter name="VEVENT"><C:time-range start="${start}" end="${end}"/></C:comp-filter></C:comp-filter>`,
            ),
        );

    const multigetHrefs = (hrefs: string[]) =>
        report(
            `<?xml version="1.0" encoding="utf-8"?>
<C:calendar-multiget xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:prop><D:getetag/><C:calendar-data/></D:prop>
  ${hrefs.map((href) => `<D:href>${href}</D:href>`).join('\n  ')}
</C:calendar-multiget>`,
        );

    const syncReport = (token = '') =>
        report(
            `<?xml version="1.0" encoding="utf-8"?>
<D:sync-collection xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:sync-token>${token}</D:sync-token>
  <D:prop><D:getetag/><C:calendar-data/></D:prop>
</D:sync-collection>`,
        );
    const tokenIn = (xml: string) => present(xml.match(/<D:sync-token>([^<]+)<\/D:sync-token>/)?.[1], 'a sync token');
    const syncToken = async () => tokenIn(await multistatus(await syncReport()));

    const vcalendar = (...lines: string[]) =>
        ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Test//Test//EN', ...lines, 'END:VCALENDAR'].join('\r\n');
    const vevent = (uid: string, summary: string, lines: string[]) => [
        'BEGIN:VEVENT',
        `UID:${uid}`,
        `SUMMARY:${summary}`,
        ...lines,
        'END:VEVENT',
    ];
    const HOUR = ['DTSTART:20261201T090000Z', 'DTEND:20261201T100000Z'];
    // One event of an hour on 1 December 2026.
    const ics = (uid: string, summary: string, extra: string[] = []) =>
        vcalendar(...vevent(uid, summary, [...HOUR, ...extra]));

    // Stores one event under a name of its own.
    async function stored(summary: string, extra: string[] = []) {
        const uid = crypto.randomUUID();
        const uri = `${uid}.ics`;
        expect((await putIcs(uri, ics(uid, summary, extra))).status).toBe(201);
        return { uid, uri };
    }

    test('OPTIONS returns DAV header', async () => {
        const res = await app.handle(new Request('http://localhost/dav/', { method: 'OPTIONS' }));
        expect(res.status).toBe(204);
        expect(res.headers.get('DAV')).toContain('calendar-access');
        expect(res.headers.get('Allow')).toContain('PROPFIND');
    });

    test('PROPFIND /dav/ returns current-user-principal', async () => {
        const xml = await multistatus(await propfind('/dav/'));
        expect(xml).toContain(
            `<D:current-user-principal><D:href>/dav/principals/${userId}/</D:href></D:current-user-principal>`,
        );
    });

    test('PROPFIND /dav/ without auth returns 401', async () => {
        const res = await app.handle(new Request('http://localhost/dav/', { method: 'PROPFIND' }));
        expect(res.status).toBe(401);
        expect(res.headers.get('WWW-Authenticate')).toContain('Basic');
    });

    test('PROPFIND principals returns calendar-home-set', async () => {
        const xml = await multistatus(await propfind(`/dav/principals/${userId}/`));
        expect(xml).toContain(`<C:calendar-home-set><D:href>/dav/calendars/${userId}/</D:href></C:calendar-home-set>`);
    });

    test('a discovery PROPFIND body that is malformed, carries a DOCTYPE or has another root is 400', async () => {
        for (const path of ['/dav', '/dav/', `/dav/principals/${userId}`, `/dav/principals/${userId}/`]) {
            for (const body of [
                `<D:propfind xmlns:D="DAV:><D:prop><D:current-user-principal/></D:prop></D:propfind>`,
                `<?xml version="1.0"?><!DOCTYPE D:propfind [<!ENTITY e "x">]><D:propfind xmlns:D="DAV:"><D:prop/></D:propfind>`,
                `<X:propfind xmlns:X="urn:example:x"><X:prop/></X:propfind>`,
            ]) {
                expect((await propfind(path, body)).status).toBe(400);
            }
            const sound = `<D:propfind xmlns:D="DAV:"><D:prop><D:current-user-principal/></D:prop></D:propfind>`;
            expect((await propfind(path, sound)).status).toBe(207);
        }
    });

    test('PROPFIND calendar home lists calendars', async () => {
        const { calendar } = await getHome(userId);
        const other = await calendar.createCalendar({ name: 'Listed beside it', color: '#2563eb' });
        const xml = await listHome();
        for (const id of [defaultCalendarId, other.id]) {
            expect(xml).toContain(`<D:href>/dav/calendars/${userId}/${id}/</D:href>`);
        }
        expect(xml).toContain('<D:displayname>Listed beside it</D:displayname>');
        // macOS Contacts/Calendar keys on this to pick sync-collection.
        expect(xml).toContain('supported-report-set');
    });

    // Apple clients derive per-source editability from these props; without them every edit of an
    // existing resource is saved as a NEW one (the CardDAV duplicate-on-edit class, fixed 2026-08-18).
    test('calendar home and collections advertise write privileges and ownership', async () => {
        const xml = await listHome();
        expect(xml).toContain('<D:current-user-privilege-set><D:privilege><D:all/></D:privilege>');
        expect(xml).toContain(`<D:owner><D:href>/dav/principals/${userId}/</D:href></D:owner>`);
    });

    test('cross-user access denied', async () => {
        const res = await propfind(`/dav/calendars/${bob.id}/`, undefined, { Depth: '1' });
        expect(res.status).toBe(403);
    });

    // Every method checks for itself that the path names the home of the user who signed in.
    test.each([
        ['PROPFIND', ''],
        ['PROPFIND', '/'],
        ['GET', '/event.ics'],
        ['PUT', '/event.ics'],
        ['DELETE', '/event.ics'],
        ['DELETE', '/'],
        ['REPORT', '/'],
        ['MKCALENDAR', '/'],
        ['PROPPATCH', '/'],
    ])("%s on somebody else's calendar%s is refused", async (method, tail) => {
        const { calendar } = await getHome(bob.id);
        const shared = await calendar.createCalendar({ name: 'Bob alone', color: '#2563eb' });
        await calendar.updateCalendar(shared.id, { shares: [{ targetId: alice.email, permission: 'write' }] });
        const uid = crypto.randomUUID();
        await putResource(calendar, shared.id, 'event.ics', ics(uid, 'Private'));

        const body = method === 'GET' ? undefined : ics(uid, 'Hijacked');
        const res = await dav(method, `/dav/calendars/${bob.id}/${shared.id}${tail}`, body);
        expect(res.status).toBe(403);
        expect(await resourceTextOf(calendar, shared.id, 'event.ics')).toContain('SUMMARY:Private');
    });

    test.each(['', '/calendar'])('the principal of somebody else%s is refused', async (tail) => {
        expect((await propfind(`/dav/principals/${bob.id}${tail}`)).status).toBe(403);
    });

    test.each([
        ['a calendar home', ''],
        ['a calendar', 'collection'],
    ])('a GET of %s answers a person who opens it in a browser', async (_what, kind) => {
        const res = await dav('GET', kind && collection());
        expect(res.status).toBe(200);
        expect(await res.text()).toBe('This is a CalDAV endpoint. Use a CalDAV client.');
    });

    test.each(['PROPFIND', 'REPORT'])('%s of a calendar that does not exist is 404', async (method) => {
        expect((await dav(method, `${crypto.randomUUID()}/`)).status).toBe(404);
    });

    describe('one resource', () => {
        test('PUT creates event, GET retrieves it', async () => {
            const uid = crypto.randomUUID();
            const created = await putIcs(`${uid}.ics`, ics(uid, 'CalDAV Test Event'), {
                'Content-Type': 'text/calendar; charset=utf-8',
                'If-None-Match': '*',
            });
            expect(created.status).toBe(201);
            // A body the server re-stamped before storing carries no validator back.
            expect(created.headers.get('ETag')).toBeNull();

            const served = await getResource(`${uid}.ics`);
            expect(served.headers.get('Content-Type')).toContain('text/calendar');
            const body = await served.text();
            expect(body).toStartWith('BEGIN:VCALENDAR');
            expect(body).toContain(`UID:${uid}`);
            expect(body).toContain('SUMMARY:CalDAV Test Event');
        });

        test('PUT with If-None-Match: * fails for existing event', async () => {
            const { uid, uri } = await stored('First');
            expect((await putIcs(uri, ics(uid, 'Duplicate'), { 'If-None-Match': '*' })).status).toBe(412);
            expect(await getIcs(uri)).toContain('SUMMARY:First');
        });

        test('a stale If-None-Match: * with the bytes already stored is 412, not an unchanged success', async () => {
            const { uid, uri } = await stored('Same');
            expect((await putIcs(uri, ics(uid, 'Same'), { 'If-None-Match': '*' })).status).toBe(412);
        });

        test('DELETE removes event', async () => {
            const { uri } = await stored('Doomed');
            expect((await dav('DELETE', hrefOf(uri))).status).toBe(204);
            expect((await dav('GET', hrefOf(uri))).status).toBe(404);
        });

        test('DELETE with a stale If-Match is 412 and keeps the event', async () => {
            const { uri } = await stored('Kept');
            expect((await dav('DELETE', hrefOf(uri), undefined, { 'If-Match': '"stale-etag"' })).status).toBe(412);
            expect(await getIcs(uri)).toContain('SUMMARY:Kept');
        });

        test('a second uri claiming a stored UID is 409 no-uid-conflict naming the holder', async () => {
            const { uid, uri } = await stored('Holder');
            const second = `${crypto.randomUUID()}.ics`;
            const res = await putIcs(second, ics(uid, 'Second home'));
            expect(res.status).toBe(409);
            expect(await res.text()).toContain(
                `<C:no-uid-conflict><D:href>${hrefOf(uri)}</D:href></C:no-uid-conflict>`,
            );
            expect((await dav('GET', hrefOf(second))).status).toBe(404);
        });

        test('changing the UID of a stored event is a bare 409 no-uid-conflict and keeps the event', async () => {
            const { uri } = await stored('Holder');
            const res = await putIcs(uri, ics(crypto.randomUUID(), 'Another UID'));
            expect(res.status).toBe(409);
            expect(await res.text()).toContain('<C:no-uid-conflict/>');
            expect(await getIcs(uri)).toContain('SUMMARY:Holder');
        });

        // --- RFC 7232 If-Match / If-None-Match on the write seam (mirrors the CardDAV precondition tests) ---

        test('If-Match: * succeeds against an existing event for PUT and DELETE', async () => {
            const { uid, uri } = await stored('Star Create');
            expect((await putIcs(uri, ics(uid, 'Star Update'), { 'If-Match': '*' })).status).toBe(204);
            expect(await getIcs(uri)).toContain('SUMMARY:Star Update');
            expect((await dav('DELETE', hrefOf(uri), undefined, { 'If-Match': '*' })).status).toBe(204);
        });

        test('If-Match with an etag on a missing event is 412 and creates nothing', async () => {
            const uid = crypto.randomUUID();
            const res = await putIcs(`${uid}.ics`, ics(uid, 'Should Not Exist'), { 'If-Match': '"nonexistent-etag"' });
            expect(res.status).toBe(412);
            expect((await dav('GET', hrefOf(`${uid}.ics`))).status).toBe(404);
        });

        test('If-Match with a stale etag is 412 and leaves the stored event untouched', async () => {
            const { uid, uri } = await stored('Original');
            const etag = await etagOf(uri);

            expect((await putIcs(uri, ics(uid, 'Overwritten'), { 'If-Match': '"stale-etag"' })).status).toBe(412);

            expect(await getIcs(uri)).toContain('SUMMARY:Original');
            expect(await etagOf(uri)).toBe(etag);
        });

        test('a non-star If-None-Match matching the current etag is 412', async () => {
            const { uid, uri } = await stored('INM Current');
            const etag = await etagOf(uri);
            expect((await putIcs(uri, ics(uid, 'INM Current'), { 'If-None-Match': etag })).status).toBe(412);
        });

        test('a comma-list If-Match containing the current etag succeeds', async () => {
            const { uid, uri } = await stored('List Create');
            const list = `"deadbeef", ${await etagOf(uri)}`;
            expect((await putIcs(uri, ics(uid, 'List Update'), { 'If-Match': list })).status).toBe(204);
        });

        // A changed etag on the same bytes would send a client into a loop of PUTs.
        test('ETag is stable on identical re-PUT', async () => {
            const { uid, uri } = await stored('ETag Stability');
            const etag = await etagOf(uri);
            expect((await putIcs(uri, ics(uid, 'ETag Stability'), { 'If-Match': etag })).status).toBe(204);
            expect(await etagOf(uri)).toBe(etag);
        });

        test('PUT preserves SEQUENCE from ICS', async () => {
            const { uid, uri } = await stored('Sequence Preserve', ['SEQUENCE:5']);
            expect(await getIcs(uri)).toContain('SEQUENCE:5\r\n');
            expect((await putIcs(uri, ics(uid, 'Sequence Updated', ['SEQUENCE:7']))).status).toBe(204);
            expect(await getIcs(uri)).toContain('SEQUENCE:7\r\n');
        });

        test('PUT all-day event stores correct UTC midnight times', async () => {
            const uid = crypto.randomUUID();
            const day = ['DTSTART;VALUE=DATE:20260415', 'DTEND;VALUE=DATE:20260416'];
            expect((await putIcs(`${uid}.ics`, vcalendar(...vevent(uid, 'All Day', day)))).status).toBe(201);

            const [from, to] = [Date.parse('2026-04-01') / 1000, Date.parse('2026-05-01') / 1000];
            const res = await call(alice, 'GET', `/calendar/${userId}/event-range/${from}/${to}`);
            const event = findOrFail(await assertJson<CalendarEventOccurrence[]>(res), (e) => e.uid === uid);
            expect(event.allDay).toBe(true);
            // The end is exclusive.
            expect([event.startTime.toISOString(), event.endTime.toISOString()]).toEqual([
                '2026-04-15T00:00:00.000Z',
                '2026-04-16T00:00:00.000Z',
            ]);
        });

        // A PUT is a full-resource replace: the cancelled override the client wrote is stored as it wrote it, and the
        // etag of the one resource tells every other client of it.
        test('recurring event exception sync: the etag changes when an exception is created', async () => {
            const { uid, uri } = await stored('Daily Standup', ['RRULE:FREQ=DAILY;COUNT=5']);
            const etag = await etagOf(uri);

            const cancelled = vevent(uid, 'Daily Standup', [
                'RECURRENCE-ID:20261203T090000Z',
                'DTSTART:20261203T090000Z',
                'DTEND:20261203T100000Z',
                'STATUS:CANCELLED',
            ]);
            const series = vevent(uid, 'Daily Standup', [...HOUR, 'RRULE:FREQ=DAILY;COUNT=5']);
            expect((await putIcs(uri, vcalendar(...series, ...cancelled))).status).toBe(204);

            const body = await getIcs(uri);
            expect(body).toContain('RRULE:FREQ=DAILY');
            expect(body).toContain('RECURRENCE-ID:20261203T090000Z');
            expect(body).toContain('STATUS:CANCELLED');
            expect(await etagOf(uri)).not.toBe(etag);
        });

        // The stored bytes keep what the client wrote, and the index degrades the explosive rule to a single event
        // instead of expanding it.
        test('PUT with a sub-daily RRULE is stored as written and indexed without its rule', async () => {
            const { uid, uri } = await stored('SubDaily PUT', ['RRULE:FREQ=SECONDLY']);
            expect(await getIcs(uri)).toContain('RRULE:FREQ=SECONDLY');
            const { calendar } = await getHome(userId);
            const indexed = storedEvents(calendar, defaultCalendarId).filter((e) => e.uid === uid);
            expect(indexed.map((e) => e.rrule)).toEqual([null]);
        });

        test('an oversize PUT is 413 max-resource-size before parsing', async () => {
            const uid = crypto.randomUUID();
            const padding = EVENT_MAX_BYTES + 1 - Buffer.byteLength(ics(uid, 'Big', ['DESCRIPTION:']));
            const body = ics(uid, 'Big', [`DESCRIPTION:${'a'.repeat(padding)}`]);
            const res = await putIcs(`${uid}.ics`, body);
            expect(res.status).toBe(413);
            expect(await res.text()).toContain('max-resource-size');
        });

        // A previewed or imported file drops the one VEVENT it cannot read and keeps the rest; one CalDAV
        // resource is one series a client just wrote, so a VEVENT of it the parser refuses breaks the resource.
        test('a PUT holding a VEVENT the parser cannot read is refused with its precondition', async () => {
            const uid = crypto.randomUUID();
            const body = vcalendar(
                ...vevent(uid, 'Readable', HOUR),
                ...vevent(uid, 'No start at all', ['RECURRENCE-ID:20261208T090000Z']),
            );
            const res = await putIcs(`${uid}.ics`, body);
            expect(res.status).toBe(403);
            expect(await res.text()).toContain('valid-calendar-object-resource');
        });

        test('PROPFIND a single event returns its own href and quoted etag', async () => {
            const { uri } = await stored('One Event');
            const xml = await multistatus(await propfind(hrefOf(uri)));
            // The event's own href, not the collection's.
            expect(xml).toContain(`<D:href>${hrefOf(uri)}</D:href>`);
            expect(xml).toContain(`<D:getetag>${await etagOf(uri)}</D:getetag>`);
        });

        test('PROPFIND a missing event uri is 404', async () => {
            expect((await propfind(hrefOf('caldav-propfind-nope.ics'))).status).toBe(404);
        });

        test('PROPFIND with a malformed percent-escape in the URL is 400', async () => {
            expect((await propfind(hrefOf('%zz.ics'))).status).toBe(400);
        });
    });

    describe('PROPFIND honors the requested prop list', () => {
        // A seeded event whose etag every prop-list case below reads.
        let propUri: string;
        let propEtag: string;

        beforeAll(async () => {
            propUri = (await stored('Prop List')).uri;
            propEtag = await etagOf(propUri);
        });

        const propfindEvent = async (body?: string, headers: Record<string, string> = {}) =>
            multistatus(await propfind(hrefOf(propUri), body, headers));
        const WITH_UNKNOWN = `<?xml version="1.0"?><D:propfind xmlns:D="DAV:" xmlns:X="urn:example:x"><D:prop><D:getetag/><D:resourcetype/><X:frobnicate/></D:prop></D:propfind>`;

        test('a body requesting only getetag drops getcontenttype from the member row', async () => {
            const xml = await propfindEvent(
                `<?xml version="1.0"?><D:propfind xmlns:D="DAV:"><D:prop><D:getetag/></D:prop></D:propfind>`,
            );
            expect(xml).toContain(`<D:getetag>${propEtag}</D:getetag>`);
            expect(xml).not.toContain('getcontenttype');
            expect(xml).not.toContain('resourcetype');
        });

        test('getetag + resourcetype + an unknown prop split into 200 and 404 propstats', async () => {
            const xml = await propfindEvent(WITH_UNKNOWN);
            expect(xml).toContain(`<D:getetag>${propEtag}</D:getetag>`);
            // Member rows carry the empty resourcetype discriminator, not the collection form.
            expect(xml).toContain('<D:resourcetype/>');
            // The unknown prop is echoed in its own namespace inside a 404 propstat.
            expect(xml).toContain('404 Not Found');
            expect(xml).toContain('frobnicate');
            expect(xml).toContain('urn:example:x');
        });

        test('a getetag in a foreign namespace is not DAV:getetag: it is echoed in the 404 propstat', async () => {
            const xml = await propfindEvent(
                `<?xml version="1.0"?><x:propfind xmlns:x="DAV:"><x:prop><x:getcontenttype/><E:getetag xmlns:E="urn:example:evil"/></x:prop></x:propfind>`,
            );
            expect(xml).toContain('<D:getcontenttype>');
            expect(xml).not.toContain(propEtag);
            expect(xml).toMatch(
                /<E:getetag xmlns:E="urn:example:evil"\/><\/D:prop><D:status>HTTP\/1.1 404 Not Found<\/D:status>/,
            );
        });

        test.each([
            ['Brief:t', { Brief: 't' }],
            ['Prefer:return=minimal', { Prefer: 'return=minimal' }],
        ])('%s suppresses the 404 propstat', async (_header, headers) => {
            const xml = await propfindEvent(WITH_UNKNOWN, headers);
            expect(xml).toContain(`<D:getetag>${propEtag}</D:getetag>`);
            expect(xml).not.toContain('404 Not Found');
        });

        test('a bodyless PROPFIND still serves allprop, now with the member resourcetype', async () => {
            const xml = await propfindEvent();
            expect(xml).toContain(`<D:getetag>${propEtag}</D:getetag>`);
            expect(xml).toContain('getcontenttype');
            expect(xml).toContain('<D:resourcetype/>');
        });

        test('a collection row honors a subset request', async () => {
            const xml = await multistatus(
                await propfind(
                    collection(),
                    `<?xml version="1.0"?><D:propfind xmlns:D="DAV:"><D:prop><D:displayname/></D:prop></D:propfind>`,
                ),
            );
            expect(xml).toContain('<D:displayname>');
            // The unrequested collection props stay out.
            expect(xml).not.toContain('getctag');
            expect(xml).not.toContain('supported-report-set');
        });

        // The props that fixed the macOS duplicate-on-edit class (2026-08-18): a named request must serve them.
        test('a named PROPFIND requesting current-user-privilege-set and owner returns both', async () => {
            const xml = await multistatus(
                await propfind(
                    collection(),
                    `<?xml version="1.0"?><D:propfind xmlns:D="DAV:"><D:prop><D:current-user-privilege-set/><D:owner/></D:prop></D:propfind>`,
                ),
            );
            expect(xml).toContain('<D:current-user-privilege-set><D:privilege><D:all/></D:privilege>');
            expect(xml).toContain(`<D:owner><D:href>/dav/principals/${userId}/</D:href></D:owner>`);
        });

        test('a PROPFIND body that is malformed, carries a DOCTYPE or has another root is 400', async () => {
            for (const body of [
                `<D:propfind xmlns:D="DAV:><D:prop><D:getetag/></D:prop></D:propfind>`,
                `<?xml version="1.0"?><!DOCTYPE D:propfind [<!ENTITY e "x">]><D:propfind xmlns:D="DAV:"><D:prop><D:getetag/></D:prop></D:propfind>`,
                `<X:propfind xmlns:X="urn:example:x"><X:prop/></X:propfind>`,
            ]) {
                expect((await propfind(collection(), body)).status).toBe(400);
            }
        });

        test('a PROPFIND in UTF-16 with a BOM is read like its UTF-8 twin', async () => {
            const xml = `<?xml version="1.0" encoding="UTF-16"?><D:propfind xmlns:D="DAV:" xmlns:CS="http://calendarserver.org/ns/"><D:prop><CS:getctag/></D:prop></D:propfind>`;
            const body = new Uint8Array(Buffer.from(`﻿${xml}`, 'utf16le'));
            const answer = await multistatus(
                await dav('PROPFIND', collection(), body, {
                    Depth: '0',
                    'Content-Type': 'application/xml; charset=utf-16',
                }),
            );
            expect(answer).toContain('<CS:getctag>');
            expect(answer).not.toContain('supported-report-set');
        });

        test('the calendar collection advertises the resource ceiling its PUT enforces', async () => {
            expect(EVENT_MAX_BYTES).toBe(5_242_880);
            const all = await multistatus(await propfind(collection()));
            expect(all).toContain('<C:max-resource-size>5242880</C:max-resource-size>');

            // RFC 4791 § 5.2.5: a client asks for it by name to size a PUT before sending it.
            const named = await multistatus(
                await propfind(
                    collection(),
                    `<?xml version="1.0"?><D:propfind xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:prop><C:max-resource-size/></D:prop></D:propfind>`,
                ),
            );
            expect(named).toContain('<C:max-resource-size>5242880</C:max-resource-size>');
            expect(named).not.toContain('404 Not Found');
        });
    });

    describe('REPORT', () => {
        test('sync-collection returns events created after sync token', async () => {
            const before = await stored('Before');
            const token = await syncToken();
            const created = await stored('Sync Test');

            const xml = await multistatus(await syncReport(token));
            expect(xml).toContain(hrefOf(created.uri));
            expect(xml).not.toContain(hrefOf(before.uri));
        });

        test('sync-collection returns events updated after sync token', async () => {
            const { uid, uri } = await stored('Sync Test');
            const token = await syncToken();
            expect(await multistatus(await syncReport(token))).not.toContain(hrefOf(uri));

            expect((await putIcs(uri, ics(uid, 'Sync Test Updated'))).status).toBe(204);

            const xml = await multistatus(await syncReport(token));
            expect(xml).toContain(hrefOf(uri));
            expect(xml).toContain('SUMMARY:Sync Test Updated');
        });

        test('sync-collection rejects a malformed token with 403 valid-sync-token', async () => {
            for (const token of ['urn:eigen:sync/5', 'urn:eigen:sync:abc', 'nonsense']) {
                const res = await syncReport(token);
                expect(res.status).toBe(403);
                expect(await res.text()).toContain('valid-sync-token');
            }
        });

        test('REPORT with an unknown root element is 400', async () => {
            const res = await report(
                `<D:not-a-real-report xmlns:D="DAV:"><D:prop><D:getetag/></D:prop></D:not-a-real-report>`,
            );
            expect(res.status).toBe(400);
        });

        test('REPORT with an empty body is 400, never a full etag dump', async () => {
            expect((await report('')).status).toBe(400);
        });

        test('a REPORT body over 1 MiB is 413 before parsing', async () => {
            expect((await report('a'.repeat(1_048_577))).status).toBe(413);
        });

        test('REPORT calendar-multiget returns requested events', async () => {
            const { uri } = await stored('Report Test');
            const other = await stored('Not asked for');
            const xml = await multistatus(await multigetHrefs([hrefOf(uri)]));
            expect(xml).toContain('SUMMARY:Report Test');
            expect(xml).toContain(`<D:getetag>${await etagOf(uri)}</D:getetag>`);
            expect(xml).not.toContain(other.uri);
        });

        test('calendar-multiget with more than 500 hrefs is 400', async () => {
            const hrefs = Array.from({ length: 501 }, (_, i) => hrefOf(`caldav-bulk-${i}.ics`));
            expect((await multigetHrefs(hrefs)).status).toBe(400);
            expect((await multigetHrefs(hrefs.slice(1))).status).toBe(207);
        });

        test('calendar-multiget collapses duplicate hrefs (present and missing) to one row each', async () => {
            const held = hrefOf((await stored('Dup Test')).uri);
            const missing = hrefOf('caldav-multiget-missing.ics');

            const xml = await multistatus(await multigetHrefs([held, held, missing, missing]));

            expect(xml.match(/<D:response>/g)).toHaveLength(2);
            expect(xml.match(/404 Not Found/g)).toHaveLength(1);
            expect(xml).toContain('Dup Test');
        });

        test('calendar-multiget emits a 404 row for malformed and out-of-collection hrefs', async () => {
            const held = hrefOf((await stored('Mixed Row Test')).uri);
            const malformed = hrefOf('%zz.ics');
            const elsewhere = `/dav/calendars/${userId}/some-other-calendar/x.ics`;

            const xml = await multistatus(await multigetHrefs([held, malformed, elsewhere]));

            // One row per href: the present one 200, the two bad ones 404 echoing the original href.
            expect(xml.match(/<D:response>/g)).toHaveLength(3);
            expect(xml.match(/404 Not Found/g)).toHaveLength(2);
            expect(xml).toContain('Mixed Row Test');
            expect(xml).toContain(malformed);
            expect(xml).toContain(elsewhere);
        });

        test('REPORT calendar-query time-range returns the events in its window and no others', async () => {
            const { uri } = await stored('TimeRange Hit');
            expect(await queryRange('20261201T000000Z', '20261202T000000Z')).toContain(hrefOf(uri));
            expect(await queryRange('20271201T000000Z', '20271202T000000Z')).not.toContain(hrefOf(uri));
        });

        // RFC 4791 § 9.9 matches the recurrence set with its overrides applied. Eigen matches a series from its start on,
        // which over-reports the window an occurrence left, and an override by its own times, so one moved past the end of
        // its series is still found.
        test('REPORT calendar-query time-range follows an occurrence moved past the end of its series', async () => {
            const uid = crypto.randomUUID();
            const body = vcalendar(
                ...vevent(uid, 'Relocating Series', [
                    'DTSTART:20260601T090000Z',
                    'DTEND:20260601T100000Z',
                    'RRULE:FREQ=WEEKLY;COUNT=4',
                ]),
                ...vevent(uid, 'Relocated Occurrence', [
                    'RECURRENCE-ID:20260608T090000Z',
                    'DTSTART:20260710T090000Z',
                    'DTEND:20260710T100000Z',
                ]),
            );
            expect((await putIcs(`${uid}.ics`, body)).status).toBe(201);

            expect(await queryRange('20260710T000000Z', '20260711T000000Z')).toContain(uid);
            expect(await queryRange('20260608T000000Z', '20260609T000000Z')).toContain(uid);
            expect(await queryRange('20260525T000000Z', '20260526T000000Z')).not.toContain(uid);
        });
    });

    describe('a resource name', () => {
        // The client may PUT the @ percent-encoded; inbound decodes %40 to the stored @. @ is pchar-legal (RFC 3986),
        // so every emitted href and Location carries it raw, never re-encoded back to %40.
        test('a %40-encoded @ in a resource name round-trips through PUT, GET, PROPFIND and is emitted raw', async () => {
            const uid = crypto.randomUUID();
            const sent = `${uid}%40b.ics`;
            const emitted = hrefOf(`${uid}@b.ics`);
            const created = await putIcs(sent, ics(uid, 'Encoded URI Event'), { 'If-None-Match': '*' });
            expect(created.status).toBe(201);
            expect(created.headers.get('Location')).toBe(emitted);

            expect(await getIcs(sent)).toContain('SUMMARY:Encoded URI Event');

            const xml = await multistatus(await propfind(hrefOf(sent)));
            expect(xml).toContain(emitted);
            expect(xml).not.toContain('%40');
            expect(xml).toContain(`<D:getetag>${await etagOf(sent)}</D:getetag>`);
        });

        test('REPORT multiget and sync-collection resolve a %40-encoded href and emit the @ raw', async () => {
            const token = await syncToken();
            const uid = crypto.randomUUID();
            const sent = `${uid}%40d.ics`;
            expect((await putIcs(sent, ics(uid, 'Encoded Report Event'))).status).toBe(201);

            for (const res of [await multigetHrefs([hrefOf(sent)]), await syncReport(token)]) {
                const xml = await multistatus(res);
                expect(xml).toContain('SUMMARY:Encoded Report Event');
                expect(xml).toContain(hrefOf(`${uid}@d.ics`));
                expect(xml).not.toContain('%40');
            }
        });

        // The stored name is the composed one, so the emitted Location is its percent-encoded form and the NFD
        // spelling a macOS client sends folds onto the same row rather than creating a second resource.
        test('an accented resource name round-trips, and its decomposed spelling finds the same row', async () => {
            const uid = crypto.randomUUID();
            const name = `café-${uid}.ics`;
            const nfc = encodeURIComponent(name.normalize('NFC'));
            const nfd = encodeURIComponent(name.normalize('NFD'));
            expect(nfd).not.toBe(nfc);

            const created = await putIcs(nfc, ics(uid, 'Accented name'), { 'If-None-Match': '*' });
            expect(created.status).toBe(201);
            expect(created.headers.get('Location')).toBe(hrefOf(nfc));

            expect(await getIcs(nfc)).toContain('SUMMARY:Accented name');
            expect(await getIcs(nfd)).toContain('SUMMARY:Accented name');
        });

        // A resource name is a file name now, so it takes the same segment rule a card does: none of these is
        // silently rewritten into a name that would do.
        test('a resource name a file system cannot hold is refused, never rewritten', async () => {
            const uid = crypto.randomUUID();
            for (const [name, status] of [
                ['a%20b.ics', 400],
                ['..%2Fescape.ics', 400],
                ['no-suffix', 400],
                [`${'x'.repeat(300)}.ics`, 400],
                ['calendar.db', 400],
            ] as const) {
                const res = await putIcs(name, ics(uid, 'Unsafe name'), { 'If-None-Match': '*' });
                expect([name, res.status]).toEqual([name, status]);
            }
            const { calendar } = await getHome(userId);
            expect(await calendar.getEventsByUid(uid)).toEqual([]);
        });
    });

    describe('the calendars of a home', () => {
        const DISPLAYNAME = (name: string) => `<D:displayname>${name}</D:displayname>`;
        const COLOR = (color: string) => `<ICAL:calendar-color>${color}</ICAL:calendar-color>`;
        const XMLNS = 'xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:ICAL="http://apple.com/ns/ical/"';
        const sets = (props: string[]) => props.map((prop) => `<D:set><D:prop>${prop}</D:prop></D:set>`).join('');

        const send = (method: string, calId: string, body: string) =>
            dav(method, `${calId}/`, body, { 'Content-Type': 'application/xml' });
        // Each prop in a set of its own; none at all is a request without a body.
        const mkcalendar = (calId: string, ...props: string[]) =>
            send(
                'MKCALENDAR',
                calId,
                props.length ? `<?xml version="1.0"?><C:mkcalendar ${XMLNS}>${sets(props)}</C:mkcalendar>` : '',
            );
        const proppatch = (calId: string, ...props: string[]) =>
            send(
                'PROPPATCH',
                calId,
                `<?xml version="1.0"?><D:propertyupdate ${XMLNS}>${sets(props)}</D:propertyupdate>`,
            );
        const propsOf = async (calId: string) => multistatus(await propfind(`${calId}/`));
        const collectionHref = (calId: string) => `<D:href>/dav/calendars/${userId}/${calId}/</D:href>`;

        // A calendar a client made at an id of its own.
        async function made(...props: string[]): Promise<string> {
            const calId = crypto.randomUUID();
            expect((await mkcalendar(calId, ...props)).status).toBe(201);
            return calId;
        }

        test('MKCALENDAR at a client-chosen URL creates that exact calendar, PROPFIND finds it, home lists it', async () => {
            const calId = crypto.randomUUID();
            const created = await mkcalendar(
                calId,
                DISPLAYNAME('My New Calendar') +
                    COLOR('#ff0000') +
                    '<C:supported-calendar-component-set><C:comp name="VEVENT"/></C:supported-calendar-component-set>',
            );
            expect(created.status).toBe(201);
            expect(created.headers.get('Location')).toBe(`/dav/calendars/${userId}/${calId}/`);

            const xml = await propsOf(calId);
            expect(xml).toContain(DISPLAYNAME('My New Calendar'));
            expect(xml).toContain(COLOR('#ff0000'));
            expect(await listHome()).toContain(collectionHref(calId));
        });

        // A calendar id is a client-chosen name like a resource name is, so it may carry accents, and every
        // href that names it back, Location included, carries the composed spelling percent-encoded.
        test('MKCALENDAR of an accented id creates it, and the home lists it percent-encoded', async () => {
            const encoded = encodeURIComponent(`café-${crypto.randomUUID()}`);
            const created = await mkcalendar(encoded, DISPLAYNAME('Café'));
            expect(created.status).toBe(201);
            expect(created.headers.get('Location')).toBe(`/dav/calendars/${userId}/${encoded}/`);
            expect(await listHome()).toContain(collectionHref(encoded));
        });

        test('a duplicate MKCALENDAR to the same URL is 405 and leaves the existing calendar untouched', async () => {
            const calId = await made();
            expect((await mkcalendar(calId, DISPLAYNAME('Usurper'))).status).toBe(405);
            expect(await propsOf(calId)).toContain(DISPLAYNAME(calId));
        });

        // The id is taken as written, so the variant is a free name and not the same collection.
        test('MKCALENDAR of a case variant of an existing id creates a second calendar', async () => {
            const calId = `case-${crypto.randomUUID()}`;
            const variant = calId.toUpperCase();
            expect((await mkcalendar(calId)).status).toBe(201);
            expect((await mkcalendar(variant)).status).toBe(201);

            const xml = await listHome();
            expect(xml).toContain(collectionHref(calId));
            expect(xml).toContain(collectionHref(variant));
        });

        test.each([
            [
                'without a displayname',
                '<C:supported-calendar-component-set><C:comp name="VEVENT"/></C:supported-calendar-component-set>',
            ],
            ['with an empty <displayname/>', '<D:displayname/>'],
        ])('MKCALENDAR %s names the calendar after the URL segment', async (_what, prop) => {
            const calId = await made(prop);
            expect(await propsOf(calId)).toContain(DISPLAYNAME(calId));
        });

        test('MKCALENDAR reads a displayname and a calendar-color that carry attributes', async () => {
            // Apple sends xml:lang, whose prefix is bound without a declaration.
            const calId = await made(
                '<D:displayname xml:lang="en">Localized Name</D:displayname><ICAL:calendar-color symbolic-color="custom">#00ff00</ICAL:calendar-color>',
            );
            const xml = await propsOf(calId);
            expect(xml).toContain(DISPLAYNAME('Localized Name'));
            expect(xml).toContain(COLOR('#00ff00'));
        });

        test('MKCALENDAR and PROPPATCH keep a purely numeric displayname verbatim', async () => {
            const calId = await made(DISPLAYNAME('0612'));
            expect(await propsOf(calId)).toContain(DISPLAYNAME('0612'));
            expect((await proppatch(calId, DISPLAYNAME('0031'))).status).toBe(207);
            expect(await propsOf(calId)).toContain(DISPLAYNAME('0031'));
        });

        test('MKCALENDAR refuses a color that is not a hex color and creates nothing', async () => {
            const calId = crypto.randomUUID();
            const res = await mkcalendar(calId, DISPLAYNAME('Hostile') + COLOR('javascript:alert(1)'));
            expect(res.status).toBe(403);
            expect((await propfind(`${calId}/`)).status).toBe(404);
        });

        test('PROPPATCH refuses a hostile color and a 3 000-character displayname, and keeps the stored ones', async () => {
            const calId = await made(DISPLAYNAME('Bounded') + COLOR('#34a853'));

            expect((await proppatch(calId, COLOR('javascript:alert(1)'))).status).toBe(403);
            expect((await proppatch(calId, DISPLAYNAME('x'.repeat(3000)))).status).toBe(403);
            expect(await propsOf(calId)).toContain(COLOR('#34a853'));
            // Apple writes the eight-digit form; it stays valid.
            expect((await proppatch(calId, COLOR('#34a85380'))).status).toBe(207);

            const xml = await propsOf(calId);
            expect(xml).toContain(DISPLAYNAME('Bounded'));
            expect(xml).toContain(COLOR('#34a85380'));
        });

        test('MKCALENDAR and PROPPATCH read every set, not only the first', async () => {
            const calId = await made(DISPLAYNAME('Two Sets'), COLOR('#123456'));
            const { calendar } = await getHome(userId);
            expect(await calendar.getCalendarById(calId)).toMatchObject({ name: 'Two Sets', color: '#123456' });

            expect((await proppatch(calId, DISPLAYNAME('Renamed'), COLOR('#654321'))).status).toBe(207);
            expect(await calendar.getCalendarById(calId)).toMatchObject({ name: 'Renamed', color: '#654321' });
        });

        test('MKCALENDAR with a malformed body is 400 and creates nothing', async () => {
            const calId = crypto.randomUUID();
            const half = `<C:mkcalendar ${XMLNS}><D:set><D:prop><D:displayname>Half`;
            expect((await send('MKCALENDAR', calId, half)).status).toBe(400);
            const { calendar } = await getHome(userId);
            expect(await calendar.getCalendarById(calId)).toBeNull();
        });

        test('MKCALENDAR and PROPPATCH whose root is another element are 400 and change nothing', async () => {
            const { calendar } = await getHome(userId);
            const set = sets([DISPLAYNAME('Wrong Root')]);
            const free = crypto.randomUUID();
            for (const body of [
                `<D:mkcol xmlns:D="DAV:">${set}</D:mkcol>`,
                `<D:mkcalendar xmlns:D="DAV:">${set}</D:mkcalendar>`,
                `<C:mkcol xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:D="DAV:">${set}</C:mkcol>`,
            ]) {
                expect((await send('MKCALENDAR', free, body)).status).toBe(400);
                expect(await calendar.getCalendarById(free)).toBeNull();
            }

            const calId = await made(DISPLAYNAME('Right'));
            for (const body of [
                `<propertyupdate><set><prop><displayname>Wrong Root</displayname></prop></set></propertyupdate>`,
                `<C:propertyupdate xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:D="DAV:">${set}</C:propertyupdate>`,
                `<D:propertyupdat xmlns:D="DAV:">${set}</D:propertyupdat>`,
            ]) {
                expect((await send('PROPPATCH', calId, body)).status).toBe(400);
                expect(await calendar.getCalendarById(calId)).toMatchObject({ name: 'Right' });
            }
        });

        test.each([
            ['an invalid id segment (leading dot)', '.hidden/'],
            ['a malformed percent-escape in the URL', '%zz/'],
            ['a resource path (two segments) as its target', 'some-cal/nested.ics'],
        ])('MKCALENDAR with %s is 400', async (_what, path) => {
            expect((await dav('MKCALENDAR', path, '', { 'Content-Type': 'application/xml' })).status).toBe(400);
        });

        test('DELETE on a client-created calendar removes it, and PROPFIND no longer lists it', async () => {
            const calId = await made();
            expect(await listHome()).toContain(collectionHref(calId));

            expect((await dav('DELETE', `${calId}/`)).status).toBe(204);

            expect(await listHome()).not.toContain(collectionHref(calId));
            expect((await propfind(`${calId}/`)).status).toBe(404);
        });

        test('DELETE on an unknown calendar URL is 404', async () => {
            expect((await dav('DELETE', 'no-such-cal/')).status).toBe(404);
        });

        test('DELETE on the default calendar is refused and leaves it in place', async () => {
            expect((await dav('DELETE', collection())).status).toBe(403);
            expect(await listHome()).toContain(collectionHref(defaultCalendarId));
        });

        // The relay leg of deleteCalendar (a shared calendar's un-share) can fail with any status;
        // renaming those to 403 would tell the client the calendar is protected.
        test('a delete failure that is not the default-calendar refusal keeps its own status', async () => {
            const { calendar } = await getHome(userId);
            const failing = spyOn(Calendar.prototype, 'deleteCalendar').mockRejectedValue(
                new ApiError(502, 'Home unreachable'),
            );
            try {
                expect(await rejectionOf(handleDeleteCalendar(calendar, 'shared-cal'))).toMatchObject({
                    status: 502,
                    message: 'Home unreachable',
                });
            } finally {
                failing.mockRestore();
            }
        });
    });

    // Whether a PUT may replace a resource is decided by the organizer stamp the server itself wrote, which
    // a client cannot forge, never by the ORGANIZER address, which a client picks freely.
    describe('the linked-copy restriction follows the server stamp', () => {
        const organizedBy = (organizer: string, ...extra: string[]) => [`ORGANIZER:mailto:${organizer}`, ...extra];

        test("an event the client organized in somebody else's name stays the client's to edit", async () => {
            const { uid, uri } = await stored('Booked by an assistant', organizedBy('boss@example.com'));

            // The address is the client's to change, and the change has to stick.
            expect((await putIcs(uri, ics(uid, 'Mine now', organizedBy(alice.email)))).status).toBe(204);
            const served = await getIcs(uri);
            // The address the event gains names its holder, as any address a PUT adds does.
            expect(served.replace(/\r\n /g, '')).toContain(`ORGANIZER;X-EIGEN-USER=${alice.id}:mailto:${alice.email}`);
            expect(served).toContain('SUMMARY:Mine now');

            expect((await putIcs(uri, ics(uid, 'Edited again', organizedBy(alice.email)))).status).toBe(204);
            expect(await getIcs(uri)).toContain('SUMMARY:Edited again');
        });

        test('a forged organizer stamp does not survive the PUT that carried it', async () => {
            const forged = organizedBy(
                'boss@example.com',
                'X-EIGEN-ORGANIZER-EVENT:forged-event',
                'X-EIGEN-ORGANIZER-USER:forged-user',
            );
            const { uid, uri } = await stored('Forged', forged);
            expect(await getIcs(uri)).not.toContain('forged-');

            expect((await putIcs(uri, ics(uid, 'Still mine', forged))).status).toBe(204);
            expect(await getIcs(uri)).toContain('SUMMARY:Still mine');
        });

        test("a copy of somebody else's event keeps its fields and takes only the body's alarms", async () => {
            const uid = `${crypto.randomUUID()}@external.com`;
            const { calendar } = await getHome(userId);
            await receiveMailed(
                calendar,
                {
                    uid,
                    title: 'Quarterly review',
                    description: null,
                    location: null,
                    startTime: new Date('2026-11-12T09:00:00Z'),
                    endTime: new Date('2026-11-12T10:00:00Z'),
                    allDay: false,
                    rrule: null,
                    timezone: null,
                    status: 'confirmed',
                    sequence: 0,
                    dtstamp: null,
                    recurrenceDate: null,
                    recurrenceId: null,
                    data: { organizer: { email: 'boss@example.com', name: 'Boss' } },
                },
                'boss@example.com',
            );
            const { uri } = findOrFail(await calendar.listResources(defaultCalendarId), (r) => r.uid === uid);

            const alarm = ['BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Reminder', 'TRIGGER:-PT15M', 'END:VALARM'];
            const res = await putIcs(uri, ics(uid, 'Renamed by the attendee', organizedBy(alice.email, ...alarm)));
            expect(res.status).toBe(204);
            // A body the server did not store has no validator to hand back (RFC 4791 § 5.3.4).
            expect(res.headers.get('ETag')).toBeNull();

            const served = (await getIcs(uri)).replace(/\r\n /g, '');
            expect(served).toContain('SUMMARY:Quarterly review');
            expect(served).toContain('ORGANIZER;CN=Boss:mailto:boss@example.com');
            expect(served).toContain(`X-EIGEN-ORGANIZER-EVENT:${uid}`);
            expect(served).toContain('TRIGGER:-PT15M');
        });
    });

    describe('the REPORT and PUT protocol rules', () => {
        const rowsIn = (xml: string) => xml.match(/<D:response>/g)?.length ?? 0;
        const VEVENTS = (inner = '') =>
            `<C:comp-filter name="VCALENDAR"><C:comp-filter name="VEVENT">${inner}</C:comp-filter></C:comp-filter>`;

        test('a calendar-data REPORT serves up to its byte budget and lists the rest by etag alone', async () => {
            // A third of a home's data budget in bulk bytes: a fresh user, not the shared alice home.
            const owner = await freshUser('Budget');
            const { calendar } = await getHome(owner.id);
            const bulk = await calendar.createCalendar({ name: 'Budget', color: '#2563eb' });
            const padding = `DESCRIPTION:${'x'.repeat(4_000_000)}`;
            const count = Math.ceil(REPORT_DATA_BUDGET_BYTES / 4_000_000) + 1;
            for (let i = 0; i < count; i++) {
                const res = await davRequest('PUT', `/dav/calendars/${owner.id}/${bulk.id}/bulk-${i}.ics`, {
                    email: owner.email,
                    headers: { 'Content-Type': 'text/calendar; charset=utf-8' },
                    body: ics(`bulk-${i}`, 'Bulk', [padding]),
                });
                expect(res.status).toBe(201);
            }

            const xml = await multistatus(
                await davRequest('REPORT', `/dav/calendars/${owner.id}/${bulk.id}/`, {
                    email: owner.email,
                    headers: { 'Content-Type': 'application/xml', Depth: '1' },
                    body: `<?xml version="1.0" encoding="utf-8"?>
<C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:prop><D:getetag/><C:calendar-data/></D:prop>
  <C:filter>${VEVENTS()}</C:filter>
</C:calendar-query>`,
                }),
            );
            // Every resource is still named; the ones past the budget carry their data as a 404 prop, so a
            // client sees them and fetches them by multiget instead of losing them.
            expect(rowsIn(xml)).toBe(count);
            const fits = Math.floor(REPORT_DATA_BUDGET_BYTES / 4_000_200);
            expect(xml.match(/<C:calendar-data>/g)).toHaveLength(fits);
            expect(xml.match(/<C:calendar-data\/>/g)).toHaveLength(count - fits);
            expect(xml.length).toBeLessThan(REPORT_DATA_BUDGET_BYTES);
        });

        // RFC 6578 § 3.2: inside a sync-collection a member that is gone is a bare 404 status on the
        // response, never the multiget's 404 propstat: a client keying on propstat keeps a ghost resource.
        test('a deleted resource is a removed row inside a sync-collection', async () => {
            const { uri } = await stored('Deleted Sync');
            const before = await syncToken();
            expect((await dav('DELETE', hrefOf(uri))).status).toBe(204);

            const xml = await multistatus(await syncReport(before));
            const tail = xml.slice(xml.indexOf(uri));
            const row = tail.slice(0, tail.indexOf('</D:response>'));
            expect(row).toContain('<D:status>HTTP/1.1 404 Not Found</D:status>');
            expect(row).not.toContain('<D:propstat>');
            expect(xml).not.toContain('Deleted Sync');
        });

        // A uri is unique as written: nothing folds the case of a name the client chose, so a variant is a
        // resource of its own and a multiget href that misspells it is a 404.
        test('a case-variant href names no stored resource, and a case-variant PUT creates a second one', async () => {
            const uid = crypto.randomUUID();
            const [lower, upper] = [`case-${uid}.ics`, `CASE-${uid}.ics`];
            expect((await putIcs(lower, ics(uid, 'Second'))).status).toBe(201);

            const xml = await multistatus(await multigetHrefs([hrefOf(upper)]));
            expect(xml).toContain('404 Not Found');
            expect(xml).not.toContain('SUMMARY:Second');

            expect((await putIcs(upper, ics(crypto.randomUUID(), 'Third'))).status).toBe(201);
            expect(await getIcs(lower)).toContain('SUMMARY:Second');
            expect(await getIcs(upper)).toContain('SUMMARY:Third');
        });

        test('a PUT into a calendar that does not exist is 409 and creates nothing', async () => {
            const [missing, uid] = [crypto.randomUUID(), crypto.randomUUID()];
            expect((await putIcs('anywhere.ics', ics(uid, 'Nowhere'), {}, missing)).status).toBe(409);
            const { calendar } = await getHome(userId);
            expect(await calendar.getCalendarById(missing)).toBeNull();
            expect(await calendar.getEventsByUid(uid)).toEqual([]);
        });

        test.each([
            [
                'a comp-filter for a component Eigen does not store',
                '<C:comp-filter name="VCALENDAR"><C:comp-filter name="VTODO"/></C:comp-filter>',
            ],
            ['a VEVENT filter that says the component is not defined', VEVENTS('<C:is-not-defined/>')],
        ])('%s matches nothing', async (_what, filter) => {
            const { uri } = await stored('Present');
            expect(await multistatus(await query(VEVENTS()))).toContain(uri);
            expect(rowsIn(await multistatus(await query(filter)))).toBe(0);
        });

        test('a filter element in another namespace is 403 supported-filter, never every event', async () => {
            await stored('Foreign');
            const foreign = 'xmlns:X="urn:example:x"';
            for (const res of [
                await query(`<X:comp-filter ${foreign} name="VCALENDAR"/>`),
                await query(
                    `<C:comp-filter name="VCALENDAR"><X:comp-filter ${foreign} name="VEVENT"/></C:comp-filter>`,
                ),
                await query(VEVENTS(`<X:prop-filter ${foreign} name="UID"/>`)),
                await report(
                    `<C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:prop><D:getetag/></D:prop><X:filter ${foreign}><C:comp-filter name="VCALENDAR"/></X:filter></C:calendar-query>`,
                ),
                await report(
                    `<C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:prop><D:getetag/></D:prop><C:filter><C:comp-filter name="VCALENDAR"/></C:filter><X:filter ${foreign}><X:comp-filter name="VCALENDAR"/></X:filter></C:calendar-query>`,
                ),
            ]) {
                expect(res.status).toBe(403);
                expect(await res.text()).toContain('<C:supported-filter/>');
            }
        });

        // python-caldav's event_by_uid, and Evolution's every query: RFC 4791 § 9.7 makes prop-filter and
        // text-match part of the mandatory grammar, so a 403 would take the whole collection with it.
        const byProp = async (prop: string, textMatch: string) =>
            multistatus(await query(VEVENTS(`<C:prop-filter name="${prop}">${textMatch}</C:prop-filter>`)));

        // i;octet is case-sensitive; the default i;ascii-casemap is not, and a text-match is a substring match.
        test('a lookup by UID answers that resource and no other', async () => {
            const { uid, uri } = await stored('By UID');
            await stored('Other UID');

            for (const textMatch of [
                `<C:text-match collation="i;octet">${uid}</C:text-match>`,
                `<C:text-match>${uid.slice(1).toUpperCase()}</C:text-match>`,
            ]) {
                const xml = await byProp('UID', textMatch);
                expect(xml).toContain(hrefOf(uri));
                expect(rowsIn(xml)).toBe(1);
            }
            const shouted = `<C:text-match collation="i;octet">${uid.toUpperCase()}</C:text-match>`;
            expect(rowsIn(await byProp('UID', shouted))).toBe(0);
        });

        test('a negated UID text-match answers every other resource', async () => {
            const { uid, uri } = await stored('Negated');
            const other = await stored('Not negated');
            const xml = await byProp('UID', `<C:text-match negate-condition="yes">${uid}</C:text-match>`);
            expect(xml).toContain(hrefOf(other.uri));
            expect(xml).not.toContain(hrefOf(uri));
        });

        test('a text-match Eigen cannot evaluate narrows nothing', async () => {
            const { uri } = await stored('Superset');
            for (const xml of [
                await byProp('SUMMARY', '<C:text-match>no such summary</C:text-match>'),
                await byProp('UID', '<C:text-match collation="i;unicode-casemap">no such uid</C:text-match>'),
            ]) {
                expect(xml).toContain(uri);
            }
        });

        test('a text-match reads character references: &#48;612 is 0612', async () => {
            const uid = `0612-${crypto.randomUUID()}`;
            expect((await putIcs(`${uid}.ics`, ics(uid, 'Char Ref'))).status).toBe(201);
            const reference = uid.replace('0612', '&#48;612');
            const xml = await byProp('UID', `<C:text-match collation="i;octet">${reference}</C:text-match>`);
            expect(xml).toContain('SUMMARY:Char Ref');
            expect(rowsIn(xml)).toBe(1);
        });

        test('a REPORT that is not well-formed, binds no prefix, or names a foreign root is 400', async () => {
            const href = `<D:href>${hrefOf('any.ics')}</D:href>`;
            for (const body of [
                `<C:calendar-multiget xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">${href}`,
                `<Q:calendar-multiget xmlns:D="DAV:">${href}</Q:calendar-multiget>`,
                `<x:calendar-multiget xmlns:x="http://example.com/evil" xmlns:D="DAV:">${href}</x:calendar-multiget>`,
                `<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e "y">]><C:calendar-multiget xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">${href}</C:calendar-multiget>`,
            ]) {
                expect((await report(body)).status).toBe(400);
            }
        });

        test('pretty-printed bodies, as Thunderbird sends them, are read trimmed: href, UID, sync-token, displayname', async () => {
            const token = await syncToken();
            const { uid, uri } = await stored('Pretty Printed');
            const multiget = await multistatus(
                await report(`<?xml version="1.0" encoding="UTF-8"?>
<calendar-multiget xmlns:D="DAV:" xmlns="urn:ietf:params:xml:ns:caldav">
  <D:prop>
    <D:getetag/>
    <calendar-data/>
  </D:prop>
  <D:href>
    ${hrefOf(uri)}
  </D:href>
</calendar-multiget>
`),
            );
            expect(multiget).toContain('SUMMARY:Pretty Printed');
            expect(multiget).not.toContain('404 Not Found');

            const byUid = await multistatus(
                await report(`<?xml version="1.0" encoding="UTF-8"?>
<calendar-query xmlns:D="DAV:" xmlns="urn:ietf:params:xml:ns:caldav">
  <D:prop>
    <D:getetag/>
  </D:prop>
  <filter>
    <comp-filter name="VCALENDAR">
      <comp-filter name="VEVENT">
        <prop-filter name="UID">
          <text-match collation="i;octet">
            ${uid}
          </text-match>
        </prop-filter>
      </comp-filter>
    </comp-filter>
  </filter>
</calendar-query>
`),
            );
            expect(byUid).toContain(hrefOf(uri));
            expect(rowsIn(byUid)).toBe(1);

            const sync = await multistatus(
                await report(`<?xml version="1.0" encoding="UTF-8"?>
<D:sync-collection xmlns:D="DAV:">
  <D:sync-token>
    ${token}
  </D:sync-token>
  <D:prop>
    <D:getetag/>
  </D:prop>
</D:sync-collection>
`),
            );
            expect(sync).toContain(hrefOf(uri));
            expect(rowsIn(sync)).toBe(1);

            const calId = crypto.randomUUID();
            const created = await dav(
                'MKCALENDAR',
                `${calId}/`,
                `<?xml version="1.0" encoding="UTF-8"?>
<mkcalendar xmlns:D="DAV:" xmlns="urn:ietf:params:xml:ns:caldav" xmlns:ICAL="http://apple.com/ns/ical/">
  <D:set>
    <D:prop>
      <D:displayname>
        Pretty Calendar
      </D:displayname>
      <ICAL:calendar-color>
        #00ff00
      </ICAL:calendar-color>
    </D:prop>
  </D:set>
</mkcalendar>
`,
                { 'Content-Type': 'application/xml' },
            );
            expect(created.status).toBe(201);
            const { calendar } = await getHome(userId);
            expect(await calendar.getCalendarById(calId)).toMatchObject({ name: 'Pretty Calendar', color: '#00ff00' });
        });

        test('an identical re-PUT changes nothing: no ctag bump, no sync row, an ETag back', async () => {
            const { uri } = await stored('Unchanged');
            const { calendar } = await getHome(userId);
            const ctag = async () => present(await calendar.getCollection(defaultCalendarId), 'the collection').ctag;
            const before = await ctag();
            const etag = await etagOf(uri);

            // The bytes the client just read back are the bytes it re-sends.
            const res = await putIcs(uri, await getIcs(uri));
            expect(res.status).toBe(204);
            expect(res.headers.get('ETag')).toBe(etag);
            expect(await ctag()).toBe(before);
            expect(await calendar.getChangedResourcesSince(defaultCalendarId, before)).toEqual([]);
        });

        test('a body that breaks a CalDAV precondition says which one', async () => {
            const [uid, other] = [crypto.randomUUID(), crypto.randomUUID()];
            for (const [body, precondition] of [
                [vcalendar('BEGIN:VTODO', `UID:${uid}`, 'END:VTODO'), 'supported-calendar-component'],
                ['this is not iCalendar at all', 'valid-calendar-data'],
                // Two UIDs, and then two masters of one UID.
                [
                    vcalendar(...vevent(uid, 'One', HOUR), ...vevent(other, 'Two', HOUR)),
                    'valid-calendar-object-resource',
                ],
                [
                    vcalendar(...vevent(uid, 'First master', HOUR), ...vevent(uid, 'Second master', HOUR)),
                    'valid-calendar-object-resource',
                ],
            ]) {
                const res = await putIcs(`${uid}.ics`, body);
                expect(res.status).toBe(403);
                expect(await res.text()).toContain(precondition);
            }
        });
    });
});
