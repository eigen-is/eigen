import { afterEach, beforeAll, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { account, apikey, user } from '../../../auth-schema';
import { auth, getAuthDrizzleDb } from '../../lib/auth/auth';
import { verifyProtocolAuth } from '../../lib/auth/protocol-auth';
import type { TestUser } from '../setup';
import { createTestUser, getTestContext } from '../setup';

const PASSWORD = 'testpassword123';
const HOUR = 60 * 60 * 1000;

function freshMember(): Promise<TestUser> {
    return createTestUser(`remembered-${crypto.randomUUID()}@test.eigen.is`, PASSWORD, 'Remembered Member');
}

async function appPassword(member: TestUser): Promise<{ id: string; key: string }> {
    return auth.api.createApiKey({
        body: { name: 'remembered' },
        headers: { cookie: `better-auth.session_token=${member.sessionToken}` },
    });
}

// The rows Eigen's one connection to users3.db has written, better-auth's included.
function writes(): unknown {
    return getAuthDrizzleDb().$client.query('SELECT total_changes()').values()[0]?.[0];
}

describe('a verified credential is remembered', () => {
    beforeAll(async () => {
        await getTestContext();
    });

    afterEach(() => {
        setSystemTime();
    });

    describe('an app password', () => {
        test('writes nothing on a repeat check within the hour, and stamps Last used once after it', async () => {
            const member = await freshMember();
            const { id, key } = await appPassword(member);
            await verifyProtocolAuth(member.email, key);

            const before = writes();
            for (let i = 0; i < 3; i++) await verifyProtocolAuth(member.email, key);
            expect(writes()).toBe(before);

            const later = new Date(Date.now() + HOUR + 60_000);
            setSystemTime(later);
            await verifyProtocolAuth(member.email, key);
            await verifyProtocolAuth(member.email, key);
            expect(writes()).toBe(Number(before) + 1);
            const row = getAuthDrizzleDb().select().from(apikey).where(eq(apikey.id, id)).get();
            expect(row?.lastRequest?.getTime()).toBe(Math.floor(later.getTime() / 1000) * 1000);
        });

        test('parallel first checks run one verify', async () => {
            const member = await freshMember();
            const { key } = await appPassword(member);
            const verifyApiKey = spyOn(auth.api, 'verifyApiKey');
            try {
                const users = await Promise.all(Array.from({ length: 5 }, () => verifyProtocolAuth(member.email, key)));
                expect(users.map((signedIn) => signedIn.id)).toEqual(Array(5).fill(member.id));
                expect(verifyApiKey).toHaveBeenCalledTimes(1);
                await verifyProtocolAuth(member.email, key);
                expect(verifyApiKey).toHaveBeenCalledTimes(1);
            } finally {
                verifyApiKey.mockRestore();
            }
        });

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
                await verifyProtocolAuth(member.email, key);
                revoke(id);
                await expect(verifyProtocolAuth(member.email, key)).rejects.toThrow('Unauthorized');
            });
        }

        test('with a quota takes the full check every time', async () => {
            const member = await freshMember();
            const { id, key } = await appPassword(member);
            await verifyProtocolAuth(member.email, key);
            getAuthDrizzleDb().update(apikey).set({ remaining: 5 }).where(eq(apikey.id, id)).run();
            const verifyApiKey = spyOn(auth.api, 'verifyApiKey');
            try {
                await verifyProtocolAuth(member.email, key);
                await verifyProtocolAuth(member.email, key);
                expect(verifyApiKey).toHaveBeenCalledTimes(2);
            } finally {
                verifyApiKey.mockRestore();
            }
        });

        test("is refused for another user after its owner's check", async () => {
            const owner = await freshMember();
            const other = await freshMember();
            const { key } = await appPassword(owner);
            await verifyProtocolAuth(owner.email, key);
            await expect(verifyProtocolAuth(other.email, key)).rejects.toThrow('Unauthorized');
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
            expect(await hashWork(() => verifyProtocolAuth(member.email, PASSWORD))).toBe(1);
            expect(await hashWork(() => verifyProtocolAuth(member.email, PASSWORD))).toBe(0);
        });

        test('parallel first checks run one hash', async () => {
            const member = await freshMember();
            const work = await hashWork(() =>
                Promise.all(Array.from({ length: 5 }, () => verifyProtocolAuth(member.email, PASSWORD))),
            );
            expect(work).toBe(1);
        });

        test('a wrong password is still refused after the right one', async () => {
            const member = await freshMember();
            await verifyProtocolAuth(member.email, PASSWORD);
            await expect(verifyProtocolAuth(member.email, 'wrongpassword')).rejects.toThrow('Unauthorized');
        });

        test('is refused the moment the password changes', async () => {
            const member = await freshMember();
            await verifyProtocolAuth(member.email, PASSWORD);
            const { password } = await auth.$context;
            const changed = await password.hash('anotherpassword456');
            getAuthDrizzleDb().update(account).set({ password: changed }).where(eq(account.userId, member.id)).run();
            await expect(verifyProtocolAuth(member.email, PASSWORD)).rejects.toThrow('Unauthorized');
            expect((await verifyProtocolAuth(member.email, 'anotherpassword456')).id).toBe(member.id);
        });

        test('is refused the moment 2FA turns on', async () => {
            const member = await freshMember();
            await verifyProtocolAuth(member.email, PASSWORD);
            getAuthDrizzleDb().update(user).set({ twoFactorEnabled: true }).where(eq(user.id, member.id)).run();
            await expect(verifyProtocolAuth(member.email, PASSWORD)).rejects.toThrow('Unauthorized');
        });
    });
});
