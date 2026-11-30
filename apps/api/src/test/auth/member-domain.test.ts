import { beforeAll, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { user as userSchema } from '../../../auth-schema';
import { auth, getAuthDrizzleDb } from '../../lib/auth/auth';
import { getUserByEmail, getUserById } from '../../lib/user';
import type { TestContext, TestUser } from '../setup';
import {
    authedRequest,
    createTestGuest,
    createTestUser,
    extractSessionToken,
    getTestContext,
    rejectionOf,
} from '../setup';

// A member's address is on a member domain and never changes; a guest's is outside and never changes either.
describe('Member addresses', () => {
    let ctx: TestContext;
    let member: TestUser;

    function post(sessionToken: string, path: string, body: object): Promise<Response> {
        return authedRequest(sessionToken, path, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
    }

    beforeAll(async () => {
        ctx = await getTestContext();
        member = await createTestUser(`moves-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123', 'Mo Ves');
    });

    test('an admin cannot create a member with an outside address', async () => {
        const email = `jan-${crypto.randomUUID()}@other.org`;
        const res = await post(ctx.alice.user.sessionToken, '/auth/admin/create-user', {
            email,
            password: 'testpassword123',
            name: 'Jan Outside',
            role: 'user',
        });
        expect(res.status).toBe(400);
        expect(await res.text()).toContain("A member's address must be on this server's domain");
        expect(await getUserByEmail(email)).toBeNull();
    });

    test('no server path creates one either', async () => {
        const email = `jan-${crypto.randomUUID()}@other.org`;
        const error = await rejectionOf(
            auth.api.createUser({ body: { email, password: 'testpassword123', name: 'Jan', role: 'user' } }),
        );
        expect(error.message).toContain("A member's address must be on this server's domain");
        expect(await getUserByEmail(email)).toBeNull();
    });

    test('a guest changes their name', async () => {
        const guest = await createTestGuest('Renaming Guest');
        const res = await post(guest.sessionToken, '/auth/update-user', { name: 'Jan Renamed' });
        expect(res.status).toBe(200);
        expect((await getUserById(guest.id))?.name).toBe('Jan Renamed');
    });

    test("an admin cannot change a member's address, nor the owner her own", async () => {
        for (const userId of [member.id, ctx.alice.user.id]) {
            const res = await post(ctx.alice.user.sessionToken, '/auth/admin/update-user', {
                userId,
                data: { email: `moved-${crypto.randomUUID()}@test.eigen.is` },
            });
            expect(res.status).toBe(403);
        }
        expect((await getUserById(member.id))?.email).toBe(member.email);
        expect((await getUserById(ctx.alice.user.id))?.email).toBe(ctx.alice.user.email);
    });

    test('no server path changes an address, and an update that repeats it passes', async () => {
        const { internalAdapter } = await auth.$context;
        const moved = `moved-${crypto.randomUUID()}@test.eigen.is`;
        const error = await rejectionOf(internalAdapter.updateUser(member.id, { email: moved }));
        expect(error.message).toContain("An account's address can't be changed");
        expect((await getUserById(member.id))?.email).toBe(member.email);

        await internalAdapter.updateUser(member.id, { email: member.email, name: 'Mo Repeated' });
        expect((await getUserById(member.id))?.name).toBe('Mo Repeated');
    });

    test('a member who already has an outside address keeps working', async () => {
        const kept = await createTestUser(`kept-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123', 'Kept');
        const outside = `kept-${crypto.randomUUID()}@other.org`;
        getAuthDrizzleDb().update(userSchema).set({ email: outside }).where(eq(userSchema.id, kept.id)).run();
        const signIn = await auth.api.signInEmail({
            returnHeaders: true,
            body: { email: outside, password: 'testpassword123' },
        });
        expect(signIn.response.user.id).toBe(kept.id);
        const res = await post(extractSessionToken(signIn.headers), '/auth/update-user', { name: 'Kept Renamed' });
        expect(res.status).toBe(200);
    });
});
