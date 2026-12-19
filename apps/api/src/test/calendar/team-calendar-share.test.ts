import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { Reference } from '@workspace/lib/types';
import { teamOwnerId } from '@workspace/lib/types';
import type {
    CalendarEvent,
    CalendarEventOccurrence,
    CalendarItem,
    SharedCalendar,
} from '@workspace/lib/types/calendar';
import type { Notification } from '@workspace/lib/types/notification';
import { getPublicConfig } from '../../lib/config/server-config';
import { getHome } from '../../lib/home';
import { clearHomeRestoring, markHomeRestoring } from '../../lib/home/get-home';
import * as mailer from '../../lib/mailer/mailer';
import { makeSyntheticUser } from '../../lib/user';
import type { TestContext, TestUser } from '../setup';
import { addMember, assertJson, call, createTeam, getTestContext } from '../setup';
import { eventually, findOrFail } from '../wait-test-helpers';

let ctx: TestContext;
let orgId: string;
let alice: TestUser;
let bob: TestUser;
let charlie: TestUser;

beforeAll(async () => {
    ctx = await getTestContext();
    orgId = getPublicConfig().orgId;
    [alice, bob, charlie] = [ctx.alice.user, ctx.bob.user, ctx.charlie.user];
    // Removing a team or a member reads the active organization of Alice's session.
    await assertJson(await call(alice, 'POST', '/auth/organization/set-active', { organizationId: orgId }));
});

type TeamCalendar = {
    teamId: string;
    owner: Reference;
    name: string;
    calendarId: string;
};

const calendarsUrl = (owner: string) => `/calendar/${owner}/calendars`;

const turnCalendar = async (owner: string, enabled: boolean) =>
    assertJson<{ calendar?: { enabled: boolean } }>(
        await call(alice, 'PUT', `/team/${owner}/settings`, { calendar: { enabled } }),
    );

// A team of its own with its calendar on, these members, and the id of its default calendar. Alice administers the
// organization, and is a member of none of them.
async function newTeam(members: TestUser[] = []): Promise<TeamCalendar> {
    const name = `Team ${crypto.randomUUID()}`;
    const teamId = await createTeam(ctx, orgId, name);
    const owner = teamOwnerId(teamId);
    await turnCalendar(owner, true);
    for (const member of members) await addMember(ctx, teamId, member.id);
    const calendars = await assertJson<CalendarItem[]>(await call(alice, 'GET', calendarsUrl(owner)));
    return { teamId, owner, name, calendarId: findOrFail(calendars, (c) => c.isDefault).id };
}

const addCalendar = async (owner: string, name: string) =>
    assertJson<CalendarItem>(await call(alice, 'POST', calendarsUrl(owner), { name }));

const share = async (owner: string, calendarId: string, targetId: string, permission: 'read' | 'write') =>
    assertJson<CalendarItem>(
        await call(alice, 'PUT', `${calendarsUrl(owner)}/${calendarId}`, { shares: [{ targetId, permission }] }),
    );

// The calendars of `owner` this user lists as shared with them: each id with its permission.
async function entriesOf(who: TestUser, owner: string) {
    const shared = await assertJson<SharedCalendar[]>(await call(who, 'GET', `/calendar/${who.id}/shared`));
    return shared.filter((entry) => entry.ownerUserId === owner).map((entry) => [entry.calendarId, entry.permission]);
}

// Reads while the team's Home gives no answer.
async function whileUnreachable<T>(owner: string, read: () => Promise<T>): Promise<T> {
    const errors = spyOn(console, 'error').mockImplementation(() => {});
    markHomeRestoring(owner);
    try {
        return await read();
    } finally {
        clearHomeRestoring(owner);
        errors.mockRestore();
    }
}

const addEvent = (who: TestUser, owner: string, calendarId: string) =>
    call(who, 'POST', `${calendarsUrl(owner)}/${calendarId}/events`, {
        title: 'Planning',
        startTime: '2027-03-01T09:00:00Z',
        endTime: '2027-03-01T10:00:00Z',
        allDay: false,
    });

async function titlesIn(who: TestUser, owner: string, calendarId: string) {
    const [from, to] = [Date.parse('2027-03-01') / 1000, Date.parse('2027-03-02') / 1000];
    const res = await call(who, 'GET', `${calendarsUrl(owner)}/${calendarId}/event-range/${from}/${to}`);
    return (await assertJson<CalendarEventOccurrence[]>(res)).map((e) => e.title);
}

describe('A calendar shared with a team', () => {
    // A calendar of Alice's own that the team may read.
    async function sharedWithTeam(members: TestUser[]) {
        const { teamId, owner } = await newTeam(members);
        const { id: calendarId } = await addCalendar(alice.id, 'For the team');
        await share(alice.id, calendarId, owner, 'read');
        return { teamId, calendarId };
    }

    const idsListedBy = async (who: TestUser) => (await entriesOf(who, alice.id)).map(([id]) => id);

    test('is listed for a member, and for nobody outside the team', async () => {
        const { calendarId } = await sharedWithTeam([bob]);
        expect(await entriesOf(bob, alice.id)).toContainEqual([calendarId, 'read']);
        expect(await idsListedBy(charlie)).not.toContain(calendarId);
    });

    test('is listed for a member who joins after the share', async () => {
        const { teamId, calendarId } = await sharedWithTeam([bob]);
        expect(await idsListedBy(charlie)).not.toContain(calendarId);

        await addMember(ctx, teamId, charlie.id);

        expect(await entriesOf(charlie, alice.id)).toContainEqual([calendarId, 'read']);
    });

    test('is named to a member who asks its owner', async () => {
        const { calendarId } = await sharedWithTeam([bob]);
        const askedBy = async (who: TestUser) =>
            (await assertJson<SharedCalendar[]>(await call(who, 'GET', `/calendar/${alice.id}/shared-with-me`))).map(
                (entry) => entry.calendarId,
            );
        expect(await askedBy(bob)).toContain(calendarId);
        expect(await askedBy(charlie)).not.toContain(calendarId);
    });

    test('shows a member the events its owner adds', async () => {
        const { calendarId } = await sharedWithTeam([bob]);
        expect((await addEvent(alice, alice.id, calendarId)).status).toBe(200);
        expect(await titlesIn(bob, alice.id, calendarId)).toEqual(['Planning']);
    });
});

describe('The calendar of a team', () => {
    test('non-member cannot list team calendars', async () => {
        const { owner } = await newTeam([bob]);
        expect((await call(charlie, 'GET', calendarsUrl(owner))).status).toBe(403);
        expect((await call(bob, 'GET', calendarsUrl(owner))).status).toBe(200);
    });

    test('team settings require team membership', async () => {
        const { owner } = await newTeam([bob]);
        expect((await call(charlie, 'GET', `/team/${owner}/settings`)).status).toBe(403);
        expect((await call(bob, 'GET', `/team/${owner}/settings`)).status).toBe(200);
    });

    test('leaves the shared list while it is turned off', async () => {
        const { owner, calendarId } = await newTeam([bob]);
        expect(await entriesOf(bob, owner)).toEqual([[calendarId, 'read']]);

        expect((await turnCalendar(owner, false)).calendar?.enabled).toBe(false);
        expect(await entriesOf(bob, owner)).toEqual([]);

        await turnCalendar(owner, true);
        expect(await entriesOf(bob, owner)).toEqual([[calendarId, 'read']]);
    });

    // A team that gives no answer says nothing about the share: only an answer, a team with no calendar, removes.
    test('a team home that gives no answer leaves the shared entries alone', async () => {
        const { owner, calendarId } = await newTeam([bob]);
        expect(await entriesOf(bob, owner)).toEqual([[calendarId, 'read']]);
        expect(await whileUnreachable(owner, () => entriesOf(bob, owner))).toEqual([[calendarId, 'read']]);
    });

    test('may be read by a member and not written, until the team may write it', async () => {
        const { owner, calendarId } = await newTeam([bob]);
        expect((await addEvent(bob, owner, calendarId)).status).toBe(403);
        expect(await titlesIn(bob, owner, calendarId)).toEqual([]);

        await share(owner, calendarId, owner, 'write');
        expect(await entriesOf(bob, owner)).toEqual([[calendarId, 'write']]);
        expect((await assertJson<CalendarEvent>(await addEvent(bob, owner, calendarId))).title).toBe('Planning');

        await share(owner, calendarId, owner, 'read');
        expect((await addEvent(bob, owner, calendarId)).status).toBe(403);
        expect(await titlesIn(bob, owner, calendarId)).toEqual(['Planning']);
    });

    // A default of read for a team whose shares gave no answer would lower the write share the member holds.
    test("a team that answers its calendars but not its shares keeps the member's write permission", async () => {
        const { owner, calendarId } = await newTeam([bob]);
        await share(owner, calendarId, owner, 'write');
        expect(await entriesOf(bob, owner)).toEqual([[calendarId, 'write']]);

        const { calendar } = await getHome(owner);
        const shares = spyOn(calendar, 'getSharedWith').mockRejectedValue(new Error('unreadable'));
        const errors = spyOn(console, 'error').mockImplementation(() => {});
        try {
            expect(await entriesOf(bob, owner)).toEqual([[calendarId, 'write']]);
            expect(errors).toHaveBeenCalledWith(
                `home-relay: calendar:shared-with from ${owner} failed:`,
                expect.anything(),
            );
        } finally {
            shares.mockRestore();
            errors.mockRestore();
        }
    });
});

describe('Team calendar administration', () => {
    test('a plain member cannot grant himself write on the team calendar', async () => {
        const { owner, calendarId } = await newTeam([bob]);
        const res = await call(bob, 'PUT', `${calendarsUrl(owner)}/${calendarId}`, {
            shares: [{ targetId: owner, permission: 'write' }],
        });
        expect(res.status).toBe(403);
        expect(await entriesOf(bob, owner)).toEqual([[calendarId, 'read']]);
    });

    test('a plain member cannot create a calendar in the team home', async () => {
        const { owner, calendarId } = await newTeam([bob]);
        const res = await call(bob, 'POST', calendarsUrl(owner), { name: 'Bob Sneaks In', color: '#ff0000' });
        expect(res.status).toBe(403);
        expect(await entriesOf(bob, owner)).toEqual([[calendarId, 'read']]);
    });

    test('a plain member cannot delete a team calendar', async () => {
        const { owner, calendarId } = await newTeam([bob]);
        const extra = await addCalendar(owner, 'Team Retros');

        expect((await call(bob, 'DELETE', `${calendarsUrl(owner)}/${extra.id}`)).status).toBe(403);

        const calendars = await assertJson<CalendarItem[]>(await call(bob, 'GET', calendarsUrl(owner)));
        expect(calendars.map((c) => c.id).sort()).toEqual([calendarId, extra.id].sort());
    });

    // Apple Calendar and Thunderbird stamp the member's own address as ORGANIZER; a team has none to compare it with.
    test('an event a member organized on the team calendar stays editable', async () => {
        const { owner, calendarId } = await newTeam([bob]);
        const { calendar } = await getHome(owner);
        const event = await calendar.createEvent(calendarId, {
            title: 'Member Organized',
            startTime: new Date('2027-03-01T09:00:00Z'),
            endTime: new Date('2027-03-01T10:00:00Z'),
            allDay: false,
            data: {
                organizer: { email: bob.email, name: 'Bob' },
                attendees: [{ email: charlie.email, status: 'pending', role: 'required' }],
            },
        });

        const updated = await calendar.updateEvent(calendarId, event.id, { title: 'Member Renamed' });
        expect(updated.title).toBe('Member Renamed');
    });

    // Deletes as Bob an event this member made for an outside guest, or that nobody is named for, and returns the
    // CANCEL that guest gets.
    async function cancelOfBobsDelete(title: string, maker?: TestUser) {
        const { owner, calendarId } = await newTeam([bob]);
        const { calendar } = await getHome(owner);
        const guest = `guest-${crypto.randomUUID()}@example.org`;
        const sent = spyOn(mailer, 'sendMail').mockResolvedValue(true);
        const mailOf = (subject: string) =>
            eventually(
                async () =>
                    sent.mock.calls
                        .map(([mail]) => mail)
                        .find((mail) => mail.subject === subject && mail.to.some((to) => to.address === guest)),
                subject,
            );
        try {
            const event = await calendar.createEvent(
                calendarId,
                {
                    title,
                    startTime: new Date('2027-03-02T09:00:00Z'),
                    endTime: new Date('2027-03-02T10:00:00Z'),
                    allDay: false,
                    data: { attendees: [{ email: guest, status: 'pending', role: 'required' }] },
                },
                maker && makeSyntheticUser(maker.id, 'Alice', maker.email),
            );
            if (maker) await mailOf(`Invitation: ${title}`);
            await calendar.deleteEvent(calendarId, event.id, makeSyntheticUser(bob.id, 'Bob', bob.email));
            return await mailOf(`Canceled: ${title}`);
        } finally {
            sent.mockRestore();
        }
    }

    // A team Home has no address, so its events name the member who saved, or here deleted, them.
    test('a member deleting a team event mails its outside guest a CANCEL from the member', async () => {
        const cancel = await cancelOfBobsDelete('Team Offsite With A Guest');
        expect(cancel.from?.address).toBe(bob.email);
    });

    // The guest was invited by the member who saved it, so the CANCEL of another member's delete names that member.
    test("a member deleting another member's team event names its organizer in the CANCEL", async () => {
        const cancel = await cancelOfBobsDelete('Team Review Alice Organized', alice);
        expect(cancel.from?.address).toBe(alice.email);
        expect(cancel.icalEvent?.content).toContain(`ORGANIZER;CN=Alice:mailto:${alice.email}`);
    });

    // The Admin app's team detail: the list is what it reads the default calendar and its shares off.
    test('an org admin who is not a team member reads the team calendar list and sets its shares', async () => {
        const { owner, calendarId } = await newTeam();

        const updated = await share(owner, calendarId, owner, 'write');
        expect(updated.shares).toEqual([{ targetId: owner, permission: 'write' }]);

        // The events of that calendar stay on membership plus share: administering is not reading.
        const from = Date.parse('2026-01-01') / 1000;
        const res = await call(alice, 'GET', `/calendar/${owner}/event-range/${from}/${from + 86400}`);
        expect(res.status).toBe(403);
    });

    test("a calendar the team deleted leaves the member's list at the next sync, and the others stay", async () => {
        const { owner, calendarId } = await newTeam([bob]);
        const doomed = await addCalendar(owner, 'Team Calendar To Delete');
        const both = [calendarId, doomed.id].sort();
        expect((await entriesOf(bob, owner)).sort()).toEqual(both.map((id) => [id, 'read']));

        expect((await call(alice, 'DELETE', `${calendarsUrl(owner)}/${doomed.id}`)).status).toBe(200);

        expect(await entriesOf(bob, owner)).toEqual([[calendarId, 'read']]);
    });

    test('deleting a team calendar shared by name removes it from that user and tells them', async () => {
        const { owner, name } = await newTeam();
        const title = `For Charlie ${crypto.randomUUID()}`;
        const created = await addCalendar(owner, title);
        await share(owner, created.id, charlie.email, 'write');
        expect(await entriesOf(charlie, owner)).toEqual([[created.id, 'write']]);

        expect((await call(alice, 'DELETE', `${calendarsUrl(owner)}/${created.id}`)).status).toBe(200);

        const notices = (
            await assertJson<Notification[]>(await call(charlie, 'GET', `/notifications/${charlie.id}`))
        ).filter((n) => n.body === title);
        // A team is no actor: the notices name it in their title only.
        expect(notices.map((n) => [n.type, n.actor, n.title]).sort()).toEqual([
            ['calendar-share', null, `${name} shared a calendar`],
            ['calendar-unshare', null, `${name} removed your access`],
        ]);
        expect(await entriesOf(charlie, owner)).toEqual([]);
    });
});

describe("A team that is no longer among the member's teams", () => {
    const removeBob = async (teamId: string) =>
        assertJson(await call(alice, 'POST', '/auth/organization/remove-team-member', { teamId, userId: bob.id }));

    test("a member removed from a team no longer lists the team's calendars", async () => {
        const { teamId, owner } = await newTeam([bob]);
        expect(await entriesOf(bob, owner)).toHaveLength(1);

        await removeBob(teamId);

        expect(await entriesOf(bob, owner)).toEqual([]);
    });

    test("a member of a deleted team no longer lists the team's calendars", async () => {
        const { teamId, owner } = await newTeam([bob]);
        expect(await entriesOf(bob, owner)).toHaveLength(1);

        const deleted = await call(alice, 'POST', '/auth/organization/remove-team', { teamId, organizationId: orgId });
        expect(deleted.status).toBe(200);

        expect(await entriesOf(bob, owner)).toEqual([]);
    });

    test('a team calendar shared by name with someone who is no member stays listed', async () => {
        const { owner, calendarId } = await newTeam();
        await share(owner, calendarId, bob.email, 'write');
        expect(await entriesOf(bob, owner)).toEqual([[calendarId, 'write']]);

        // A team that gives no answer says nothing about the share either.
        expect(await whileUnreachable(owner, () => entriesOf(bob, owner))).toEqual([[calendarId, 'write']]);
    });

    test('a member removed from a team keeps the one team calendar shared with them by name', async () => {
        const { teamId, owner, calendarId } = await newTeam([bob]);
        const second = await addCalendar(owner, 'Not shared by name');
        await share(owner, calendarId, bob.email, 'write');
        expect((await entriesOf(bob, owner)).map(([id]) => id).sort()).toEqual([calendarId, second.id].sort());

        await removeBob(teamId);

        expect(await entriesOf(bob, owner)).toEqual([[calendarId, 'write']]);
    });
});
