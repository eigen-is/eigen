import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { account, apikey, user } from '../../../auth-schema';
import { auth, getAuthDrizzleDb } from '../../lib/auth/auth';
import { verifyProtocolAuth } from '../../lib/auth/protocol-auth';
import { rejectionOf } from '../rejection-test-helpers';
import type { TestUser } from '../setup';
import { freshUser, getTestContext } from '../setup';

const PASSWORD = 'testpassword123';

function freshMember(): Promise<TestUser> {
    return freshUser('Remembered Member');
}

async function appPassword(member: TestUser): Promise<{ id: string; key: string }> {
    return auth.api.createApiKey({
        body: { name: 'remembered' },
        headers: { cookie: `better-auth.session_token=${member.sessionToken}` },
    });
}

describe('a protocol credential that passed once', () => {
    beforeAll(async () => {
        await getTestContext();
    });

    describe('an app password', () => {
        const revocations: [string, (id: string) => void][] = [
            ['deleted', (id) => getAuthDrizzleDb().delete(apikey).where(eq(apikey.id, id)).run()],
            [
                'disabled',
                (id) => getAuthDrizzleDb().update(apikey).set({ enabled: false }).where(eq(apikey.id, id)).run(),
            ],
            [
                'expired',
                (id) =>
                    getAuthDrizzleDb()
                        .update(apikey)
                        .set({ expiresAt: new Date(Date.now() - 1000) })
                        .where(eq(apikey.id, id))
                        .run(),
            ],
        ];
        for (const [name, revoke] of revocations) {
            test(`is refused the moment it is ${name}`, async () => {
                const member = await freshMember();
                const { id, key } = await appPassword(member);
                await verifyProtocolAuth(member.email, key, 'mail');
                revoke(id);
                expect((await rejectionOf(verifyProtocolAuth(member.email, key, 'mail'))).message).toContain(
                    'Unauthorized',
                );
            });
        }

        test("is refused for another user after its owner's check", async () => {
            const owner = await freshMember();
            const other = await freshMember();
            const { key } = await appPassword(owner);
            await verifyProtocolAuth(owner.email, key, 'mail');
            expect((await rejectionOf(verifyProtocolAuth(other.email, key, 'mail'))).message).toContain('Unauthorized');
        });
    });

    describe('an account password', () => {
        async function hashWork(run: () => Promise<unknown>): Promise<number> {
            const { password } = await auth.$context;
            const verify = spyOn(password, 'verify');
            const hash = spyOn(password, 'hash');
            try {
                await run();
                return verify.mock.calls.length + hash.mock.calls.length;
            } finally {
                verify.mockRestore();
                hash.mockRestore();
            }
        }

        test('skips the hash on a repeat check', async () => {
            const member = await freshMember();
            expect(await hashWork(() => verifyProtocolAuth(member.email, PASSWORD, 'mail'))).toBe(1);
            expect(await hashWork(() => verifyProtocolAuth(member.email, PASSWORD, 'mail'))).toBe(0);
        });

        test('parallel first checks run one hash', async () => {
            const member = await freshMember();
            const work = await hashWork(() =>
                Promise.all(Array.from({ length: 5 }, () => verifyProtocolAuth(member.email, PASSWORD, 'mail'))),
            );
            expect(work).toBe(1);
        });

        test('a wrong password is still refused after the right one', async () => {
            const member = await freshMember();
            await verifyProtocolAuth(member.email, PASSWORD, 'mail');
            expect((await rejectionOf(verifyProtocolAuth(member.email, 'wrongpassword', 'mail'))).message).toContain(
                'Unauthorized',
            );
        });

        test('is refused the moment the password changes', async () => {
            const member = await freshMember();
            await verifyProtocolAuth(member.email, PASSWORD, 'mail');
            const { password } = await auth.$context;
            const changed = await password.hash('anotherpassword456');
            getAuthDrizzleDb().update(account).set({ password: changed }).where(eq(account.userId, member.id)).run();
            expect((await rejectionOf(verifyProtocolAuth(member.email, PASSWORD, 'mail'))).message).toContain(
                'Unauthorized',
            );
            expect((await verifyProtocolAuth(member.email, 'anotherpassword456', 'mail')).id).toBe(member.id);
        });

        test('is refused the moment 2FA turns on', async () => {
            const member = await freshMember();
            await verifyProtocolAuth(member.email, PASSWORD, 'mail');
            getAuthDrizzleDb().update(user).set({ twoFactorEnabled: true }).where(eq(user.id, member.id)).run();
            expect((await rejectionOf(verifyProtocolAuth(member.email, PASSWORD, 'mail'))).message).toContain(
                'Unauthorized',
            );
        });
    });
});
