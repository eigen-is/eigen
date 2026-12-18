import { beforeAll, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import { EMAIL_MAX_LENGTH } from '@workspace/lib/validation';
import { eq } from 'drizzle-orm';
import { apikey } from '../../../auth-schema';
import { APP_PASSWORD_LENGTH, getAuthDrizzleDb } from '../../lib/auth/auth';
import { updateServerConfig } from '../../lib/config/server-config';
import { basicAuth, davAuth } from '../dav-test-helpers';
import { statusOf } from '../rejection-test-helpers';
import { securityLogLines, securityLogLinesSince, securityLogText } from '../security-log-test-helpers';
import type { TestUser } from '../setup';
import { app, assertJson, authedRequest, createTestGuest, createTestUser, freshUser, getTestContext } from '../setup';
import { setDeactivatedAt } from '../sso-test-helpers';
import { PASSWORD, turnOnTwoFactor } from '../two-factor-test-helpers';

describe('Protocol Auth', () => {
    let verifyProtocolAuth: typeof import('../../lib/auth/protocol-auth').verifyProtocolAuth;
    let auth: typeof import('../../lib/auth/auth').auth;

    beforeAll(async () => {
        await getTestContext();
        verifyProtocolAuth = (await import('../../lib/auth/protocol-auth')).verifyProtocolAuth;
        auth = (await import('../../lib/auth/auth')).auth;
    });

    // The failure limiter lasts as long as the process, so a test that piles failures on an account makes its own.
    function freshMember(): Promise<TestUser> {
        return freshUser('Protocol Member');
    }

    async function appPasswordOf(member: TestUser): Promise<{ id: string; key: string }> {
        return auth.api.createApiKey({
            body: { name: 'phone' },
            headers: { cookie: `better-auth.session_token=${member.sessionToken}` },
        });
    }

    // The same holds for an IP's count, so a test that floods one makes its own.
    function freshIp(): string {
        return `2001:db8::${crypto.randomUUID().slice(0, 4)}:${crypto.randomUUID().slice(0, 4)}`;
    }

    describe('a sign-in with an app password', () => {
        test('makes no session and leaves the last sign-in alone', async () => {
            const { session, user } = await import('../../../auth-schema');
            const member = await freshMember();
            const { key } = await appPasswordOf(member);
            const lastSignIn = new Date('2026-01-05T09:00:00Z');
            getAuthDrizzleDb().update(user).set({ lastLoginAt: lastSignIn }).where(eq(user.id, member.id)).run();
            const sessions = () =>
                getAuthDrizzleDb().select().from(session).where(eq(session.userId, member.id)).all().length;
            const before = sessions();

            expect((await verifyProtocolAuth(member.email, key, 'mail')).id).toBe(member.id);
            expect(sessions()).toBe(before);
            const row = getAuthDrizzleDb().select().from(user).where(eq(user.id, member.id)).get();
            expect(row?.lastLoginAt).toEqual(lastSignIn);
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
                const { id, key } = await appPasswordOf(member);
                await verifyProtocolAuth(member.email, key, 'mail');
                revoke(id);
                expect(await statusOf(verifyProtocolAuth(member.email, key, 'mail'))).toBe(401);
            });
        }

        test('works for a member with 2FA on, whose account password does not', async () => {
            const member = await freshMember();
            const { key } = await appPasswordOf(member);
            turnOnTwoFactor(member.id);
            expect((await verifyProtocolAuth(member.email, key, 'mail')).id).toBe(member.id);
            expect(await statusOf(verifyProtocolAuth(member.email, PASSWORD, 'mail'))).toBe(401);
        });

        test('is refused for another user', async () => {
            const { key } = await appPasswordOf(await freshMember());
            expect(await statusOf(verifyProtocolAuth((await freshMember()).email, key, 'mail'))).toBe(401);
        });
    });

    // An unknown address, a guest and a deactivated account all answer as a member's wrong password does.
    describe('every refusal looks the same', () => {
        async function deactivatedMember(): Promise<[string, string]> {
            const member = await freshMember();
            const { key } = await appPasswordOf(member);
            setDeactivatedAt(member.id, new Date());
            return [member.email, key];
        }

        async function guestWithAppPassword(): Promise<[string, string]> {
            const guest = await createTestGuest('Protocol Guest');
            const { key } = await auth.api.createApiKey({ body: { name: 'phone', userId: guest.id } });
            return [guest.email, key];
        }

        const guess = 'x'.repeat(APP_PASSWORD_LENGTH);
        const refusals: [string, () => Promise<[string, string]>][] = [
            ['an unknown address', async () => [`nobody-${crypto.randomUUID()}@test.eigen.is`, guess]],
            ["a guest's app password", guestWithAppPassword],
            ["a member's account password", async () => [(await freshMember()).email, 'testpassword123']],
            ['a wrong app password', async () => [(await freshMember()).email, guess]],
            ["a deactivated account's app password", deactivatedMember],
        ];

        for (const [name, credentials] of refusals) {
            test(`${name} answers 401 over DAV, and 429 after ten`, async () => {
                const [email, password] = await credentials();
                const res = await app.handle(
                    new Request('http://localhost/dav/', {
                        method: 'PROPFIND',
                        headers: { Authorization: basicAuth(email, password), Depth: '0' },
                    }),
                );
                expect(res.status).toBe(401);
                for (let i = 0; i < 9; i++) {
                    expect(await statusOf(verifyProtocolAuth(email, password, 'mail'))).toBe(401);
                }
                expect(await statusOf(verifyProtocolAuth(email, password, 'mail'))).toBe(429);
            });
        }

        // So the time to answer does not tell which addresses have an account.
        test('an unknown address costs the same one key lookup as a known one', async () => {
            const known = await freshMember();
            const verifyApiKey = spyOn(auth.api, 'verifyApiKey');
            try {
                for (const email of [known.email, `nobody-${crypto.randomUUID()}@test.eigen.is`]) {
                    verifyApiKey.mockClear();
                    expect(await statusOf(verifyProtocolAuth(email, guess, 'mail'))).toBe(401);
                    expect(verifyApiKey).toHaveBeenCalledTimes(1);
                }
            } finally {
                verifyApiKey.mockRestore();
            }
        });
    });

    test('a member makes an app password over HTTP, and a guest is refused and stores none', async () => {
        const create = (sessionToken: string) =>
            authedRequest(sessionToken, '/auth/api-key/create', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: 'phone' }),
            });
        const keysOf = (userId: string) =>
            getAuthDrizzleDb().select().from(apikey).where(eq(apikey.referenceId, userId)).all();

        const guest = await createTestGuest('App Password Guest');
        const refused = await create(guest.sessionToken);
        expect((await assertJson<{ message: string }>(refused, 403)).message).toBe('Guests cannot make app passwords');
        expect(keysOf(guest.id)).toEqual([]);

        const member = await freshMember();
        expect((await create(member.sessionToken)).status).toBe(200);
        expect(keysOf(member.id)).toHaveLength(1);
    });

    // Better Auth logs every missed key lookup at ERROR, so an account password must never reach it.
    test('an account password never reaches the API key check', async () => {
        const { email } = await freshMember();
        const verifyApiKey = spyOn(auth.api, 'verifyApiKey');
        try {
            expect(await statusOf(verifyProtocolAuth(email, 'testpassword123', 'mail'))).toBe(401);
            expect(verifyApiKey).not.toHaveBeenCalled();
        } finally {
            verifyApiKey.mockRestore();
        }
    });

    test('the mail server check takes an app password and refuses the account password', async () => {
        const member = await freshMember();
        const { key } = await appPasswordOf(member);
        const verify = (password: string) =>
            app.handle(
                new Request('http://localhost/internal/auth/verify', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email: member.email, password }),
                }),
            );
        expect((await verify('testpassword123')).status).toBe(401);
        const res = await verify(key);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ email: member.email, home: `home/${member.id}` });
    });

    // A Basic header carries the credentials as bytes: UTF-8 from most clients, Latin-1 from some.
    test.each(['utf8', 'latin1'] as const)('an address with accents signs in over DAV as %s', async (charset) => {
        const domain = `accents-${crypto.randomUUID()}.com`;
        await updateServerConfig({ memberDomains: { [domain]: true } });
        // Sign-up takes plain addresses only, so this is the call Admin makes a member with.
        const email = `j${String.fromCharCode(0xfc)}rgen@${domain}`;
        const { user } = await auth.api.createMember({ body: { name: 'Jurgen', email } });
        const { key } = await auth.api.createApiKey({ body: { name: 'phone', userId: user.id } });
        const credentials = Buffer.from(`${email}:${key}`, charset).toString('base64');
        const res = await app.handle(
            new Request('http://localhost/dav/', {
                method: 'PROPFIND',
                headers: { Authorization: `Basic ${credentials}`, Depth: '0' },
            }),
        );
        expect(res.status).toBe(207);
    });

    // The mail server check serves IMAP and SMTP submission; the DAV servers sign in through authenticateBasic.
    describe('a member whose address this server does not host', () => {
        let jan: TestUser;

        beforeAll(async () => {
            const domain = `sso-${crypto.randomUUID()}.com`;
            await updateServerConfig({ memberDomains: { [domain]: true } });
            jan = await createTestUser(`jan@${domain}`, 'testpassword123', 'Jan Elsewhere');
        });

        test('is refused by the mail server check, even with a good app password', async () => {
            const { key } = await appPasswordOf(jan);
            const res = await app.handle(
                new Request('http://localhost/internal/auth/verify', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email: jan.email, password: key }),
                }),
            );
            expect(res.status).toBe(403);
        });

        test('still signs in over DAV', async () => {
            const res = await app.handle(
                new Request('http://localhost/dav/', {
                    method: 'PROPFIND',
                    headers: { Authorization: await davAuth(jan.email), Depth: '0' },
                }),
            );
            expect(res.status).toBe(207);
        });
    });

    // Dovecot opens the Maildir after a login it was told is good, and its INBOX autocreate makes the missing
    // folders. So while a restore swaps the home's folder, or a deletion removes it, the check must not say yes.
    describe('the mail server check while the home is shut', () => {
        let password: string;
        let owner: TestUser;
        let getHomeModule: typeof import('../../lib/home/get-home');

        beforeAll(async () => {
            owner = await freshMember();
            password = (await appPasswordOf(owner)).key;
            getHomeModule = await import('../../lib/home/get-home');
        });

        async function verify(withPassword: string): Promise<number> {
            const res = await app.handle(
                new Request('http://localhost/internal/auth/verify', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email: owner.email, password: withPassword }),
                }),
            );
            return res.status;
        }

        test('answers 503 during a restore, and 200 once it is done', async () => {
            getHomeModule.markHomeRestoring(owner.id);
            try {
                expect(await verify(password)).toBe(503);
                // A wrong password is still refused as one, so the client asks for it again.
                expect(await verify('wrongpassword')).toBe(401);
            } finally {
                getHomeModule.clearHomeRestoring(owner.id);
            }
            expect(await verify(password)).toBe(200);
        });

        test('answers 404 during a deletion, and 200 once the mark clears', async () => {
            getHomeModule.markHomeDeleting(owner.id);
            try {
                expect(await verify(password)).toBe(404);
            } finally {
                getHomeModule.clearHomeDeleting(owner.id);
            }
            expect(await verify(password)).toBe(200);
        });
    });

    describe('the failure limit', () => {
        const guess = 'wrongpassword';

        test('every spelling of one address shares one count', async () => {
            const { email } = await freshMember();
            // Invisible soft hyphens, which take the address past its longest and leave the domain within it.
            const room = EMAIL_MAX_LENGTH - '@test.eigen.is'.length;
            const padded = [0, 1, 2, 3].map((less) => email + String.fromCharCode(0xad).repeat(room - less));
            const spellings = [email, `${email.toUpperCase()}.`, ...padded];
            for (let i = 0; i < 10; i++) {
                expect(await statusOf(verifyProtocolAuth(spellings[i % spellings.length], guess, 'mail'))).toBe(401);
            }
            for (const spelling of spellings) {
                expect(await statusOf(verifyProtocolAuth(spelling, guess, 'mail'))).toBe(429);
            }
        });

        test('a full count never refuses a good app password, which leaves the count full', async () => {
            const member = await freshMember();
            const { key } = await appPasswordOf(member);
            for (let i = 0; i < 10; i++) {
                expect(await statusOf(verifyProtocolAuth(member.email, guess, 'mail'))).toBe(401);
            }
            expect(await statusOf(verifyProtocolAuth(member.email, guess, 'mail'))).toBe(429);
            expect((await verifyProtocolAuth(member.email, key, 'mail')).id).toBe(member.id);
            expect(await statusOf(verifyProtocolAuth(member.email, guess, 'mail'))).toBe(429);
        });

        // Or one valid account could reset the count between rounds of guesses at many others. The mail server check
        // brings the client's address as `ip`; that the login script sends it is probe 11 of test-mail-hardening.sh.
        test("a good app password leaves its IP's count, which the mail server check fills, and gets in past a full one", async () => {
            const member = await freshMember();
            const { key } = await appPasswordOf(member);
            const ip = freshIp();
            const verify = async (email: string, password: string, from: string) =>
                (
                    await app.handle(
                        new Request('http://localhost/internal/auth/verify', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ email, password, ip: from }),
                        }),
                    )
                ).status;
            // Each address is new, so none fills its own count.
            const spray = (i: number, from = ip) => verify(`spray-${i}-${ip}@test.eigen.is`, guess, from);

            for (let i = 0; i < 49; i++) expect(await spray(i)).toBe(401);
            expect(await verify(member.email, key, ip)).toBe(200);
            expect(await spray(49)).toBe(401);
            expect(await spray(50)).toBe(429);
            expect(await verify(member.email, key, ip)).toBe(200);
            expect(await spray(51, freshIp())).toBe(401);
        });
    });

    // Only a refusal is written: a client signs in on every request, and a success would fill the log.
    describe('the security log', () => {
        async function mailLogin(email: string, password: string, ip?: string): Promise<Response> {
            return app.handle(
                new Request('http://localhost/internal/auth/verify', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email, password, ip }),
                }),
            );
        }

        function davLogin(email: string, password: string, ip: string): Promise<Response> {
            return app.handle(
                new Request('http://localhost/dav/', {
                    method: 'PROPFIND',
                    headers: { Authorization: basicAuth(email, password), Depth: '0', 'X-Real-IP': ip },
                }),
            );
        }

        test('an account password over mail writes one failed line with the account and the IP', async () => {
            const member = await freshMember();
            const before = securityLogLines().length;
            expect((await mailLogin(member.email, 'testpassword123', '198.51.100.21')).status).toBe(401);
            expect(securityLogLinesSince(before, { who: member.id })).toEqual([
                expect.objectContaining({
                    kind: 'sign-in',
                    via: 'mail',
                    outcome: 'failed',
                    reason: 'app-password-needed',
                    who: member.id,
                    ip: '198.51.100.21',
                }),
            ]);
        });

        test('a refusal over DAV writes via dav', async () => {
            const member = await freshMember();
            const before = securityLogLines().length;
            expect((await davLogin(member.email, 'wrongpassword', '198.51.100.22')).status).toBe(401);
            expect(securityLogLinesSince(before, { who: member.id })).toEqual([
                expect.objectContaining({
                    via: 'dav',
                    reason: 'app-password-needed',
                    who: member.id,
                    ip: '198.51.100.22',
                }),
            ]);
        });

        test('an address no account has stores neither the address nor the password', async () => {
            const email = `typo-${crypto.randomUUID()}@test.eigen.is`;
            const password = `typed-${crypto.randomUUID()}`;
            const before = securityLogLines().length;
            const at = new Date();
            setSystemTime(at);
            try {
                expect((await mailLogin(email, password, '198.51.100.23')).status).toBe(401);
            } finally {
                setSystemTime();
            }
            const [line] = securityLogLinesSince(before, { ip: '198.51.100.23' });
            expect(line).toEqual({
                at: at.toISOString(),
                kind: 'sign-in',
                via: 'mail',
                outcome: 'failed',
                reason: 'no-account',
                ip: '198.51.100.23',
            });
            expect(securityLogText()).not.toContain(email);
            expect(securityLogText()).not.toContain(password);
        });

        test("a guest's address reads no-account and stores no address", async () => {
            const guest = await createTestGuest('Logged Guest');
            const before = securityLogLines().length;
            expect((await davLogin(guest.email, 'testpassword123', '198.51.100.24')).status).toBe(401);
            expect(securityLogLinesSince(before, { ip: '198.51.100.24' })).toEqual([
                expect.objectContaining({ reason: 'no-account' }),
            ]);
            expect(securityLogLinesSince(before, { ip: '198.51.100.24' })[0]).not.toHaveProperty('who');
            expect(securityLogText()).not.toContain(guest.email);
        });

        test("a deactivated account's app password reads deactivated and names the account", async () => {
            const member = await freshMember();
            const { key } = await appPasswordOf(member);
            setDeactivatedAt(member.id, new Date());
            const before = securityLogLines().length;
            expect((await mailLogin(member.email, key, '198.51.100.28')).status).toBe(401);
            expect(securityLogLinesSince(before, { ip: '198.51.100.28' })).toEqual([
                expect.objectContaining({ via: 'mail', reason: 'deactivated', who: member.id }),
            ]);
        });

        test('a wrong app password reads wrong-app-password', async () => {
            const member = await freshMember();
            const before = securityLogLines().length;
            const guess = 'x'.repeat(APP_PASSWORD_LENGTH);
            expect((await mailLogin(member.email, guess, '198.51.100.25')).status).toBe(401);
            expect(securityLogLinesSince(before, { who: member.id })).toEqual([
                expect.objectContaining({ reason: 'wrong-app-password', who: member.id }),
            ]);
            expect(securityLogText()).not.toContain(guess);
        });

        test('a success writes nothing, and nor does a refusal by the failure limit', async () => {
            const member = await freshMember();
            const { key } = await appPasswordOf(member);
            const ip = freshIp();
            for (let i = 0; i < 10; i++) await mailLogin(member.email, 'wrongpassword', ip);
            const before = securityLogLines().length;
            expect((await mailLogin(member.email, 'wrongpassword', ip)).status).toBe(429);
            expect((await davLogin(member.email, key, '198.51.100.27')).status).toBe(207);
            expect(securityLogLinesSince(before, { who: member.id })).toEqual([]);
            expect(securityLogLinesSince(before, { ip: '198.51.100.27' })).toEqual([]);
        });
    });
});
