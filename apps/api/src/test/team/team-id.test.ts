import { beforeAll, describe, expect, test } from 'bun:test';
import { teamOwnerId } from '@workspace/lib/types';
import { getPublicConfig } from '../../lib/config/server-config';
import type { TestContext } from '../setup';
import { addMember, assertJson, authedRequest, createTeam, getTestContext } from '../setup';
import { present } from '../wait-test-helpers';

describe('Team routes take a team owner id', () => {
    let ctx: TestContext;
    let teamId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        teamId = await createTeam(ctx, getPublicConfig().orgId, `Id Team ${crypto.randomUUID()}`);
        await addMember(ctx, teamId, ctx.bob.user.id);
    });

    test('the prefixed id lists the members', async () => {
        const res = await authedRequest(ctx.alice.user.sessionToken, `/team/${teamOwnerId(teamId)}/members`);
        const members = await assertJson<{ userId: string }[]>(res);
        expect(members.map((member) => member.userId)).toEqual([ctx.bob.user.id]);
    });

    test('each member comes with the reference a row asks the lookup by', async () => {
        const defaultTeam = teamOwnerId(present(getPublicConfig().defaultTeamId, 'the default team'));
        const res = await authedRequest(ctx.alice.user.sessionToken, `/team/${defaultTeam}/members`);
        const members = await assertJson<{ userId: string; ref: string }[]>(res);
        expect(members.find((member) => member.userId === ctx.bob.user.id)?.ref).toBe(ctx.bob.user.id);
    });

    test('a bare team id is a 400', async () => {
        const res = await authedRequest(ctx.alice.user.sessionToken, `/team/${teamId}/members`);
        expect(res.status).toBe(400);
    });
});
