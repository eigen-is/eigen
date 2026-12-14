import { beforeAll, describe, expect, test } from 'bun:test';
import type { Reference } from '@workspace/lib/types/owner';
import { parseOwnerId, parseReference } from '@workspace/lib/types/owner';
import { mailAddress } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import { getServerConfig } from '../../lib/config/server-config';
import { ApiError } from '../../lib/core';
import { getTeamMemberIds } from '../../lib/team/team';
import { deleteUserCompletely } from '../../lib/user/delete-user';
import {
    acceptReference,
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
            getAuthDrizzleDb().insert(mailAddress).values({ address, teamId: getServerConfig()?.defaultTeamId }).run();
            const error = await rejectionOf(acceptReference(address.toUpperCase(), ['person', 'team', 'email']));
            expect(error instanceof ApiError && error.status).toBe(400);
            expect(error.message).toBe("This is a team's address. Pick the team or its members instead.");
        });

        test('gives an outside address in lower case', async () => {
            expect<string>(await acceptReference(' Jan@Other.ORG ', ['email'])).toBe('jan@other.org');
        });

        // `bob@acme.com.` names the same mailbox as `bob@acme.com` but compares as another domain, past the member check.
        test("refuses an address whose domain ends in a dot, a member's or an outside one", async () => {
            for (const value of [`${ctx.bob.user.email}.`, 'jan@other.org.']) {
                const error = await rejectionOf(acceptReference(value, ['person', 'email']));
                expect({ value, status: error instanceof ApiError && error.status }).toEqual({ value, status: 400 });
                expect(error.message).toBe('Enter a valid email address');
            }
        });
    });

    test('referenceForAddress makes nobody of an address whose domain ends in a dot', async () => {
        expect(await referenceForAddress(`${ctx.bob.user.email}.`)).toBeNull();
        expect(await referenceForAddress('jan@other.org.')).toBeNull();
        expect<string | null>(await referenceForAddress('jan@other.org')).toBe('jan@other.org');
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
