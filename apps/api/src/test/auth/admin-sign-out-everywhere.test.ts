import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { account, apikey } from '../../../auth-schema';
import { auth, getAuthDrizzleDb } from '../../lib/auth/auth';
import { verifyProtocolAuth } from '../../lib/auth/protocol-auth';
import { getUserByEmail } from '../../lib/user';
import { rejectionOf } from '../rejection-test-helpers';
import { securityLogLines, securityLogLinesSince } from '../security-log-test-helpers';
import type { TestContext, TestUser } from '../setup';
import {
    authedRequest,
    createTestGuest,
    createTestUser,
    freshUser,
    getTestContext,
    hasSession,
    signsIn,
} from '../setup';
import { loginsOf, mark, setOrgRole } from '../sso-test-helpers';
import { PASSWORD, trustDevice, trustedDevices, turnOnTwoFactor, twoFactorState } from '../two-factor-test-helpers';

function signOutAs(sessionToken: string, userId: string): Promise<Response> {
    return authedRequest(sessionToken, `/settings/user/${userId}/sign-ins`, { method: 'DELETE' });
}

async function appPasswordOf(person: TestUser): Promise<{ key: string }> {
    return auth.api.createApiKey({
        body: { name: 'phone' },
        headers: { cookie: `better-auth.session_token=${person.sessionToken}` },
    });
}

describe('DELETE /settings/user/:userId/sign-ins', () => {
    let ctx: TestContext;
    let admin: TestUser;

    beforeAll(async () => {
        ctx = await getTestContext();
        admin = await freshUser('Ada Admin');
        setOrgRole(admin.id, 'admin');
    });

    test('ends every session, app password and trusted browser, and keeps the password and 2FA', async () => {
        const dana = await freshUser('Dana');
        const second = await createTestUser(dana.email, PASSWORD, 'Dana');
        const appPassword = await appPasswordOf(dana);
        trustDevice(dana.id);
        turnOnTwoFactor(dana.id);

        const res = await signOutAs(admin.sessionToken, dana.id);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true });

        expect([await hasSession(dana.sessionToken), await hasSession(second.sessionToken)]).toEqual([false, false]);
        expect((await rejectionOf(verifyProtocolAuth(dana.email, appPassword.key, 'mail'))).message).toBe(
            'Unauthorized',
        );
        expect(trustedDevices(dana.id)).toEqual([]);
        expect(twoFactorState(dana.id)).toEqual({ enabled: true, secrets: 1 });
        expect(await hasSession(admin.sessionToken)).toBe(true);
    });

    test('an app password made while it runs does not outlive it', async () => {
        const nia = await freshUser('Nia');
        const before = securityLogLines().length;
        const { adapter } = await auth.$context;
        const insert = adapter.create;
        // The route has checked the session by the time it stores the key, so the whole sign-out lands in between.
        const create = spyOn(adapter, 'create').mockImplementationOnce(async (row) => {
            expect((await signOutAs(admin.sessionToken, nia.id)).status).toBe(200);
            return insert(row);
        });
        try {
            const res = await authedRequest(nia.sessionToken, '/auth/api-key/create', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: 'phone' }),
            });
            expect(create).toHaveBeenCalledTimes(1);
            expect(res.status).toBe(401);
            expect(await res.json()).not.toHaveProperty('key');
        } finally {
            create.mockRestore();
        }
        expect(getAuthDrizzleDb().select().from(apikey).where(eq(apikey.referenceId, nia.id)).all()).toEqual([]);
        expect(securityLogLinesSince(before, { who: nia.id })).toEqual([]);
    });

    test('the password still signs in to a browser and opens no mail', async () => {
        const erin = await freshUser('Erin');
        expect((await signOutAs(admin.sessionToken, erin.id)).status).toBe(200);
        expect(await signsIn(erin.email, PASSWORD)).toBe(true);
        expect((await rejectionOf(verifyProtocolAuth(erin.email, PASSWORD, 'mail'))).message).toBe('Unauthorized');
    });

    test('keeps the SSO login and the mark, unlike a reset', async () => {
        const finn = await freshUser('Finn');
        mark(finn.id);
        const now = new Date();
        getAuthDrizzleDb()
            .insert(account)
            .values({
                id: crypto.randomUUID(),
                accountId: `sub-${crypto.randomUUID()}`,
                providerId: 'idp',
                userId: finn.id,
                createdAt: now,
                updatedAt: now,
            })
            .run();

        expect((await signOutAs(admin.sessionToken, finn.id)).status).toBe(200);

        expect(
            loginsOf(finn.id)
                .map((login) => login.providerId)
                .sort(),
        ).toEqual(['credential', 'idp']);
        expect((await getUserByEmail(finn.email))?.emailVerified).toBe(true);
    });

    test('signs out a guest', async () => {
        const guest = await createTestGuest('Gil');
        expect((await signOutAs(admin.sessionToken, guest.id)).status).toBe(200);
        expect(await hasSession(guest.sessionToken)).toBe(false);
    });

    test('refuses your own account, which Space signs out', async () => {
        const res = await signOutAs(admin.sessionToken, admin.id);
        expect(res.status).toBe(400);
        expect(await res.text()).toContain('Sign out your own browsers in Space, under Signed-in browsers');
        expect(await hasSession(admin.sessionToken)).toBe(true);
    });

    test("refuses the owner's, also to the owner", async () => {
        const owner = ctx.alice.user;
        const byAdmin = await signOutAs(admin.sessionToken, owner.id);
        expect(byAdmin.status).toBe(400);
        expect(await byAdmin.text()).toContain('Only the owner signs out their own browsers, in Space');
        const byOwner = await signOutAs(owner.sessionToken, owner.id);
        expect(byOwner.status).toBe(400);
        expect(await byOwner.text()).toContain('Sign out your own browsers in Space, under Signed-in browsers');
        expect(await hasSession(owner.sessionToken)).toBe(true);
    });

    test('an unknown user is a 404', async () => {
        expect((await signOutAs(admin.sessionToken, '00000000000000000000000000000000')).status).toBe(404);
    });

    test('a member who is no admin is refused', async () => {
        const ivy = await freshUser('Ivy');
        expect((await signOutAs(ctx.bob.user.sessionToken, ivy.id)).status).toBe(403);
        expect(await hasSession(ivy.sessionToken)).toBe(true);
    });

    test('a guest is refused', async () => {
        const guest = await createTestGuest('Hal');
        const jo = await freshUser('Jo');
        expect((await signOutAs(guest.sessionToken, jo.id)).status).toBe(403);
        expect(await hasSession(jo.sessionToken)).toBe(true);
    });
});
