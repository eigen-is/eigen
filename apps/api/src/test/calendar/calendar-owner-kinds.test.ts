import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'node:fs';
import { CALENDAR_NAME_MAX_LENGTH } from '@workspace/lib/constants/calendar';
import type { CalendarItem, SharedCalendar } from '@workspace/lib/types/calendar';
import { orgOwnerId, teamOwnerId } from '@workspace/lib/types/owner';
import { eq } from 'drizzle-orm';
import { user as userSchema } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import { getTeamHomePath, getUserHomePath } from '../../lib/config/paths';
import { getPublicConfig } from '../../lib/config/server-config';
import { atHome, getHome } from '../../lib/home';
import { evictHome } from '../../lib/home/get-home';
import { pushToHomes } from '../../lib/home/home-relay';
import { createMember } from '../../lib/user/member';
import { testRef } from '../reference-test-helpers';
import type { TestContext } from '../setup';
import { addMember, assertJson, authedRequest, createTeam, createTestUser, findOrFail, getTestContext } from '../setup';

let ctx: TestContext;

beforeAll(async () => {
    ctx = await getTestContext();
    // Creating a team and adding a member both act on alice's active organization.
    await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/set-active', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ organizationId: getPublicConfig().orgId }),
    });
});

async function createUserWithoutSignIn(role: 'user' | 'guest'): Promise<string> {
    const created = await createMember({
        email: `owner-kind-${crypto.randomUUID()}@test.eigen.is`,
        password: 'testpassword123',
        name: 'Owner',
    });
    // createMember makes only members, so a guest gets its role directly.
    if (role === 'guest') {
        getAuthDrizzleDb().update(userSchema).set({ role: 'guest' }).where(eq(userSchema.id, created.id)).run();
    }
    return created.id;
}

// What bob gets back from the three calendar reads that take another owner's id.
async function answersFor(ownerId: string): Promise<{ event: number; sharedWithMe: unknown; access: number }> {
    const token = ctx.bob.user.sessionToken;
    const event = await authedRequest(token, `/calendar/${ownerId}/calendars/some-calendar/events/some-event`);
    const shared = await authedRequest(token, `/calendar/${ownerId}/shared-with-me`);
    const access = await authedRequest(token, `/calendar/${ownerId}/calendars/some-calendar/access`);
    expect(shared.status).toBe(200);
    return { event: event.status, sharedWithMe: await shared.json(), access: access.status };
}

const NO_ACCESS = { event: 403, sharedWithMe: [], access: 403 };

// A team alice made, which bob may join. Its home folder appears only once something opens the home.
async function createTeamFor(member: 'bob' | 'nobody'): Promise<string> {
    const teamId = await createTeam(ctx, getPublicConfig().orgId, `Owner kind ${crypto.randomUUID()}`);
    if (member === 'bob') await addMember(ctx, teamId, ctx.bob.user.id);
    return teamId;
}

async function statusAndMessage(response: Response): Promise<{ status: number; message: string }> {
    return { status: response.status, message: await response.text() };
}

function createEvent(token: string, ownerId: string, calendarId: string): Promise<Response> {
    return authedRequest(token, `/calendar/${ownerId}/calendars/${calendarId}/events`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            title: 'Owner kind',
            startTime: '2027-07-01T09:00:00.000Z',
            endTime: '2027-07-01T10:00:00.000Z',
            allDay: false,
        }),
    });
}

describe('A calendar read for an owner without a calendar of theirs to see', () => {
    test('a user who never signed in answers as no access, and gets no home', async () => {
        const ownerId = await createUserWithoutSignIn('user');
        expect(await answersFor(ownerId)).toEqual(NO_ACCESS);
        expect(fs.existsSync(getUserHomePath(ownerId))).toBe(false);
        expect(atHome(ownerId)).toBe(false);
    });

    test('a guest answers as no access, and its home stays closed', async () => {
        const ownerId = await createUserWithoutSignIn('guest');
        expect(await answersFor(ownerId)).toEqual(NO_ACCESS);
        expect(fs.existsSync(getUserHomePath(ownerId))).toBe(false);
        expect(atHome(ownerId)).toBe(false);
    });

    test('an organization answers as no access', async () => {
        expect(await answersFor(orgOwnerId(getPublicConfig().orgId))).toEqual(NO_ACCESS);
    });

    test('an id without a user answers the same as a user without a share', async () => {
        const missing = crypto.randomUUID().replaceAll('-', '');
        expect(await answersFor(missing)).toEqual(NO_ACCESS);
        expect(atHome(missing)).toBe(false);
        // Other tests share alice's calendars with bob, so the user without a share has a home of its own.
        const existing = await createTestUser(
            `owner-kind-${crypto.randomUUID()}@test.eigen.is`,
            'testpassword123',
            'Owner',
        );
        await getHome(existing.id);
        expect(await answersFor(existing.id)).toEqual(NO_ACCESS);
    });

    test('a user who signed in and was then made a guest answers as no access', async () => {
        const demoted = await createTestUser(
            `owner-kind-${crypto.randomUUID()}@test.eigen.is`,
            'testpassword123',
            'Owner',
        );
        await getHome(demoted.id);
        getAuthDrizzleDb().update(userSchema).set({ role: 'guest' }).where(eq(userSchema.id, demoted.id)).run();
        await evictHome(demoted.id);
        expect(fs.existsSync(getUserHomePath(demoted.id))).toBe(true);
        expect(await answersFor(demoted.id)).toEqual(NO_ACCESS);
    });

    // Each pair differs only in whether the folder the id would climb to exists on the server's disk.
    test('an id that is no user or team id answers as no access, whatever exists on the disk', async () => {
        const up = '..%2F'.repeat(30);
        const ids = [
            `${up}tmp`,
            `${up}no-such-folder`,
            `external_${up}tmp`,
            `external_${up}no-such-folder`,
            `${up}tmp%2Fa%40b.c%2F..`,
            `${up}no-such-folder%2Fa%40b.c%2F..`,
            'external_..',
            'external_%2Ftmp',
            '..%2f..',
            '%2Ftmp',
            'external_',
            '%20',
            teamOwnerId('a'.repeat(32)),
        ];
        const answers = [];
        for (const id of ids) {
            const token = ctx.bob.user.sessionToken;
            const shared = await authedRequest(token, `/calendar/${id}/shared-with-me`);
            const access = await authedRequest(token, `/calendar/${id}/calendars/some-calendar/access`);
            answers.push([id, shared.status, await shared.text(), access.status]);
        }
        expect(answers).toEqual(ids.map((id) => [id, 200, '[]', 403]));
    });
});

describe('A calendar route on a team', () => {
    const DISABLED = { status: 404, message: 'Team calendar is disabled' };

    test('answers 404 to a member while the team calendar is off', async () => {
        const owner = teamOwnerId(await createTeamFor('bob'));
        await getHome(owner);
        const token = ctx.bob.user.sessionToken;
        const calendar = `/calendar/${owner}/calendars/some-calendar`;
        expect(await statusAndMessage(await authedRequest(token, `${calendar}/events/some-event`))).toEqual(DISABLED);
        expect(await statusAndMessage(await authedRequest(token, `${calendar}/access`))).toEqual(DISABLED);
        expect(await statusAndMessage(await createEvent(token, owner, 'some-calendar'))).toEqual(DISABLED);
    });

    // A team whose calendar is off has no calendar, so it shares none.
    test('gives a member no shares while the team calendar is off', async () => {
        const owner = teamOwnerId(await createTeamFor('bob'));
        await getHome(owner);
        const shared = await authedRequest(ctx.bob.user.sessionToken, `/calendar/${owner}/shared-with-me`);
        expect(shared.status).toBe(200);
        expect(await shared.json()).toEqual([]);
    });

    test('gives a member of a team without a home folder no shares, and a write or a read opens the home', async () => {
        const teamId = await createTeamFor('bob');
        const owner = teamOwnerId(teamId);
        const token = ctx.bob.user.sessionToken;
        const shared = await authedRequest(token, `/calendar/${owner}/shared-with-me`);
        expect(await shared.json()).toEqual([]);
        expect(fs.existsSync(getTeamHomePath(teamId))).toBe(false);
        expect(await statusAndMessage(await createEvent(token, owner, 'some-calendar'))).toEqual(DISABLED);
        expect(fs.existsSync(getTeamHomePath(teamId))).toBe(true);
        const read = await authedRequest(token, `/calendar/${owner}/calendars/some-calendar/events/some-event`);
        expect(await statusAndMessage(read)).toEqual(DISABLED);
    });

    test('lets a member without a share read a team calendar that is on, and not write it', async () => {
        const owner = teamOwnerId(await createTeamFor('bob'));
        const enabled = await authedRequest(ctx.alice.user.sessionToken, `/team/${owner}/settings`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ calendar: { enabled: true } }),
        });
        expect(enabled.status).toBe(200);
        const token = ctx.bob.user.sessionToken;
        const read = await authedRequest(token, `/calendar/${owner}/calendars/some-calendar/events/some-event`);
        expect(await statusAndMessage(read)).toEqual({ status: 404, message: 'Event not found' });
        expect(await statusAndMessage(await createEvent(token, owner, 'some-calendar'))).toEqual({
            status: 403,
            message: 'Write permission required',
        });
    });

    test('refuses someone who is no member before it opens the team home', async () => {
        const teamId = await createTeamFor('nobody');
        const owner = teamOwnerId(teamId);
        const read = await authedRequest(
            ctx.bob.user.sessionToken,
            `/calendar/${owner}/calendars/some-calendar/events/some-event`,
        );
        expect(await statusAndMessage(read)).toEqual({ status: 403, message: 'Not a member of this team' });
        expect(await statusAndMessage(await createEvent(ctx.bob.user.sessionToken, owner, 'some-calendar'))).toEqual({
            status: 403,
            message: 'Not a member of this team',
        });
        expect(fs.existsSync(getTeamHomePath(teamId))).toBe(false);
        expect(atHome(owner)).toBe(false);
    });
});

describe("A calendar route on the caller's own id", () => {
    test('writes and reads the own calendar, and an unknown event answers 404', async () => {
        const token = ctx.bob.user.sessionToken;
        const own = ctx.bob.user.id;
        const calendars = await assertJson<CalendarItem[]>(await authedRequest(token, `/calendar/${own}/calendars`));
        const calendarId = findOrFail(calendars, (calendar) => calendar.isDefault).id;
        const created = await assertJson<{ id: string }>(await createEvent(token, own, calendarId));
        const read = await authedRequest(token, `/calendar/${own}/calendars/${calendarId}/events/${created.id}`);
        expect((await assertJson<{ title: string }>(read)).title).toBe('Owner kind');
        const unknown = await authedRequest(token, `/calendar/${own}/calendars/${calendarId}/events/no-such-event`);
        expect(await statusAndMessage(unknown)).toEqual({ status: 404, message: 'Event not found' });
    });
});

describe("A calendar collection route on another user's id", () => {
    const token = () => ctx.bob.user.sessionToken;
    const RANGE = `event-range/${Date.UTC(2027, 0, 1) / 1000}/${Date.UTC(2027, 1, 1) / 1000}`;

    async function calendarsOf(sessionToken: string, ownerId: string): Promise<CalendarItem[]> {
        return assertJson<CalendarItem[]>(await authedRequest(sessionToken, `/calendar/${ownerId}/calendars`));
    }

    function writeCalendar(ownerId: string, method: string, path = '', body?: object): Promise<Response> {
        return authedRequest(token(), `/calendar/${ownerId}/calendars${path}`, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: body && JSON.stringify(body),
        });
    }

    test('answers 403 and writes nothing, for another user, an organization and an id without a user', async () => {
        const created = await writeCalendar(ctx.bob.user.id, 'POST', '', { name: 'Bob only' });
        const bobCalendarId = (await assertJson<CalendarItem>(created)).id;
        const bobBefore = await calendarsOf(token(), ctx.bob.user.id);
        const aliceBefore = await calendarsOf(ctx.alice.user.sessionToken, ctx.alice.user.id);
        const foreign = [
            ctx.alice.user.id,
            orgOwnerId(getPublicConfig().orgId),
            crypto.randomUUID().replaceAll('-', ''),
        ];
        for (const ownerId of foreign) {
            const answers = [
                await authedRequest(token(), `/calendar/${ownerId}/calendars`),
                await authedRequest(token(), `/calendar/${ownerId}/${RANGE}`),
                await writeCalendar(ownerId, 'POST', '', { name: 'Not mine' }),
                await writeCalendar(ownerId, 'PUT', `/${bobCalendarId}`, { name: 'Renamed' }),
                await writeCalendar(ownerId, 'DELETE', `/${bobCalendarId}`),
            ];
            expect(answers.map((answer) => answer.status)).toEqual([403, 403, 403, 403, 403]);
        }
        expect(await calendarsOf(token(), ctx.bob.user.id)).toEqual(bobBefore);
        expect(await calendarsOf(ctx.alice.user.sessionToken, ctx.alice.user.id)).toEqual(aliceBefore);
    });

    test("still answers the caller's own id and a team they are a member of", async () => {
        const team = teamOwnerId(await createTeamFor('bob'));
        const enabled = await authedRequest(ctx.alice.user.sessionToken, `/team/${team}/settings`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ calendar: { enabled: true } }),
        });
        expect(enabled.status).toBe(200);
        for (const ownerId of [ctx.bob.user.id, team]) {
            expect((await authedRequest(token(), `/calendar/${ownerId}/calendars`)).status).toBe(200);
            expect((await authedRequest(token(), `/calendar/${ownerId}/${RANGE}`)).status).toBe(200);
        }
    });
});

describe('The list of calendars shared with a user', () => {
    function sharedWithBob(): Promise<Response> {
        return authedRequest(ctx.bob.user.sessionToken, `/calendar/${ctx.bob.user.id}/shared`);
    }

    test('asks no team that has no home folder, and creates none', async () => {
        const teamId = await createTeamFor('bob');
        expect((await sharedWithBob()).status).toBe(200);
        expect(fs.existsSync(getTeamHomePath(teamId))).toBe(false);
        expect(atHome(teamOwnerId(teamId))).toBe(false);
    });

    test('asks no user who has no home folder, and creates none', async () => {
        const ownerId = await createUserWithoutSignIn('user');
        const share = { type: 'calendar:share', ownerId, calendarId: 'some-calendar', name: 'Never opened' } as const;
        await pushToHomes([ctx.bob.user.id], { ...share, permission: 'read' });
        try {
            const shared = await assertJson<SharedCalendar[]>(await sharedWithBob());
            expect(shared.some((entry) => entry.ownerUserId === ownerId)).toBe(true);
            expect(fs.existsSync(getUserHomePath(ownerId))).toBe(false);
            expect(atHome(ownerId)).toBe(false);
        } finally {
            await pushToHomes([ctx.bob.user.id], { ...share, permission: null });
        }
    });
});

describe('A calendar message to a home without a calendar', () => {
    const rsvp = { type: 'calendar:rsvp', eventId: 'some-event', status: 'accepted' } as const;

    // A delivery that fails is logged and never thrown, so the log shows whether the home ignored the message.
    async function errorsLoggedFor(targetId: string): Promise<string[]> {
        const errors = spyOn(console, 'error').mockImplementation(() => {});
        try {
            await pushToHomes([targetId], { ...rsvp, attendee: testRef(ctx.bob.user.id) });
            return errors.mock.calls.map((call) => String(call[0]));
        } finally {
            errors.mockRestore();
        }
    }

    test('is ignored by a guest home', async () => {
        expect(await errorsLoggedFor(await createUserWithoutSignIn('guest'))).toEqual([]);
    });

    test('is ignored by a team home whose calendar is off', async () => {
        expect(await errorsLoggedFor(teamOwnerId(await createTeamFor('nobody')))).toEqual([]);
    });
});

test('a team whose name is longer than a calendar takes still opens', async () => {
    const teamId = await createTeam(ctx, getPublicConfig().orgId, 'T'.repeat(CALENDAR_NAME_MAX_LENGTH + 1));
    const settings = await authedRequest(ctx.alice.user.sessionToken, `/team/${teamOwnerId(teamId)}/settings`);
    expect(settings.status).toBe(200);
});
