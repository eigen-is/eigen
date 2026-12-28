import { beforeAll, describe, expect, test } from 'bun:test';
import { mailAddress } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import { getPublicConfig } from '../../lib/config/server-config';
import { getUserByEmail } from '../../lib/user';
import { createMember } from '../../lib/user/member';
import { rejectionOf } from '../rejection-test-helpers';
import type { TestContext } from '../setup';
import { authedRequest, createTeam, getTestContext } from '../setup';

let ctx: TestContext;

beforeAll(async () => {
    ctx = await getTestContext();
});

describe('Reserved mail addresses', () => {
    test('createMember rejects a reserved local part on the mail domain', async () => {
        expect(
            (
                await rejectionOf(
                    createMember({
                        email: 'postmaster@test.eigen.is',
                        password: 'testpassword123',
                        name: 'Fake Postmaster',
                    }),
                )
            ).message,
        ).toBe('This address is reserved');
    });

    test('POST /settings/users returns 400 for a reserved address', async () => {
        const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/users', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                email: 'abuse@test.eigen.is',
                password: 'testpassword123',
                name: 'Fake Abuse',
                role: 'member',
            }),
        });
        expect(res.status).toBe(400);
        expect(await res.text()).toBe('This address is reserved');
    });

    test('a name reserved for everyone, such as admin@, is refused', async () => {
        const error = await rejectionOf(
            createMember({ email: 'admin@test.eigen.is', password: 'testpassword123', name: 'Real Admin' }),
        );
        expect(error.message).toBe('This address is reserved');
        expect(await getUserByEmail('admin@test.eigen.is')).toBeNull();
    });

    // A mail server reads a quoted, tagged or routed local part as another mailbox, such as "admin" as admin.
    test('an address on the mail domain whose local part is not plain is refused, such as "admin"@', async () => {
        const routed = `jan%${crypto.randomUUID()}@test.eigen.is`;
        for (const [email, reason] of [
            ['"admin"@test.eigen.is', '"admin"@test.eigen.is is not a valid email address'],
            ['admin+x@test.eigen.is', 'can only use letters, digits, dots, hyphens and underscores'],
            [routed, `${routed} is not a valid email address`],
        ]) {
            const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/users', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email, password: 'testpassword123', name: 'Look Alike', role: 'member' }),
            });
            expect(res.status).toBe(400);
            expect(await res.text()).toContain(reason);
            expect(await getUserByEmail(email)).toBeNull();
        }
    });

    test('support@ is refused for a person', async () => {
        const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/users', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                email: 'Support@test.eigen.is',
                password: 'testpassword123',
                name: 'Support Desk',
                role: 'member',
            }),
        });
        expect(res.status).toBe(400);
        expect(await res.text()).toBe('This address is reserved');
        expect(await getUserByEmail('support@test.eigen.is')).toBeNull();
    });

    test('an address a team holds is refused with 409, through createMember and POST /settings/users', async () => {
        const teamId = await createTeam(ctx, getPublicConfig().orgId, 'Reserved Address Team');
        const email = `sales-${crypto.randomUUID()}@test.eigen.is`;
        getAuthDrizzleDb().insert(mailAddress).values({ address: email, teamId }).run();

        const error = await rejectionOf(createMember({ email, password: 'testpassword123', name: 'Sales Person' }));
        expect(error).toMatchObject({ statusCode: 409, message: 'A team uses this address' });
        const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/users', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password: 'testpassword123', name: 'Sales Person', role: 'member' }),
        });
        expect(res.status).toBe(409);
        expect(await res.text()).toBe('A team uses this address');
        expect(await getUserByEmail(email)).toBeNull();
    });

    test("an alias of a team is refused with 409, as the team's own address is", async () => {
        const teamId = await createTeam(ctx, getPublicConfig().orgId, 'Reserved Extra Team');
        const email = `press-${crypto.randomUUID()}@test.eigen.is`;
        getAuthDrizzleDb()
            .insert(mailAddress)
            .values([
                { address: `desk-${crypto.randomUUID()}@test.eigen.is`, teamId },
                { address: email, teamId, alias: true },
            ])
            .run();

        const error = await rejectionOf(createMember({ email, password: 'testpassword123', name: 'Press Person' }));
        expect(error).toMatchObject({ statusCode: 409, message: 'A team uses this address' });
        expect(await getUserByEmail(email)).toBeNull();
    });

    test('POST /guest-auth/request-otp refuses an address on the mail domain', async () => {
        const res = await authedRequest(ctx.alice.user.sessionToken, '/guest-auth/request-otp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: 'postmaster@test.eigen.is' }),
        });
        expect(res.status).toBe(400);
        expect(await res.text()).toBe('This address signs in on the Sign in tab.');
    });
});
