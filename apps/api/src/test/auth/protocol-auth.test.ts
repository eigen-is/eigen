import { afterEach, beforeAll, beforeEach, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import { EMAIL_MAX_LENGTH } from '@workspace/lib/validation';
import { eq } from 'drizzle-orm';
import { apikey } from '../../../auth-schema';
import { APP_PASSWORD_LENGTH, getAuthDrizzleDb } from '../../lib/auth/auth';
import { updateServerConfig } from '../../lib/config/server-config';
import { basicAuth } from '../dav-test-helpers';
import { rejectionOf, statusOf } from '../rejection-test-helpers';
import { securityLogLines, securityLogLinesSince, securityLogText } from '../security-log-test-helpers';
import type { TestContext, TestUser } from '../setup';
import {
    app,
    assertJson,
    authedRequest,
    createTestGuest,
    createTestUser,
    extractSessionToken,
    freshUser,
    getTestContext,
    present,
} from '../setup';
import { setDeactivatedAt } from '../sso-test-helpers';

describe('Protocol Auth', () => {
    let ctx: TestContext;
    let verifyProtocolAuth: typeof import('../../lib/auth/protocol-auth').verifyProtocolAuth;
    let auth: typeof import('../../lib/auth/auth').auth;

    beforeAll(async () => {
        ctx = await getTestContext();
        verifyProtocolAuth = (await import('../../lib/auth/protocol-auth')).verifyProtocolAuth;
        auth = (await import('../../lib/auth/auth')).auth;
    });

    // The failure limiter lasts as long as the process, so a test that piles failures on an account makes its own.
    function freshMember(): Promise<TestUser> {
        return freshUser('Protocol Member');
    }

    // Where the count of failures is under test, not the hash each guess spends: ten real hashes can take past 5 s.
    async function stubHashing(): Promise<() => void> {
        const { password } = await auth.$context;
        const spies = [
            spyOn(password, 'hash').mockResolvedValue('not-a-hash'),
            spyOn(password, 'verify').mockImplementation(async ({ password: typed }) => typed === 'testpassword123'),
        ];
        return () => {
            for (const spy of spies) spy.mockRestore();
        };
    }

    // The same holds for an IP's count, so a test that floods one makes its own.
    function freshIp(): string {
        return `2001:db8::${crypto.randomUUID().slice(0, 4)}:${crypto.randomUUID().slice(0, 4)}`;
    }

    describe('the account password', () => {
        async function sessionCount(userId: string): Promise<number> {
            const { session } = await import('../../../auth-schema');
            return getAuthDrizzleDb().select().from(session).where(eq(session.userId, userId)).all().length;
        }

        test('is checked without creating a session', async () => {
            const before = await sessionCount(ctx.alice.user.id);
            for (let i = 0; i < 5; i++) {
                await verifyProtocolAuth(ctx.alice.user.email, 'testpassword123', 'mail');
            }
            expect(await sessionCount(ctx.alice.user.id)).toBe(before);
        });

        test('leaves the last sign-in alone', async () => {
            const { user } = await import('../../../auth-schema');
            const aliceRow = eq(user.id, ctx.alice.user.id);
            const lastSignIn = new Date('2026-01-05T09:00:00Z');
            getAuthDrizzleDb().update(user).set({ lastLoginAt: lastSignIn }).where(aliceRow).run();
            await verifyProtocolAuth(ctx.alice.user.email, 'testpassword123', 'mail');
            const row = getAuthDrizzleDb().select({ lastLoginAt: user.lastLoginAt }).from(user).where(aliceRow).get();
            expect(row?.lastLoginAt).toEqual(lastSignIn);
        });

        test('a wrong one is refused and counts toward the limit', async () => {
            const { email } = await freshMember();
            const restoreHashing = await stubHashing();
            try {
                for (let i = 0; i < 10; i++) {
                    expect((await rejectionOf(verifyProtocolAuth(email, 'wrongpassword', 'mail'))).message).toContain(
                        'Unauthorized',
                    );
                }
                expect((await rejectionOf(verifyProtocolAuth(email, 'testpassword123', 'mail'))).message).toContain(
                    'Too many failed',
                );
            } finally {
                restoreHashing();
            }
        });
    });

    // An unknown address, a guest, a 2FA account's account password and a deactivated account all answer as a wrong
    // password does, at the cost of one password hash, so neither the answer nor its time tells them apart.
    describe('every refusal looks the same', () => {
        async function twoFactorMember(): Promise<string> {
            const member = await freshMember();
            const { user } = await import('../../../auth-schema');
            getAuthDrizzleDb().update(user).set({ twoFactorEnabled: true }).where(eq(user.id, member.id)).run();
            return member.email;
        }

        async function passwordWork(run: () => Promise<unknown>): Promise<number> {
            const { password } = await auth.$context;
            const hash = spyOn(password, 'hash');
            const verify = spyOn(password, 'verify');
            try {
                await run().catch(() => {});
                return hash.mock.calls.length + verify.mock.calls.length;
            } finally {
                hash.mockRestore();
                verify.mockRestore();
            }
        }

        // A member with an app password, deactivated, on either of the passwords that opened their apps.
        async function deactivatedMember(): Promise<{ email: string; appPassword: string }> {
            const member = await freshMember();
            const { key } = await auth.api.createApiKey({
                body: { name: 'phone' },
                headers: { cookie: `better-auth.session_token=${member.sessionToken}` },
            });
            setDeactivatedAt(member.id, new Date());
            return { email: member.email, appPassword: key };
        }

        const refusals: [string, () => Promise<[string, string]>][] = [
            ['an unknown address', async () => [`nobody-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123']],
            ['a guest address', async () => [(await createTestGuest('Protocol Guest')).email, 'testpassword123']],
            ['a 2FA account on its account password', async () => [await twoFactorMember(), 'testpassword123']],
            ['a wrong password', async () => [(await freshMember()).email, 'wrongpassword']],
            [
                'a deactivated account on its right password',
                async () => [(await deactivatedMember()).email, 'testpassword123'],
            ],
            [
                "a deactivated account's app password",
                async () => {
                    const { email, appPassword } = await deactivatedMember();
                    return [email, appPassword];
                },
            ],
        ];

        for (const [name, credentials] of refusals) {
            test(`${name} answers 401 and spends one password hash`, async () => {
                const [email, password] = await credentials();
                const res = await app.handle(
                    new Request('http://localhost/dav/', {
                        method: 'PROPFIND',
                        headers: { Authorization: basicAuth(email, password), Depth: '0' },
                    }),
                );
                expect(res.status).toBe(401);
                expect(await passwordWork(() => verifyProtocolAuth(email, password, 'mail'))).toBe(1);
            });

            test(`${name} counts toward the failure limit`, async () => {
                const [email, password] = await credentials();
                const restoreHashing = await stubHashing();
                try {
                    for (let i = 0; i < 10; i++) {
                        expect((await rejectionOf(verifyProtocolAuth(email, password, 'mail'))).message).toContain(
                            'Unauthorized',
                        );
                    }
                    expect((await rejectionOf(verifyProtocolAuth(email, password, 'mail'))).message).toContain(
                        'Too many failed',
                    );
                } finally {
                    restoreHashing();
                }
            });
        }

        test('an app password of a guest is refused as well', async () => {
            const guest = await createTestGuest('Protocol Guest');
            const created = await auth.api.createApiKey({
                body: { name: 'guest-app-password', userId: guest.id },
            });
            expect(created.key).toHaveLength(APP_PASSWORD_LENGTH);
            expect((await rejectionOf(verifyProtocolAuth(guest.email, created.key, 'mail'))).message).toContain(
                'Unauthorized',
            );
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
        const verifyApiKey = spyOn(auth.api, 'verifyApiKey');
        try {
            const user = await verifyProtocolAuth(ctx.alice.user.email, 'testpassword123', 'mail');
            expect(user.id).toBe(ctx.alice.user.id);
            expect(verifyApiKey).not.toHaveBeenCalled();
        } finally {
            verifyApiKey.mockRestore();
        }
    });

    test('accepts valid app password', async () => {
        const created = await auth.api.createApiKey({
            body: { name: 'test-app-password' },
            headers: {
                cookie: `better-auth.session_token=${ctx.alice.user.sessionToken}`,
            },
        });
        const user = await verifyProtocolAuth(ctx.alice.user.email, created.key, 'mail');
        expect(user.id).toBe(ctx.alice.user.id);
    });

    test('rejects app password for wrong user', async () => {
        const created = await auth.api.createApiKey({
            body: { name: 'test-wrong-user' },
            headers: {
                cookie: `better-auth.session_token=${ctx.alice.user.sessionToken}`,
            },
        });

        expect(await statusOf(verifyProtocolAuth(ctx.bob.user.email, created.key, 'mail'))).toBe(401);
    });

    test('internal auth endpoint accepts correct password', async () => {
        const res = await app.handle(
            new Request('http://localhost/internal/auth/verify', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    email: ctx.alice.user.email,
                    password: 'testpassword123',
                }),
            }),
        );
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ email: ctx.alice.user.email, home: `home/${ctx.alice.user.id}` });
    });

    test('internal auth endpoint rejects wrong password', async () => {
        const res = await app.handle(
            new Request('http://localhost/internal/auth/verify', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    email: ctx.alice.user.email,
                    password: 'wrongpassword',
                }),
            }),
        );
        expect(res.status).toBe(401);
    });

    test('CalDAV basic auth accepts correct password', async () => {
        const res = await app.handle(
            new Request('http://localhost/dav/', {
                method: 'PROPFIND',
                headers: {
                    Authorization: basicAuth(ctx.alice.user.email),
                    Depth: '0',
                },
            }),
        );
        expect(res.status).toBe(207);
    });

    test('CalDAV basic auth rejects wrong password', async () => {
        const res = await app.handle(
            new Request('http://localhost/dav/', {
                method: 'PROPFIND',
                headers: {
                    Authorization: basicAuth(ctx.alice.user.email, 'wrongpassword'),
                    Depth: '0',
                },
            }),
        );
        expect(res.status).toBe(401);
    });

    // A Basic header carries the credentials as UTF-8 bytes, as clients send them, and a JSON body as UTF-8 text.
    describe('a password with accents', () => {
        const email = `protocol-utf8-${crypto.randomUUID()}@test.eigen.is`;
        const password = 'wachtwoord-é-ü';

        beforeAll(async () => {
            await createTestUser(email, password, 'Protocol UTF-8');
        });

        test('signs in over DAV', async () => {
            const credentials = Buffer.from(`${email}:${password}`, 'utf8').toString('base64');
            const res = await app.handle(
                new Request('http://localhost/dav/', {
                    method: 'PROPFIND',
                    headers: { Authorization: `Basic ${credentials}`, Depth: '0' },
                }),
            );
            expect(res.status).toBe(207);
        });

        test('signs in over DAV when the client sends Latin-1 bytes', async () => {
            const credentials = Buffer.from(`${email}:${password}`, 'latin1').toString('base64');
            const res = await app.handle(
                new Request('http://localhost/dav/', {
                    method: 'PROPFIND',
                    headers: { Authorization: `Basic ${credentials}`, Depth: '0' },
                }),
            );
            expect(res.status).toBe(207);
        });

        test('signs in through the mail server check', async () => {
            const res = await app.handle(
                new Request('http://localhost/internal/auth/verify', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email, password }),
                }),
            );
            expect(res.status).toBe(200);
        });
    });

    // The mail server check serves IMAP and SMTP submission; the DAV servers sign in through authenticateBasic.
    describe('a member whose address this server does not host', () => {
        let jan: TestUser;

        beforeAll(async () => {
            const domain = `sso-${crypto.randomUUID()}.com`;
            await updateServerConfig({ memberDomains: { [domain]: true } });
            jan = await createTestUser(`jan@${domain}`, 'testpassword123', 'Jan Elsewhere');
        });

        test('is refused by the mail server check, even with the right password', async () => {
            const res = await app.handle(
                new Request('http://localhost/internal/auth/verify', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email: jan.email, password: 'testpassword123' }),
                }),
            );
            expect(res.status).toBe(403);
        });

        test('still signs in over DAV', async () => {
            const res = await app.handle(
                new Request('http://localhost/dav/', {
                    method: 'PROPFIND',
                    headers: { Authorization: basicAuth(jan.email), Depth: '0' },
                }),
            );
            expect(res.status).toBe(207);
        });
    });

    // Dovecot opens the Maildir after a login it was told is good, and its INBOX autocreate makes the missing
    // folders. So while a restore swaps the home's folder, or a deletion removes it, the check must not say yes.
    describe('the mail server check while the home is shut', () => {
        const email = `protocol-shut-home-${crypto.randomUUID()}@test.eigen.is`;
        const password = 'testpassword123';
        let owner: TestUser;
        let getHomeModule: typeof import('../../lib/home/get-home');

        beforeAll(async () => {
            owner = await createTestUser(email, password, 'Protocol Shut Home');
            getHomeModule = await import('../../lib/home/get-home');
        });

        async function verify(withPassword: string): Promise<number> {
            const res = await app.handle(
                new Request('http://localhost/internal/auth/verify', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email, password: withPassword }),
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

    // -- 2FA hard-gate: primary password must never bypass 2FA over protocol auth --

    describe('2FA-enabled accounts', () => {
        const email = `twofa-protocol-${crypto.randomUUID()}@test.eigen.is`;
        const primaryPassword = 'testpassword123';
        let userId: string;
        let appPassword: string;

        beforeAll(async () => {
            // Dedicated user so we never leak 2FA state into ctx.alice/ctx.bob.
            const { getUserByEmail } = await import('../../lib/user');
            const { user } = await import('../../../auth-schema');

            await auth.api.signUpEmail({ body: { email, password: primaryPassword, name: 'TwoFA User' } });

            // Mint the app password while 2FA is still off — createApiKey needs a live session.
            const signIn = await auth.api.signInEmail({
                returnHeaders: true,
                body: { email, password: primaryPassword },
            });
            const sessionToken = extractSessionToken(signIn.headers);
            const created = await auth.api.createApiKey({
                body: { name: 'twofa-app-password' },
                headers: { cookie: `better-auth.session_token=${sessionToken}` },
            });
            appPassword = created.key;

            const row = await getUserByEmail(email);
            userId = present(row, 'the new member').id;

            // Flip the real column true — reproduces the exact production end-state the gate keys on.
            await getAuthDrizzleDb().update(user).set({ twoFactorEnabled: true }).where(eq(user.id, userId));
        });

        test('rejects the primary password for a 2FA-enabled user (no bypass)', async () => {
            expect(await statusOf(verifyProtocolAuth(email, primaryPassword, 'mail'))).toBe(401);
        });

        test('still accepts an app password for a 2FA-enabled user', async () => {
            const u = await verifyProtocolAuth(email, appPassword, 'mail');
            expect(u.id).toBe(userId);
        });
    });

    // -- Brute-force throttling: count failures, clear on success --

    describe('brute-force throttling', () => {
        let restoreHashing = () => {};
        beforeEach(async () => {
            restoreHashing = await stubHashing();
        });
        afterEach(() => restoreHashing());

        test('every spelling of one address shares one count', async () => {
            const { email } = await freshMember();
            // Invisible soft hyphens, which take the address past its longest and leave the domain within it.
            const room = EMAIL_MAX_LENGTH - '@test.eigen.is'.length;
            const padded = [0, 1, 2, 3].map((less) => email + String.fromCharCode(0xad).repeat(room - less));
            const spellings = [email, `${email.toUpperCase()}.`, ...padded];
            for (let i = 0; i < 10; i++) {
                expect(
                    (await rejectionOf(verifyProtocolAuth(spellings[i % spellings.length], 'wrongpassword', 'mail')))
                        .message,
                ).toContain('Unauthorized');
            }
            for (const spelling of spellings) {
                expect((await rejectionOf(verifyProtocolAuth(spelling, 'testpassword123', 'mail'))).message).toContain(
                    'Too many failed',
                );
            }
        });

        test('a successful auth clears the failure counter', async () => {
            const { email } = await freshMember();
            // Nine failures — one short of the per-email threshold.
            for (let i = 0; i < 9; i++) {
                expect((await rejectionOf(verifyProtocolAuth(email, 'wrongpassword', 'mail'))).message).toContain(
                    'Unauthorized',
                );
            }
            // A correct primary password gets through and clears the counter. Without the clear,
            // the second wrong attempt below would be the eleventh failure → 429 instead of 401.
            await verifyProtocolAuth(email, 'testpassword123', 'mail');
            expect((await rejectionOf(verifyProtocolAuth(email, 'wrongpassword', 'mail'))).message).toContain(
                'Unauthorized',
            );
            expect((await rejectionOf(verifyProtocolAuth(email, 'wrongpassword', 'mail'))).message).toContain(
                'Unauthorized',
            );
        });

        test('a successful auth does NOT clear the per-IP failure counter', async () => {
            // 49 failures from one IP, each a distinct email so none hits the per-email cap — the
            // brute-force signal lands entirely on the IP bucket (cap 50).
            const ip = freshIp();
            for (let i = 0; i < 49; i++) {
                expect(
                    (
                        await rejectionOf(
                            verifyProtocolAuth(`spray-${i}-${ip}@test.eigen.is`, 'wrongpassword', 'mail', ip),
                        )
                    ).message,
                ).toContain('Unauthorized');
            }
            // A valid login from the same IP clears only the EMAIL bucket. If it also cleared the IP
            // bucket, a credentialed attacker could reset the per-IP guard between spray rounds.
            await verifyProtocolAuth(ctx.alice.user.email, 'testpassword123', 'mail', ip);
            // The 50th failure tips the IP bucket to the cap...
            expect(
                (await rejectionOf(verifyProtocolAuth(`spray-50-${ip}@test.eigen.is`, 'wrongpassword', 'mail', ip)))
                    .message,
            ).toContain('Unauthorized');
            // ...so the next attempt from that IP is refused before any credential work, fresh email or not.
            expect(
                (await rejectionOf(verifyProtocolAuth(`spray-51-${ip}@test.eigen.is`, 'wrongpassword', 'mail', ip)))
                    .message,
            ).toContain('Too many failed');
        });

        // The SASL path (postfix → dovecot → eigen-checkpassword → /internal/auth/verify) forwards
        // dovecot's `TCPREMOTEIP`, so a botnet spraying one submission port lands on the per-IP
        // bucket. Whether the shell script actually sends it is probe 11 of test-mail-hardening.sh.
        test('the internal verify endpoint threads its ip into the per-IP bucket', async () => {
            const attackerIp = freshIp();
            const verify = (email: string, password: string, ip?: string) =>
                app.handle(
                    new Request('http://localhost/internal/auth/verify', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ email, password, ...(ip ? { ip } : {}) }),
                    }),
                );

            // 50 failures from one IP, each a distinct email so none hits the per-email cap.
            for (let i = 0; i < 50; i++) {
                const res = await verify(`sasl-spray-${i}-${attackerIp}@test.eigen.is`, 'wrongpassword', attackerIp);
                expect(res.status).toBe(401);
            }
            // The IP bucket is at its cap: the next attempt from that IP is refused before any
            // credential work, fresh email or not.
            const throttled = await verify(`sasl-spray-50-${attackerIp}@test.eigen.is`, 'wrongpassword', attackerIp);
            expect(throttled.status).toBe(429);

            // A different client IP is unaffected — the lockout is keyed on the flooding source.
            const other = await verify(ctx.alice.user.email, 'testpassword123', freshIp());
            expect(other.status).toBe(200);
        });

        test('a valid app password is accepted even when the email failure bucket is saturated', async () => {
            const member = await freshMember();
            const email = member.email;
            const created = await auth.api.createApiKey({
                body: { name: 'saturation-app-password' },
                headers: { cookie: `better-auth.session_token=${member.sessionToken}` },
            });
            const appPassword = created.key;

            // Saturate the email bucket: the primary-password path is now refused with 429.
            for (let i = 0; i < 10; i++) {
                expect((await rejectionOf(verifyProtocolAuth(email, 'wrongpassword', 'mail'))).message).toContain(
                    'Unauthorized',
                );
            }
            expect((await rejectionOf(verifyProtocolAuth(email, 'wrongpassword', 'mail'))).message).toContain(
                'Too many failed',
            );

            // The app password is checked before the limiter, so a valid credential still gets through.
            const u = await verifyProtocolAuth(email, appPassword, 'mail');
            expect(u.id).toBe(member.id);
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

        test('a wrong password over mail writes one failed line with the account and the IP', async () => {
            const member = await freshMember();
            const before = securityLogLines().length;
            expect((await mailLogin(member.email, 'wrongpassword', '198.51.100.21')).status).toBe(401);
            expect(securityLogLinesSince(before, { who: member.id })).toEqual([
                expect.objectContaining({
                    kind: 'sign-in',
                    via: 'mail',
                    outcome: 'failed',
                    reason: 'wrong-password',
                    who: member.id,
                    ip: '198.51.100.21',
                }),
            ]);
        });

        test('a wrong password over DAV writes via dav', async () => {
            const member = await freshMember();
            const before = securityLogLines().length;
            expect((await davLogin(member.email, 'wrongpassword', '198.51.100.22')).status).toBe(401);
            expect(securityLogLinesSince(before, { who: member.id })).toEqual([
                expect.objectContaining({ via: 'dav', reason: 'wrong-password', who: member.id, ip: '198.51.100.22' }),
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

        test("a deactivated account's right password reads deactivated and names the account", async () => {
            const member = await freshMember();
            setDeactivatedAt(member.id, new Date());
            const before = securityLogLines().length;
            expect((await mailLogin(member.email, 'testpassword123', '198.51.100.28')).status).toBe(401);
            expect(securityLogLinesSince(before, { ip: '198.51.100.28' })).toEqual([
                expect.objectContaining({ via: 'mail', reason: 'deactivated', who: member.id }),
            ]);
        });

        test('the account password of a 2FA account reads app-password-needed', async () => {
            const member = await freshMember();
            const { user } = await import('../../../auth-schema');
            getAuthDrizzleDb().update(user).set({ twoFactorEnabled: true }).where(eq(user.id, member.id)).run();
            const before = securityLogLines().length;
            expect((await mailLogin(member.email, 'testpassword123')).status).toBe(401);
            expect(securityLogLinesSince(before, { who: member.id })).toEqual([
                expect.objectContaining({ reason: 'app-password-needed', who: member.id, ip: null }),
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
            const restoreHashing = await stubHashing();
            try {
                const ip = freshIp();
                for (let i = 0; i < 10; i++) await mailLogin(member.email, 'wrongpassword', ip);
                const before = securityLogLines().length;
                expect((await mailLogin(member.email, 'wrongpassword', ip)).status).toBe(429);
                expect((await davLogin(ctx.alice.user.email, 'testpassword123', '198.51.100.27')).status).toBe(207);
                expect(securityLogLinesSince(before, { who: member.id })).toEqual([]);
                expect(securityLogLinesSince(before, { ip: '198.51.100.27' })).toEqual([]);
            } finally {
                restoreHashing();
            }
        });
    });
});
