import { beforeAll, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { mailAddress, user as userSchema } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import { getServerConfig } from '../../lib/config/server-config';
import { addressOwner } from '../../lib/user/address-owner';
import { deleteUserCompletely } from '../../lib/user/delete-user';
import type { TestContext } from '../setup';
import { createTeam, createTestGuest, createTestUser, getTestContext } from '../setup';

// A team's row stands in for the route that sets an address, so each case starts from the table as it would be. A
// team has one main address, so each gets a team of its own.
async function giveTeam(
    ctx: TestContext,
    address: string,
    row: { internalOnly?: boolean; mailbox?: boolean } = {},
): Promise<string> {
    const teamId = await createTeam(ctx, getServerConfig()?.orgId ?? '', `Owner ${crypto.randomUUID()}`);
    getAuthDrizzleDb()
        .insert(mailAddress)
        .values({ address, teamId, ...row })
        .run();
    return teamId;
}

function giveExtra(address: string, teamId: string): void {
    getAuthDrizzleDb().insert(mailAddress).values({ address, teamId, alias: true }).run();
}

const fresh = (name: string) => `${name}-${crypto.randomUUID()}@test.eigen.is`;

// One answer to who owns an address: on the mail domain a team, an account, a role mailbox or nobody, in that order, and
// off it an account or nobody.
describe('addressOwner', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    test("a member's address is theirs, in any case", async () => {
        const owner = await addressOwner(ctx.bob.user.email.toUpperCase());
        expect(owner.kind === 'user' && owner.user.id).toBe(ctx.bob.user.id);
    });

    test("a team's address is the team's, with whether it is internal only", async () => {
        const open = fresh('sales');
        const internal = fresh('billing');
        const openTeam = await giveTeam(ctx, open);
        const internalTeam = await giveTeam(ctx, internal, { internalOnly: true });
        expect(await addressOwner(open)).toEqual({
            kind: 'team',
            teamId: openTeam,
            mainAddress: open,
            mailbox: false,
            internalOnly: false,
            alias: false,
        });
        expect(await addressOwner(internal.toUpperCase())).toEqual({
            kind: 'team',
            teamId: internalTeam,
            mainAddress: internal,
            mailbox: false,
            internalOnly: true,
            alias: false,
        });
    });

    test("a team mailbox's address says so", async () => {
        const address = fresh('support');
        const teamId = await giveTeam(ctx, address, { mailbox: true });
        expect(await addressOwner(address)).toEqual({
            kind: 'team',
            teamId,
            mainAddress: address,
            mailbox: true,
            internalOnly: false,
            alias: false,
        });
    });

    test('a role address is a role, and a reserved name nobody holds is free', async () => {
        expect(await addressOwner('Postmaster@test.eigen.is')).toEqual({ kind: 'role' });
        expect(await addressOwner('admin@test.eigen.is')).toEqual({ kind: 'free' });
        expect(await addressOwner(fresh('anna'))).toEqual({ kind: 'free' });
    });

    test("a deleted member's address is free", async () => {
        const leaver = await createTestUser(fresh('leaver'), 'testpassword123', 'Leaver');
        await deleteUserCompletely(leaver.id);
        expect(await addressOwner(leaver.email)).toEqual({ kind: 'free' });
    });

    test('an address off the mail domain is free unless an account holds it', async () => {
        expect(await addressOwner(`jan-${crypto.randomUUID()}@other.org`)).toEqual({ kind: 'free' });
        expect(await addressOwner('admin@other.org')).toEqual({ kind: 'free' });
        const guest = await createTestGuest('Owner Guest');
        const owner = await addressOwner(guest.email);
        expect(owner.kind === 'user' && owner.user.id).toBe(guest.id);
    });

    // As a row left on the old domain after MAIL_DOMAIN changed.
    test("a team row off the mail domain is nobody's, and an account there keeps its address", async () => {
        const stray = `sales-${crypto.randomUUID()}@other.org`;
        const guest = await createTestGuest('Old Domain Guest');
        await giveTeam(ctx, stray);
        await giveTeam(ctx, guest.email);
        expect(await addressOwner(stray)).toEqual({ kind: 'free' });
        const owner = await addressOwner(guest.email);
        expect(owner.kind === 'user' && owner.user.id).toBe(guest.id);
    });

    // As an account made over the API before a person could no longer take the name.
    test('an account that already holds a reserved name keeps it', async () => {
        const holder = await createTestUser(fresh('holder'), 'testpassword123', 'Holder');
        const db = getAuthDrizzleDb();
        db.update(userSchema).set({ email: 'info@test.eigen.is' }).where(eq(userSchema.id, holder.id)).run();
        try {
            const owner = await addressOwner('info@test.eigen.is');
            expect(owner.kind === 'user' && owner.user.id).toBe(holder.id);
        } finally {
            db.update(userSchema).set({ email: holder.email }).where(eq(userSchema.id, holder.id)).run();
        }
    });

    test('an account and a live team row on one address: the team owns it', async () => {
        const holder = await createTestUser(fresh('late'), 'testpassword123', 'Late Holder');
        const teamId = await giveTeam(ctx, holder.email);
        expect(await addressOwner(holder.email)).toEqual({
            kind: 'team',
            teamId,
            mainAddress: holder.email,
            mailbox: false,
            internalOnly: false,
            alias: false,
        });
    });

    test("an extra address is its team's, with the main address and the main address's choices", async () => {
        const cases = [{}, { internalOnly: true }, { mailbox: true }];
        for (const row of cases) {
            const main = fresh('support');
            const extra = fresh('press');
            const teamId = await giveTeam(ctx, main, row);
            giveExtra(extra, teamId);
            expect(await addressOwner(extra.toUpperCase())).toEqual({
                kind: 'team',
                teamId,
                mainAddress: main,
                mailbox: row.mailbox ?? false,
                internalOnly: row.internalOnly ?? false,
                alias: true,
            });
        }
    });

    test('an account keeps its address beside an extra address of a team', async () => {
        const holder = await createTestUser(fresh('anna_b'), 'testpassword123', 'Extra Holder');
        giveExtra(holder.email, await giveTeam(ctx, fresh('desk')));
        const owner = await addressOwner(holder.email);
        expect(owner.kind === 'user' && owner.user.id).toBe(holder.id);
    });

    // As a marked row left behind, which the save never writes.
    test('an extra address of a team with no main address is free', async () => {
        const teamId = await createTeam(ctx, getServerConfig()?.orgId ?? '', 'No Main Address');
        const extra = fresh('orphan');
        giveExtra(extra, teamId);
        expect(await addressOwner(extra)).toEqual({ kind: 'free' });
    });

    test("an extra address off the mail domain is nobody's", async () => {
        const extra = `press-${crypto.randomUUID()}@other.org`;
        giveExtra(extra, await giveTeam(ctx, fresh('desk')));
        expect(await addressOwner(extra)).toEqual({ kind: 'free' });
    });
});
