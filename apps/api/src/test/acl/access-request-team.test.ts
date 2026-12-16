import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { teamOwnerId } from '@workspace/lib/types';
import type { Notification } from '@workspace/lib/types/notification';
import { getPublicConfig } from '../../lib/config/server-config';
import { eventLoopTurn } from '../../lib/core';
import { drainHomeDeliveries } from '../../lib/home/home-relay';
import * as mailer from '../../lib/mailer/mailer';
import type { TestContext, TestUser } from '../setup';
import {
    addMember,
    addTeamMount,
    assertJson,
    authedRequest,
    createTeam,
    driveGet,
    drivePost,
    eventually,
    firstMountId,
    getTestContext,
} from '../setup';

type Team = { owner: string; mountId: string; rootId: string };

let ctx: TestContext;
let team: Team;

// Alice and Charlie are members; Bob is not.
async function makeTeam(name: string): Promise<Team> {
    const teamId = await createTeam(ctx, getPublicConfig().orgId, name);
    const owner = teamOwnerId(teamId);
    await addMember(ctx, teamId, ctx.alice.user.id);
    await addMember(ctx, teamId, ctx.charlie.user.id);
    await addTeamMount(ctx, teamId, `${name} Drive`);
    const mountId = await firstMountId(ctx.charlie.user.sessionToken, owner);
    const rootId = (await driveGet(ctx.charlie.user.sessionToken, owner, mountId, 'root')).id;
    return { owner, mountId, rootId };
}

beforeAll(async () => {
    ctx = await getTestContext();
    const res = await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/set-active', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ organizationId: getPublicConfig().orgId }),
    });
    expect(res.status).toBe(200);
    team = await makeTeam('Access Request Team');
});

function setNotifyMembers(on: Team, notifyMembers: boolean): Promise<Response> {
    return authedRequest(ctx.alice.user.sessionToken, `/team/${on.owner}/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ notifyMembers }),
    });
}

async function createTeamDoc(name: string, on: Team = team): Promise<{ id: string }> {
    return drivePost(ctx.charlie.user.sessionToken, on.owner, on.mountId, `folder/${on.rootId}/create/doc`, {
        fileName: name,
    });
}

function requestAccess(pathId: string, requester: TestUser, on: Team = team): Promise<Response> {
    return authedRequest(requester.sessionToken, `/drive/${on.owner}/${on.mountId}/path/${pathId}/request-access`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Please' }),
    });
}

function tagFor(pathId: string, requester: TestUser, on: Team = team): string {
    return `access-request:${on.owner}:${on.mountId}:${pathId}:${requester.id}`;
}

async function rowsTagged(user: TestUser, tag: string): Promise<Notification[]> {
    const rows = await assertJson<Notification[]>(await authedRequest(user.sessionToken, `/notifications/${user.id}`));
    return rows.filter((row) => row.tag === tag);
}

// The request's detached fan-out: the team's members read, the push, then the mails, each past a turn of the event
// loop. A test that nothing went out awaits it first, so a mail sent late still fails it.
async function requestSettled(): Promise<void> {
    await eventLoopTurn();
    await drainHomeDeliveries();
    await eventLoopTurn();
}

function catchMail() {
    const spy = spyOn(mailer, 'sendMail').mockResolvedValue(true);
    spy.mockClear();
    return {
        spy,
        to: (user: TestUser) => spy.mock.calls.filter((c) => c[0].to.some((t) => t.address === user.email)),
    };
}

describe('An access request on a team drive', () => {
    test('a team without the setting notifies and mails every member', async () => {
        const settings = await assertJson<Record<string, unknown>>(
            await authedRequest(ctx.alice.user.sessionToken, `/team/${team.owner}/settings`),
        );
        expect(settings['notifyMembers']).toBeUndefined();

        const { spy, to } = catchMail();
        const doc = await createTeamDoc('team-request-on');
        expect((await requestAccess(doc.id, ctx.bob.user)).status).toBe(200);
        // The mails go out after the rows, so they mark the fan-out done.
        await eventually(async () => (to(ctx.alice.user).length && to(ctx.charlie.user).length ? true : undefined));

        const tag = tagFor(doc.id, ctx.bob.user);
        expect(await rowsTagged(ctx.alice.user, tag)).toHaveLength(1);
        expect(await rowsTagged(ctx.charlie.user, tag)).toHaveLength(1);
        expect(await rowsTagged(ctx.bob.user, tag)).toHaveLength(0);
        expect(to(ctx.alice.user)).toHaveLength(1);
        expect(to(ctx.charlie.user)).toHaveLength(1);
        expect(to(ctx.bob.user)).toHaveLength(0);
        spy.mockRestore();
    });

    test('a member who asks is not told about their own request', async () => {
        const { spy, to } = catchMail();
        const doc = await createTeamDoc('team-request-self');
        await requestAccess(doc.id, ctx.alice.user);
        await eventually(async () => (to(ctx.charlie.user).length ? true : undefined));

        const tag = tagFor(doc.id, ctx.alice.user);
        expect(await rowsTagged(ctx.alice.user, tag)).toHaveLength(0);
        expect(await rowsTagged(ctx.charlie.user, tag)).toHaveLength(1);
        expect(to(ctx.alice.user)).toHaveLength(0);
        expect(to(ctx.charlie.user)).toHaveLength(1);
        spy.mockRestore();
    });

    test("a member's failed mail is retried for that member alone", async () => {
        const { spy, to } = catchMail();
        let aliceFailed = false;
        spy.mockImplementation(async (mail) => {
            if (aliceFailed || !mail.to.some((t) => t.address === ctx.alice.user.email)) return true;
            aliceFailed = true;
            return false;
        });
        const doc = await createTeamDoc('team-request-retry');
        await requestAccess(doc.id, ctx.bob.user);
        await eventually(async () => (to(ctx.alice.user).length && to(ctx.charlie.user).length ? true : undefined));
        await requestAccess(doc.id, ctx.bob.user);

        await eventually(async () => (to(ctx.alice.user).length === 2 ? true : undefined), "Alice's retry");
        expect(to(ctx.charlie.user)).toHaveLength(1);
        spy.mockRestore();
    });

    test('with the setting off nobody gets a row or a mail', async () => {
        const quiet = await makeTeam('Quiet Team');
        expect((await setNotifyMembers(quiet, false)).status).toBe(200);
        const { spy } = catchMail();
        const doc = await createTeamDoc('team-request-off', quiet);
        expect((await requestAccess(doc.id, ctx.bob.user, quiet)).status).toBe(200);
        await requestSettled();

        const tag = tagFor(doc.id, ctx.bob.user, quiet);
        expect(await rowsTagged(ctx.alice.user, tag)).toHaveLength(0);
        expect(await rowsTagged(ctx.charlie.user, tag)).toHaveLength(0);
        expect(spy).not.toHaveBeenCalled();
        spy.mockRestore();
    });
});
