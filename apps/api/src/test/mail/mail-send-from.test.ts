import { afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { MAILBOX_DRAFTS, MAILBOX_SENT } from '@workspace/lib/constants/mailboxes';
import type { AddressObject, EmailSummary } from '@workspace/lib/types/mail';
import { teamOwnerId } from '@workspace/lib/types/owner';
import type { TeamAddress } from '@workspace/lib/types/settings';
import { mailAddress } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import { getServerConfig } from '../../lib/config/server-config';
import * as mailer from '../../lib/mailer/mailer';
import { mailboxRows } from '../mail-test-helpers';
import type { TestContext, TestUser } from '../setup';
import {
    addMember,
    authedRequest,
    call,
    createTeam,
    createTestUser,
    findOrFail,
    getTestContext,
    putDraft,
} from '../setup';

const fresh = (name: string) => `${name}-${crypto.randomUUID().slice(0, 8)}@test.eigen.is`;
const CUSTOMER = { value: [{ address: 'customer@external.com', name: '' }], text: 'customer@external.com' };
const fromOf = (address: string): AddressObject => ({ value: [{ address, name: '' }], text: address });

// Which address a draft and a send carry when the composer asks for one: an address whose mail lands in the mailbox, the
// same rule Postfix holds a mail app's sender to.
describe('The From of a draft and a send', () => {
    let ctx: TestContext;
    let orgId: string;
    let member: TestUser;
    let desk: string;
    let support: string;
    let press: string;
    let sent: mailer.OutboundMail[];
    let send: ReturnType<typeof spyOn> | undefined;

    async function teamMailbox(address: string, ...aliases: string[]): Promise<string> {
        const teamId = await createTeam(ctx, orgId, `Desk ${crypto.randomUUID().slice(0, 8)}`);
        await addMember(ctx, teamId, member.id);
        const body: TeamAddress = { address, mailbox: true, internalOnly: false };
        expect((await call(ctx.alice.user, 'PUT', `/team/${teamOwnerId(teamId)}/address`, body)).status).toBe(200);
        for (const add of aliases) await changeAlias(teamId, { add });
        return teamId;
    }

    async function changeAlias(teamId: string, change: { add: string } | { remove: string }): Promise<void> {
        expect((await call(ctx.alice.user, 'PUT', `/team/${teamOwnerId(teamId)}/address`, change)).status).toBe(200);
    }

    async function rowsOf(ownerId: string, mailbox: string): Promise<EmailSummary[]> {
        return mailboxRows(await authedRequest(member.sessionToken, `/mail/${ownerId}/mailbox/${mailbox}`));
    }

    function captureSends(): void {
        sent = [];
        send = spyOn(mailer, 'trySendMail').mockImplementation(async (message) => {
            sent.push(message);
            return { sent: true, refused: [] };
        });
    }

    beforeAll(async () => {
        ctx = await getTestContext();
        orgId = getServerConfig()?.orgId ?? '';
        await call(ctx.alice.user, 'POST', '/auth/organization/set-active', { organizationId: orgId });
        member = await createTestUser(fresh('member'), 'testpassword123', 'Member');
        support = fresh('support');
        press = fresh('press');
        desk = teamOwnerId(await teamMailbox(support, press));
    });

    afterEach(() => {
        send?.mockRestore();
        send = undefined;
    });

    test("a draft in a team mailbox keeps the alias it is written from, in the alias's stored form", async () => {
        const draft = await putDraft(member.sessionToken, desk, {
            subject: 'Press',
            from: fromOf(press.toUpperCase()),
        });

        expect(draft.from?.value[0]).toMatchObject({ address: press, name: expect.stringMatching(/^Desk /) });
        const row = findOrFail(await rowsOf(desk, MAILBOX_DRAFTS), (m) => m.id === draft.id);
        expect(row.fromAddress).toBe(press);
    });

    test('a draft from an address its mailbox does not hold is saved from the main address', async () => {
        const otherAlias = fresh('contact');
        await teamMailbox(fresh('other'), otherAlias);
        const copies = fresh('copies');
        const copiesAlias = fresh('jobs');
        const copiesTeam = await createTeam(ctx, orgId, `Copies ${crypto.randomUUID().slice(0, 8)}`);
        await addMember(ctx, copiesTeam, member.id);
        const body: TeamAddress = { address: copies, mailbox: false, internalOnly: false };
        expect((await call(ctx.alice.user, 'PUT', `/team/${teamOwnerId(copiesTeam)}/address`, body)).status).toBe(200);
        await changeAlias(copiesTeam, { add: copiesAlias });

        for (const wanted of [member.email, ctx.bob.user.email, otherAlias, copies, copiesAlias, 'someone@other.org']) {
            const draft = await putDraft(member.sessionToken, desk, { subject: 'Wrong', from: fromOf(wanted) });
            expect(draft.from?.value[0]?.address).toBe(support);
        }
    });

    test("a person's draft goes out from their own address, never from a team's alias", async () => {
        const draft = await putDraft(member.sessionToken, member.id, { subject: 'Mine', from: fromOf(press) });

        expect(draft.from?.value[0]).toEqual({ address: member.email, name: 'Member' });
    });

    // An account beside a team's main address, as a race or a restore can leave, gets no say over the team's aliases.
    test("a person whose address is a team's main address can't write from the team's alias", async () => {
        captureSends();
        const shared = fresh('shared');
        const alias = fresh('jobs');
        const person = await createTestUser(shared, 'testpassword123', 'Person');
        const teamId = await createTeam(ctx, orgId, `Shared ${crypto.randomUUID().slice(0, 8)}`);
        const db = getAuthDrizzleDb();
        db.insert(mailAddress).values({ address: shared, teamId, mailbox: true }).run();
        db.insert(mailAddress).values({ address: alias, teamId, alias: true }).run();

        const draft = await putDraft(person.sessionToken, person.id, { subject: 'Jobs', from: fromOf(alias) });
        const res = await call(person, 'POST', `/mail/${person.id}/message/send`, {
            mail: { subject: 'Jobs', text: 'Hello.', to: CUSTOMER, from: fromOf(alias) },
        });

        expect(draft.from?.value[0]?.address).toBe(shared);
        expect(res.status).toBe(403);
        expect(sent).toEqual([]);
    });

    // An account beside a team's alias, as a race or a restore can leave, gets the alias's mail.
    test("a team mailbox can't send from an alias an account holds", async () => {
        captureSends();
        const taken = fresh('taken');
        await createTestUser(taken, 'testpassword123', 'Taken');
        const teamId = await teamMailbox(fresh('desk'));
        getAuthDrizzleDb().insert(mailAddress).values({ address: taken, teamId, alias: true }).run();

        const res = await call(member, 'POST', `/mail/${teamOwnerId(teamId)}/message/send`, {
            mail: { subject: 'Taken', text: 'Hello.', to: CUSTOMER, from: fromOf(taken) },
        });

        expect(res.status).toBe(403);
        expect(sent).toEqual([]);
    });

    test("a send from an alias goes out from it and lands in the team's Sent with it", async () => {
        captureSends();
        const subject = `From press ${crypto.randomUUID()}`;
        const mail = { subject, text: 'Hello.', to: CUSTOMER, from: fromOf(press) };

        const res = await call(member, 'POST', `/mail/${desk}/message/send`, { mail });

        expect(res.status).toBe(200);
        expect(sent.map(({ from }) => from?.address)).toEqual([press]);
        const row = findOrFail(await rowsOf(desk, MAILBOX_SENT), (m) => m.subject === subject);
        expect(row.fromAddress).toBe(press);
    });

    test('a send from an alias removed since the draft was saved is refused, and the draft stays', async () => {
        captureSends();
        const gone = fresh('gone');
        const teamId = await teamMailbox(fresh('helpdesk'), gone);
        const ownerId = teamOwnerId(teamId);
        const draft = await putDraft(member.sessionToken, ownerId, {
            subject: 'Late',
            to: CUSTOMER,
            from: fromOf(gone),
        });
        expect(draft.from?.value[0]?.address).toBe(gone);
        await changeAlias(teamId, { remove: gone });

        const res = await call(member, 'POST', `/mail/${ownerId}/message/send`, {
            mail: { id: draft.id, subject: 'Late', text: 'Hello.', to: CUSTOMER, from: fromOf(gone) },
        });

        expect(res.status).toBe(403);
        expect(await res.text()).toContain(`You can't write from ${gone}. Pick another address in From.`);
        expect(sent).toEqual([]);
        expect((await rowsOf(ownerId, MAILBOX_DRAFTS)).map((m) => m.id)).toContain(draft.id);
    });

    test("a send from a colleague's address is refused", async () => {
        captureSends();
        const mail = { subject: 'Forged', text: 'Hello.', to: CUSTOMER, from: fromOf(ctx.bob.user.email) };

        const res = await call(member, 'POST', `/mail/${desk}/message/send`, { mail });

        expect(res.status).toBe(403);
        expect(sent).toEqual([]);
    });
});
