import { beforeAll, describe, expect, test } from 'bun:test';
import type { Reference } from '@workspace/lib/types/owner';
import { parseOwnerId, parseReference } from '@workspace/lib/types/owner';
import { eq } from 'drizzle-orm';
import { mailAddress } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import { getServerConfig, updateServerConfig } from '../../lib/config/server-config';
import { ApiError } from '../../lib/core';
import { getTeamMemberIds } from '../../lib/team/team';
import { getUserByEmail } from '../../lib/user';
import { deleteUserCompletely } from '../../lib/user/delete-user';
import {
    acceptReference,
    acceptStamp,
    accountsAmong,
    referenceForAddress,
    resolveReference,
    resolveReferences,
    stampForAddress,
} from '../../lib/user/references';
import type { LyingReference } from '../lying-references';
import { lyingReferences } from '../lying-references';
import type { TestContext, TestUser } from '../setup';
import { createTeam, createTestGuest, createTestUser, getTestContext, rejectionOf } from '../setup';

const NO_ACCOUNT = 'No account with this address yet. Ask an admin to create it, or share with a team.';

async function statusOf(promise: Promise<unknown>): Promise<number | undefined> {
    const error = await rejectionOf(promise);
    return error instanceof ApiError ? error.status : undefined;
}

function ids(users: readonly { id: string }[]): string[] {
    return users.map((user) => user.id).sort();
}

describe('references', () => {
    let ctx: TestContext;
    let guest: TestUser;
    let leaver: TestUser;
    let lying: LyingReference[];
    let defaultTeam: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        guest = await createTestGuest('Reference Guest');
        leaver = await createTestUser(`ref-leaver-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123', 'Leaver');
        await deleteUserCompletely(leaver.id);
        lying = await lyingReferences();
        defaultTeam = `team_${getServerConfig()?.defaultTeamId}`;
    });

    describe('acceptReference with a typed address', () => {
        test("gives an own-domain member's id, in any case", async () => {
            expect<string>(await acceptReference(ctx.bob.user.email.toUpperCase(), ['person'])).toBe(ctx.bob.user.id);
        });

        test("gives a member's id for any spelling of the mail domain, and a mail's recipient reads the same", async () => {
            const [name] = ctx.bob.user.email.split('@');
            for (const domain of ['test.eigen.is.', `test${String.fromCharCode(0x3002)}eigen.is`]) {
                const typed = `${name}@${domain}`;
                expect<string>(await acceptReference(typed, ['person'])).toBe(ctx.bob.user.id);
                expect<string | null>(await referenceForAddress(typed)).toBe(ctx.bob.user.id);
            }
        });

        test('refuses an own-domain address with no member, and says what to do', async () => {
            const error = await rejectionOf(acceptReference(`nobody-${crypto.randomUUID()}@test.eigen.is`, ['person']));
            expect(error instanceof ApiError && error.status).toBe(400);
            expect(error.message).toBe(NO_ACCOUNT);
        });

        test("refuses a former member's address", async () => {
            expect((await rejectionOf(acceptReference(leaver.email, ['person']))).message).toBe(NO_ACCOUNT);
        });

        test('refuses a role address with a sentence of its own', async () => {
            const error = await rejectionOf(acceptReference('postmaster@test.eigen.is', ['person']));
            expect(error instanceof ApiError && error.status).toBe(400);
            expect(error.message).toBe("This address is reserved for mail and can't be shared with.");
        });

        test("refuses a team's address with a sentence of its own", async () => {
            const address = `ref-team-${crypto.randomUUID()}@test.eigen.is`;
            const teamId = getServerConfig()?.defaultTeamId ?? '';
            getAuthDrizzleDb().delete(mailAddress).where(eq(mailAddress.teamId, teamId)).run();
            getAuthDrizzleDb().insert(mailAddress).values({ address, teamId }).run();
            const error = await rejectionOf(acceptReference(address.toUpperCase(), ['person', 'team', 'email']));
            expect(error instanceof ApiError && error.status).toBe(400);
            expect(error.message).toBe("This is a team's address. Pick the team or its members instead.");
        });

        test('gives an outside address in lower case', async () => {
            expect<string>(await acceptReference(' Jan@Other.ORG ', ['email'])).toBe('jan@other.org');
        });
    });

    describe('acceptReference', () => {
        test('sends a value with @ through the border and any other through the check', async () => {
            expect<string>(await acceptReference(ctx.bob.user.email, ['person'])).toBe(ctx.bob.user.id);
            expect<string>(await acceptReference(ctx.bob.user.id, ['person'])).toBe(ctx.bob.user.id);
            expect(await statusOf(acceptReference(guest.id, ['person', 'email']))).toBe(400);
        });

        test("refuses every lying reference but a member's address where a person belongs", async () => {
            for (const { what, value } of lying.filter((row) => !row.memberAddress)) {
                expect({ what, status: await statusOf(acceptReference(value, ['person'])) }).toEqual({
                    what,
                    status: 400,
                });
            }
        });

        test('refuses a translated kind the field does not take', async () => {
            expect(await statusOf(acceptReference('jan@other.org', ['person', 'team']))).toBe(400);
        });

        test("accepts a living member's id as it is", async () => {
            expect<string>(await acceptReference(ctx.bob.user.id, ['person'])).toBe(ctx.bob.user.id);
        });

        test('accepts a team that exists and refuses one that does not', async () => {
            expect<string>(await acceptReference(defaultTeam, ['person', 'team'])).toBe(defaultTeam);
            expect(await statusOf(acceptReference('team_nobodyHasThisTeam0123456789abcd', ['team']))).toBe(400);
        });

        test('accepts an outside address where an email is allowed', async () => {
            expect<string>(await acceptReference('jan@other.org', ['person', 'email'])).toBe('jan@other.org');
        });

        test('refuses what is not a reference', async () => {
            for (const value of ['', 'external_jan@other.org', 'nobody']) {
                expect(await statusOf(acceptReference(value, ['person', 'team', 'email']))).toBe(400);
            }
        });
    });

    test("stampForAddress gives a team's address no stamp, even one a deleted member held", async () => {
        const held = await createTestUser(`ref-held-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123', 'Held');
        await deleteUserCompletely(held.id);
        expect<string | null>(await stampForAddress(held.email)).toBe(held.id);
        const teamId = await createTeam(ctx, getServerConfig()?.orgId ?? '', 'Stamp Team');
        getAuthDrizzleDb().insert(mailAddress).values({ address: held.email, teamId }).run();
        expect(await stampForAddress(held.email)).toBeNull();
        expect(await stampForAddress(held.email.toUpperCase())).toBeNull();
    });

    // Such a member's account has the `xn--` form, and everyone else writes and stores the readable one.
    describe('a member on an international domain', () => {
        const DOMAIN = 'xn--mnchen-3ya.de';

        async function memberInBothSpellings(): Promise<{ member: TestUser; spellings: string[] }> {
            const local = `mia-${crypto.randomUUID()}`;
            const member = await createTestUser(`${local}@${DOMAIN}`, 'testpassword123', 'Mia');
            return { member, spellings: [member.email, `${local}@münchen.de`, `${local.toUpperCase()}@MÜNCHEN.DE.`] };
        }

        beforeAll(async () => {
            await updateServerConfig({ memberDomains: { [DOMAIN]: true } });
        });

        test('is found, shared with and stamped in either spelling', async () => {
            const { member, spellings } = await memberInBothSpellings();
            for (const address of spellings) {
                expect((await getUserByEmail(address))?.id).toBe(member.id);
                expect<string>(await acceptReference(address, ['person'])).toBe(member.id);
                expect<string | null>(await acceptStamp(member.id, address)).toBe(member.id);
            }
            expect(await acceptStamp(member.id, `someone-else@${DOMAIN}`)).toBeNull();
        });

        test('keeps a stamp in either spelling once deleted', async () => {
            const { member, spellings } = await memberInBothSpellings();
            await deleteUserCompletely(member.id);
            for (const address of spellings) {
                expect<string | null>(await stampForAddress(address)).toBe(member.id);
                expect<string | null>(await acceptStamp(member.id, address)).toBe(member.id);
            }
        });
    });

    describe('resolveReference', () => {
        test("a member's id is that member", async () => {
            expect(ids(await resolveReference(stored(ctx.bob.user.id)))).toEqual([ctx.bob.user.id]);
        });

        test("a guest's address is the guest, while the account exists", async () => {
            expect(ids(await resolveReference(stored(guest.email)))).toEqual([guest.id]);
        });

        test('a former member, an unknown id and an outside address with no account are nobody', async () => {
            for (const value of [leaver.id, 'nobodyHasThisId0123456789abcdefg', 'nobody@other.org']) {
                expect(await resolveReference(stored(value))).toEqual([]);
            }
        });

        test('an own-domain address is nobody, also while a member holds it', async () => {
            expect(await resolveReference(stored(ctx.bob.user.email))).toEqual([]);
            expect(await resolveReference(stored('nobody@test.eigen.is'))).toEqual([]);
        });

        test('a team is its members now', async () => {
            const members = ids(await resolveReference(stored(defaultTeam)));
            expect(members).toContain(ctx.bob.user.id);
            expect(members).not.toContain(guest.id);
        });
    });

    describe('resolveReferences', () => {
        test('reads many at once by the same rule, an id and an address apart', async () => {
            const asked = [
                ctx.bob.user.id,
                ctx.bob.user.email,
                guest.email,
                guest.id,
                leaver.id,
                defaultTeam,
                defaultTeam,
            ];
            const many = await resolveReferences(asked.map(stored));
            const answer = (value: string) => ids(many.get(stored(value)) ?? []);
            expect(answer(ctx.bob.user.id)).toEqual([ctx.bob.user.id]);
            expect(answer(ctx.bob.user.email)).toEqual([]);
            expect(answer(guest.email)).toEqual([guest.id]);
            expect(answer(guest.id)).toEqual([]);
            expect(answer(leaver.id)).toEqual([]);
            expect(answer(defaultTeam)).toContain(ctx.bob.user.id);
            expect(many.size).toBe(asked.length - 1);
        });
    });

    describe('accountsAmong', () => {
        // More loaded Homes than any SQLite build binds as variables of one statement.
        test("finds a team's members among more loaded homes than one query can bind", async () => {
            const loaded = [...Array.from({ length: 500_001 }, (_, i) => `loaded-${i}`), ctx.bob.user.id];
            const found = await accountsAmong([stored(defaultTeam)], loaded);
            expect([...found]).toEqual([ctx.bob.user.id]);
        });

        test('reads only the members among the given accounts', async () => {
            const teamId = parseOwnerId(stored(defaultTeam)).id;
            const members = await getTeamMemberIds([teamId], [ctx.bob.user.id, guest.id, 'no-account']);
            expect(members).toEqual([ctx.bob.user.id]);
        });
    });
});

// A reference already stored, such as an old chat author, which the check would refuse as a new one.
function stored(value: string): Reference {
    const parsed = parseReference(value);
    if (!parsed) throw new Error(`${value} is not a reference`);
    return parsed.ref;
}
