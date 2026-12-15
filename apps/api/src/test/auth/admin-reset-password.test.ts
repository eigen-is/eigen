import { beforeAll, describe, expect, test } from 'bun:test';
import { and, eq } from 'drizzle-orm';
import { member as memberSchema, user as userSchema } from '../../../auth-schema';
import { auth, getAuthDrizzleDb } from '../../lib/auth/auth';
import { verifyProtocolAuth } from '../../lib/auth/protocol-auth';
import { getServerConfig } from '../../lib/config/server-config';
import { rejectionOf } from '../rejection-test-helpers';
import type { TestContext } from '../setup';
import { authedRequest, createTestUser, getTestContext, hasSession, signsIn } from '../setup';
import { trustDevice, trustedDevices } from '../two-factor-test-helpers';

const OLD_PASSWORD = 'old-password-1';

// An address of the domain the suite's members have, unique to the run.
function freshAddress(local: string): string {
    return `${local}-${crypto.randomUUID().slice(0, 8)}@test.eigen.is`;
}

describe('PUT /settings/user/:userId/password', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    function resetAs(sessionToken: string, userId: string, password: string): Promise<Response> {
        return authedRequest(sessionToken, `/settings/user/${userId}/password`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ password }),
        });
    }

    test('sets the new password, signs every session and app password out and clears the mark', async () => {
        const dana = await createTestUser(freshAddress('dana-admin-reset'), OLD_PASSWORD, 'Dana Reset');
        const danaRow = eq(userSchema.id, dana.id);
        getAuthDrizzleDb().update(userSchema).set({ emailVerified: true }).where(danaRow).run();
        const appPassword = await auth.api.createApiKey({
            body: { name: 'phone' },
            headers: { cookie: `better-auth.session_token=${dana.sessionToken}` },
        });
        expect((await verifyProtocolAuth(dana.email, appPassword.key, 'mail')).id).toBe(dana.id);
        trustDevice(dana.id);

        const res = await resetAs(ctx.alice.user.sessionToken, dana.id, 'new-password-1');
        expect(res.status).toBe(200);

        expect(await hasSession(dana.sessionToken)).toBe(false);
        expect((await rejectionOf(verifyProtocolAuth(dana.email, appPassword.key, 'mail'))).message).toBe(
            'Unauthorized',
        );
        expect(await signsIn(dana.email, OLD_PASSWORD)).toBe(false);
        expect(await signsIn(dana.email, 'new-password-1')).toBe(true);
        expect(getAuthDrizzleDb().select().from(userSchema).where(danaRow).get()?.emailVerified).toBe(false);
        expect(trustedDevices(dana.id)).toEqual([]);
    });

    // The stored address has upper case, which a lookup by address lowercases and so misses.
    test('finds the account by its id, never again by its address', async () => {
        const erin = await createTestUser(freshAddress('erin-admin-reset'), OLD_PASSWORD, 'Erin Reset');
        const stored = `E${erin.email.slice(1)}`;
        getAuthDrizzleDb().update(userSchema).set({ email: stored }).where(eq(userSchema.id, erin.id)).run();
        const res = await resetAs(ctx.alice.user.sessionToken, erin.id, 'new-password-1');
        expect(res.status).toBe(200);
        expect(await hasSession(erin.sessionToken)).toBe(false);
    });

    test('a guest has no password to reset', async () => {
        const guest = await createTestUser(freshAddress('guest-admin-reset'), OLD_PASSWORD, 'Guest Reset');
        getAuthDrizzleDb().update(userSchema).set({ role: 'guest' }).where(eq(userSchema.id, guest.id)).run();
        const res = await resetAs(ctx.alice.user.sessionToken, guest.id, 'new-password-1');
        expect(res.status).toBe(400);
        expect(await res.text()).toContain('guest');
        expect(await hasSession(guest.sessionToken)).toBe(true);
    });

    test("the owner's password is not another admin's to reset", async () => {
        const gil = await createTestUser(freshAddress('gil-admin-reset'), OLD_PASSWORD, 'Gil Reset');
        const orgId = getServerConfig()?.orgId ?? '';
        const membership = and(eq(memberSchema.userId, gil.id), eq(memberSchema.organizationId, orgId));
        // The auth database is the whole suite's: the role goes back to 'member' at the end.
        await getAuthDrizzleDb().update(memberSchema).set({ role: 'admin' }).where(membership);
        try {
            const res = await resetAs(gil.sessionToken, ctx.alice.user.id, 'testpassword123');
            expect(res.status).toBe(403);
            expect(await hasSession(ctx.alice.user.sessionToken)).toBe(true);
        } finally {
            await getAuthDrizzleDb().update(memberSchema).set({ role: 'member' }).where(membership);
        }
    });

    // Too short, so the reset is refused past the owner check and the suite's owner keeps her sessions.
    test('the owner may reset her own', async () => {
        const res = await resetAs(ctx.alice.user.sessionToken, ctx.alice.user.id, 'short');
        expect(res.status).toBe(400);
        expect(await res.text()).toContain('characters');
        expect(await hasSession(ctx.alice.user.sessionToken)).toBe(true);
    });

    test('an unknown user is a 404', async () => {
        const res = await resetAs(ctx.alice.user.sessionToken, '00000000000000000000000000000000', 'new-password-1');
        expect(res.status).toBe(404);
    });

    test('a non-admin is refused', async () => {
        const erik = await createTestUser(freshAddress('erik-admin-reset'), OLD_PASSWORD, 'Erik Reset');
        const res = await resetAs(ctx.bob.user.sessionToken, erik.id, 'new-password-1');
        expect(res.status).toBe(403);
        expect(await signsIn(erik.email, OLD_PASSWORD)).toBe(true);
    });
});
