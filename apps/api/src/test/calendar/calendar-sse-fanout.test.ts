// A calendar's event changes reach the open tabs of everyone who may read it: a team's members for the team's own
// calendar, the members of a team it is shared with, and the people it is shared with by name.

import type { Mock } from 'bun:test';
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { teamOwnerId } from '@workspace/lib/types';
import type { CalendarEvent, CalendarItem } from '@workspace/lib/types/calendar';
import type { SSEvent } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import { getPublicConfig } from '../../lib/config/server-config';
import * as homeRelay from '../../lib/home/home-relay';
import type { TestContext, TestUser } from '../setup';
import { addMember, assertJson, call, collectSSE, createTeam, freshUser, getTestContext, removeMember } from '../setup';
import { eventually, findOrFail } from '../wait-test-helpers';

let ctx: TestContext;
let admin: TestUser;
let writer: TestUser;
let member: TestUser;
let outsider: TestUser;
let exMember: TestUser;
let teamId: string;
let teamOwner: string;
let sent: Mock<typeof homeRelay.broadcastToHomes>;

const calendarsUrl = (owner: string) => `/calendar/${owner}/calendars`;

beforeAll(async () => {
    sent = spyOn(homeRelay, 'broadcastToHomes');
    ctx = await getTestContext();
    admin = ctx.alice.user;
    writer = await freshUser('Writer');
    [member, outsider, exMember] = [await freshUser('Member'), await freshUser('Outsider'), await freshUser('Left')];
    teamId = await createTeam(ctx, getPublicConfig().orgId, 'Calendar Fanout Team');
    teamOwner = teamOwnerId(teamId);
    await assertJson(await call(admin, 'PUT', `/team/${teamOwner}/settings`, { calendar: { enabled: true } }));
    for (const user of [writer, member, exMember]) await addMember(ctx, teamId, user.id);
    await shareTeamCalendar();
    await removeMember(ctx, teamId, exMember.id);
});

afterAll(() => sent.mockRestore());

async function teamCalendarId(): Promise<string> {
    const calendars = await assertJson<CalendarItem[]>(await call(admin, 'GET', calendarsUrl(teamOwner)));
    const { id } = findOrFail(calendars, (calendar) => calendar.isDefault);
    return id;
}

// The writer may change the team's calendar, which an admin alone may not. The member who leaves later keeps a share by
// name, which gives them nothing any more.
async function shareTeamCalendar(): Promise<void> {
    const shares = [writer, exMember].map(({ id }) => ({ targetId: id, permission: 'write' }));
    const url = `${calendarsUrl(teamOwner)}/${await teamCalendarId()}`;
    await assertJson(await call(admin, 'PUT', url, { shares }));
}

async function newCalendar(name: string, targetId: string): Promise<string> {
    const { id } = await assertJson<CalendarItem>(await call(admin, 'POST', calendarsUrl(admin.id), { name }));
    const shares = [{ targetId, permission: 'read' }];
    await assertJson(await call(admin, 'PUT', `${calendarsUrl(admin.id)}/${id}`, { shares }));
    return id;
}

const EVENT = {
    title: 'Planning',
    startTime: '2027-03-01T09:00:00Z',
    endTime: '2027-03-01T10:00:00Z',
    allDay: false,
};

// The event changes of this owner each user's tabs heard while `change` ran. The relay sends one change to all its
// readers in one call, so once that call is made a test may look for absences.
async function heardDuring(ownerId: string, users: TestUser[], change: () => Promise<Response>): Promise<SSEvent[][]> {
    const about = (event: SSEvent) =>
        event.type.startsWith('calendar:event') && 'ownerId' in event && event.ownerId === ownerId;
    const collectors = await Promise.all(users.map((user) => collectSSE(user.id)));
    sent.mockClear();
    expect((await change()).status).toBe(200);
    await eventually(async () => sent.mock.calls.some(([, event]) => about(event)), 'the relayed calendar event');
    for (const collector of collectors) collector.stop();
    return collectors.map((collector) => collector.events.filter(about));
}

describe('an event change', () => {
    test("on a team's calendar reaches each member once, and no one outside the team", async () => {
        const url = `${calendarsUrl(teamOwner)}/${await teamCalendarId()}/events`;
        const heard = (change: () => Promise<Response>) =>
            heardDuring(teamOwner, [writer, member, outsider, exMember], change);
        const toMembers = (type: SSEvent['type']) => [
            [{ type, ownerId: teamOwner }],
            [{ type, ownerId: teamOwner }],
            [],
            [],
        ];

        let id = '';
        const create = async () => {
            const res = await call(writer, 'POST', url, EVENT);
            id = (await assertJson<CalendarEvent>(res.clone())).id;
            return res;
        };
        expect<unknown>(await heard(create)).toEqual(toMembers(SSEventType.CALENDAR_EVENT_CREATED));
        expect<unknown>(await heard(() => call(writer, 'PUT', `${url}/${id}`, { title: 'Moved' }))).toEqual(
            toMembers(SSEventType.CALENDAR_EVENT_UPDATED),
        );
        expect<unknown>(await heard(() => call(writer, 'DELETE', `${url}/${id}`))).toEqual(
            toMembers(SSEventType.CALENDAR_EVENT_DELETED),
        );
    });

    test("on a person's calendar shared with a team reaches its members", async () => {
        const url = `${calendarsUrl(admin.id)}/${await newCalendar('For the team', teamOwner)}/events`;
        expect<unknown>(
            await heardDuring(admin.id, [member, outsider, exMember], () => call(admin, 'POST', url, EVENT)),
        ).toEqual([[{ type: SSEventType.CALENDAR_EVENT_CREATED, ownerId: admin.id }], [], []]);
    });

    test('on a calendar shared by name reaches that person', async () => {
        const url = `${calendarsUrl(admin.id)}/${await newCalendar('For one', outsider.id)}/events`;
        expect<unknown>(await heardDuring(admin.id, [outsider, member], () => call(admin, 'POST', url, EVENT))).toEqual(
            [[{ type: SSEventType.CALENDAR_EVENT_CREATED, ownerId: admin.id }], []],
        );
    });
});
