import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { DrivePath } from '@workspace/lib/types/drive';
import { eq, like } from 'drizzle-orm';
import { user as userSchema, verification as verificationSchema } from '../../../auth-schema';
import { auth, getAuthDrizzleDb } from '../../lib/auth/auth';
import { createGuestUser } from '../../lib/auth/guest-auth';
import { MAX_OTP_GUESSES, MAX_OTP_REQUESTS_PER_EMAIL } from '../../lib/auth/otp-rate-limit';
import { updateServerConfig } from '../../lib/config/server-config';
import { updateServerSettings } from '../../lib/config/server-settings';
import { getSharedDatabase } from '../../lib/drive/shared';
import { sharedPaths } from '../../lib/drive/shared-schema';
import { evictHome, getHome } from '../../lib/home/get-home';
import { getOrgRole, getUserByEmail } from '../../lib/user';
import { testRef } from '../reference-test-helpers';
import { securityLogLines, securityLogLinesSince, securityLogText } from '../security-log-test-helpers';
import type { TestContext } from '../setup';
import {
    assertJson,
    authedRequest,
    createTestGuest,
    extractSessionToken,
    getTestContext,
    hasSession,
    present,
} from '../setup';
import { setDeactivatedAt } from '../sso-test-helpers';

describe('Guest Auth', () => {
    let ctx: TestContext;
    let aliceRootId: string;

    beforeAll(async () => {
        ctx = await getTestContext();

        const rootRes = await authedRequest(ctx.alice.user.sessionToken, `/drive/${ctx.alice.user.id}/default/root`);
        const root = await assertJson<DrivePath>(rootRes);
        aliceRootId = root.id;
    });

    describe('signing in without a password', () => {
        const signIn = (userId: string) => auth.api.signInWithoutPassword({ body: { userId }, asResponse: true });
        // All but the cookie's value, which is the session's own.
        const cookieFlags = (res: Response) =>
            res.headers.getSetCookie().map((cookie) => cookie.replace(/=[^;]*/, '='));

        test('gives a guest the cookie a password sign-in gives, and dates the sign-in', async () => {
            const guest = await createGuestUser(`mint-${crypto.randomUUID()}@external.com`);
            const res = await signIn(guest.id);
            expect(res.status).toBe(200);
            expect(await hasSession(extractSessionToken(res.headers))).toBe(true);
            const row = getAuthDrizzleDb().select().from(userSchema).where(eq(userSchema.id, guest.id)).get();
            expect(row?.lastLoginAt).toBeInstanceOf(Date);

            const { email } = ctx.bob.user;
            const byPassword = await auth.api.signInEmail({
                body: { email, password: 'testpassword123' },
                asResponse: true,
            });
            expect(cookieFlags(res)).toEqual(cookieFlags(byPassword));
        });

        test('refuses a member and an id nobody has, with no cookie', async () => {
            for (const userId of [ctx.bob.user.id, crypto.randomUUID()]) {
                const res = await signIn(userId);
                expect(res.status).toBe(403);
                expect(res.headers.getSetCookie()).toEqual([]);
            }
        });

        test('refuses a deactivated guest, with no cookie', async () => {
            const guest = await createTestGuest('Refused Guest');
            setDeactivatedAt(guest.id, new Date());
            const res = await signIn(guest.id);
            expect(res.status).toBe(403);
            expect(res.headers.getSetCookie()).toEqual([]);
        });

        test('is no route', async () => {
            const { id } = await createTestGuest('Outside Caller');
            for (const path of ['/auth/sign-in-without-password', '/auth/signInWithoutPassword', '/auth/']) {
                const res = await ctx.app.handle(
                    new Request(`http://localhost${path}`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ userId: id }),
                    }),
                );
                expect({ path, status: res.status }).toEqual({ path, status: 404 });
            }
        });
    });

    describe('open signup setting', () => {
        afterAll(async () => {
            await updateServerSettings({ guests: { openSignup: true } });
        });

        test('open signup accepts unknown email', async () => {
            await updateServerSettings({ guests: { openSignup: true } });
            const res = await ctx.app.handle(
                new Request('http://localhost/guest-auth/request-otp', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email: `open-${crypto.randomUUID()}@example.com` }),
                }),
            );
            expect(res.status).toBe(200);
        });

        test('open signup refuses an address that is not valid, and makes no account', async () => {
            await updateServerSettings({ guests: { openSignup: true } });
            const res = await ctx.app.handle(
                new Request('http://localhost/guest-auth/request-otp', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email: 'jan@localhost' }),
                }),
            );
            expect(res.status).toBe(400);
            expect(await res.text()).toContain('Not a valid email address');
            const db = getAuthDrizzleDb();
            expect(
                db
                    .select()
                    .from(verificationSchema)
                    .where(eq(verificationSchema.identifier, 'guest-otp:jan@localhost'))
                    .get(),
            ).toBeUndefined();
            expect(db.select().from(userSchema).where(eq(userSchema.email, 'jan@localhost')).get()).toBeUndefined();
        });

        // The mailer folds a domain before it sends, so each of these reaches the member's own mailbox.
        test("open signup refuses a member's address in another spelling of its domain, and makes no code", async () => {
            await updateServerSettings({ guests: { openSignup: true } });
            const [name] = ctx.alice.user.email.split('@');
            for (const domain of ['test.eigen.is.', `test${String.fromCharCode(0x3002)}eigen.is`]) {
                const email = `${name}@${domain}`;
                const res = await ctx.app.handle(
                    new Request('http://localhost/guest-auth/request-otp', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ email }),
                    }),
                );
                expect({ email, status: res.status, body: await res.text() }).toEqual({
                    email,
                    status: 400,
                    body: 'This address signs in on the Sign in tab.',
                });
                const code = getAuthDrizzleDb()
                    .select()
                    .from(verificationSchema)
                    .where(eq(verificationSchema.identifier, `guest-otp:${ctx.alice.user.email}`))
                    .get();
                expect(code).toBeUndefined();
            }
        });

        test('closed signup rejects unknown email', async () => {
            await updateServerSettings({ guests: { openSignup: false } });
            const res = await ctx.app.handle(
                new Request('http://localhost/guest-auth/request-otp', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email: `closed-${crypto.randomUUID()}@example.com` }),
                }),
            );
            expect(res.status).toBe(400);
            expect(await res.text()).toContain('No shared resources found');
        });
    });

    test("request-otp sends a member's address to the Sign in tab", async () => {
        const res = await ctx.app.handle(
            new Request('http://localhost/guest-auth/request-otp', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email: ctx.alice.user.email }),
            }),
        );
        expect(res.status).toBe(400);
        const body = await res.text();
        expect(body).toBe('This address signs in on the Sign in tab.');
    });

    test('request-otp returns 429 after exceeding the per-email rate limit, whatever the spelling', async () => {
        const local = `rl-${crypto.randomUUID()}`;
        const email = `${local}@münchen.de`;
        const spellings = [email, `${local}@xn--mnchen-3ya.de`];
        for (let i = 0; i < MAX_OTP_REQUESTS_PER_EMAIL; i++) {
            const ok = await ctx.app.handle(
                new Request('http://localhost/guest-auth/request-otp', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email: spellings[i % 2] }),
                }),
            );
            expect(ok.status).toBe(200);
        }
        const res = await ctx.app.handle(
            new Request('http://localhost/guest-auth/request-otp', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email }),
            }),
        );
        expect(res.status).toBe(429);
        expect(await res.text()).toContain('Too many');
    });

    test('request-otp rejects an over-length email with 422', async () => {
        const res = await ctx.app.handle(
            new Request('http://localhost/guest-auth/request-otp', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email: `${'a'.repeat(300)}@example.com` }),
            }),
        );
        // maxLength violation → Elysia validation error, before the limiter keys a bucket by it.
        expect(res.status).toBe(422);
    });

    describe('request-otp and verify-otp flow', () => {
        const guestEmail = 'guest@external.com';

        beforeAll(async () => {
            // Create a folder and share it with the guest email so request-otp can succeed
            const folderRes = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/default/folder/${aliceRootId}`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ folderName: 'guest-shared' }),
                },
            );
            const folder = await assertJson<DrivePath>(folderRes);

            await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/default/path/${folder.id}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        add: [{ id: guestEmail, read: true, write: false }],
                    }),
                },
            );
        });

        test('request-otp succeeds for email with shares', async () => {
            const res = await ctx.app.handle(
                new Request('http://localhost/guest-auth/request-otp', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email: guestEmail }),
                }),
            );
            expect(res.status).toBe(200);
        });

        test('verify-otp rejects wrong code', async () => {
            const res = await ctx.app.handle(
                new Request('http://localhost/guest-auth/verify-otp', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email: guestEmail, otp: '000000' }),
                }),
            );
            expect(res.status).toBe(400);
        });
    });

    describe('Guest user route guards', () => {
        let guestUserId: string;
        let guestToken: string;

        beforeAll(async () => {
            ({ id: guestUserId, sessionToken: guestToken } = await createTestGuest('Guard Guest'));
        });

        test('guest cannot access mail routes', async () => {
            const res = await authedRequest(guestToken, `/mail/${guestUserId}/mailboxes`);
            expect(res.status).toBe(403);
        });

        test('guest cannot access contacts routes', async () => {
            const res = await authedRequest(guestToken, `/contacts/${guestUserId}/contacts`);
            expect(res.status).toBe(403);
        });

        test('guest cannot access calendar routes', async () => {
            const res = await authedRequest(guestToken, `/calendar/${guestUserId}/calendars`);
            expect(res.status).toBe(403);
        });

        // So no event ever names a guest's account as its creator: an event's creator is the member who saved it.
        test("guest cannot save an event, not even in a member's calendar", async () => {
            const res = await authedRequest(guestToken, `/calendar/${ctx.alice.user.id}/calendars/default/events`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    title: 'From a guest',
                    startTime: new Date('2026-12-01T10:00:00Z'),
                    endTime: new Date('2026-12-01T11:00:00Z'),
                    allDay: false,
                }),
            });
            expect(res.status).toBe(403);
        });

        test('guest cannot access space routes', async () => {
            const res = await authedRequest(guestToken, `/space/${guestUserId}/settings`);
            expect(res.status).toBe(403);
        });
    });

    describe('persistent share registry', () => {
        test('reconciliation does not consume registry entries', async () => {
            const { addRegistryEntry, getEntriesForTarget } = await import('../../lib/share/registry');
            const { reconcileShares } = await import('../../lib/share');
            const { getUserByEmail } = await import('../../lib/user/user');

            const guestEmail = `reg-keep-${crypto.randomUUID()}@example.com`;
            await addRegistryEntry(ctx.alice.user.id, testRef(guestEmail));
            expect(await getEntriesForTarget(guestEmail)).toContain(ctx.alice.user.id);

            await createGuestUser(guestEmail);
            const guestUser = await getUserByEmail(guestEmail);
            if (!guestUser) throw new Error('test setup');

            await reconcileShares(guestUser);

            expect(await getEntriesForTarget(guestEmail)).toContain(ctx.alice.user.id);
        });

        test('deleting a guest preserves registry entries', async () => {
            const { addRegistryEntry, getEntriesForTarget } = await import('../../lib/share/registry');

            const guestEmail = `reg-survive-${crypto.randomUUID()}@example.com`;
            await addRegistryEntry(ctx.alice.user.id, testRef(guestEmail));

            const created = await createGuestUser(guestEmail);

            const res = await authedRequest(ctx.alice.user.sessionToken, `/settings/user/${created.id}`, {
                method: 'DELETE',
            });
            expect(res.status).toBe(200);

            expect(await getEntriesForTarget(guestEmail)).toContain(ctx.alice.user.id);
        });
    });

    describe('full guest flow (request-otp → verify-otp → access)', () => {
        let folderId: string;
        const guestEmail = `flow-${crypto.randomUUID()}@external.com`;

        beforeAll(async () => {
            // Alice shares a folder with the guest email so request-otp can succeed.
            const folderRes = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/default/folder/${aliceRootId}`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ folderName: `flow-shared-${crypto.randomUUID()}` }),
                },
            );
            const folder = await assertJson<DrivePath>(folderRes);
            folderId = folder.id;

            await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/default/path/${folder.id}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ add: [{ id: guestEmail, read: true, write: false }] }),
                },
            );
        });

        async function requestOtpAndCapture(email: string, sentTo = email): Promise<string> {
            const mailer = await import('../../lib/mailer/mailer');
            const spy = spyOn(mailer, 'sendMail').mockResolvedValue(true);
            spy.mockClear();
            const res = await ctx.app.handle(
                new Request('http://localhost/guest-auth/request-otp', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email }),
                }),
            );
            expect(res.status).toBe(200);
            const otpCall = spy.mock.calls.find((c) => c[0].to.some((t) => t.address === sentTo));
            if (!otpCall) throw new Error('OTP email not sent');
            const text = otpCall[0].text;
            const match = text.match(/\b(\d{6})\b/);
            if (!match) throw new Error(`OTP not found in email body: ${text}`);
            spy.mockRestore();
            return match[1];
        }

        async function verifyOtp(email: string, otp: string): Promise<Response> {
            return ctx.app.handle(
                new Request('http://localhost/guest-auth/verify-otp', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email, otp }),
                }),
            );
        }

        function wrongCodeFor(otp: string): string {
            return otp === '000000' ? '111111' : '000000';
        }

        test('a wrong guess leaves the code usable', async () => {
            const email = `typo-${crypto.randomUUID()}@external.com`;
            const otp = await requestOtpAndCapture(email);
            const wrong = await verifyOtp(email, wrongCodeFor(otp));
            expect(wrong.status).toBe(400);
            const retry = await verifyOtp(email, otp);
            expect(retry.status).toBe(200);
        });

        test("a right code writes ok with guest-code and the guest's address", async () => {
            const email = `logged-${crypto.randomUUID()}@external.com`;
            const otp = await requestOtpAndCapture(email);
            const before = securityLogLines().length;
            expect((await verifyOtp(email, otp)).status).toBe(200);
            expect(securityLogLinesSince(before, { who: email })).toEqual([
                expect.objectContaining({
                    via: 'web',
                    method: 'guest-code',
                    outcome: 'ok',
                    who: email,
                    ip: '127.0.0.1',
                }),
            ]);
        });

        test('a wrong code writes failed with no address', async () => {
            const email = `logged-typo-${crypto.randomUUID()}@external.com`;
            const otp = await requestOtpAndCapture(email);
            const before = securityLogLines().length;
            expect((await verifyOtp(email, wrongCodeFor(otp))).status).toBe(400);
            const [line] = securityLogLinesSince(before, { method: 'guest-code', outcome: 'failed' });
            expect(line).toMatchObject({ method: 'guest-code', outcome: 'failed', reason: 'invalid-code' });
            expect(line).not.toHaveProperty('who');
            expect(securityLogText()).not.toContain(email);
        });

        test('a code asked for without one on file writes no line', async () => {
            const before = securityLogLines().length;
            expect((await verifyOtp(`never-${crypto.randomUUID()}@external.com`, '123456')).status).toBe(400);
            expect(securityLogLinesSince(before, { method: 'guest-code' })).toEqual([]);
        });

        test('a sign-in whose response is not ok writes no ok line', async () => {
            const guest = await createTestGuest('Logged Refused');
            setDeactivatedAt(guest.id, new Date());
            const otp = await requestOtpAndCapture(guest.email);
            const before = securityLogLines().length;
            expect((await verifyOtp(guest.email, otp)).status).toBe(403);
            expect(securityLogLinesSince(before, { method: 'guest-code' })).toEqual([]);
        });

        // better-auth's password sign-in takes none of these.
        test.each([
            ['zoe', 'münchen.de'],
            ['zoë', 'example.com'],
            ['a&b', 'example.com'],
        ])('%s@%s asks for a code and signs in', async (name, domain) => {
            const email = `${name}-${crypto.randomUUID()}@${domain}`;
            const res = await verifyOtp(email, await requestOtpAndCapture(email));
            expect(res.status).toBe(200);
            const guest = present(await getUserByEmail(email), 'the guest');
            expect(guest.email).toBe(email);
            const me = await authedRequest(extractSessionToken(res.headers), `/notifications/${guest.id}`);
            expect(me.status).toBe(200);
        });

        test('two spellings of one address are one guest, one code and one set of shares', async () => {
            const local = `zoe-${crypto.randomUUID()}`;
            const readable = `${local}@münchen.de`;
            const encoded = `${local}@xn--mnchen-3ya.de`;
            const shared = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/default/path/${folderId}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ add: [{ id: encoded, read: true, write: false }] }),
                },
            );
            expect(shared.status).toBe(200);

            const first = await verifyOtp(readable, await requestOtpAndCapture(encoded, readable));
            expect(first.status).toBe(200);
            const guest = present(await getUserByEmail(readable), 'the guest');
            const withMe = await authedRequest(extractSessionToken(first.headers), `/drive/${guest.id}/shared/with-me`);
            expect((await assertJson<DrivePath[]>(withMe)).map((path) => path.id)).toEqual([folderId]);

            expect((await verifyOtp(encoded, await requestOtpAndCapture(readable))).status).toBe(200);
            const accounts = getAuthDrizzleDb()
                .select()
                .from(userSchema)
                .where(like(userSchema.email, `${local}@%`));
            expect(accounts.all().map((account) => account.id)).toEqual([guest.id]);
        });

        test('a code asked for before its domain became a member domain makes no guest', async () => {
            const domain = `turned-${crypto.randomUUID()}.com`;
            const email = `late-${crypto.randomUUID()}@${domain}`;
            const otp = await requestOtpAndCapture(email);
            await updateServerConfig({ memberDomains: { [domain]: true } });
            expect((await verifyOtp(email, otp)).status).toBe(400);
            expect(await getUserByEmail(email)).toBeNull();
        });

        test('the code is burned once the guesses run out', async () => {
            const email = `brute-${crypto.randomUUID()}@external.com`;
            const otp = await requestOtpAndCapture(email);
            for (let i = 0; i < MAX_OTP_GUESSES; i++) {
                const wrong = await verifyOtp(email, wrongCodeFor(otp));
                expect(wrong.status).toBe(400);
            }
            const late = await verifyOtp(email, otp);
            expect(late.status).toBe(429);
            // The row is gone, so the code stays dead.
            const retry = await verifyOtp(email, otp);
            expect(retry.status).toBe(400);
        });

        // Ten wrong guesses, each a hash verify, plus a sign-in: past the 5 s default on a loaded machine.
        test('a fresh code gets a fresh set of guesses', async () => {
            const email = `again-${crypto.randomUUID()}@external.com`;
            const first = await requestOtpAndCapture(email);
            for (let i = 0; i < MAX_OTP_GUESSES; i++) {
                await verifyOtp(email, wrongCodeFor(first));
            }
            const second = await requestOtpAndCapture(email);
            const res = await verifyOtp(email, second);
            expect(res.status).toBe(200);
        }, 20_000);

        // Eleven full sign-ins, each a handful of password hashes: too close to the 5 s default.
        test('a successful sign-in does not count toward the request limit', async () => {
            const email = `regular-${crypto.randomUUID()}@external.com`;
            for (let i = 0; i < MAX_OTP_REQUESTS_PER_EMAIL + 1; i++) {
                const otp = await requestOtpAndCapture(email);
                const res = await verifyOtp(email, otp);
                expect(res.status).toBe(200);
            }
        }, 20_000);

        test('one code cannot mint two sessions', async () => {
            const email = `double-${crypto.randomUUID()}@external.com`;
            const otp = await requestOtpAndCapture(email);
            const results = await Promise.all([verifyOtp(email, otp), verifyOtp(email, otp)]);
            expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
        });

        test('end-to-end: guest can hit /events, /notifications, and sees shared item in /shared/with-me', async () => {
            const otp = await requestOtpAndCapture(guestEmail);
            const verifyRes = await verifyOtp(guestEmail, otp);
            expect(verifyRes.status).toBe(200);

            const guestUserRow = getAuthDrizzleDb()
                .select()
                .from(userSchema)
                .where(eq(userSchema.email, guestEmail))
                .get();
            if (!guestUserRow) throw new Error('guest user not created');
            const guestId = guestUserRow.id;

            // Guest ids are 32 alphanumeric characters, as parseOwnerId takes them.
            expect(guestId).toMatch(/^[0-9A-Za-z]{32}$/);

            // The sign-in org join must skip guests: a member row would put them in Admin → Users.
            expect(await getOrgRole(guestId)).toBeNull();

            const guestToken = extractSessionToken(verifyRes.headers);

            // /notifications must not 404 — getHome(guestId) needs parseOwnerId to accept the id.
            const notifRes = await authedRequest(guestToken, `/notifications/${guestId}`);
            expect(notifRes.status).toBe(200);

            // /events SSE — opens a long-lived stream; only assert headers came back as 200.
            // The body is consumed in the background by Elysia until the test exits.
            const sseRes = await authedRequest(guestToken, `/sse/${guestId}/events`);
            expect(sseRes.status).toBe(200);
            await sseRes.body?.cancel();

            // Shared folder must appear in /shared/with-me.
            const sharedRes = await authedRequest(guestToken, `/drive/${guestId}/shared/with-me`);
            const shared = await assertJson<DrivePath[]>(sharedRes);
            expect(shared.some((p) => p.id === folderId)).toBe(true);
        });

        test('reconciliation runs on second login too (recovery from any first-time failure)', async () => {
            // Fresh email so the second login below is the second OTP for THIS email.
            const email = `relogin-${crypto.randomUUID()}@external.com`;

            // Pre-share a different folder to this email.
            const folder2Res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/default/folder/${aliceRootId}`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ folderName: `relogin-${crypto.randomUUID()}` }),
                },
            );
            const folder2 = await assertJson<DrivePath>(folder2Res);
            await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/default/path/${folder2.id}/acl`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ add: [{ id: email, read: true, write: false }] }),
                },
            );

            // First login.
            const otp1 = await requestOtpAndCapture(email);
            const verify1 = await verifyOtp(email, otp1);
            expect(verify1.status).toBe(200);
            const guestId = present(await getUserByEmail(email), 'the guest').id;

            // A first sign-in that left the guest's shared_paths empty: the next sign-in reconciles them.
            const sharedDb = await getSharedDatabase(await getHome(guestId));
            sharedDb.delete(sharedPaths).run();

            // Second login.
            const otp2 = await requestOtpAndCapture(email);
            const verify2 = await verifyOtp(email, otp2);
            expect(verify2.status).toBe(200);

            const guestToken = extractSessionToken(verify2.headers);
            const sharedRes = await authedRequest(guestToken, `/drive/${guestId}/shared/with-me`);
            const shared = await assertJson<DrivePath[]>(sharedRes);
            expect(shared.some((p) => p.id === folder2.id)).toBe(true);
        });

        test('concurrent request-otp does not produce duplicate verification rows', async () => {
            const email = `race-${crypto.randomUUID()}@external.com`;
            await updateServerSettings({ guests: { openSignup: true } });

            // Concurrent requests for one address: a delete, then an insert, per request could leave several rows.
            await Promise.all(
                Array.from({ length: 5 }, () =>
                    ctx.app.handle(
                        new Request('http://localhost/guest-auth/request-otp', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ email }),
                        }),
                    ),
                ),
            );

            const rows = getAuthDrizzleDb()
                .select()
                .from(verificationSchema)
                .where(eq(verificationSchema.identifier, `guest-otp:${email}`))
                .all();
            expect(rows.length).toBe(1);
        });
    });

    describe('guest deletion', () => {
        test('deleting a guest user removes their data directory', async () => {
            const { existsSync } = await import('node:fs');
            const { getGuestHomePath } = await import('../../lib/config/paths');

            // Create a guest user with a home directory
            const guestEmail = 'delete-test-guest@external.com';
            const guestId = (await createGuestUser(guestEmail)).id;

            // Initialize GuestHome so the data directory is created
            const home = await getHome(guestId);
            expect(home).toBeTruthy();
            await evictHome(guestId);

            const guestDir = getGuestHomePath(guestId);
            expect(existsSync(guestDir)).toBe(true);

            // Delete the guest via the admin endpoint
            const res = await authedRequest(ctx.alice.user.sessionToken, `/settings/user/${guestId}`, {
                method: 'DELETE',
            });
            expect(res.status).toBe(200);

            expect(existsSync(guestDir)).toBe(false);
        });
    });
});
