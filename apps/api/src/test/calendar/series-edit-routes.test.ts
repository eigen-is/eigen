import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { teamOwnerId } from '@workspace/lib/types';
import type { CalendarEvent, CalendarEventOccurrence, CalendarItem } from '@workspace/lib/types/calendar';
import * as propagation from '../../lib/calendar/invite-propagation';
import { getPublicConfig } from '../../lib/config/server-config';
import { getServerSettings, updateServerSettings } from '../../lib/config/server-settings';
import { getHome } from '../../lib/home/get-home';
import { sizeHome } from '../../lib/home/home-jobs';
import { drawnFrom } from '../calendar-test-helpers';
import { davRequest } from '../dav-test-helpers';
import type { TestContext, TestUser } from '../setup';
import { addMember, assertJson, call, createTeam, freshUser, getTestContext } from '../setup';
import { eventually, findOrFail } from '../wait-test-helpers';

const MB = 1024 * 1024;

let ctx: TestContext;

beforeAll(async () => {
    ctx = await getTestContext();
});

async function defaultCalendarOf(user: TestUser, ownerId = user.id): Promise<string> {
    const calendars = await assertJson<CalendarItem[]>(await call(user, 'GET', `/calendar/${ownerId}/calendars`));
    return findOrFail(calendars, (c) => c.isDefault).id;
}

// Four Mondays from 4 January 2027, in a calendar `user` may write to.
async function weekly(user: TestUser, eventsUrl: string, extra: object = {}): Promise<CalendarEvent> {
    return assertJson<CalendarEvent>(
        await call(user, 'POST', eventsUrl, {
            title: 'Weekly',
            ...extra,
            startTime: new Date('2027-01-04T09:00:00Z'),
            endTime: new Date('2027-01-04T10:00:00Z'),
            allDay: false,
            rrule: 'FREQ=WEEKLY;COUNT=4',
            timezone: 'UTC',
        }),
    );
}

async function dates(user: TestUser, eventsUrl: string): Promise<CalendarEventOccurrence[]> {
    const from = Date.UTC(2027, 0, 1) / 1000;
    const to = Date.UTC(2027, 2, 1) / 1000;
    const url = eventsUrl.replace(/\/events$/, `/event-range/${from}/${to}`);
    return drawnFrom(await call(user, 'GET', url));
}

async function shown(user: TestUser, eventsUrl: string): Promise<string[]> {
    const rows = await dates(user, eventsUrl);
    return rows.map((row) => `${row.occurrenceDate} ${row.title} ${row.uid === rows[0].uid}`).toSorted();
}

const FOUR_MONDAYS = [
    '2027-01-04 Weekly true',
    '2027-01-11 Weekly true',
    '2027-01-18 Weekly true',
    '2027-01-25 Weekly true',
];

// A weekly series whose organizer invited a member, once the member's copy holds every date.
async function invited() {
    const organizer = await freshUser('Series organizer');
    const guest = await freshUser('Series guest');
    const url = `/calendar/${organizer.id}/calendars/${await defaultCalendarOf(organizer)}/events`;
    const guestUrl = `/calendar/${guest.id}/calendars/${await defaultCalendarOf(guest)}/events`;
    const attendees = [{ email: guest.email, status: 'pending', role: 'required' }];
    const series = await weekly(organizer, url, { data: { attendees } });
    await eventually(async () => (await shown(guest, guestUrl)).length === 4, "the member's copy");
    const read = async (user: TestUser, eventUrl: string) =>
        assertJson<CalendarEvent>(await call(user, 'GET', eventUrl));
    return { organizer, guest, url, guestUrl, series, read };
}

describe('A save that names no field writes nothing', () => {
    test.each([
        ['the whole series', {}],
        ['one date', { scope: 'this', occurrence: '2027-01-11' }],
        ['a date and the ones after it', { scope: 'this-and-following', occurrence: '2027-01-11' }],
    ])("the organizer's empty save of %s changes nothing for anyone", async (_, at) => {
        const { organizer, guest, url, guestUrl, series, read } = await invited();
        const { etag } = await read(organizer, `${url}/${series.id}`);
        const told = spyOn(propagation, 'tellGuests');
        try {
            expect((await call(organizer, 'PUT', `${url}/${series.id}`, { ...at, etag: 'stale' })).status).toBe(412);
            const saved = await assertJson<CalendarEvent>(
                await call(organizer, 'PUT', `${url}/${series.id}`, { ...at, etag }),
            );
            expect(saved.id).toBe(series.id);
            expect(told).not.toHaveBeenCalled();
        } finally {
            told.mockRestore();
        }
        expect((await read(organizer, `${url}/${series.id}`)).etag).toBe(etag);
        expect(await shown(organizer, url)).toEqual(FOUR_MONDAYS);
        expect(await shown(guest, guestUrl)).toEqual(FOUR_MONDAYS);
    });

    test("a guest's empty save of an invitation keeps the copy", async () => {
        const { guest, guestUrl, read } = await invited();
        const [{ id }] = await dates(guest, guestUrl);
        const { etag } = await read(guest, `${guestUrl}/${id}`);
        await assertJson<CalendarEvent>(await call(guest, 'PUT', `${guestUrl}/${id}`, { etag }));
        expect((await read(guest, `${guestUrl}/${id}`)).etag).toBe(etag);
        expect(await shown(guest, guestUrl)).toEqual(FOUR_MONDAYS);
    });
});

describe('PUT and DELETE of an event take a scope and a date', () => {
    test('the owner edits one date, splits at another and deletes a third, each in one call', async () => {
        const user = await freshUser('Scoped owner');
        const url = `/calendar/${user.id}/calendars/${await defaultCalendarOf(user)}/events`;
        const series = await weekly(user, url);
        const one = await call(user, 'PUT', `${url}/${series.id}`, {
            scope: 'this',
            occurrence: '2027-01-11',
            title: 'One',
            etag: series.etag,
        });
        const { etag } = await assertJson<CalendarEvent>(one);
        expect(
            (await call(user, 'DELETE', `${url}/${series.id}?etag=stale&scope=this&occurrence=2027-01-18`)).status,
        ).toBe(412);
        expect(
            (await call(user, 'DELETE', `${url}/${series.id}?etag=${etag}&scope=this&occurrence=2027-01-18`)).status,
        ).toBe(200);
        const split = await call(user, 'PUT', `${url}/${series.id}`, {
            scope: 'this-and-following',
            occurrence: '2027-01-25',
            title: 'Later',
        });
        expect(split.status).toBe(200);
        expect(await shown(user, url)).toEqual([
            '2027-01-04 Weekly true',
            '2027-01-11 One true',
            '2027-01-25 Later false',
        ]);
    });

    test('a monthly series moved over the end of a month shows the same dates to its owner and a guest', async () => {
        const { organizer, guest, url, guestUrl, series } = await invited();
        const read = async (user: TestUser, eventsUrl: string) => {
            const range = `/event-range/${Date.UTC(2027, 0, 1) / 1000}/${Date.UTC(2028, 0, 1) / 1000}`;
            const rows = await drawnFrom(await call(user, 'GET', eventsUrl.replace(/\/events$/, range)));
            return rows.map((row) => `${row.occurrenceDate} ${row.title}`).toSorted();
        };
        const put = async (body: object) =>
            expect((await call(organizer, 'PUT', `${url}/${series.id}`, body)).status).toBe(200);
        await put({ scope: 'all', rrule: 'FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=28;COUNT=4' });
        await put({ scope: 'this', occurrence: '2027-07-28', title: 'Renamed' });
        const moved = { startTime: new Date('2027-05-01T09:00:00Z'), endTime: new Date('2027-05-01T10:00:00Z') };
        await put({ scope: 'all', occurrence: '2027-04-28', ...moved });
        const dates = ['2027-02-01 Weekly', '2027-05-01 Weekly', '2027-08-01 Renamed', '2027-11-01 Weekly'];
        expect(await read(organizer, url)).toEqual(dates);
        await eventually(
            async () => (await read(guest, guestUrl)).join() === dates.join(),
            "the member's copy to move",
        );
    });

    test('a date the series does not hold is a 404, and an edited date by its own id a 400', async () => {
        const user = await freshUser('Scoped refusals');
        const url = `/calendar/${user.id}/calendars/${await defaultCalendarOf(user)}/events`;
        const series = await weekly(user, url);
        const one = await assertJson<CalendarEvent>(
            await call(user, 'PUT', `${url}/${series.id}`, { scope: 'this', occurrence: '2027-01-11', title: 'One' }),
        );
        const body = { scope: 'all', occurrence: '2027-01-05', title: 'X' };
        expect((await call(user, 'PUT', `${url}/${series.id}`, body)).status).toBe(404);
        expect((await call(user, 'PUT', `${url}/${one.id}`, { ...body, occurrence: '2027-01-11' })).status).toBe(400);
        expect((await call(user, 'PUT', `${url}/${one.id}`, { title: 'X' })).status).toBe(400);
        expect((await call(user, 'DELETE', `${url}/${one.id}?scope=this&occurrence=2027-01-11`)).status).toBe(400);
        expect((await call(user, 'DELETE', `${url}/${one.id}`)).status).toBe(400);
        expect((await call(user, 'PUT', `${url}/${one.id}/move`, { targetCalendarId: one.calendarId })).status).toBe(
            400,
        );
        expect(await shown(user, url)).toEqual([
            '2027-01-04 Weekly true',
            '2027-01-11 One true',
            '2027-01-18 Weekly true',
            '2027-01-25 Weekly true',
        ]);
    });

    // The edit dialog sends a description the user cleared as null.
    test.each([null, ''])(
        'a description cleared from one date as %p leaves the whole series without one',
        async (description) => {
            const user = await freshUser('Scoped cleared description');
            const url = `/calendar/${user.id}/calendars/${await defaultCalendarOf(user)}/events`;
            const series = await weekly(user, url, { description: 'Agenda' });
            const body = { scope: 'all', occurrence: '2027-01-11', description, etag: series.etag };
            await assertJson<CalendarEvent>(await call(user, 'PUT', `${url}/${series.id}`, body));
            expect((await dates(user, url)).map((row) => row.description)).toEqual([null, null, null, null]);
        },
    );

    test('a calendar shared to read refuses a scoped write, and one shared to write takes it', async () => {
        const owner = await freshUser('Scoped sharer');
        const calendarId = await defaultCalendarOf(owner);
        const url = `/calendar/${owner.id}/calendars/${calendarId}/events`;
        const series = await weekly(owner, url);
        const share = (permission: string) =>
            call(owner, 'PUT', `/calendar/${owner.id}/calendars/${calendarId}`, {
                shares: [
                    { targetId: ctx.bob.user.email, permission },
                    { targetId: ctx.charlie.user.email, permission: 'read' },
                ],
            });
        await assertJson(await share('write'));
        const edit = { scope: 'this', occurrence: '2027-01-11', title: 'By Bob' };
        expect((await call(ctx.charlie.user, 'PUT', `${url}/${series.id}`, edit)).status).toBe(403);
        expect((await call(ctx.charlie.user, 'DELETE', `${url}/${series.id}?scope=all`)).status).toBe(403);
        expect((await call(ctx.bob.user, 'PUT', `${url}/${series.id}`, edit)).status).toBe(200);
        expect(
            (await call(ctx.bob.user, 'DELETE', `${url}/${series.id}?scope=this-and-following&occurrence=2027-01-25`))
                .status,
        ).toBe(200);
        expect(await shown(owner, url)).toEqual([
            '2027-01-04 Weekly true',
            '2027-01-11 By Bob true',
            '2027-01-18 Weekly true',
        ]);
    });

    test("a member splits a series on their team's calendar", async () => {
        const teamId = await createTeam(ctx, getPublicConfig().orgId, `Scoped team ${crypto.randomUUID()}`);
        await assertJson(
            await call(ctx.alice.user, 'PUT', `/team/${teamOwnerId(teamId)}/settings`, { calendar: { enabled: true } }),
        );
        await addMember(ctx, teamId, ctx.bob.user.id);
        const team = teamOwnerId(teamId);
        const calendarId = await defaultCalendarOf(ctx.bob.user, team);
        // Membership alone reads a team's calendar, and a share to the team lets its members write.
        const shares = [{ targetId: `team_${teamId}`, permission: 'write' }];
        await assertJson(await call(ctx.alice.user, 'PUT', `/calendar/${team}/calendars/${calendarId}`, { shares }));
        const url = `/calendar/${team}/calendars/${calendarId}/events`;
        const series = await weekly(ctx.bob.user, url);
        const split = await call(ctx.bob.user, 'PUT', `${url}/${series.id}`, {
            scope: 'this-and-following',
            occurrence: '2027-01-18',
            title: 'Later',
        });
        expect(split.status).toBe(200);
        expect(await shown(ctx.bob.user, url)).toEqual([
            '2027-01-04 Weekly true',
            '2027-01-11 Weekly true',
            '2027-01-18 Later false',
            '2027-01-25 Later false',
        ]);
    });

    test.each([
        ['a color', { color: '#ff0000' }],
        ['reminders', { reminders: [] }],
    ])("%s alone on one date keeps that date's guests", async (_, data) => {
        const { organizer, guest, url, guestUrl, series } = await invited();
        const body = { scope: 'this', occurrence: '2027-01-18', data };
        expect((await call(organizer, 'PUT', `${url}/${series.id}`, body)).status).toBe(200);
        const date = findOrFail(await dates(organizer, url), (row) => row.occurrenceDate === '2027-01-18');
        expect(date.data?.attendees?.map((row) => row.email)).toEqual([guest.email]);
        expect(await shown(guest, guestUrl)).toEqual(FOUR_MONDAYS);
    });

    test('one date that would end before it starts is a 400 and writes nothing', async () => {
        const user = await freshUser('Scoped bad end');
        const url = `/calendar/${user.id}/calendars/${await defaultCalendarOf(user)}/events`;
        const series = await weekly(user, url);
        const renamed = { scope: 'this', occurrence: '2027-01-11', title: 'One' };
        expect((await call(user, 'PUT', `${url}/${series.id}`, renamed)).status).toBe(200);
        const statuses = [];
        for (const occurrence of ['2027-01-11', '2027-01-18']) {
            const body = { scope: 'this', occurrence, endTime: new Date(`${occurrence}T08:00:00Z`) };
            statuses.push((await call(user, 'PUT', `${url}/${series.id}`, body)).status);
        }
        expect(statuses).toEqual([400, 400]);
        expect((await dates(user, url)).map((row) => new Date(row.endTime).toISOString())).toEqual(
            ['04', '11', '18', '25'].map((day) => `2027-01-${day}T10:00:00.000Z`),
        );
    });

    // The second names no day, so a write that looked for its first one before refusing it would never answer.
    test.each([
        ['a library refuses', 'FREQ=DAILY;BYSETPOS=400'],
        ['repeats every second', 'FREQ=SECONDLY;BYSETPOS=2'],
        ['ends before the event starts', 'FREQ=WEEKLY;UNTIL=20270101'],
    ])('a rule that %s is a 400 on a create, a split and a series edit, and writes nothing', async (_, rrule) => {
        const user = await freshUser('Scoped bad rule');
        const url = `/calendar/${user.id}/calendars/${await defaultCalendarOf(user)}/events`;
        const series = await weekly(user, url);
        const created = await call(user, 'POST', url, {
            title: 'Refused',
            startTime: new Date('2027-01-05T09:00:00Z'),
            endTime: new Date('2027-01-05T10:00:00Z'),
            allDay: false,
            rrule,
        });
        const statuses = [created.status];
        for (const scope of ['this-and-following', 'all']) {
            const body = { scope, occurrence: '2027-01-18', rrule };
            statuses.push((await call(user, 'PUT', `${url}/${series.id}`, body)).status);
        }
        expect(statuses).toEqual([400, 400, 400]);
        expect(await shown(user, url)).toEqual([
            '2027-01-04 Weekly true',
            '2027-01-11 Weekly true',
            '2027-01-18 Weekly true',
            '2027-01-25 Weekly true',
        ]);
    });

    test('a split the storage budget refuses is a 507 and leaves the old series whole', async () => {
        const user = await freshUser('Scoped quota');
        const url = `/calendar/${user.id}/calendars/${await defaultCalendarOf(user)}/events`;
        const series = await weekly(user, url, { description: 'x'.repeat(1.5 * MB) });
        const original = getServerSettings().quotas.homeDataMaxMB;
        try {
            const home = await getHome(user.id);
            await updateServerSettings({ quotas: { homeDataMaxMB: (await sizeHome(home, [])).homeData.used / MB } });
            const split = await call(user, 'PUT', `${url}/${series.id}`, {
                scope: 'this-and-following',
                occurrence: '2027-01-18',
                title: 'Later',
            });
            expect(split.status).toBe(507);
        } finally {
            await updateServerSettings({ quotas: { homeDataMaxMB: original } });
        }
        expect(await shown(user, url)).toEqual([
            '2027-01-04 Weekly true',
            '2027-01-11 Weekly true',
            '2027-01-18 Weekly true',
            '2027-01-25 Weekly true',
        ]);
    });
});

describe('"Does not repeat" on a whole series', () => {
    // The organizer's stored file, read the way their CalDAV client reads it, its folded lines joined.
    async function storedLines(user: TestUser, uid: string): Promise<string[]> {
        const calendarId = await defaultCalendarOf(user);
        const home = await getHome(user.id);
        const resource = findOrFail(await home.calendar.listResources(calendarId), (r) => r.uid === uid);
        const res = await davRequest('GET', `/dav/calendars/${user.id}/${calendarId}/${resource.uri}`, user);
        expect(res.status).toBe(200);
        return (await res.text()).replace(/\r\n[ \t]/g, '').split('\r\n');
    }

    test.each([
        ['all, from a later date', 'all', '2027-01-18'],
        ['this and following, from the first date', 'this-and-following', '2027-01-04'],
    ])('at %s, the organizer and the guest keep that one date', async (_, scope, occurrence) => {
        const { organizer, guest, url, guestUrl, series, read } = await invited();
        const body = { scope, occurrence, rrule: null, etag: series.etag };
        const saved = await assertJson<CalendarEvent>(await call(organizer, 'PUT', `${url}/${series.id}`, body));
        expect([saved.id, saved.uid, saved.rrule]).toEqual([series.id, series.uid, null]);
        const one = [`${occurrence} Weekly true`];
        expect(await shown(organizer, url)).toEqual(one);
        await eventually(async () => (await shown(guest, guestUrl)).length === 1, 'one date');
        expect(await shown(guest, guestUrl)).toEqual(one);
        const lines = await storedLines(organizer, series.uid);
        const repeats = /^(RRULE|RDATE|EXDATE|X-EIGEN-EXDATE|RECURRENCE-ID)[:;]/;
        expect(lines.filter((line) => line === 'BEGIN:VEVENT' || repeats.test(line))).toEqual(['BEGIN:VEVENT']);
        expect((await read(organizer, `${url}/${series.id}`)).sequence).toBeGreaterThan(series.sequence);
    });

    test('a guest of an edited date that went is told it was cancelled', async () => {
        const { organizer, url, series, read } = await invited();
        const other = await freshUser('Edited date guest');
        const otherUrl = `/calendar/${other.id}/calendars/${await defaultCalendarOf(other)}/events`;
        const date = await read(organizer, `${url}/${series.id}`);
        const attendees = [
            ...(date.data?.attendees ?? []),
            { email: other.email, status: 'pending', role: 'required' },
        ];
        const edit = { scope: 'this', occurrence: '2027-01-25', data: { attendees } };
        expect((await call(organizer, 'PUT', `${url}/${series.id}`, edit)).status).toBe(200);
        await eventually(async () => (await shown(other, otherUrl)).length === 1, 'the date');
        const body = { scope: 'all', occurrence: '2027-01-11', rrule: null };
        expect((await call(organizer, 'PUT', `${url}/${series.id}`, body)).status).toBe(200);
        expect(await shown(organizer, url)).toEqual(['2027-01-11 Weekly true']);
        await eventually(async () => (await dates(other, otherUrl)).length === 0, 'the cancel');
    });

    test('a one-off event and an invitation stay as they were', async () => {
        const { organizer, guest, url, guestUrl, read } = await invited();
        const once = await assertJson<CalendarEvent>(
            await call(organizer, 'POST', url, {
                title: 'Once',
                startTime: new Date('2027-01-05T09:00:00Z'),
                endTime: new Date('2027-01-05T10:00:00Z'),
                allDay: false,
            }),
        );
        const [copy] = await dates(guest, guestUrl);
        for (const [user, eventUrl] of [
            [organizer, `${url}/${once.id}`],
            [guest, `${guestUrl}/${copy.parentEventId ?? copy.id}`],
        ] as const) {
            const { etag } = await read(user, eventUrl);
            expect((await call(user, 'PUT', eventUrl, { scope: 'all', rrule: null, etag })).status).toBe(200);
            expect((await read(user, eventUrl)).etag).toBe(etag);
        }
        expect(await shown(guest, guestUrl)).toEqual(FOUR_MONDAYS);
    });
});
