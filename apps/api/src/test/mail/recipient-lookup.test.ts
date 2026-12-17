import { beforeAll, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { mailAddress, teamMember } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import { getServerConfig, updateServerConfig } from '../../lib/config/server-config';
import { lookupRecipient } from '../../lib/mail/recipient-lookup';
import { getUserById } from '../../lib/user';
import { setMemberRole } from '../../lib/user/member';
import type { TestContext, TestUser } from '../setup';
import { addMember, authedRequest, createTeam, createTestGuest, createTestUser, getTestContext } from '../setup';
import { setDeactivatedAt } from '../sso-test-helpers';

// A team's row stands in for the route that sets an address, so each case starts from the table as it would be.
function giveTeam(address: string, teamId: string, internalOnly = false): void {
    getAuthDrizzleDb().insert(mailAddress).values({ address, teamId, internalOnly }).run();
}

function giveMailbox(address: string, teamId: string): void {
    getAuthDrizzleDb().insert(mailAddress).values({ address, teamId, mailbox: true }).run();
}

function giveExtra(address: string, teamId: string): void {
    getAuthDrizzleDb().insert(mailAddress).values({ address, teamId, alias: true }).run();
}

const fresh = (name: string) => `${name}-${crypto.randomUUID()}@test.eigen.is`;
const NOTFOUND = 'NOTFOUND ';

// As after an admin changes MAIL_DOMAIN: the accounts made on the old domain stay on it.
async function onMailDomain(domain: string, check: () => Promise<void>): Promise<void> {
    const before = process.env['MAIL_DOMAIN'];
    process.env['MAIL_DOMAIN'] = domain;
    try {
        await check();
    } finally {
        if (before === undefined) delete process.env['MAIL_DOMAIN'];
        else process.env['MAIL_DOMAIN'] = before;
    }
}

// What Postfix hears when it asks who is behind an address on the mail domain: the team's members for its alias map,
// whether a mailbox takes it, and whether a team takes mail only from inside the organization.
describe('lookupRecipient', () => {
    let ctx: TestContext;
    let orgId: string;
    let jan: TestUser;

    async function teamOf(name: string, ...members: string[]): Promise<string> {
        const teamId = await createTeam(ctx, orgId, `${name} ${crypto.randomUUID().slice(0, 8)}`);
        for (const userId of members) await addMember(ctx, teamId, userId);
        return teamId;
    }

    beforeAll(async () => {
        ctx = await getTestContext();
        orgId = getServerConfig()?.orgId ?? '';
        await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/set-active', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ organizationId: orgId }),
        });
        const domain = `sso-${crypto.randomUUID()}.com`;
        await updateServerConfig({ memberDomains: { [domain]: true } });
        jan = await createTestUser(`jan@${domain}`, 'testpassword123', 'Jan Elsewhere');
    });

    describe('the alias map', () => {
        test('expands an open team to its members, whatever the case of the address', async () => {
            const sales = fresh('sales');
            giveTeam(sales, await teamOf('Sales', ctx.bob.user.id, ctx.charlie.user.id));
            const reply = await lookupRecipient('alias', sales.toUpperCase());
            expect(reply.startsWith('OK ')).toBe(true);
            expect(reply.slice(3).split(',').sort()).toEqual([ctx.bob.user.email, ctx.charlie.user.email].sort());
        });

        test("leaves out a guest, a member on a sign-in provider's domain and a former member", async () => {
            const leaver = await createTestUser(fresh('leaver'), 'testpassword123', 'Leaver');
            const teamId = await teamOf('Mixed', ctx.bob.user.id, jan.id, leaver.id);
            // A guest is never added to a team; the row stands in for one that got there anyway.
            const guest = await createTestGuest('Team Guest');
            getAuthDrizzleDb().insert(teamMember).values({ id: crypto.randomUUID(), teamId, userId: guest.id }).run();
            const removed = await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/remove-team-member', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ teamId, userId: leaver.id }),
            });
            expect(removed.status).toBe(200);
            const address = fresh('mixed');
            giveTeam(address, teamId);
            expect(await lookupRecipient('alias', address)).toBe(`OK ${ctx.bob.user.email}`);
        });

        test('keeps a deactivated member, whose mail keeps arriving', async () => {
            const stays = await createTestUser(fresh('stays'), 'testpassword123', 'Stays');
            const away = await createTestUser(fresh('away'), 'testpassword123', 'Away');
            const support = fresh('support');
            giveTeam(support, await teamOf('Support', stays.id, away.id));
            setDeactivatedAt(away.id, new Date());
            const reply = await lookupRecipient('alias', support);
            expect(reply.startsWith('OK ')).toBe(true);
            expect(reply.slice(3).split(',').sort()).toEqual([stays.email, away.email].sort());
        });

        test('copies only the active admins in while every member with a mailbox here is deactivated', async () => {
            const away = await createTestUser(fresh('away'), 'testpassword123', 'Away');
            const orders = fresh('orders');
            giveTeam(orders, await teamOf('Orders', away.id));
            setDeactivatedAt(away.id, new Date());
            expect(await lookupRecipient('alias', orders)).toBe(`OK ${away.email},${ctx.alice.user.email}`);

            const awayUser = await getUserById(away.id);
            if (!awayUser) throw new Error('test user missing');
            await setMemberRole(awayUser, 'admin');
            try {
                expect(await lookupRecipient('alias', orders)).toBe(`OK ${away.email},${ctx.alice.user.email}`);
                const empty = fresh('empty');
                giveTeam(empty, await teamOf('Empty'));
                expect(await lookupRecipient('alias', empty)).toBe(`OK ${ctx.alice.user.email}`);
            } finally {
                await setMemberRole(awayUser, 'member');
            }
        });

        test('sends mail for a team with no member here to the admins who have a mailbox here', async () => {
            const janUser = await getUserById(jan.id);
            if (!janUser) throw new Error('test user missing');
            // The auth database is the whole file's: the role goes back to 'member' at the end.
            await setMemberRole(janUser, 'admin');
            try {
                const empty = fresh('empty');
                giveTeam(empty, await teamOf('Empty'));
                const elsewhere = fresh('elsewhere');
                giveTeam(elsewhere, await teamOf('Elsewhere', jan.id));
                expect(await lookupRecipient('alias', empty)).toBe(`OK ${ctx.alice.user.email}`);
                expect(await lookupRecipient('alias', elsewhere)).toBe(`OK ${ctx.alice.user.email}`);
            } finally {
                await setMemberRole(janUser, 'member');
            }
        });

        test('expands an internal-only team the same', async () => {
            const billing = fresh('billing');
            giveTeam(billing, await teamOf('Billing', ctx.bob.user.id), true);
            expect(await lookupRecipient('alias', billing)).toBe(`OK ${ctx.bob.user.email}`);
        });

        test("does not expand a team mailbox, which keeps the team's mail itself", async () => {
            const support = fresh('support');
            giveMailbox(support, await teamOf('Support Desk', ctx.bob.user.id));
            expect(await lookupRecipient('alias', support)).toBe(NOTFOUND);
        });

        test('finds nothing for anything but a team', async () => {
            for (const key of [
                ctx.bob.user.email,
                'postmaster@test.eigen.is',
                'admin@test.eigen.is',
                fresh('nobody'),
                'someone@other.org',
                'test.eigen.is',
            ]) {
                expect(await lookupRecipient('alias', key)).toBe(NOTFOUND);
            }
        });
    });

    // Postfix also checks a mail app's sender against this map: a login may send from an address the map answers with
    // that login, so each answer names the mailbox the mail lands in by the address its owner signs in with.
    describe('the mailbox map', () => {
        test('answers a member with their own address, in any case of the key', async () => {
            for (const key of [ctx.bob.user.email, ctx.bob.user.email.toUpperCase(), 'Bob@Test.Eigen.IS']) {
                expect(await lookupRecipient('mailbox', key)).toBe(`OK ${ctx.bob.user.email}`);
            }
        });

        test('answers a role address with itself, so no login may send from it', async () => {
            expect(await lookupRecipient('mailbox', 'postmaster@test.eigen.is')).toBe('OK postmaster@test.eigen.is');
            expect(await lookupRecipient('mailbox', 'Abuse@test.eigen.is')).toBe('OK abuse@test.eigen.is');
            expect(await lookupRecipient('mailbox', 'noreply@test.eigen.is')).toBe('OK noreply@test.eigen.is');
        });

        test('answers a team mailbox with its main address, with members or without', async () => {
            const support = fresh('support');
            giveMailbox(support, await teamOf('Desk', ctx.bob.user.id));
            const empty = fresh('nobody-yet');
            giveMailbox(empty, await teamOf('Empty Desk'));
            expect(await lookupRecipient('mailbox', support.toUpperCase())).toBe(`OK ${support}`);
            expect(await lookupRecipient('mailbox', empty)).toBe(`OK ${empty}`);
        });

        test('takes no team on copies, reserved name, unknown name or outside address', async () => {
            const sales = fresh('sales');
            giveTeam(sales, await teamOf('Mailbox', ctx.bob.user.id));
            for (const key of [sales, 'admin@test.eigen.is', fresh('nobody'), 'someone@other.org', jan.email]) {
                expect(await lookupRecipient('mailbox', key)).toBe(NOTFOUND);
            }
        });

        test('takes no key without a local part or a domain, whatever is on the mail domain', async () => {
            const desk = fresh('desk');
            giveMailbox(desk, await teamOf('Bare Desk', ctx.bob.user.id));
            for (const key of ['@test.eigen.is', 'test.eigen.is', 'bob', desk.slice(0, desk.indexOf('@'))]) {
                expect(await lookupRecipient('mailbox', key)).toBe(NOTFOUND);
            }
        });

        test('folds a mail domain written in Unicode to the stored address', async () => {
            await onMailDomain('xn--bcher-kva.test', async () => {
                const desk = `desk-${crypto.randomUUID()}@xn--bcher-kva.test`;
                giveMailbox(desk, await teamOf('Bücher Desk', ctx.bob.user.id));
                const typed = `${desk.slice(0, desk.indexOf('@')).toUpperCase()}@Bücher.test`;
                expect(await lookupRecipient('mailbox', typed)).toBe(`OK ${desk}`);
            });
        });

        test('takes no role address while no admin has a mailbox here to hand it to', async () => {
            const domain = `moved-${crypto.randomUUID()}.test`;
            await onMailDomain(domain, async () => {
                expect(await lookupRecipient('mailbox', `postmaster@${domain}`)).toBe(NOTFOUND);
            });
        });

        test('takes no deactivated member until they are reactivated', async () => {
            const away = await createTestUser(fresh('away'), 'testpassword123', 'Away');
            setDeactivatedAt(away.id, new Date());
            expect(await lookupRecipient('mailbox', away.email)).toBe(NOTFOUND);
            setDeactivatedAt(away.id, null);
            expect(await lookupRecipient('mailbox', away.email)).toBe(`OK ${away.email}`);
        });

        test('takes no guest, even one whose address the mail domain now covers', async () => {
            const guest = await createTestGuest('Mail Guest');
            await onMailDomain(guest.email.slice(guest.email.indexOf('@') + 1), async () => {
                expect(await lookupRecipient('mailbox', guest.email)).toBe(NOTFOUND);
            });
        });
    });

    describe('the internal map', () => {
        test('refuses outside mail to an internal-only team with a sentence its sender reads', async () => {
            const billing = fresh('billing');
            giveTeam(billing, await teamOf('Internal', ctx.bob.user.id), true);
            expect(await lookupRecipient('internal', billing.toUpperCase())).toBe(
                'OK 550 5.7.1 This address only takes mail from inside the organization',
            );
        });

        test('lets everything else through', async () => {
            const open = fresh('open');
            giveTeam(open, await teamOf('Open', ctx.bob.user.id));
            const desk = fresh('desk');
            giveMailbox(desk, await teamOf('Open Desk', ctx.bob.user.id));
            for (const key of [open, desk, ctx.bob.user.email, 'test.eigen.is', 'someone@other.org']) {
                expect(await lookupRecipient('internal', key)).toBe(NOTFOUND);
            }
        });
    });

    // Mail to an alias goes wherever mail to the team's main address goes, so each map answers as for the main.
    describe("a team's alias", () => {
        test('of a team mailbox is rewritten to the main address, and the mailbox map names the main', async () => {
            const support = fresh('support');
            const press = fresh('press');
            const teamId = await teamOf('Press Desk', ctx.bob.user.id);
            giveMailbox(support, teamId);
            giveExtra(press, teamId);
            expect(await lookupRecipient('alias', press.toUpperCase())).toBe(`OK ${support}`);
            expect(await lookupRecipient('alias', support)).toBe(NOTFOUND);
            expect(await lookupRecipient('mailbox', press.toUpperCase())).toBe(`OK ${support}`);
            expect(await lookupRecipient('mailbox', support)).toBe(`OK ${support}`);
        });

        test('of a team on copies expands to its members, or to the admins while it has none', async () => {
            const sales = fresh('sales');
            const contact = fresh('contact');
            const teamId = await teamOf('Contact', ctx.bob.user.id, ctx.charlie.user.id);
            giveTeam(sales, teamId);
            giveExtra(contact, teamId);
            expect(await lookupRecipient('alias', contact)).toBe(await lookupRecipient('alias', sales));
            expect(await lookupRecipient('alias', contact)).toContain(ctx.charlie.user.email);
            expect(await lookupRecipient('mailbox', contact)).toBe(NOTFOUND);
            expect(await lookupRecipient('mailbox', sales)).toBe(NOTFOUND);

            const nobody = await teamOf('Nobody');
            const lonely = fresh('lonely');
            giveTeam(fresh('empty'), nobody);
            giveExtra(lonely, nobody);
            expect(await lookupRecipient('alias', lonely)).toBe(`OK ${ctx.alice.user.email}`);
        });

        test('yields to an account with the same address, whose owner keeps writing from it', async () => {
            const desk = fresh('desk');
            const teamId = await teamOf('Yield Desk', ctx.charlie.user.id);
            giveMailbox(desk, teamId);
            const dana = await createTestUser(fresh('dana'), 'testpassword123', 'Dana Test');
            giveExtra(dana.email, teamId);
            expect(await lookupRecipient('mailbox', dana.email)).toBe(`OK ${dana.email}`);
        });

        test('of an internal-only team refuses outside mail too', async () => {
            const billing = fresh('billing');
            const invoices = fresh('invoices');
            const teamId = await teamOf('Invoices', ctx.bob.user.id);
            giveTeam(billing, teamId, true);
            giveExtra(invoices, teamId);
            expect(await lookupRecipient('internal', invoices)).toBe(
                'OK 550 5.7.1 This address only takes mail from inside the organization',
            );
        });

        test('once removed is found in no map', async () => {
            const desk = fresh('desk');
            const gone = fresh('gone');
            const teamId = await teamOf('Gone', ctx.bob.user.id);
            giveTeam(desk, teamId, true);
            giveExtra(gone, teamId);
            getAuthDrizzleDb().delete(mailAddress).where(eq(mailAddress.address, gone)).run();
            for (const map of ['alias', 'mailbox', 'internal']) expect(await lookupRecipient(map, gone)).toBe(NOTFOUND);
        });
    });

    test('a map it does not know is a configuration error', async () => {
        expect(await lookupRecipient('virtual', ctx.bob.user.email)).toBe('PERM unknown map virtual');
    });
});
