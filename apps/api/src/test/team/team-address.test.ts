import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { TEAM_ALIASES_MAX } from '@workspace/lib/constants/settings';
import { teamOwnerId } from '@workspace/lib/types';
import type { TeamAddress, TeamAliasChange, TeamMail, TeamSettingsRead } from '@workspace/lib/types/settings';
import { eq } from 'drizzle-orm';
import { mailAddress } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import { getServerConfig } from '../../lib/config/server-config';
import { getTeamHome } from '../../lib/home';
import { setTeamAddress } from '../../lib/team/set-team-address';
import { getTeamAddress, getTeamAliases } from '../../lib/team/team-address';
import * as owners from '../../lib/user/address-owner';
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
        await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/set-active', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ organizationId: orgId }),
        });
        teamId = await createTeam(ctx, orgId, 'Address Team');
        await addMember(ctx, teamId, ctx.bob.user.id);
    });

    function putAddress(
        id: string,
        body: TeamAddress & { aliases?: TeamAliasChange },
        token = ctx.alice.user.sessionToken,
    ): Promise<Response> {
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
        expect(
            await assertJson<TeamMail>(await putAddress(teamId, { address, mailbox: false, internalOnly: false })),
        ).toEqual({
            address,
            mailbox: false,
            internalOnly: false,
            aliases: [],
        });
        expect(await addressOwner(address)).toEqual({
            kind: 'team',
            teamId,
            address,
            mailbox: false,
            internalOnly: false,
            alias: false,
        });

        expect(
            await assertJson<TeamMail>(await putAddress(teamId, { address: null, mailbox: false, internalOnly: true })),
        ).toEqual({
            address: null,
            mailbox: false,
            internalOnly: false,
            aliases: [],
        });
        expect(rowsOf(teamId)).toEqual([]);
        expect(await addressOwner(address)).toEqual({ kind: 'free' });
    });

    test('an address is open until the admin makes it internal only', async () => {
        const address = fresh('desk');
        await assertJson<TeamMail>(await putAddress(teamId, { address, mailbox: false, internalOnly: false }));
        expect(await addressOwner(address)).toEqual({
            kind: 'team',
            teamId,
            address,
            mailbox: false,
            internalOnly: false,
            alias: false,
        });
        await assertJson<TeamMail>(await putAddress(teamId, { address, mailbox: false, internalOnly: true }));
        expect(await addressOwner(address)).toEqual({
            kind: 'team',
            teamId,
            address,
            mailbox: false,
            internalOnly: true,
            alias: false,
        });
    });

    test('an admin gives the team a mailbox, and back to copies, at the same address', async () => {
        const address = fresh('mailbox');
        const set = async (mailbox: boolean) => {
            const wanted = { address, mailbox, internalOnly: false };
            expect(await assertJson<TeamMail>(await putAddress(teamId, wanted))).toEqual({ ...wanted, aliases: [] });
            expect(getTeamAddress(teamId)).toEqual(wanted);
            expect(await addressOwner(address)).toEqual({
                kind: 'team',
                teamId,
                address,
                mailbox,
                internalOnly: false,
                alias: false,
            });
        };
        await set(true);
        await set(false);
    });

    // Through the function and not the route, so the next caller of it gets the same.
    test("turning the mailbox on or off closes the team's open Home, which then opens with or without it", async () => {
        const ownerId = teamOwnerId(teamId);
        const address = fresh('reopen');
        await setTeamAddress(teamId, { address, mailbox: false, internalOnly: false });
        for (const mailbox of [true, false]) {
            const before = await getTeamHome(ownerId);
            expect(before.mail.hasMailbox).toBe(!mailbox);
            await setTeamAddress(teamId, { address, mailbox, internalOnly: false });
            expect(before.closing).toBe(true);
            expect((await getTeamHome(ownerId)).mail.hasMailbox).toBe(mailbox);
        }
    });

    test('a team mailbox is refused as internal only, and the address stays as it was', async () => {
        const saved = { address: fresh('inside'), mailbox: false, internalOnly: true };
        await assertJson<TeamMail>(await putAddress(teamId, saved));
        const res = await putAddress(teamId, { ...saved, mailbox: true });
        expect(res.status).toBe(400);
        expect(await res.text()).toContain("A team mailbox can't be internal only");
        expect(getTeamAddress(teamId)).toEqual(saved);
    });

    test('an address is stored in one spelling, in lower case and without a dot at the end', async () => {
        const address = fresh('mixed');
        const saved = await assertJson<TeamMail>(
            await putAddress(teamId, { address: ` ${address.toUpperCase()}. `, mailbox: false, internalOnly: false }),
        );
        expect(saved).toEqual({ address, mailbox: false, internalOnly: false, aliases: [] });
        expect(rowsOf(teamId).map((row) => row.address)).toEqual([address]);
    });

    test('saving the same address again changes only whether it is internal only', async () => {
        const address = fresh('again');
        await assertJson<TeamMail>(await putAddress(teamId, { address, mailbox: false, internalOnly: false }));
        await assertJson<TeamMail>(await putAddress(teamId, { address, mailbox: false, internalOnly: true }));
        expect(rowsOf(teamId)).toEqual([
            { address, teamId, userId: null, mailbox: false, internalOnly: true, alias: false },
        ]);
    });

    test('a new address frees the old one, which another team can then take', async () => {
        const old = fresh('old');
        const other = await createTeam(ctx, orgId, 'Address Taker');
        await assertJson<TeamMail>(await putAddress(teamId, { address: old, mailbox: false, internalOnly: false }));
        await assertJson<TeamMail>(
            await putAddress(teamId, { address: fresh('new'), mailbox: false, internalOnly: false }),
        );
        expect(rowsOf(teamId)).toHaveLength(1);
        expect(
            await assertJson<TeamMail>(await putAddress(other, { address: old, mailbox: false, internalOnly: false })),
        ).toEqual({
            address: old,
            mailbox: false,
            internalOnly: false,
            aliases: [],
        });
    });

    test('a team may take support@', async () => {
        const address = 'support@test.eigen.is';
        await assertJson<TeamMail>(await putAddress(teamId, { address, mailbox: false, internalOnly: false }));
        expect(await addressOwner(address)).toEqual({
            kind: 'team',
            teamId,
            address,
            mailbox: false,
            internalOnly: false,
            alias: false,
        });
        await assertJson<TeamMail>(await putAddress(teamId, { address: null, mailbox: false, internalOnly: false }));
    });

    test("a person's address, another team's, a role address and a reserved name are refused", async () => {
        const other = await createTeam(ctx, orgId, 'Address Holder');
        const held = fresh('held');
        await assertJson<TeamMail>(await putAddress(other, { address: held, mailbox: false, internalOnly: false }));
        const refused = async (address: string, status: number, message: string) => {
            const res = await putAddress(teamId, { address, mailbox: false, internalOnly: false });
            expect(res.status).toBe(status);
            expect(await res.text()).toContain(message);
        };
        await refused(ctx.bob.user.email, 409, 'This address is already in use');
        await refused(held, 409, 'This address is already in use');
        await refused('postmaster@test.eigen.is', 400, 'This address is reserved');
        await refused('admin@test.eigen.is', 400, 'This address is reserved');
        await refused('a..b@test.eigen.is', 400, 'The address cannot contain consecutive dots');
        expect(await addressOwner(held)).toEqual({
            kind: 'team',
            teamId: other,
            address: held,
            mailbox: false,
            internalOnly: false,
            alias: false,
        });
    });

    test('an address off the mail domain is refused', async () => {
        for (const address of ['sales@other.org', 'not an address']) {
            const res = await putAddress(teamId, { address, mailbox: false, internalOnly: false });
            expect(res.status).toBe(400);
            expect(await res.text()).toContain("A team's address must be on this server's mail domain");
        }
    });

    test('the default team takes an open address like any other team', async () => {
        const defaultTeamId = getServerConfig()?.defaultTeamId ?? '';
        const address = fresh('everyone');
        await assertJson<TeamMail>(await putAddress(defaultTeamId, { address, mailbox: false, internalOnly: false }));
        expect(await addressOwner(address)).toEqual({
            kind: 'team',
            teamId: defaultTeamId,
            address,
            mailbox: false,
            internalOnly: false,
            alias: false,
        });
        await assertJson<TeamMail>(
            await putAddress(defaultTeamId, { address: null, mailbox: false, internalOnly: false }),
        );
    });

    test('a member who is not an org admin cannot set it', async () => {
        const res = await putAddress(
            teamId,
            { address: fresh('bob'), mailbox: false, internalOnly: false },
            ctx.bob.user.sessionToken,
        );
        expect(res.status).toBe(403);
        expect(await res.text()).toContain('Admin or owner role required');
    });

    describe('with hosted mail off', () => {
        restoreEnvAfterEach(['MAIL_ENABLED']);

        test('setting it answers 403', async () => {
            process.env['MAIL_ENABLED'] = '0';
            const res = await putAddress(teamId, { address: fresh('off'), mailbox: false, internalOnly: false });
            expect(res.status).toBe(403);
            expect(await res.text()).toContain('Mail is turned off on this server');
        });

        test('a caller who is not an org admin hears that, not that mail is off', async () => {
            process.env['MAIL_ENABLED'] = '0';
            const res = await putAddress(
                teamId,
                { address: fresh('off'), mailbox: false, internalOnly: false },
                ctx.bob.user.sessionToken,
            );
            expect(res.status).toBe(403);
            expect(await res.text()).not.toContain('Mail is turned off');
        });

        // Else the address would block an account of that name for good.
        test('clearing it still works', async () => {
            const address = fresh('left');
            await assertJson<TeamMail>(await putAddress(teamId, { address, mailbox: false, internalOnly: false }));
            process.env['MAIL_ENABLED'] = '0';
            expect(
                await assertJson<TeamMail>(
                    await putAddress(teamId, { address: null, mailbox: false, internalOnly: false }),
                ),
            ).toEqual({ address: null, mailbox: false, internalOnly: false, aliases: [] });
            expect(await addressOwner(address)).toEqual({ kind: 'free' });
        });
    });

    test('an unknown team answers 404, and a bare team id 400', async () => {
        const unknown = crypto.randomUUID().replaceAll('-', '');
        expect(
            (await putAddress(unknown, { address: fresh('nobody'), mailbox: false, internalOnly: false })).status,
        ).toBe(404);
        const bare = await authedRequest(ctx.alice.user.sessionToken, `/team/${teamId}/address`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ address: null, mailbox: false, internalOnly: false }),
        });
        expect(bare.status).toBe(400);
    });
});

// An org admin adds extra addresses to a team that has one, and mail to them goes wherever the team's mail goes. A save
// sends only what to add and what to remove, as a share does.
describe("A team's extra addresses", () => {
    let ctx: TestContext;
    let orgId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        orgId = getServerConfig()?.orgId ?? '';
        await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/set-active', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ organizationId: orgId }),
        });
    });

    type Body = TeamAddress & { aliases?: TeamAliasChange };

    function put(id: string, body: Body, token = ctx.alice.user.sessionToken): Promise<Response> {
        return authedRequest(token, `/team/${teamOwnerId(id)}/address`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
    }

    // A team with a main address, and a function that saves only a change of its extra addresses.
    async function team(mailbox = false) {
        const id = await createTeam(ctx, orgId, `Extras ${crypto.randomUUID().slice(0, 8)}`);
        const main = fresh('desk');
        await assertJson<TeamMail>(await put(id, { address: main, mailbox, internalOnly: false }));
        const change = (aliases: TeamAliasChange) => put(id, { address: main, mailbox, internalOnly: false, aliases });
        return { id, main, change };
    }

    async function refused(res: Response, status: number, message: string): Promise<void> {
        expect(res.status).toBe(status);
        expect(await res.text()).toContain(message);
    }

    test('adds and removes in one save, and the answer and the settings list them sorted', async () => {
        const { id, main, change } = await team();
        const [a, b, c] = [fresh('a-press'), fresh('b-contact'), fresh('c-privacy')];
        expect(await assertJson<TeamMail>(await change({ add: [c, a] }))).toEqual({
            address: main,
            mailbox: false,
            internalOnly: false,
            aliases: [a, c],
        });
        expect((await assertJson<TeamMail>(await change({ add: [b], remove: [c] }))).aliases).toEqual([a, b]);
        const read = await assertJson<TeamSettingsRead>(
            await authedRequest(ctx.alice.user.sessionToken, `/team/${teamOwnerId(id)}/settings`),
        );
        expect(read.aliases).toEqual([a, b]);
        expect(read.address).toBe(main);
        expect(await addressOwner(c)).toEqual({ kind: 'free' });
    });

    test('an add the team has, a remove it lacks and a repeat in one list change nothing', async () => {
        const { id, change } = await team();
        const kept = fresh('kept');
        await assertJson<TeamMail>(await change({ add: [kept, kept.toUpperCase(), ` ${kept}. `] }));
        expect(getTeamAliases(id)).toEqual([kept]);
        expect((await assertJson<TeamMail>(await change({ add: [kept], remove: [fresh('never')] }))).aliases).toEqual([
            kept,
        ]);
    });

    test('takes an underscore, a leading hyphen and a name a person may not have', async () => {
        const { id, change } = await team();
        const names = [`anna_b-${crypto.randomUUID().slice(0, 8)}`, '-x', 'info'].map(
            (name) => `${name}@test.eigen.is`,
        );
        await assertJson<TeamMail>(await change({ add: names }));
        expect(getTeamAliases(id)).toEqual([...names].sort());
        await assertJson<TeamMail>(await change({ remove: names }));
    });

    test('switching between a mailbox and copies, or internal only, keeps the list', async () => {
        const { id, main, change } = await team();
        const extra = fresh('stays');
        await assertJson<TeamMail>(await change({ add: [extra] }));
        for (const wanted of [
            { address: main, mailbox: true, internalOnly: false },
            { address: main, mailbox: false, internalOnly: true },
            { address: main, mailbox: false, internalOnly: false },
        ]) {
            expect((await assertJson<TeamMail>(await put(id, wanted))).aliases).toEqual([extra]);
        }
    });

    test("turning the team's mail off removes every extra address", async () => {
        const { id, change } = await team(true);
        const extras = [fresh('one'), fresh('two')];
        await assertJson<TeamMail>(await change({ add: extras }));
        expect(
            await assertJson<TeamMail>(await put(id, { address: null, mailbox: false, internalOnly: false })),
        ).toEqual({ address: null, mailbox: false, internalOnly: false, aliases: [] });
        for (const extra of extras) expect(await addressOwner(extra)).toEqual({ kind: 'free' });
    });

    test('an add while the mail is turned off is refused', async () => {
        const { id } = await team();
        await refused(
            await put(id, { address: null, mailbox: false, internalOnly: false, aliases: { add: [fresh('lost')] } }),
            400,
            "A team without an address can't have extra addresses",
        );
    });

    test(`a team has up to ${TEAM_ALIASES_MAX}, counted after the save, and a save past that writes nothing`, async () => {
        const { id, change } = await team();
        const extras = Array.from({ length: TEAM_ALIASES_MAX }, (_, i) => fresh(`cap${i}`));
        await assertJson<TeamMail>(await change({ add: extras }));
        await refused(
            await change({ add: [fresh('over')] }),
            400,
            `A team can have up to ${TEAM_ALIASES_MAX} extra addresses`,
        );
        await refused(
            await change({ add: [fresh('over'), fresh('more')], remove: [extras[0] ?? ''] }),
            400,
            `A team can have up to ${TEAM_ALIASES_MAX} extra addresses`,
        );
        expect(getTeamAliases(id)).toEqual([...extras].sort());
        const swapped = fresh('swapped');
        await assertJson<TeamMail>(await change({ add: [swapped], remove: [extras[0] ?? ''] }));
        expect(getTeamAliases(id)).toHaveLength(TEAM_ALIASES_MAX);
        expect(getTeamAliases(id)).toContain(swapped);
    });

    test("an address in use is refused by name, and the save's other adds are not written", async () => {
        const { id, change } = await team();
        const other = await team();
        const otherExtra = fresh('theirs');
        await assertJson<TeamMail>(await other.change({ add: [otherExtra] }));
        for (const taken of [other.main, otherExtra, ctx.bob.user.email]) {
            await refused(
                await change({ add: [fresh('fine'), taken.toUpperCase()] }),
                409,
                `${taken} is already in use`,
            );
        }
        expect(getTeamAliases(id)).toEqual([]);
    });

    test('a reserved name, a bad local part and an address off the mail domain are refused', async () => {
        const { id, change } = await team();
        await refused(await change({ add: ['postmaster@test.eigen.is'] }), 400, 'This address is reserved');
        await refused(await change({ add: ['admin@test.eigen.is'] }), 400, 'This address is reserved');
        await refused(await change({ add: ['a+b@test.eigen.is'] }), 400, 'a+b@test.eigen.is');
        for (const address of ['press@other.org', 'not an address']) {
            await refused(await change({ add: [address] }), 400, "is not on this server's mail domain");
        }
        expect(getTeamAliases(id)).toEqual([]);
    });

    test('an address both added and removed in one save is refused, whether the team has it or not', async () => {
        const { id, change } = await team();
        const [held, other] = [fresh('held'), fresh('other')];
        await assertJson<TeamMail>(await change({ add: [held] }));
        for (const both of [held, other]) {
            await refused(
                await change({ add: [both], remove: [both.toUpperCase()] }),
                400,
                "An address can't be added and removed in one save",
            );
        }
        expect(getTeamAliases(id)).toEqual([held]);
    });

    test("the team's address can't also be an extra one", async () => {
        const { main, change } = await team();
        await refused(await change({ add: [main] }), 400, "The team's address can't also be an extra address");
    });

    test('an extra address becomes the main one, and the old main an extra one, in one save', async () => {
        const { id, main, change } = await team(true);
        const extra = fresh('next');
        await assertJson<TeamMail>(await change({ add: [extra] }));
        await refused(
            await put(id, { address: extra, mailbox: true, internalOnly: false }),
            400,
            "The team's address can't also be an extra address",
        );
        expect(
            await assertJson<TeamMail>(
                await put(id, {
                    address: extra,
                    mailbox: true,
                    internalOnly: false,
                    aliases: { add: [main], remove: [extra] },
                }),
            ),
        ).toEqual({ address: extra, mailbox: true, internalOnly: false, aliases: [main] });
        const owner = await addressOwner(main);
        expect(owner.kind === 'team' && owner.alias && owner.address).toBe(extra);
    });

    // Another admin's save lands while this one awaits its check of who holds each address.
    async function racedBy(other: () => void, save: () => Promise<Response>): Promise<Response> {
        const real = owners.addressOwner;
        const spy = spyOn(owners, 'addressOwner').mockImplementationOnce(async (address) => {
            other();
            return real(address);
        });
        try {
            return await save();
        } finally {
            spy.mockRestore();
        }
    }

    const insertExtra = (teamId: string, address: string) =>
        getAuthDrizzleDb().insert(mailAddress).values({ address, teamId, alias: true }).run();

    test('an add another save gave the team meanwhile changes nothing', async () => {
        const { id, change } = await team();
        const extra = fresh('both');
        const res = await racedBy(
            () => insertExtra(id, extra),
            () => change({ add: [extra] }),
        );
        expect((await assertJson<TeamMail>(res)).aliases).toEqual([extra]);
    });

    test('an extra address another save added meanwhile is refused as the main one, not with a server error', async () => {
        const { id } = await team(true);
        const extra = fresh('promoted');
        const res = await racedBy(
            () => insertExtra(id, extra),
            () => put(id, { address: extra, mailbox: true, internalOnly: false }),
        );
        await refused(res, 400, "The team's address can't also be an extra address");
    });

    test("an address another team took after the check is refused, and the save's removes are rolled back", async () => {
        const { id, change } = await team();
        const other = await team();
        const [kept, taken] = [fresh('kept'), fresh('taken')];
        await assertJson<TeamMail>(await change({ add: [kept] }));
        await assertJson<TeamMail>(await other.change({ add: [taken] }));
        const real = owners.addressOwner;
        const spy = spyOn(owners, 'addressOwner').mockImplementation(async (address) =>
            address === taken ? { kind: 'free' } : real(address),
        );
        try {
            await refused(await change({ add: [taken], remove: [kept] }), 409, `${taken} is already in use`);
        } finally {
            spy.mockRestore();
        }
        expect(getTeamAliases(id)).toEqual([kept]);
    });

    test('a member who is not an org admin cannot change them', async () => {
        const { id, main } = await team();
        await addMember(ctx, id, ctx.bob.user.id);
        const res = await put(
            id,
            { address: main, mailbox: false, internalOnly: false, aliases: { add: [fresh('bob')] } },
            ctx.bob.user.sessionToken,
        );
        expect(res.status).toBe(403);
        expect(getTeamAliases(id)).toEqual([]);
    });

    describe('with hosted mail off', () => {
        restoreEnvAfterEach(['MAIL_ENABLED']);

        test('an add is refused with 403, and turning the mail off still removes them all', async () => {
            const { id, change } = await team();
            const extra = fresh('left');
            await assertJson<TeamMail>(await change({ add: [extra] }));
            process.env['MAIL_ENABLED'] = '0';
            await refused(await change({ add: [fresh('off')] }), 403, 'Mail is turned off on this server');
            await assertJson<TeamMail>(await put(id, { address: null, mailbox: false, internalOnly: false }));
            expect(await addressOwner(extra)).toEqual({ kind: 'free' });
        });
    });
});
