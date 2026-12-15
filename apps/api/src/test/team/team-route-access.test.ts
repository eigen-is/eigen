import { beforeAll, describe, expect, test } from 'bun:test';
import { teamOwnerId } from '@workspace/lib/types';
import { getPublicConfig } from '../../lib/config/server-config';
import type { TestContext } from '../setup';
import { addMember, addTeamMount, assertJson, authedRequest, createTeam, getTestContext } from '../setup';

const S3_BODY = { endpoint: 'http://127.0.0.1:1', bucket: 'b', accessKeyId: 'k', secretAccessKey: 's' };

describe('who may call the team routes', () => {
    let ctx: TestContext;
    let owner: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        const teamId = await createTeam(ctx, getPublicConfig().orgId, `Access Team ${crypto.randomUUID()}`);
        owner = teamOwnerId(teamId);
        await addMember(ctx, teamId, ctx.bob.user.id);
        await addTeamMount(ctx, teamId, 'Access Drive');
    });

    function call(token: string, method: string, path: string, body?: object): Promise<Response> {
        return authedRequest(token, `/team/${owner}${path}`, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: body && JSON.stringify(body),
        });
    }

    function mountsAsAdmin(): Promise<Record<string, { name: string }>> {
        return call(ctx.alice.user.sessionToken, 'GET', '/mounts').then((res) => assertJson(res));
    }

    test.each(['/members', '/settings'])(
        '%s answers a member and refuses a member of the org outside the team',
        async (path) => {
            expect((await call(ctx.bob.user.sessionToken, 'GET', path)).status).toBe(200);
            const refused = await call(ctx.charlie.user.sessionToken, 'GET', path);
            expect(refused.status).toBe(403);
            expect(await refused.text()).toBe('Not a member of this team');
        },
    );

    test('a member who is no org admin cannot list, add or change the mounts, or check a bucket, and nothing changes', async () => {
        const before = await mountsAsAdmin();
        const [mountId] = Object.keys(before);
        const attempts: [string, string, object | undefined][] = [
            ['GET', '/mounts', undefined],
            ['POST', '/mount', { name: 'Member Mount' }],
            ['PUT', `/mount/${mountId}`, { name: 'Renamed by a member' }],
            ['POST', `/mount/${mountId}/s3check`, S3_BODY],
            ['POST', `/mount/${mountId}/s3harden`, { ...S3_BODY, noncurrentDays: 7 }],
        ];
        const answers: string[] = [];
        for (const [method, path, body] of attempts) {
            const res = await call(ctx.bob.user.sessionToken, method, path, body);
            answers.push(`${method} ${path} ${res.status} ${await res.text()}`);
        }
        expect(answers).toEqual(attempts.map(([method, path]) => `${method} ${path} 403 Admin or owner role required`));
        expect(await mountsAsAdmin()).toEqual(before);
    });
});
