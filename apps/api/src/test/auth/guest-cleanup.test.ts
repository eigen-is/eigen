import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { session, user as userSchema } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import { createGuestUser } from '../../lib/auth/guest-auth';
import { cleanupInactiveGuests } from '../../lib/auth/guest-cleanup';
import { getGuestHomePath } from '../../lib/config/paths';
import { updateServerSettings } from '../../lib/config/server-settings';
import { atHome, evictHome, getHome } from '../../lib/home/get-home';
import type { TestContext } from '../setup';
import { authedRequest, createTestGuest, getTestContext } from '../setup';
import { setDeactivatedAt } from '../sso-test-helpers';

const DAY_MS = 24 * 60 * 60 * 1000;

async function makeGuest(): Promise<string> {
    return (await createGuestUser(`cleanup-${crypto.randomUUID()}@example.com`)).id;
}

function setUserUpdatedAt(userId: string, when: Date): void {
    getAuthDrizzleDb().update(userSchema).set({ updatedAt: when }).where(eq(userSchema.id, userId)).run();
}

function insertSession(userId: string, updatedAt: Date): void {
    getAuthDrizzleDb()
        .insert(session)
        .values({
            id: crypto.randomUUID(),
            token: crypto.randomUUID(),
            userId,
            createdAt: updatedAt,
            updatedAt,
            expiresAt: new Date(updatedAt.getTime() + 7 * DAY_MS),
        })
        .run();
}

describe('Guest cleanup', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
        await updateServerSettings({ guests: { inactivityDays: 7 } });
    });

    afterAll(async () => {
        await updateServerSettings({ guests: { inactivityDays: 7 } });
        // The "does not touch non-guest users" test ages Alice's updatedAt to keep
        // the assertion meaningful — restore so any later test seeing Alice gets a
        // fresh timestamp.
        setUserUpdatedAt(ctx.alice.user.id, new Date());
    });

    test('deletes guest with no sessions and old user.updatedAt', async () => {
        const id = await makeGuest();
        await getHome(id);
        await evictHome(id);
        setUserUpdatedAt(id, new Date(Date.now() - 30 * DAY_MS));
        expect(existsSync(getGuestHomePath(id))).toBe(true);

        const { deleted } = await cleanupInactiveGuests();

        expect(deleted).toContain(id);
        expect(existsSync(getGuestHomePath(id))).toBe(false);
    });

    test('keeps guest with recent session activity', async () => {
        const id = await makeGuest();
        setUserUpdatedAt(id, new Date(Date.now() - 30 * DAY_MS));
        insertSession(id, new Date(Date.now() - 1 * DAY_MS));

        const { deleted } = await cleanupInactiveGuests();
        expect(deleted).not.toContain(id);

        await authedRequest(ctx.alice.user.sessionToken, `/settings/user/${id}`, { method: 'DELETE' });
    });

    test('keeps a guest signed out everywhere who signed in lately', async () => {
        const guest = await createTestGuest('Signed out');
        setUserUpdatedAt(guest.id, new Date(Date.now() - 30 * DAY_MS));
        const res = await authedRequest(ctx.alice.user.sessionToken, `/settings/user/${guest.id}/sign-ins`, {
            method: 'DELETE',
        });
        expect(res.status).toBe(200);
        await evictHome(guest.id);

        const { deleted } = await cleanupInactiveGuests();
        expect(deleted).not.toContain(guest.id);

        await authedRequest(ctx.alice.user.sessionToken, `/settings/user/${guest.id}`, { method: 'DELETE' });
    });

    // Deleted, they could ask for a code and come back as a new guest to the same shares.
    test('keeps a deactivated guest past the cutoff', async () => {
        const id = await makeGuest();
        setUserUpdatedAt(id, new Date(Date.now() - 30 * DAY_MS));
        setDeactivatedAt(id, new Date());

        const { deleted } = await cleanupInactiveGuests();
        expect(deleted).not.toContain(id);

        await authedRequest(ctx.alice.user.sessionToken, `/settings/user/${id}`, { method: 'DELETE' });
    });

    test('keeps a guest reactivated after a month deactivated', async () => {
        const guest = await createTestGuest('Reactivated');
        const setActive = (active: boolean) =>
            authedRequest(ctx.alice.user.sessionToken, `/settings/user/${guest.id}/active`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ active }),
            });
        expect((await setActive(false)).status).toBe(200);
        await evictHome(guest.id);
        const monthAgo = new Date(Date.now() - 30 * DAY_MS);
        getAuthDrizzleDb()
            .update(userSchema)
            .set({ updatedAt: monthAgo, lastLoginAt: monthAgo })
            .where(eq(userSchema.id, guest.id))
            .run();
        expect((await cleanupInactiveGuests()).deleted).not.toContain(guest.id);

        expect((await setActive(true)).status).toBe(200);
        expect((await cleanupInactiveGuests()).deleted).not.toContain(guest.id);

        await authedRequest(ctx.alice.user.sessionToken, `/settings/user/${guest.id}`, { method: 'DELETE' });
    });

    test('skips guest whose home is currently loaded', async () => {
        const id = await makeGuest();
        setUserUpdatedAt(id, new Date(Date.now() - 30 * DAY_MS));
        await getHome(id);
        expect(atHome(id)).toBe(true);

        const { deleted, skipped } = await cleanupInactiveGuests();
        expect(deleted).not.toContain(id);
        expect(skipped).toContain(id);

        await evictHome(id);
        await authedRequest(ctx.alice.user.sessionToken, `/settings/user/${id}`, { method: 'DELETE' });
    });

    test('respects guests.inactivityDays setting', async () => {
        const id = await makeGuest();
        setUserUpdatedAt(id, new Date(Date.now() - 2 * DAY_MS));

        await updateServerSettings({ guests: { inactivityDays: 1 } });
        try {
            const { deleted } = await cleanupInactiveGuests();
            expect(deleted).toContain(id);
        } finally {
            await updateServerSettings({ guests: { inactivityDays: 7 } });
        }
    });

    test('does not touch non-guest users', async () => {
        setUserUpdatedAt(ctx.alice.user.id, new Date(Date.now() - 365 * DAY_MS));
        const { deleted } = await cleanupInactiveGuests();
        expect(deleted).not.toContain(ctx.alice.user.id);
    });
});
