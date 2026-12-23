import type { Mock } from 'bun:test';
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { teamOwnerId } from '@workspace/lib/types';
import type { CalendarEvent, CalendarItem, CalendarShareInput, SharedCalendar } from '@workspace/lib/types/calendar';
import type { SSEvent, SSEventCalendar } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import { getPublicConfig } from '../../lib/config/server-config';
import * as homeRelay from '../../lib/home/home-relay';
import { davRequest } from '../dav-test-helpers';
import type { SSECollector, TestContext, TestUser } from '../setup';
import { addMember, assertJson, call, collectSSE, createTeam, freshUser, getTestContext, removeMember } from '../setup';
import { eventually, findOrFail } from '../wait-test-helpers';

let ctx: TestContext;
let alice: TestUser;
let bob: TestUser;
let charlie: TestUser;
let sent: Mock<typeof homeRelay.broadcastToHomes>;

beforeAll(async () => {
    sent = spyOn(homeRelay, 'broadcastToHomes');
    ctx = await getTestContext();
    [alice, bob, charlie] = [ctx.alice.user, ctx.bob.user, ctx.charlie.user];
});

afterAll(() => sent.mockRestore());

const saveSettings = async (owner: string, settings: { calendar?: { enabled: boolean }; notifyMembers?: boolean }) =>
    assertJson(await call(alice, 'PUT', `/team/${owner}/settings`, settings));

const calendarsUrl = (owner: string) => `/calendar/${owner}/calendars`;

// Alice administers the organization, so she may turn on the calendar of a team she is no member of.
async function newTeam(members: TestUser[]): Promise<{ teamId: string; owner: string }> {
    const teamId = await createTeam(ctx, getPublicConfig().orgId, `Team ${crypto.randomUUID()}`);
    const owner = teamOwnerId(teamId);
    await saveSettings(owner, { calendar: { enabled: true } });
    for (const member of members) await addMember(ctx, teamId, member.id);
    return { teamId, owner };
}

const addCalendar = async (who: TestUser, owner: string) =>
    assertJson<CalendarItem>(await call(who, 'POST', calendarsUrl(owner), { name: `Calendar ${crypto.randomUUID()}` }));

const ofOwner = (event: SSEvent, owner: string) => 'ownerId' in event && event.ownerId === owner;

// The readers of a change hear it through one broadcastToHomes call, once they are looked up. So after that call every
// reader has it, and a test may look for absences.
const sentOut = (owner: string, type: SSEventCalendar['type']) =>
    eventually(
        async () => sent.mock.calls.some(([, event]) => ofOwner(event, owner) && event.type === type),
        `${type} to go out to the readers of ${owner}`,
    );

// Waits for its own event too, so no tab opened after it hears the share.
async function share(who: TestUser, owner: string, calendarId: string, shares: CalendarShareInput[]): Promise<void> {
    sent.mockClear();
    await assertJson(await call(who, 'PUT', `${calendarsUrl(owner)}/${calendarId}`, { shares }));
    await sentOut(owner, SSEventType.CALENDAR_UPDATED);
}

const defaultCalendarOf = async (who: TestUser) =>
    findOrFail(await assertJson<CalendarItem[]>(await call(who, 'GET', calendarsUrl(who.id))), (c) => c.isDefault);

async function addEvent(who: TestUser, owner: string, calendarId: string, guest?: TestUser): Promise<string> {
    const url = `${calendarsUrl(owner)}/${calendarId}/events`;
    const event = await assertJson<CalendarEvent>(
        await call(who, 'POST', url, {
            title: 'Planning',
            startTime: '2027-03-01T09:00:00Z',
            endTime: '2027-03-01T10:00:00Z',
            allDay: false,
            data: { attendees: guest ? [{ email: guest.email, status: 'pending', role: 'required' }] : [] },
        }),
    );
    return `${url}/${event.id}`;
}

const remove = async (who: TestUser, url: string) => expect((await call(who, 'DELETE', url)).status).toBe(200);

// What the open tabs of these users hear of `owner`'s calendars while `act` changes them, up to its `last` event.
async function heardBy(users: TestUser[], owner: string, last: SSEventCalendar['type'], act: () => Promise<void>) {
    await homeRelay.drainHomeDeliveries();
    const tabs: SSECollector[] = await Promise.all(users.map((user) => collectSSE(user.id)));
    sent.mockClear();
    try {
        await act();
        await sentOut(owner, last);
    } finally {
        for (const tab of tabs) tab.stop();
    }
    return tabs.map((tab) => tab.events.filter((event) => event.type.startsWith('calendar:') && ofOwner(event, owner)));
}

// Whole events, so one that carried more than its type and its owner would fail.
const eventsOf = (ownerId: string, ...types: SSEventCalendar['type'][]): SSEventCalendar[] =>
    types.map((type) => ({ type, ownerId }));

describe('A change to an event', () => {
    // A share that names someone outside the team opens nothing to them: the team's routes answer a 403.
    test("on a team's calendar reaches each member once, and nobody outside the team", async () => {
        const exMember = await freshUser('Ex Member');
        const { teamId, owner } = await newTeam([bob, exMember]);
        await removeMember(ctx, teamId, exMember.id);
        const { id } = await addCalendar(alice, owner);
        await share(alice, owner, id, [
            { targetId: owner, permission: 'write' },
            { targetId: charlie.id, permission: 'read' },
        ]);

        // Charlie is named by the share, and Alice administers the team without being in it.
        const heard = await heardBy(
            [bob, charlie, exMember, alice],
            owner,
            SSEventType.CALENDAR_EVENT_DELETED,
            async () => remove(bob, await addEvent(bob, owner, id)),
        );

        expect(heard).toEqual([
            eventsOf(owner, SSEventType.CALENDAR_EVENT_CREATED, SSEventType.CALENDAR_EVENT_DELETED),
            [],
            [],
            [],
        ]);
    });

    test('on a calendar shared with a team reaches the owner, a member and a member named too, each once', async () => {
        const member = await freshUser('Team Member');
        const { owner: team } = await newTeam([alice, bob, member]);
        const { id } = await addCalendar(alice, alice.id);
        await share(alice, alice.id, id, [
            { targetId: team, permission: 'read' },
            { targetId: bob.id, permission: 'read' },
        ]);

        const heard = await heardBy(
            [alice, bob, member, charlie],
            alice.id,
            SSEventType.CALENDAR_EVENT_DELETED,
            async () => remove(alice, await addEvent(alice, alice.id, id)),
        );

        const both = eventsOf(alice.id, SSEventType.CALENDAR_EVENT_CREATED, SSEventType.CALENDAR_EVENT_DELETED);
        expect(heard).toEqual([both, both, both, []]);
    });

    test("that a canceled invitation removes reaches someone who sees the guest's calendar", async () => {
        const guest = await freshUser('Guest');
        await share(guest, guest.id, (await defaultCalendarOf(guest)).id, [{ targetId: bob.id, permission: 'read' }]);

        const [heard] = await heardBy([bob], guest.id, SSEventType.CALENDAR_EVENT_DELETED, async () => {
            const url = await addEvent(alice, alice.id, (await defaultCalendarOf(alice)).id, guest);
            await homeRelay.drainHomeDeliveries();
            await remove(alice, url);
        });

        expect(heard).toEqual(
            eventsOf(guest.id, SSEventType.CALENDAR_EVENT_CREATED, SSEventType.CALENDAR_EVENT_DELETED),
        );
    });
});

test("Creating, renaming and deleting a team's calendar reach its members, and nobody outside the team", async () => {
    const { owner } = await newTeam([bob]);

    const heard = await heardBy([bob, charlie], owner, SSEventType.CALENDAR_DELETED, async () => {
        const { id } = await addCalendar(alice, owner);
        await assertJson(await call(alice, 'PUT', `${calendarsUrl(owner)}/${id}`, { name: 'Renamed' }));
        await remove(alice, `${calendarsUrl(owner)}/${id}`);
    });

    expect(heard).toEqual([
        eventsOf(owner, SSEventType.CALENDAR_CREATED, SSEventType.CALENDAR_UPDATED, SSEventType.CALENDAR_DELETED),
        [],
    ]);
});

test("Turning a team's calendar off and on reaches its members, and a save of another setting does not", async () => {
    const { owner } = await newTeam([bob]);

    const heard = await heardBy([bob, charlie], owner, SSEventType.CALENDAR_CREATED, async () => {
        await saveSettings(owner, { calendar: { enabled: false } });
        await saveSettings(owner, { calendar: { enabled: true } });
        await saveSettings(owner, { calendar: { enabled: true }, notifyMembers: false });
        await addCalendar(alice, owner);
    });

    expect(heard).toEqual([
        eventsOf(owner, SSEventType.CALENDAR_UPDATED, SSEventType.CALENDAR_UPDATED, SSEventType.CALENDAR_CREATED),
        [],
    ]);
});

// The web dialog sends the shares with every save, and a phone sends the name alone.
test.each([
    [
        'in the web app',
        (id: string, name: string) =>
            call(alice, 'PUT', `${calendarsUrl(alice.id)}/${id}`, {
                name,
                shares: [{ targetId: bob.id, permission: 'read' }],
            }),
    ],
    [
        'on a phone',
        (id: string, name: string) =>
            davRequest('PROPPATCH', `/dav/calendars/${alice.id}/${id}/`, {
                email: alice.email,
                body: `<D:propertyupdate xmlns:D="DAV:"><D:set><D:prop><D:displayname>${name}</D:displayname></D:prop></D:set></D:propertyupdate>`,
            }),
    ],
])('Renaming a shared calendar %s gives the sharee its new name once', async (_app, rename) => {
    const { id } = await addCalendar(alice, alice.id);
    await share(alice, alice.id, id, [{ targetId: bob.id, permission: 'read' }]);
    const name = `Renamed ${crypto.randomUUID()}`;

    const heard = await heardBy([bob, alice], alice.id, SSEventType.CALENDAR_UPDATED, async () => {
        expect((await rename(id, name)).ok).toBe(true);
    });

    expect(heard).toEqual([
        eventsOf(alice.id, SSEventType.CALENDAR_SHARED),
        eventsOf(alice.id, SSEventType.CALENDAR_UPDATED),
    ]);
    const shared = await assertJson<SharedCalendar[]>(await call(bob, 'GET', `/calendar/${bob.id}/shared`));
    expect(findOrFail(shared, (entry) => entry.calendarId === id).calendarName).toBe(name);
});
