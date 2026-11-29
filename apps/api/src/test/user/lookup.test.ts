import { beforeAll, describe, expect, test } from 'bun:test';
import { MAX_PUBLIC_USERS_PER_BATCH } from '@workspace/lib/constants/public';
import { orgOwnerId, teamOwnerId } from '@workspace/lib/types/owner';
import type { Person } from '@workspace/lib/types/public';
import { MAX_EMAIL_LENGTH } from '@workspace/lib/validation';
import { getServerConfig } from '../../lib/config/server-config';
import { deleteUserCompletely } from '../../lib/user/delete-user';
import type { TestContext, TestUser } from '../setup';
import { assertJson, authedRequest, createTeam, createTestGuest, createTestUser, getTestContext } from '../setup';

function lookUp(sessionToken: string, ids: string[]): Promise<Response> {
    return authedRequest(sessionToken, '/users/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
    });
}

async function answers(sessionToken: string, ids: string[]): Promise<Record<string, Person>> {
    return assertJson<Record<string, Person>>(await lookUp(sessionToken, ids));
}

// Who a reference is, for someone signed in: the browser shows a stored person by asking here.
describe('POST /users/lookup', () => {
    let ctx: TestContext;
    let guest: TestUser;
    let leaver: TestUser;
    let teamRef: string;
    let goneTeamRef: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        guest = await createTestGuest('Lookup Guest');
        leaver = await createTestUser(
            `lookup-leaver-${crypto.randomUUID()}@test.eigen.is`,
            'testpassword123',
            'Anna Jansen',
        );
        await deleteUserCompletely(leaver.id, null);
        const orgId = getServerConfig()?.orgId ?? '';
        teamRef = teamOwnerId(await createTeam(ctx, orgId, 'Lookup Team'));
        const goneTeamId = await createTeam(ctx, orgId, 'Gone Team');
        goneTeamRef = teamOwnerId(goneTeamId);
        const removed = await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/remove-team', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ teamId: goneTeamId, organizationId: orgId }),
        });
        expect(removed.status).toBe(200);
    });

    test('a visitor without a session is refused', async () => {
        const res = await ctx.app.handle(
            new Request('http://localhost/users/lookup', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ids: [ctx.alice.user.id] }),
            }),
        );
        expect(res.status).toBe(401);
    });

    test("a member's id gives the name, the photo and the address", async () => {
        const found = await answers(ctx.bob.user.sessionToken, [ctx.alice.user.id]);
        expect(found).toEqual({
            [ctx.alice.user.id]: {
                kind: 'member',
                name: 'Alice Test',
                email: 'alice@test.eigen.is',
                avatar: `p/avatar/${ctx.alice.user.id}`,
            },
        });
    });

    test("a former member's id gives the name and the deleted mark, and never the address", async () => {
        const res = await lookUp(ctx.bob.user.sessionToken, [leaver.id]);
        const text = await res.clone().text();
        expect(await assertJson<Record<string, Person>>(res)).toEqual({
            [leaver.id]: { kind: 'former', name: 'Anna Jansen' },
        });
        expect(text).not.toContain(leaver.email);
        expect(text).not.toContain('"email"');
    });

    test("an id nobody has, and a guest's account id, are nobody", async () => {
        const nobody = 'nobodyHasThisId0123456789abcdefg';
        expect(await answers(ctx.bob.user.sessionToken, [nobody, guest.id])).toEqual({
            [nobody]: { kind: 'nobody' },
            [guest.id]: { kind: 'nobody' },
        });
    });

    test('an own-domain address gives the address only, never the member who holds it', async () => {
        const found = await answers(ctx.bob.user.sessionToken, [ctx.alice.user.email]);
        expect(found).toEqual({
            [ctx.alice.user.email]: { kind: 'email', email: ctx.alice.user.email, memberDomain: true },
        });
    });

    test("an outside address gives the address only, a guest's included", async () => {
        const outsider = 'jan@other.org';
        expect(await answers(ctx.bob.user.sessionToken, [outsider, guest.email])).toEqual({
            [outsider]: { kind: 'email', email: outsider, memberDomain: false },
            [guest.email]: { kind: 'email', email: guest.email, memberDomain: false },
        });
    });

    test('a team gives its name, to a caller who is not in it too', async () => {
        const found = await answers(ctx.charlie.user.sessionToken, [teamRef]);
        expect(found).toEqual({ [teamRef]: { kind: 'team', name: 'Lookup Team', avatar: `p/avatar/${teamRef}` } });
    });

    test("a deleted team's ref and the org's ref are nobody", async () => {
        const orgRef = orgOwnerId(getServerConfig()?.orgId ?? '');
        expect(await answers(ctx.bob.user.sessionToken, [goneTeamRef, orgRef])).toEqual({
            [goneTeamRef]: { kind: 'nobody' },
            [orgRef]: { kind: 'nobody' },
        });
    });

    test("a former member's photo is the drawn fallback, never a stored image", async () => {
        const res = await ctx.app.handle(new Request(`http://localhost/p/avatar/${leaver.id}`));
        expect(res.status).toBe(200);
        expect(res.headers.get('Content-Type')).toBe('image/svg+xml');
        expect(await res.text()).toContain('<svg');
    });

    test('a value that is no reference is nobody', async () => {
        const values = ['Alice@test.eigen.is', `external_${guest.email}`, 'short', ''];
        const found = await answers(ctx.bob.user.sessionToken, values);
        expect(found).toEqual(Object.fromEntries(values.map((value) => [value, { kind: 'nobody' }])));
    });

    test('a guest caller gets the same answers as a member', async () => {
        const ids = [ctx.alice.user.id, leaver.id, guest.id, ctx.alice.user.email, 'jan@other.org', teamRef];
        expect(await answers(guest.sessionToken, ids)).toEqual(await answers(ctx.bob.user.sessionToken, ids));
    });

    test('an id longer than an address may be is refused', async () => {
        const longest = `${'a'.repeat(MAX_EMAIL_LENGTH - '@other.org'.length)}@other.org`;
        expect((await lookUp(ctx.bob.user.sessionToken, [`a${longest}`])).status).toBe(422);
        expect(await answers(ctx.bob.user.sessionToken, [longest])).toEqual({
            [longest]: { kind: 'email', email: longest, memberDomain: false },
        });
    });

    test('a batch over the cap is refused', async () => {
        const ids = Array.from({ length: MAX_PUBLIC_USERS_PER_BATCH + 1 }, (_, i) => `jan${i}@other.org`);
        expect((await lookUp(ctx.bob.user.sessionToken, ids)).status).toBe(422);
        expect((await lookUp(ctx.bob.user.sessionToken, ids.slice(1))).status).toBe(200);
    });
});
