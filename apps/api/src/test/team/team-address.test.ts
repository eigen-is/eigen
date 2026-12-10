import { beforeAll, describe, expect, test } from 'bun:test';
import { teamOwnerId } from '@workspace/lib/types';
import type { TeamAddress } from '@workspace/lib/types/settings';
import { eq } from 'drizzle-orm';
import { mailAddress } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import { getServerConfig } from '../../lib/config/server-config';
import { addressOwner } from '../../lib/user/address-owner';
import { restoreEnvAfterEach } from '../env-test-helpers';
import type { TestContext } from '../setup';
import { addMember, assertJson, authedRequest, createTeam, getTestContext } from '../setup';

const fresh = (name: string) => `${name}-${crypto.randomUUID().slice(0, 8)}@test.eigen.is`;

// An org admin gives a team one address on the mail domain, open to anyone unless it is internal only.
describe("A team's mail address", () => {
    let ctx: TestContext;
    let orgId: string;
    let teamId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        orgId = getServerConfig()?.orgId ?? '';
        teamId = await createTeam(ctx, orgId, 'Address Team');
        await addMember(ctx, teamId, ctx.bob.user.id);
    });

    function putAddress(id: string, body: TeamAddress, token = ctx.alice.user.sessionToken): Promise<Response> {
        return authedRequest(token, `/team/${teamOwnerId(id)}/address`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
    }

    const rowsOf = (id: string) =>
        getAuthDrizzleDb().select().from(mailAddress).where(eq(mailAddress.teamId, id)).all();

    test("an admin sets and clears a team's address", async () => {
        const address = fresh('sales');
        expect(await assertJson<TeamAddress>(await putAddress(teamId, { address, internalOnly: false }))).toEqual({
            address,
            internalOnly: false,
        });
        expect(await addressOwner(address)).toEqual({ kind: 'team', teamId, internalOnly: false });

        expect(await assertJson<TeamAddress>(await putAddress(teamId, { address: null, internalOnly: true }))).toEqual({
            address: null,
            internalOnly: false,
        });
        expect(rowsOf(teamId)).toEqual([]);
        expect(await addressOwner(address)).toEqual({ kind: 'free' });
    });

    test('an address is open until the admin makes it internal only', async () => {
        const address = fresh('desk');
        await assertJson<TeamAddress>(await putAddress(teamId, { address, internalOnly: false }));
        expect(await addressOwner(address)).toEqual({ kind: 'team', teamId, internalOnly: false });
        await assertJson<TeamAddress>(await putAddress(teamId, { address, internalOnly: true }));
        expect(await addressOwner(address)).toEqual({ kind: 'team', teamId, internalOnly: true });
    });

    test('an address is stored in lower case', async () => {
        const address = fresh('mixed');
        const saved = await assertJson<TeamAddress>(
            await putAddress(teamId, { address: ` ${address.toUpperCase()} `, internalOnly: false }),
        );
        expect(saved).toEqual({ address, internalOnly: false });
        expect(rowsOf(teamId).map((row) => row.address)).toEqual([address]);
    });

    test('saving the same address again changes only whether it is internal only', async () => {
        const address = fresh('again');
        await assertJson<TeamAddress>(await putAddress(teamId, { address, internalOnly: false }));
        await assertJson<TeamAddress>(await putAddress(teamId, { address, internalOnly: true }));
        expect(rowsOf(teamId)).toEqual([{ address, teamId, userId: null, internalOnly: true }]);
    });

    test('a new address frees the old one, which another team can then take', async () => {
        const old = fresh('old');
        const other = await createTeam(ctx, orgId, 'Address Taker');
        await assertJson<TeamAddress>(await putAddress(teamId, { address: old, internalOnly: false }));
        await assertJson<TeamAddress>(await putAddress(teamId, { address: fresh('new'), internalOnly: false }));
        expect(rowsOf(teamId)).toHaveLength(1);
        expect(await assertJson<TeamAddress>(await putAddress(other, { address: old, internalOnly: false }))).toEqual({
            address: old,
            internalOnly: false,
        });
    });

    test("an orphaned row doesn't block a team from taking the address", async () => {
        const address = fresh('orphan');
        getAuthDrizzleDb()
            .insert(mailAddress)
            .values({ address, teamId: `gone${crypto.randomUUID()}` })
            .run();
        await assertJson<TeamAddress>(await putAddress(teamId, { address, internalOnly: false }));
        expect(await addressOwner(address)).toEqual({ kind: 'team', teamId, internalOnly: false });
    });

    test('a row an account holds is never cleared away as an orphan', async () => {
        const address = fresh('held-by-account');
        getAuthDrizzleDb().insert(mailAddress).values({ address, userId: ctx.bob.user.id }).run();
        const res = await putAddress(teamId, { address, internalOnly: false });
        expect(res.status).toBe(409);
        const rows = getAuthDrizzleDb().select().from(mailAddress).where(eq(mailAddress.address, address)).all();
        expect(rows).toEqual([{ address, teamId: null, userId: ctx.bob.user.id, internalOnly: false }]);
    });

    test('a team may take support@', async () => {
        const address = 'support@test.eigen.is';
        await assertJson<TeamAddress>(await putAddress(teamId, { address, internalOnly: false }));
        expect(await addressOwner(address)).toEqual({ kind: 'team', teamId, internalOnly: false });
        await assertJson<TeamAddress>(await putAddress(teamId, { address: null, internalOnly: false }));
    });

    test("a person's address, another team's, a role address and a reserved name are refused", async () => {
        const other = await createTeam(ctx, orgId, 'Address Holder');
        const held = fresh('held');
        await assertJson<TeamAddress>(await putAddress(other, { address: held, internalOnly: false }));
        const refused = async (address: string, status: number, message: string) => {
            const res = await putAddress(teamId, { address, internalOnly: false });
            expect(res.status).toBe(status);
            expect(await res.text()).toContain(message);
        };
        await refused(ctx.bob.user.email, 409, 'This address is already in use');
        await refused(held, 409, 'This address is already in use');
        await refused('postmaster@test.eigen.is', 400, 'This address is reserved');
        await refused('admin@test.eigen.is', 400, 'This address is reserved');
        await refused('a..b@test.eigen.is', 400, 'The address cannot contain consecutive dots');
        expect(await addressOwner(held)).toEqual({ kind: 'team', teamId: other, internalOnly: false });
    });

    test('an address off the mail domain is refused', async () => {
        for (const address of ['sales@other.org', 'not an address']) {
            const res = await putAddress(teamId, { address, internalOnly: false });
            expect(res.status).toBe(400);
            expect(await res.text()).toContain("A team's address must be on this server's mail domain");
        }
    });

    test('the default team takes an open address like any other team', async () => {
        const defaultTeamId = getServerConfig()?.defaultTeamId ?? '';
        const address = fresh('everyone');
        await assertJson<TeamAddress>(await putAddress(defaultTeamId, { address, internalOnly: false }));
        expect(await addressOwner(address)).toEqual({ kind: 'team', teamId: defaultTeamId, internalOnly: false });
        await assertJson<TeamAddress>(await putAddress(defaultTeamId, { address: null, internalOnly: false }));
    });

    test('a member who is not an org admin cannot set it', async () => {
        const res = await putAddress(teamId, { address: fresh('bob'), internalOnly: false }, ctx.bob.user.sessionToken);
        expect(res.status).toBe(403);
    });

    describe('with hosted mail off', () => {
        restoreEnvAfterEach(['MAIL_ENABLED']);

        test('setting it answers 403', async () => {
            process.env['MAIL_ENABLED'] = '0';
            const res = await putAddress(teamId, { address: fresh('off'), internalOnly: false });
            expect(res.status).toBe(403);
            expect(await res.text()).toContain('Mail is turned off on this server');
        });

        // Else the address would block an account of that name for good.
        test('clearing it still works', async () => {
            const address = fresh('left');
            await assertJson<TeamAddress>(await putAddress(teamId, { address, internalOnly: false }));
            process.env['MAIL_ENABLED'] = '0';
            expect(
                await assertJson<TeamAddress>(await putAddress(teamId, { address: null, internalOnly: false })),
            ).toEqual({ address: null, internalOnly: false });
            expect(await addressOwner(address)).toEqual({ kind: 'free' });
        });
    });

    test('an unknown team answers 404, and a bare team id 400', async () => {
        const unknown = crypto.randomUUID().replaceAll('-', '');
        expect((await putAddress(unknown, { address: fresh('nobody'), internalOnly: false })).status).toBe(404);
        const bare = await authedRequest(ctx.alice.user.sessionToken, `/team/${teamId}/address`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ address: null, internalOnly: false }),
        });
        expect(bare.status).toBe(400);
    });
});
