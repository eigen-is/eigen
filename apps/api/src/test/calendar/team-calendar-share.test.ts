import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { teamOwnerId } from '@workspace/lib/types';
import type {
    CalendarEvent,
    CalendarEventOccurrence,
    CalendarItem,
    SharedCalendar,
} from '@workspace/lib/types/calendar';
import type { Notification } from '@workspace/lib/types/notification';
import { getServerConfig } from '../../lib/config/server-config';
import { getHome } from '../../lib/home';
import { clearHomeRestoring, markHomeRestoring } from '../../lib/home/get-home';
import * as mailer from '../../lib/mailer/mailer';
import { makeSyntheticUser } from '../../lib/user';
import { addMember, assertJson, authedRequest, createTeam, eventually, findOrFail, getTestContext } from '../setup';

describe('Team Calendar Share (push to existing members)', () => {
    let ctx: Awaited<ReturnType<typeof getTestContext>>;
    let orgId: string;
    let teamId: string;
    let aliceCalendarId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        const config = getServerConfig();
        orgId = config!.orgId;

        // Set active org for Alice
        await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/set-active', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ organizationId: orgId }),
        });

        // Create a team
        const teamRes = await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/create-team', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                name: 'Calendar Share Team',
                organizationId: orgId,
            }),
        });
        const team = await assertJson<{ id: string }>(teamRes);
        teamId = team.id;

        // Enable calendar for the team (disabled by default)
        await authedRequest(ctx.alice.user.sessionToken, `/team/${teamOwnerId(teamId)}/settings`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ calendar: { enabled: true } }),
        });

        // Add Bob to the team
        await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/add-team-member', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ teamId, userId: ctx.bob.user.id }),
        });

        // Get Alice's default calendar
        const calRes = await authedRequest(ctx.alice.user.sessionToken, `/calendar/${ctx.alice.user.id}/calendars`);
        const calendars = await assertJson<CalendarItem[]>(calRes);
        aliceCalendarId = findOrFail(calendars, (c) => c.isDefault).id;
    });

    test('Alice shares calendar with team, Bob (existing member) sees it', async () => {
        // Alice shares her calendar with the team
        const shareRes = await authedRequest(
            ctx.alice.user.sessionToken,
            `/calendar/${ctx.alice.user.id}/calendars/${aliceCalendarId}`,
            {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    shares: [{ targetId: `team_${teamId}`, permission: 'read' }],
                }),
            },
        );
        expect(shareRes.status).toBe(200);

        // Bob should see Alice's shared calendar in his shared list
        const sharedRes = await authedRequest(ctx.bob.user.sessionToken, `/calendar/${ctx.bob.user.id}/shared`);
        const shared = await assertJson<SharedCalendar[]>(sharedRes);
        const found = findOrFail(shared, (s) => s.calendarId === aliceCalendarId);
        expect(found.permission).toBe('read');
    });

    test('Charlie (not yet a member) does not see the shared calendar', async () => {
        const sharedRes = await authedRequest(ctx.charlie.user.sessionToken, `/calendar/${ctx.charlie.user.id}/shared`);
        const shared = await assertJson<SharedCalendar[]>(sharedRes);
        const found = shared.find((s: SharedCalendar) => s.calendarId === aliceCalendarId);
        expect(found).toBeUndefined();
    });

    test('Charlie added to team, sees shared calendar via reconciliation', async () => {
        // Add Charlie to the team
        await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/add-team-member', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ teamId, userId: ctx.charlie.user.id }),
        });

        // Charlie should now see Alice's shared calendar
        const sharedRes = await authedRequest(ctx.charlie.user.sessionToken, `/calendar/${ctx.charlie.user.id}/shared`);
        const shared = await assertJson<SharedCalendar[]>(sharedRes);
        const found = findOrFail(shared, (s) => s.calendarId === aliceCalendarId);
        expect(found.permission).toBe('read');
    });

    test('Bob can also see events via shared-with-me pull route', async () => {
        const res = await authedRequest(ctx.bob.user.sessionToken, `/calendar/${ctx.alice.user.id}/shared-with-me`);
        const results = await assertJson<SharedCalendar[]>(res);
        const found = results.find((r: SharedCalendar) => r.calendarId === aliceCalendarId);
        expect(found).toBeDefined();
    });

    test('non-member cannot list team calendars', async () => {
        // Create a separate team that Charlie is NOT a member of
        const team2Res = await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/create-team', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                name: 'Access Control Team',
                organizationId: orgId,
            }),
        });
        const team2 = await assertJson<{ id: string }>(team2Res);

        // Add only Bob, not Charlie
        await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/add-team-member', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ teamId: team2.id, userId: ctx.bob.user.id }),
        });

        // Charlie should get 403
        const res = await authedRequest(ctx.charlie.user.sessionToken, `/calendar/team_${team2.id}/calendars`);
        expect(res.status).toBe(403);
    });

    test('team member can list team calendars', async () => {
        const res = await authedRequest(ctx.bob.user.sessionToken, `/calendar/team_${teamId}/calendars`);
        const calendars = await assertJson<CalendarItem[]>(res);
        expect(calendars.length).toBeGreaterThanOrEqual(1);
    });

    test('disabled team calendar is removed from shared list', async () => {
        // Disable the team calendar (Alice is org admin)
        const settingsRes = await authedRequest(ctx.alice.user.sessionToken, `/team/${teamOwnerId(teamId)}/settings`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ calendar: { enabled: false } }),
        });
        const settingsData = await assertJson<{ calendar?: { enabled: boolean } }>(settingsRes);
        expect(settingsData.calendar?.enabled).toBe(false);

        // Bob's shared list should no longer include the team calendar
        const sharedRes = await authedRequest(ctx.bob.user.sessionToken, `/calendar/${ctx.bob.user.id}/shared`);
        const shared = await assertJson<SharedCalendar[]>(sharedRes);
        const teamCal = shared.find((s: SharedCalendar) => s.ownerUserId === `team_${teamId}`);
        expect(teamCal).toBeUndefined();

        // Re-enable
        await authedRequest(ctx.alice.user.sessionToken, `/team/${teamOwnerId(teamId)}/settings`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ calendar: { enabled: true } }),
        });

        // Should reappear
        const sharedRes2 = await authedRequest(ctx.bob.user.sessionToken, `/calendar/${ctx.bob.user.id}/shared`);
        const shared2 = await assertJson<SharedCalendar[]>(sharedRes2);
        const teamCal2 = shared2.find((s: SharedCalendar) => s.ownerUserId === `team_${teamId}`);
        expect(teamCal2).toBeDefined();
    });

    // A team that gives no answer says nothing about the share: only an answer, a team with no calendar, removes.
    test('a team home that gives no answer leaves the shared entries alone', async () => {
        const before = await assertJson<SharedCalendar[]>(
            await authedRequest(ctx.bob.user.sessionToken, `/calendar/${ctx.bob.user.id}/shared`),
        );
        expect(before.find((s) => s.ownerUserId === teamOwnerId(teamId))).toBeDefined();

        const errors = spyOn(console, 'error').mockImplementation(() => {});
        markHomeRestoring(teamOwnerId(teamId));
        let sharedRes: Response;
        try {
            sharedRes = await authedRequest(ctx.bob.user.sessionToken, `/calendar/${ctx.bob.user.id}/shared`);
        } finally {
            clearHomeRestoring(teamOwnerId(teamId));
            errors.mockRestore();
        }
        const shared = await assertJson<SharedCalendar[]>(sharedRes);

        expect(shared.find((s) => s.ownerUserId === teamOwnerId(teamId))).toBeDefined();
    });

    test('team settings require team membership', async () => {
        // Create a team Charlie is not in
        const team3Res = await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/create-team', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'Settings Team', organizationId: orgId }),
        });
        const team3 = await assertJson<{ id: string }>(team3Res);

        const res = await authedRequest(ctx.charlie.user.sessionToken, `/team/${teamOwnerId(team3.id)}/settings`);
        expect(res.status).toBe(403);
    });

    test('Alice creates event in shared calendar, Bob can read it via shared access', async () => {
        const now = new Date();
        const nowSec = Math.floor(now.getTime() / 1000);
        const createRes = await authedRequest(
            ctx.alice.user.sessionToken,
            `/calendar/${ctx.alice.user.id}/calendars/${aliceCalendarId}/events`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    title: 'Team Shared Event',
                    startTime: now,
                    endTime: new Date(now.getTime() + 3600_000),
                    allDay: false,
                }),
            },
        );
        expect(createRes.status).toBe(200);

        // Bob reads events from Alice's shared calendar
        const eventsRes = await authedRequest(
            ctx.bob.user.sessionToken,
            `/calendar/${ctx.alice.user.id}/calendars/${aliceCalendarId}/event-range/${nowSec - 86400}/${nowSec + 86400}`,
        );
        const events = await assertJson<CalendarEventOccurrence[]>(eventsRes);
        const found = events.find((e: CalendarEventOccurrence) => e.title === 'Team Shared Event');
        expect(found).toBeDefined();
    });
});

describe('Regression: Team calendar permission enforcement', () => {
    let ctx: Awaited<ReturnType<typeof getTestContext>>;
    let orgId: string;
    let permTeamId: string;
    let permTeamCalId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        const config = getServerConfig();
        orgId = config!.orgId;

        await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/set-active', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ organizationId: orgId }),
        });

        // Create a dedicated team for permission tests
        const teamRes = await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/create-team', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                name: 'Permission Enforcement Team',
                organizationId: orgId,
            }),
        });
        const team = await assertJson<{ id: string }>(teamRes);
        permTeamId = team.id;

        // Enable calendar for the team (disabled by default)
        await authedRequest(ctx.alice.user.sessionToken, `/team/${teamOwnerId(permTeamId)}/settings`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ calendar: { enabled: true } }),
        });

        // Add Bob to the team
        await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/add-team-member', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ teamId: permTeamId, userId: ctx.bob.user.id }),
        });

        // Get the team's default calendar
        const teamCalRes = await authedRequest(ctx.bob.user.sessionToken, `/calendar/team_${permTeamId}/calendars`);
        const teamCalendars = await assertJson<CalendarItem[]>(teamCalRes);
        permTeamCalId = teamCalendars[0].id;
    });

    test('team calendar defaults to read permission for members', async () => {
        const sharedRes = await authedRequest(ctx.bob.user.sessionToken, `/calendar/${ctx.bob.user.id}/shared`);
        const shared = await assertJson<SharedCalendar[]>(sharedRes);
        const teamCal = findOrFail(
            shared,
            (s) => s.ownerUserId === `team_${permTeamId}` && s.calendarId === permTeamCalId,
        );
        expect(teamCal.permission).toBe('read');
    });

    test('Bob with read permission can read events', async () => {
        const nowSec = Math.floor(Date.now() / 1000);
        const eventsRes = await authedRequest(
            ctx.bob.user.sessionToken,
            `/calendar/team_${permTeamId}/calendars/${permTeamCalId}/event-range/${nowSec - 86400}/${nowSec + 86400}`,
        );
        expect(eventsRes.status).toBe(200);
    });

    test('Bob with read permission cannot create events', async () => {
        const now = new Date();
        const createRes = await authedRequest(
            ctx.bob.user.sessionToken,
            `/calendar/team_${permTeamId}/calendars/${permTeamCalId}/events`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    title: 'Should Fail',
                    startTime: now,
                    endTime: new Date(now.getTime() + 3600_000),
                    allDay: false,
                }),
            },
        );
        expect(createRes.status).toBe(403);
    });

    test('upgrading to write permission allows event creation', async () => {
        // Set write permission on the team calendar (Alice is org admin)
        await authedRequest(ctx.alice.user.sessionToken, `/calendar/team_${permTeamId}/calendars/${permTeamCalId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                shares: [{ targetId: `team_${permTeamId}`, permission: 'write' }],
            }),
        });

        // Bob should now have write permission in shared list
        const sharedRes = await authedRequest(ctx.bob.user.sessionToken, `/calendar/${ctx.bob.user.id}/shared`);
        const shared = await assertJson<SharedCalendar[]>(sharedRes);
        const teamCal = findOrFail(
            shared,
            (s) => s.ownerUserId === `team_${permTeamId}` && s.calendarId === permTeamCalId,
        );
        expect(teamCal.permission).toBe('write');

        // Bob can now create events
        const now = new Date();
        const createRes = await authedRequest(
            ctx.bob.user.sessionToken,
            `/calendar/team_${permTeamId}/calendars/${permTeamCalId}/events`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    title: 'Permitted Event',
                    startTime: now,
                    endTime: new Date(now.getTime() + 3600_000),
                    allDay: false,
                }),
            },
        );
        const event = await assertJson<CalendarEvent>(createRes);
        expect(event.title).toBe('Permitted Event');
    });

    // A default of read for a team whose shares gave no answer would lower the write share the member holds.
    test("a team that answers its calendars but not its shares keeps the member's write permission", async () => {
        const owner = teamOwnerId(permTeamId);
        const teamHome = await getHome(owner);
        const shares = spyOn(teamHome.calendar, 'getSharedWith').mockRejectedValue(new Error('unreadable'));
        const errors = spyOn(console, 'error').mockImplementation(() => {});
        let sharedRes: Response;
        try {
            sharedRes = await authedRequest(ctx.bob.user.sessionToken, `/calendar/${ctx.bob.user.id}/shared`);
            expect(errors).toHaveBeenCalledWith(
                `home-relay: calendar:shared-with from ${owner} failed:`,
                expect.anything(),
            );
        } finally {
            shares.mockRestore();
            errors.mockRestore();
        }
        const shared = await assertJson<SharedCalendar[]>(sharedRes);

        expect(findOrFail(shared, (s) => s.ownerUserId === owner && s.calendarId === permTeamCalId).permission).toBe(
            'write',
        );
    });

    test('downgrading back to read revokes write access', async () => {
        // Set back to read permission (Alice is org admin)
        await authedRequest(ctx.alice.user.sessionToken, `/calendar/team_${permTeamId}/calendars/${permTeamCalId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                shares: [{ targetId: `team_${permTeamId}`, permission: 'read' }],
            }),
        });

        // Bob should be denied event creation again
        const now = new Date();
        const createRes = await authedRequest(
            ctx.bob.user.sessionToken,
            `/calendar/team_${permTeamId}/calendars/${permTeamCalId}/events`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    title: 'Should Fail Again',
                    startTime: now,
                    endTime: new Date(now.getTime() + 3600_000),
                    allDay: false,
                }),
            },
        );
        expect(createRes.status).toBe(403);
    });
});

describe('Team calendar administration', () => {
    let ctx: Awaited<ReturnType<typeof getTestContext>>;
    let adminTeamId: string;
    let adminTeamCalId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        const orgId = getServerConfig()!.orgId;
        await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/set-active', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ organizationId: orgId }),
        });
        adminTeamId = await createTeam(ctx, orgId, 'Calendar Administration Team');
        await authedRequest(ctx.alice.user.sessionToken, `/team/${teamOwnerId(adminTeamId)}/settings`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ calendar: { enabled: true } }),
        });
        await addMember(ctx, adminTeamId, ctx.bob.user.id);
        const res = await authedRequest(ctx.bob.user.sessionToken, `/calendar/${teamOwnerId(adminTeamId)}/calendars`);
        adminTeamCalId = (await assertJson<CalendarItem[]>(res))[0].id;
    });

    test('a plain member cannot grant himself write on the team calendar', async () => {
        const res = await authedRequest(
            ctx.bob.user.sessionToken,
            `/calendar/${teamOwnerId(adminTeamId)}/calendars/${adminTeamCalId}`,
            {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ shares: [{ targetId: teamOwnerId(adminTeamId), permission: 'write' }] }),
            },
        );
        expect(res.status).toBe(403);

        const sharedRes = await authedRequest(ctx.bob.user.sessionToken, `/calendar/${ctx.bob.user.id}/shared`);
        const shared = await assertJson<SharedCalendar[]>(sharedRes);
        const teamCal = findOrFail(shared, (s) => s.calendarId === adminTeamCalId);
        expect(teamCal.permission).toBe('read');
    });

    test('a plain member cannot create a calendar in the team home', async () => {
        const res = await authedRequest(ctx.bob.user.sessionToken, `/calendar/${teamOwnerId(adminTeamId)}/calendars`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'Bob Sneaks In', color: '#ff0000' }),
        });
        expect(res.status).toBe(403);
    });

    test('a plain member cannot delete a team calendar', async () => {
        const teamCal = await getHome(teamOwnerId(adminTeamId));
        const extra = await teamCal.calendar.createCalendar({ name: 'Team Retros', color: '#34a853' });

        const res = await authedRequest(
            ctx.bob.user.sessionToken,
            `/calendar/${teamOwnerId(adminTeamId)}/calendars/${extra.id}`,
            { method: 'DELETE' },
        );
        expect(res.status).toBe(403);

        const listRes = await authedRequest(
            ctx.bob.user.sessionToken,
            `/calendar/${teamOwnerId(adminTeamId)}/calendars`,
        );
        const calendars = await assertJson<CalendarItem[]>(listRes);
        expect(calendars.some((c) => c.id === extra.id)).toBe(true);
    });

    // Apple Calendar and Thunderbird stamp the member's own address as ORGANIZER; a team has none to compare it with.
    test('an event a member organized on the team calendar stays editable', async () => {
        const teamHome = await getHome(teamOwnerId(adminTeamId));
        const event = await teamHome.calendar.createEvent(adminTeamCalId, {
            title: 'Member Organized',
            startTime: new Date('2027-03-01T09:00:00Z'),
            endTime: new Date('2027-03-01T10:00:00Z'),
            allDay: false,
            data: {
                organizer: { email: ctx.bob.user.email, name: 'Bob' },
                attendees: [{ email: ctx.charlie.user.email, status: 'pending', role: 'required' }],
            },
        });

        const updated = await teamHome.calendar.updateEvent(adminTeamCalId, event.id, { title: 'Member Renamed' });
        expect(updated.title).toBe('Member Renamed');
    });

    // A team Home has no address, so its events name the member who saved, or here deleted, them.
    test('a member deleting a team event mails its outside guest a CANCEL from the member', async () => {
        const teamHome = await getHome(teamOwnerId(adminTeamId));
        const event = await teamHome.calendar.createEvent(adminTeamCalId, {
            title: 'Team Offsite With A Guest',
            startTime: new Date('2027-03-02T09:00:00Z'),
            endTime: new Date('2027-03-02T10:00:00Z'),
            allDay: false,
            data: { attendees: [{ email: 'dana.team@example.org', status: 'pending', role: 'required' }] },
        });
        const bob = makeSyntheticUser(ctx.bob.user.id, 'Bob', ctx.bob.user.email);

        const sent = spyOn(mailer, 'sendMail').mockResolvedValue(true);
        sent.mockClear();
        await teamHome.calendar.deleteEvent(adminTeamCalId, event.id, bob);
        const cancel = await eventually(async () => sent.mock.calls[0]?.[0], 'the cancellation');
        sent.mockRestore();

        expect(cancel.subject).toBe('Canceled: Team Offsite With A Guest');
        expect(cancel.from?.address).toBe(ctx.bob.user.email);
    });

    // The guest was invited by the member who saved it, so the CANCEL of another member's delete names that member.
    test("a member deleting another member's team event names its organizer in the CANCEL", async () => {
        const teamHome = await getHome(teamOwnerId(adminTeamId));
        const alice = makeSyntheticUser(ctx.alice.user.id, 'Alice', ctx.alice.user.email);
        const bob = makeSyntheticUser(ctx.bob.user.id, 'Bob', ctx.bob.user.email);
        const sent = spyOn(mailer, 'sendMail').mockResolvedValue(true);
        try {
            const event = await teamHome.calendar.createEvent(
                adminTeamCalId,
                {
                    title: 'Team Review Alice Organized',
                    startTime: new Date('2027-03-03T09:00:00Z'),
                    endTime: new Date('2027-03-03T10:00:00Z'),
                    allDay: false,
                    data: { attendees: [{ email: 'erin.team@example.org', status: 'pending', role: 'required' }] },
                },
                alice,
            );
            await eventually(async () => sent.mock.calls[0]?.[0], 'the invitation');
            sent.mockClear();

            await teamHome.calendar.deleteEvent(adminTeamCalId, event.id, bob);
            const cancel = await eventually(async () => sent.mock.calls[0]?.[0], 'the cancellation');

            expect(cancel.subject).toBe('Canceled: Team Review Alice Organized');
            expect(cancel.from?.address).toBe(ctx.alice.user.email);
            expect(cancel.icalEvent?.content).toContain(`ORGANIZER;CN=Alice:mailto:${ctx.alice.user.email}`);
        } finally {
            sent.mockRestore();
        }
    });

    // The Admin app's team detail: the list is what it reads the default calendar and its shares off.
    test('an org admin who is not a team member reads the team calendar list and sets its shares', async () => {
        const listRes = await authedRequest(
            ctx.alice.user.sessionToken,
            `/calendar/${teamOwnerId(adminTeamId)}/calendars`,
        );
        const teamDefault = findOrFail(await assertJson<CalendarItem[]>(listRes), (c) => c.isDefault);

        const shareRes = await authedRequest(
            ctx.alice.user.sessionToken,
            `/calendar/${teamOwnerId(adminTeamId)}/calendars/${teamDefault.id}`,
            {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ shares: [{ targetId: teamOwnerId(adminTeamId), permission: 'write' }] }),
            },
        );
        const updated = await assertJson<CalendarItem>(shareRes);
        expect(updated.shares).toEqual([{ targetId: teamOwnerId(adminTeamId), permission: 'write' }]);

        // The events of that calendar stay on membership plus share: administering is not reading.
        const from = Math.floor(Date.parse('2026-01-01T00:00:00Z') / 1000);
        const to = Math.floor(Date.parse('2026-02-01T00:00:00Z') / 1000);
        const eventsRes = await authedRequest(
            ctx.alice.user.sessionToken,
            `/calendar/${teamOwnerId(adminTeamId)}/event-range/${from}/${to}`,
        );
        expect(eventsRes.status).toBe(403);
    });

    test('an org admin administers the team calendar', async () => {
        const createRes = await authedRequest(
            ctx.alice.user.sessionToken,
            `/calendar/${teamOwnerId(adminTeamId)}/calendars`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: 'Team Offsites', color: '#4285f4' }),
            },
        );
        const created = await assertJson<CalendarItem>(createRes);

        const shareRes = await authedRequest(
            ctx.alice.user.sessionToken,
            `/calendar/${teamOwnerId(adminTeamId)}/calendars/${created.id}`,
            {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ shares: [{ targetId: teamOwnerId(adminTeamId), permission: 'write' }] }),
            },
        );
        expect(shareRes.status).toBe(200);

        const deleteRes = await authedRequest(
            ctx.alice.user.sessionToken,
            `/calendar/${teamOwnerId(adminTeamId)}/calendars/${created.id}`,
            { method: 'DELETE' },
        );
        expect(deleteRes.status).toBe(200);
    });

    test("a calendar the team deleted leaves the member's list at the next sync, and the others stay", async () => {
        const owner = teamOwnerId(adminTeamId);
        const asAlice = (path: string, init: RequestInit) =>
            authedRequest(ctx.alice.user.sessionToken, `/calendar/${owner}/calendars${path}`, init);
        const bobsEntries = async () =>
            (
                await assertJson<SharedCalendar[]>(
                    await authedRequest(ctx.bob.user.sessionToken, `/calendar/${ctx.bob.user.id}/shared`),
                )
            ).filter((entry) => entry.ownerUserId === owner);
        const doomed = await assertJson<CalendarItem>(
            await asAlice('', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: 'Team Calendar To Delete' }),
            }),
        );
        const before = await bobsEntries();
        expect(before.some((entry) => entry.calendarId === doomed.id)).toBe(true);

        expect((await asAlice(`/${doomed.id}`, { method: 'DELETE' })).status).toBe(200);

        const after = await bobsEntries();
        const permissions = (entries: SharedCalendar[]) =>
            entries.map((entry) => [entry.calendarId, entry.permission]).sort();
        expect(permissions(after)).toEqual(permissions(before.filter((entry) => entry.calendarId !== doomed.id)));
    });

    test('deleting a team calendar shared by name removes it from that user and tells them', async () => {
        const owner = teamOwnerId(adminTeamId);
        const asAlice = (path: string, init: RequestInit) =>
            authedRequest(ctx.alice.user.sessionToken, `/calendar/${owner}/calendars${path}`, init);
        const created = await assertJson<CalendarItem>(
            await asAlice('', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: 'Team Calendar For Charlie' }),
            }),
        );
        const shareRes = await asAlice(`/${created.id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ shares: [{ targetId: ctx.charlie.user.email, permission: 'write' }] }),
        });
        expect(shareRes.status).toBe(200);

        expect((await asAlice(`/${created.id}`, { method: 'DELETE' })).status).toBe(200);

        const notifs = await assertJson<Notification[]>(
            await authedRequest(ctx.charlie.user.sessionToken, `/notifications/${ctx.charlie.user.id}`),
        );
        // A team is no actor: the notices name it in their title only.
        const notices = notifs.filter((n) => n.body === 'Team Calendar For Charlie');
        expect(notices.map((n) => [n.type, n.actor, n.title]).sort()).toEqual([
            ['calendar-share', null, 'Calendar Administration Team shared a calendar'],
            ['calendar-unshare', null, 'Calendar Administration Team removed your access'],
        ]);
        const shared = await assertJson<SharedCalendar[]>(
            await authedRequest(ctx.charlie.user.sessionToken, `/calendar/${ctx.charlie.user.id}/shared`),
        );
        expect(shared.find((s) => s.calendarId === created.id)).toBeUndefined();
    });
});

describe("A team that is no longer among the member's teams", () => {
    let ctx: Awaited<ReturnType<typeof getTestContext>>;
    let orgId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        orgId = getServerConfig()!.orgId;
        await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/set-active', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ organizationId: orgId }),
        });
    });

    function asAlice(path: string, method: string, body: object): Promise<Response> {
        return authedRequest(ctx.alice.user.sessionToken, path, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
    }

    // A team with its calendar on, and the id of its default calendar.
    async function teamWithCalendar(): Promise<{ teamId: string; owner: string; calendarId: string }> {
        const teamId = await createTeam(ctx, orgId, `Left ${crypto.randomUUID()}`);
        const owner = teamOwnerId(teamId);
        expect((await asAlice(`/team/${owner}/settings`, 'PUT', { calendar: { enabled: true } })).status).toBe(200);
        const calendars = await assertJson<CalendarItem[]>(
            await authedRequest(ctx.alice.user.sessionToken, `/calendar/${owner}/calendars`),
        );
        return { teamId, owner, calendarId: findOrFail(calendars, (c) => c.isDefault).id };
    }

    async function bobsEntriesOf(owner: string): Promise<SharedCalendar[]> {
        const shared = await assertJson<SharedCalendar[]>(
            await authedRequest(ctx.bob.user.sessionToken, `/calendar/${ctx.bob.user.id}/shared`),
        );
        return shared.filter((entry) => entry.ownerUserId === owner);
    }

    test("a member removed from a team no longer lists the team's calendars", async () => {
        const { teamId, owner } = await teamWithCalendar();
        await addMember(ctx, teamId, ctx.bob.user.id);
        expect(await bobsEntriesOf(owner)).toHaveLength(1);

        const removed = await asAlice('/auth/organization/remove-team-member', 'POST', {
            teamId,
            userId: ctx.bob.user.id,
        });
        expect(removed.status).toBe(200);

        expect(await bobsEntriesOf(owner)).toEqual([]);
    });

    test("a member of a deleted team no longer lists the team's calendars", async () => {
        const { teamId, owner } = await teamWithCalendar();
        await addMember(ctx, teamId, ctx.bob.user.id);
        expect(await bobsEntriesOf(owner)).toHaveLength(1);

        const deleted = await asAlice('/auth/organization/remove-team', 'POST', { teamId, organizationId: orgId });
        expect(deleted.status).toBe(200);

        expect(await bobsEntriesOf(owner)).toEqual([]);
    });

    test('a team calendar shared by name with someone who is no member stays listed', async () => {
        const { owner, calendarId } = await teamWithCalendar();
        const shared = await asAlice(`/calendar/${owner}/calendars/${calendarId}`, 'PUT', {
            shares: [{ targetId: ctx.bob.user.email, permission: 'write' }],
        });
        expect(shared.status).toBe(200);

        const entries = await bobsEntriesOf(owner);

        expect(entries.map((entry) => [entry.calendarId, entry.permission])).toEqual([[calendarId, 'write']]);

        // A team that gives no answer says nothing about the share either.
        const errors = spyOn(console, 'error').mockImplementation(() => {});
        markHomeRestoring(owner);
        try {
            expect(await bobsEntriesOf(owner)).toEqual(entries);
        } finally {
            clearHomeRestoring(owner);
            errors.mockRestore();
        }
    });

    test('a member removed from a team keeps the one team calendar shared with them by name', async () => {
        const { teamId, owner, calendarId } = await teamWithCalendar();
        const second = await assertJson<CalendarItem>(
            await asAlice(`/calendar/${owner}/calendars`, 'POST', { name: 'Not shared by name' }),
        );
        await addMember(ctx, teamId, ctx.bob.user.id);
        const shared = await asAlice(`/calendar/${owner}/calendars/${calendarId}`, 'PUT', {
            shares: [{ targetId: ctx.bob.user.email, permission: 'write' }],
        });
        expect(shared.status).toBe(200);
        expect((await bobsEntriesOf(owner)).map((entry) => entry.calendarId).sort()).toEqual(
            [calendarId, second.id].sort(),
        );

        await asAlice('/auth/organization/remove-team-member', 'POST', { teamId, userId: ctx.bob.user.id });

        const entries = await bobsEntriesOf(owner);
        expect(entries.map((entry) => [entry.calendarId, entry.permission])).toEqual([[calendarId, 'write']]);
    });
});
