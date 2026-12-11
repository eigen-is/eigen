// better-auth never deletes an expired session row, and its revoke-other-sessions reads only the first 100 rows of
// the account, expired ones included, so a live session past row 100 survived. The daily sweep deletes the expired
// rows, which brings every live session back within reach, and touches no live session of anyone.
import { beforeAll, describe, expect, test } from 'bun:test';
import { and, eq, gt, lt } from 'drizzle-orm';
import { session } from '../../../auth-schema';
import { deleteExpiredSessions, getAuthDrizzleDb } from '../../lib/auth/auth';
import type { TestContext } from '../setup';
import { authedRequest, createTestUser, getTestContext, hasSession } from '../setup';
import { PASSWORD } from '../two-factor-test-helpers';

const DAY_MS = 24 * 60 * 60 * 1000;

function insertExpiredSessions(userId: string, count: number): void {
    const signedIn = new Date(Date.now() - 30 * DAY_MS);
    const rows = Array.from({ length: count }, () => ({
        id: crypto.randomUUID(),
        token: crypto.randomUUID(),
        userId,
        createdAt: signedIn,
        updatedAt: signedIn,
        expiresAt: new Date(signedIn.getTime() + 7 * DAY_MS),
    }));
    getAuthDrizzleDb().insert(session).values(rows).run();
}

function expiredSessionsOf(userId: string): number {
    return getAuthDrizzleDb()
        .select()
        .from(session)
        .where(and(eq(session.userId, userId), lt(session.expiresAt, new Date())))
        .all().length;
}

function liveSessionIds(): string[] {
    return getAuthDrizzleDb()
        .select({ id: session.id })
        .from(session)
        .where(gt(session.expiresAt, new Date()))
        .all()
        .map((row) => row.id)
        .sort();
}

function revokeOthers(sessionToken: string): Promise<Response> {
    return authedRequest(sessionToken, '/auth/revoke-other-sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
    });
}

describe('Expired sessions', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    test('signing out the others reaches a session past 100 expired rows once the sweep has run', async () => {
        const email = `gus-${crypto.randomUUID().slice(0, 8)}@test.eigen.is`;
        const desk = await createTestUser(email, PASSWORD, 'Gus');
        insertExpiredSessions(desk.id, 120);
        const laptop = await createTestUser(email, PASSWORD, 'Gus');

        expect((await revokeOthers(desk.sessionToken)).status).toBe(200);
        expect(await hasSession(laptop.sessionToken)).toBe(true);

        const live = liveSessionIds();
        deleteExpiredSessions();
        expect(liveSessionIds()).toEqual(live);
        expect(expiredSessionsOf(desk.id)).toBe(0);
        expect(await hasSession(ctx.alice.user.sessionToken)).toBe(true);

        expect((await revokeOthers(desk.sessionToken)).status).toBe(200);
        expect(await hasSession(laptop.sessionToken)).toBe(false);
        expect(await hasSession(desk.sessionToken)).toBe(true);
    });
});
