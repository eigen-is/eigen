import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { TEAM_ALIASES_MAX } from '@workspace/lib/constants/settings';
import { teamOwnerId } from '@workspace/lib/types';
import type { TeamAddress, TeamMail, TeamSettingsRead } from '@workspace/lib/types/settings';
import { eq } from 'drizzle-orm';
import { mailAddress } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import { getServerConfig } from '../../lib/config/server-config';
import { getTeamHome } from '../../lib/home';
import { setTeamAddress } from '../../lib/team/set-team-address';
import { getTeamAddress, getTeamAliases } from '../../lib/team/team-address';
import { addressOwner } from '../../lib/user/address-owner';
import { restoreEnvAfterEach } from '../env-test-helpers';
import type { TestContext } from '../setup';
import { addMember, assertJson, authedRequest, createTeam, freshAddress, getTestContext } from '../setup';

// An org admin gives a team one address on the mail domain, open to anyone unless it is internal only.
describe("A team's mail address", () => {
    let ctx: TestContext;
    let orgId: string;
    let teamId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        orgId = getServerConfig()?.orgId ?? '';
        const active = await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/set-active', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ organizationId: orgId }),
        });
        expect(active.status).toBe(200);
    });

    // A new address keeps the old one as an alias, so each test starts from a team of its own.
    beforeEach(async () => {
        teamId = await createTeam(ctx, orgId, `Address Team ${crypto.randomUUID()}`);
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
        const address = freshAddress('sales');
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
            mainAddress: address,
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
        const address = freshAddress('desk');
        await assertJson<TeamMail>(await putAddress(teamId, { address, mailbox: false, internalOnly: false }));
        expect(await addressOwner(address)).toEqual({
            kind: 'team',
            teamId,
            mainAddress: address,
            mailbox: false,
            internalOnly: false,
            alias: false,
        });
        await assertJson<TeamMail>(await putAddress(teamId, { address, mailbox: false, internalOnly: true }));
        expect(await addressOwner(address)).toEqual({
            kind: 'team',
            teamId,
            mainAddress: address,
            mailbox: false,
            internalOnly: true,
            alias: false,
        });
    });

    test('an admin gives the team a mailbox, and back to copies, at the same address', async () => {
        const address = freshAddress('mailbox');
        const set = async (mailbox: boolean) => {
            const wanted = { address, mailbox, internalOnly: false };
            expect(await assertJson<TeamMail>(await putAddress(teamId, wanted))).toEqual({ ...wanted, aliases: [] });
            expect(getTeamAddress(teamId)).toEqual(wanted);
            expect(await addressOwner(address)).toEqual({
                kind: 'team',
                teamId,
                mainAddress: address,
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
        const address = freshAddress('reopen');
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
        const saved = { address: freshAddress('inside'), mailbox: false, internalOnly: true };
        await assertJson<TeamMail>(await putAddress(teamId, saved));
        const res = await putAddress(teamId, { ...saved, mailbox: true });
        expect(res.status).toBe(400);
        expect(await res.text()).toContain("A team mailbox can't be internal only");
        expect(getTeamAddress(teamId)).toEqual(saved);
    });

    test('an address is stored in one spelling, in lower case and without a dot at the end', async () => {
        const address = freshAddress('mixed');
        const saved = await assertJson<TeamMail>(
            await putAddress(teamId, { address: ` ${address.toUpperCase()}. `, mailbox: false, internalOnly: false }),
        );
        expect(saved).toEqual({ address, mailbox: false, internalOnly: false, aliases: [] });
        expect(rowsOf(teamId).map((row) => row.address)).toEqual([address]);
    });

    test('saving the same address again changes only whether it is internal only', async () => {
        const address = freshAddress('again');
        await assertJson<TeamMail>(await putAddress(teamId, { address, mailbox: false, internalOnly: false }));
        await assertJson<TeamMail>(await putAddress(teamId, { address, mailbox: false, internalOnly: true }));
        expect(rowsOf(teamId)).toEqual([
            { address, teamId, userId: null, mailbox: false, internalOnly: true, alias: false },
        ]);
    });

    test('a new address keeps the old one as an alias, which no other team can take', async () => {
        const other = await createTeam(ctx, orgId, `Address Taker ${crypto.randomUUID()}`);
        const [old, next] = [freshAddress('old'), freshAddress('new')];
        await assertJson<TeamMail>(await putAddress(teamId, { address: old, mailbox: true, internalOnly: false }));
        expect(
            await assertJson<TeamMail>(await putAddress(teamId, { address: next, mailbox: true, internalOnly: false })),
        ).toEqual({ address: next, mailbox: true, internalOnly: false, aliases: [old] });
        const res = await putAddress(other, { address: old, mailbox: false, internalOnly: false });
        expect(res.status).toBe(409);
        expect(await res.text()).toContain('This address is already in use');
        expect(rowsOf(other)).toEqual([]);
    });

    test('a team may take support@', async () => {
        const address = 'support@test.eigen.is';
        await assertJson<TeamMail>(await putAddress(teamId, { address, mailbox: false, internalOnly: false }));
        expect(await addressOwner(address)).toEqual({
            kind: 'team',
            teamId,
            mainAddress: address,
            mailbox: false,
            internalOnly: false,
            alias: false,
        });
        await assertJson<TeamMail>(await putAddress(teamId, { address: null, mailbox: false, internalOnly: false }));
    });

    test("a person's address, another team's, a role address and a reserved name are refused", async () => {
        const other = await createTeam(ctx, orgId, `Address Holder ${crypto.randomUUID()}`);
        const held = freshAddress('held');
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
            mainAddress: held,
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
        const address = freshAddress('everyone');
        await assertJson<TeamMail>(await putAddress(defaultTeamId, { address, mailbox: false, internalOnly: false }));
        expect(await addressOwner(address)).toEqual({
            kind: 'team',
            teamId: defaultTeamId,
            mainAddress: address,
            mailbox: false,
            internalOnly: false,
            alias: false,
        });
        await assertJson<TeamMail>(
            await putAddress(defaultTeamId, { address: null, mailbox: false, internalOnly: false }),
        );
    });

    test('a member who is not an org admin cannot set it', async () => {
        const address = freshAddress('bob');
        const res = await putAddress(
            teamId,
            { address, mailbox: false, internalOnly: false },
            ctx.bob.user.sessionToken,
        );
        expect(res.status).toBe(403);
        expect(await res.text()).toContain('Admin or owner role required');
        expect(await addressOwner(address)).toEqual({ kind: 'free' });
    });

    describe('with hosted mail off', () => {
        restoreEnvAfterEach(['MAIL_ENABLED']);

        test('setting it answers 403', async () => {
            process.env['MAIL_ENABLED'] = '0';
            const address = freshAddress('off');
            const res = await putAddress(teamId, { address, mailbox: false, internalOnly: false });
            expect(res.status).toBe(403);
            expect(await res.text()).toContain('Mail is turned off on this server');
            expect(await addressOwner(address)).toEqual({ kind: 'free' });
        });

        test('a caller who is not an org admin hears that, not that mail is off', async () => {
            process.env['MAIL_ENABLED'] = '0';
            const res = await putAddress(
                teamId,
                { address: freshAddress('off'), mailbox: false, internalOnly: false },
                ctx.bob.user.sessionToken,
            );
            expect(res.status).toBe(403);
            expect(await res.text()).not.toContain('Mail is turned off');
        });

        // Else the address would block an account of that name for good.
        test('clearing it still works', async () => {
            const address = freshAddress('left');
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
            (await putAddress(unknown, { address: freshAddress('nobody'), mailbox: false, internalOnly: false }))
                .status,
        ).toBe(404);
        const bare = await authedRequest(ctx.alice.user.sessionToken, `/team/${teamId}/address`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ address: null, mailbox: false, internalOnly: false }),
        });
        expect(bare.status).toBe(400);
    });
});

// An org admin gives aliases to a team that has an address, and mail to them goes wherever the team's mail goes. Each
// request adds one or removes one.
describe("A team's aliases", () => {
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

    function put(
        id: string,
        body: TeamAddress | { add: string } | { remove: string },
        token = ctx.alice.user.sessionToken,
    ): Promise<Response> {
        return authedRequest(token, `/team/${teamOwnerId(id)}/address`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
    }

    async function makeTeam(mailbox = false): Promise<{ id: string; main: string }> {
        const id = await createTeam(ctx, orgId, `Extras ${crypto.randomUUID().slice(0, 8)}`);
        const main = freshAddress('desk');
        await assertJson<TeamMail>(await put(id, { address: main, mailbox, internalOnly: false }));
        return { id, main };
    }

    async function refused(res: Response, status: number, message: string): Promise<void> {
        expect(res.status).toBe(status);
        expect(await res.text()).toContain(message);
    }

    // As a full list would be after that many adds.
    function fill(teamId: string, count: number): string[] {
        const extras = Array.from({ length: count }, (_, i) => freshAddress(`cap${i}`));
        getAuthDrizzleDb()
            .insert(mailAddress)
            .values(extras.map((address) => ({ address, teamId, alias: true })))
            .run();
        return extras;
    }

    test('are added and removed one at a time, and the answer and the settings list them sorted', async () => {
        const { id, main } = await makeTeam();
        const [press, contact] = [freshAddress('press'), freshAddress('contact')];
        await assertJson<TeamMail>(await put(id, { add: press }));
        expect(await assertJson<TeamMail>(await put(id, { add: ` ${contact.toUpperCase()}. ` }))).toEqual({
            address: main,
            mailbox: false,
            internalOnly: false,
            aliases: [contact, press],
        });
        const read = await assertJson<TeamSettingsRead>(
            await authedRequest(ctx.alice.user.sessionToken, `/team/${teamOwnerId(id)}/settings`),
        );
        expect(read).toMatchObject({ address: main, aliases: [contact, press] });
        expect((await assertJson<TeamMail>(await put(id, { remove: press.toUpperCase() }))).aliases).toEqual([contact]);
        expect(await addressOwner(press)).toEqual({ kind: 'free' });
    });

    test('an add of an address the team has changes nothing, its main one and a full list included', async () => {
        const { id, main } = await makeTeam();
        const extras = fill(id, TEAM_ALIASES_MAX);
        for (const held of [main, extras[0] ?? '']) {
            const { address, aliases } = await assertJson<TeamMail>(await put(id, { add: held }));
            expect(address).toBe(main);
            expect(aliases).toEqual([...extras].sort());
        }
    });

    test("a remove of the main address, another team's or one nobody has changes nothing", async () => {
        const { id, main } = await makeTeam();
        const other = await makeTeam();
        const theirs = freshAddress('theirs');
        await assertJson<TeamMail>(await put(other.id, { add: theirs }));
        for (const address of [main, theirs, freshAddress('never')]) {
            expect(await assertJson<TeamMail>(await put(id, { remove: address }))).toMatchObject({ address: main });
        }
        expect(getTeamAliases(other.id)).toEqual([theirs]);
    });

    test('take an underscore and a name a person may not have', async () => {
        const { id } = await makeTeam();
        const names = [`anna_b-${crypto.randomUUID().slice(0, 8)}@test.eigen.is`, 'info@test.eigen.is'];
        for (const name of names) await assertJson<TeamMail>(await put(id, { add: name }));
        expect(getTeamAliases(id)).toEqual(names);
        await assertJson<TeamMail>(await put(id, { remove: 'info@test.eigen.is' }));
    });

    test('a reserved name, a bad local part and an address off the mail domain are refused', async () => {
        const { id } = await makeTeam();
        for (const [address, message] of [
            ['postmaster@test.eigen.is', 'This address is reserved'],
            ['a+b@test.eigen.is', 'The address may have letters'],
            ['-press@test.eigen.is', "The address can't start with a hyphen"],
            ['press@other.org', "A team's address must be on this server's mail domain"],
            ['not an address', "A team's address must be on this server's mail domain"],
        ] as const) {
            await refused(await put(id, { add: address }), 400, message);
        }
        expect(getTeamAliases(id)).toEqual([]);
    });

    test("a person's address and another team's main one or alias are refused as in use", async () => {
        const { id } = await makeTeam();
        const other = await makeTeam();
        const theirs = freshAddress('theirs');
        await assertJson<TeamMail>(await put(other.id, { add: theirs }));
        for (const taken of [other.main, theirs, ctx.bob.user.email]) {
            await refused(await put(id, { add: taken }), 409, 'This address is already in use');
        }
        expect(getTeamAliases(id)).toEqual([]);
    });

    test('a team without a main address gets no alias', async () => {
        const id = await createTeam(ctx, orgId, `No Address ${crypto.randomUUID()}`);
        await refused(await put(id, { add: freshAddress('lost') }), 400, 'Give the team an address first');
        expect(getTeamAliases(id)).toEqual([]);
    });

    test(`number ${TEAM_ALIASES_MAX} is taken and one more is refused, though a rename keeps the old address past it`, async () => {
        const { id, main } = await makeTeam();
        const last = freshAddress('last');
        const extras = [...fill(id, TEAM_ALIASES_MAX - 1), last];
        expect((await assertJson<TeamMail>(await put(id, { add: last }))).aliases).toEqual([...extras].sort());
        const over = `A team can have up to ${TEAM_ALIASES_MAX} email aliases`;
        await refused(await put(id, { add: freshAddress('over') }), 400, over);
        expect(getTeamAliases(id)).toEqual([...extras].sort());
        const renamed = { address: freshAddress('renamed'), mailbox: false, internalOnly: false };
        expect((await assertJson<TeamMail>(await put(id, renamed))).aliases).toEqual([...extras, main].sort());
        await refused(await put(id, { add: freshAddress('over') }), 400, over);
    });

    test('switching between a mailbox and copies, or internal only, keeps them', async () => {
        const { id, main } = await makeTeam();
        const extra = freshAddress('stays');
        await assertJson<TeamMail>(await put(id, { add: extra }));
        for (const wanted of [
            { address: main, mailbox: true, internalOnly: false },
            { address: main, mailbox: false, internalOnly: true },
        ]) {
            expect(await assertJson<TeamMail>(await put(id, wanted))).toEqual({ ...wanted, aliases: [extra] });
        }
    });

    test('an alias made the main one swaps with it', async () => {
        const { id, main } = await makeTeam(true);
        const extra = freshAddress('next');
        await assertJson<TeamMail>(await put(id, { add: extra }));
        const wanted = { address: extra, mailbox: true, internalOnly: false };
        expect(await assertJson<TeamMail>(await put(id, wanted))).toEqual({ ...wanted, aliases: [main] });
        expect(await addressOwner(main)).toMatchObject({
            kind: 'team',
            mainAddress: extra,
            mailbox: true,
            alias: true,
        });
    });

    test("a rename to another team's alias is refused, and the team keeps its own address", async () => {
        const { id, main } = await makeTeam(true);
        const other = await makeTeam();
        const theirs = freshAddress('theirs');
        await assertJson<TeamMail>(await put(other.id, { add: theirs }));
        await refused(
            await put(id, { address: theirs, mailbox: true, internalOnly: false }),
            409,
            'This address is already in use',
        );
        expect(getTeamAddress(id)).toEqual({ address: main, mailbox: true, internalOnly: false });
        expect(getTeamAliases(id)).toEqual([]);
        expect(getTeamAliases(other.id)).toEqual([theirs]);
    });

    test("turning the team's mail off frees them all", async () => {
        const { id } = await makeTeam(true);
        const extras = [freshAddress('one'), freshAddress('two')];
        for (const extra of extras) await assertJson<TeamMail>(await put(id, { add: extra }));
        expect(
            await assertJson<TeamMail>(await put(id, { address: null, mailbox: false, internalOnly: false })),
        ).toEqual({ address: null, mailbox: false, internalOnly: false, aliases: [] });
        for (const extra of extras) expect(await addressOwner(extra)).toEqual({ kind: 'free' });
    });

    test('a member who is not an org admin can add or remove none', async () => {
        const { id } = await makeTeam();
        await addMember(ctx, id, ctx.bob.user.id);
        const extra = freshAddress('kept');
        await assertJson<TeamMail>(await put(id, { add: extra }));
        for (const body of [{ add: freshAddress('bob') }, { remove: extra }]) {
            await refused(await put(id, body, ctx.bob.user.sessionToken), 403, 'Admin or owner role required');
        }
        expect(getTeamAliases(id)).toEqual([extra]);
    });

    describe('with hosted mail off', () => {
        restoreEnvAfterEach(['MAIL_ENABLED']);

        test('an add is refused, and a remove still frees the address', async () => {
            const { id } = await makeTeam();
            const extra = freshAddress('left');
            await assertJson<TeamMail>(await put(id, { add: extra }));
            process.env['MAIL_ENABLED'] = '0';
            await refused(await put(id, { add: freshAddress('off') }), 403, 'Mail is turned off on this server');
            expect((await assertJson<TeamMail>(await put(id, { remove: extra }))).aliases).toEqual([]);
        });
    });
});
