import { beforeAll, describe, expect, test } from 'bun:test';
import { createMember } from '../../lib/user/member';
import { authedRequest, getTestContext } from '../setup';

type TestCtx = Awaited<ReturnType<typeof getTestContext>>;
let ctx: TestCtx;

beforeAll(async () => {
    ctx = await getTestContext();
});

describe('Reserved mail addresses', () => {
    test('createMember rejects a reserved local part on the mail domain', async () => {
        await expect(
            createMember({ email: 'postmaster@test.eigen.is', password: 'testpassword123', name: 'Fake Postmaster' }),
        ).rejects.toThrow(/reserved/i);
    });

    test('POST /settings/users returns 4xx for a reserved address', async () => {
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
        expect(res.status).toBeGreaterThanOrEqual(400);
        expect(res.status).toBeLessThan(500);
        expect(await res.text()).toMatch(/reserved/i);
    });

    test('a non-role internal address (admin@) is not refused by this rule', async () => {
        // The auth DB is shared across files, so admin@ may already exist — that's still not a "reserved" refusal.
        try {
            const created = await createMember({
                email: 'admin@test.eigen.is',
                password: 'testpassword123',
                name: 'Real Admin',
            });
            expect(created.email).toBe('admin@test.eigen.is');
        } catch (error) {
            expect(error instanceof Error ? error.message : String(error)).not.toMatch(/reserved/i);
        }
    });

    test('POST /guest-auth/request-otp refuses an address on the mail domain', async () => {
        const res = await authedRequest(ctx.alice.user.sessionToken, '/guest-auth/request-otp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: 'postmaster@test.eigen.is' }),
        });
        expect(res.status).toBe(400);
    });
});
