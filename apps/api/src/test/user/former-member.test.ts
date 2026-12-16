import { Database } from 'bun:sqlite';
import { beforeAll, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { formerMember } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import { ensureAuthSchemaColumns } from '../../lib/auth/auth-schema-columns';
import { deleteUserCompletely } from '../../lib/user/delete-user';
import type { TestContext } from '../setup';
import { authedRequest, createTestGuest, createTestUser, getTestContext } from '../setup';

function rowsOf(id: string) {
    return getAuthDrizzleDb().select().from(formerMember).where(eq(formerMember.id, id)).all();
}

// A deleted member keeps a name on the server, so what they wrote can still say who wrote it.
describe('Former members', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    test('deleting a member leaves one row with the name, the last address and the date', async () => {
        const email = `former-${crypto.randomUUID()}@test.eigen.is`;
        const leaver = await createTestUser(email, 'testpassword123', 'Anna Jansen');
        const before = new Date(Math.floor(Date.now() / 1000) * 1000);
        const res = await authedRequest(ctx.alice.user.sessionToken, `/settings/user/${leaver.id}`, {
            method: 'DELETE',
        });
        expect(res.status).toBe(200);

        const rows = rowsOf(leaver.id);
        expect(rows.map(({ id, name, email }) => ({ id, name, email }))).toEqual([
            { id: leaver.id, name: 'Anna Jansen', email },
        ]);
        expect(rows[0].deletedAt.getTime()).toBeGreaterThanOrEqual(before.getTime());
        expect(rows[0].deletedAt.getTime()).toBeLessThanOrEqual(Date.now());
    });

    test('deleting a guest leaves none', async () => {
        const guest = await createTestGuest('Former Guest');
        await deleteUserCompletely(guest.id);
        expect(rowsOf(guest.id)).toEqual([]);
    });

    test('an install made before the table gets it at the next start', () => {
        const db = new Database(':memory:');
        db.run(`CREATE TABLE "user" ("id" text PRIMARY KEY NOT NULL, "name" text NOT NULL)`);
        ensureAuthSchemaColumns(db);
        ensureAuthSchemaColumns(db);
        const columns = db.query<{ name: string }, []>(`PRAGMA table_info("former_member")`).all();
        expect(columns.map((column) => column.name)).toEqual(['id', 'name', 'email', 'deleted_at']);
    });
});
