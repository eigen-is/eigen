import { beforeAll, describe, expect, test } from 'bun:test';
import { teamOwnerId } from '@workspace/lib/types';
import type { CalendarEvent, CalendarEventOccurrence, CalendarItem } from '@workspace/lib/types/calendar';
import { getPublicConfig } from '../../lib/config/server-config';
import { getServerSettings, updateServerSettings } from '../../lib/config/server-settings';
import { getHome } from '../../lib/home/get-home';
import { sizeHome } from '../../lib/home/home-jobs';
import type { TestContext, TestUser } from '../setup';
import { addMember, assertJson, call, createTeam, findOrFail, freshUser, getTestContext } from '../setup';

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
async function weekly(user: TestUser, eventsUrl: string, description = ''): Promise<CalendarEvent> {
    return assertJson<CalendarEvent>(
        await call(user, 'POST', eventsUrl, {
            title: 'Weekly',
            description,
            startTime: new Date('2027-01-04T09:00:00Z'),
            endTime: new Date('2027-01-04T10:00:00Z'),
            allDay: false,
            rrule: 'FREQ=WEEKLY;COUNT=4',
            timezone: 'UTC',
        }),
    );
}

async function shown(user: TestUser, eventsUrl: string): Promise<string[]> {
    const from = Date.UTC(2027, 0, 1) / 1000;
    const to = Date.UTC(2027, 2, 1) / 1000;
    const url = eventsUrl.replace(/\/events$/, `/event-range/${from}/${to}`);
    const rows = await assertJson<CalendarEventOccurrence[]>(await call(user, 'GET', url));
    return rows.map((row) => `${row.occurrenceDate} ${row.title} ${row.uid === rows[0].uid}`).toSorted();
}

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

    // A create is a series of its own: the fields an older client sent to save one date of a series are not read.
    test('a create that names a series and a date makes an event of its own, and leaves the series alone', async () => {
        const user = await freshUser('Create beside a series');
        const url = `/calendar/${user.id}/calendars/${await defaultCalendarOf(user)}/events`;
        const series = await weekly(user, url);
        const created = await assertJson<CalendarEvent>(
            await call(user, 'POST', url, {
                title: 'Apart',
                startTime: new Date('2027-01-11T12:00:00Z'),
                endTime: new Date('2027-01-11T13:00:00Z'),
                allDay: false,
                parentEventId: series.id,
                recurrenceDate: '2027-01-11',
                status: 'cancelled',
            }),
        );
        expect([created.parentEventId, created.recurrenceDate, created.status]).toEqual([null, null, 'confirmed']);
        expect(created.uid).not.toBe(series.uid);
        expect(await shown(user, url)).toEqual([
            '2027-01-04 Weekly true',
            '2027-01-11 Apart false',
            '2027-01-11 Weekly true',
            '2027-01-18 Weekly true',
            '2027-01-25 Weekly true',
        ]);
    });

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

    test('a rule a library refuses is a 400 on a create, a split and a series edit, and writes nothing', async () => {
        const user = await freshUser('Scoped bad rule');
        const url = `/calendar/${user.id}/calendars/${await defaultCalendarOf(user)}/events`;
        const series = await weekly(user, url);
        const rrule = 'FREQ=DAILY;BYSETPOS=400';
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
        const series = await weekly(user, url, 'x'.repeat(1.5 * MB));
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
