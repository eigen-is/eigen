import { beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createOTP } from '@better-auth/utils/otp';
import { eq } from 'drizzle-orm';
import { twoFactor } from '../../../auth-schema';
import { app } from '../../app';
import { auth, getAuthDrizzleDb } from '../../lib/auth/auth';
import { getServerDataPath, SERVER_FILES } from '../../lib/config/paths';
import { securityLogLines, securityLogLinesSince, securityLogText } from '../security-log-test-helpers';
import type { TestUser } from '../setup';
import { createTestUser, ensureServer } from '../setup';
import type { Browser } from '../two-factor-test-helpers';
import {
    cookiesOf,
    keepCookies,
    PASSWORD,
    setUpTotp,
    signedInBrowser,
    signInTrusted,
} from '../two-factor-test-helpers';

const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';

// better-auth limits sign-ins and codes per IP, so every test comes from an address of its own.
function freshIp(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(3));
    return `10.${bytes[0]}.${bytes[1]}.${bytes[2]}`;
}

function post(path: string, body: object, ip: string, browser: Browser = new Map()): Promise<Response> {
    const headers = cookiesOf(browser);
    headers.set('Content-Type', 'application/json');
    headers.set('X-Real-IP', ip);
    headers.set('User-Agent', FIREFOX);
    return app.handle(
        new Request(`http://localhost/auth${path}`, { method: 'POST', headers, body: JSON.stringify(body) }),
    );
}

async function signIn(email: string, password: string, ip: string, browser: Browser = new Map()): Promise<Response> {
    const res = await post('/sign-in/email', { email, password }, ip, browser);
    keepCookies(browser, res.headers);
    return res;
}

function member(): Promise<TestUser> {
    return createTestUser(`web-${crypto.randomUUID()}@test.eigen.is`, PASSWORD, 'Web Member');
}

// A member with 2FA set up as Space does it, and the secret their authenticator holds.
async function twoFactorMember(): Promise<{ user: TestUser; signedIn: Browser; secret: Uint8Array }> {
    const user = await member();
    const signedIn = signedInBrowser(user);
    return { user, signedIn, secret: await setUpTotp(signedIn) };
}

describe('the security log of web sign-ins', () => {
    beforeAll(ensureServer);

    test('a password sign-in writes ok with the account, the IP and the browser', async () => {
        const user = await member();
        const ip = freshIp();
        const before = securityLogLines().length;
        expect((await signIn(user.email, PASSWORD, ip)).status).toBe(200);
        expect(securityLogLinesSince(before, { who: user.id })).toEqual([
            {
                at: expect.any(String),
                kind: 'sign-in',
                via: 'web',
                method: 'password',
                outcome: 'ok',
                who: user.id,
                ip,
                browser: FIREFOX,
            },
        ]);
    });

    test("a wrong password writes failed with better-auth's code and the account", async () => {
        const user = await member();
        const before = securityLogLines().length;
        expect((await signIn(user.email, 'not-the-password', freshIp())).status).toBe(401);
        expect(securityLogLinesSince(before, { who: user.id })).toEqual([
            expect.objectContaining({
                method: 'password',
                outcome: 'failed',
                reason: 'INVALID_EMAIL_OR_PASSWORD',
                who: user.id,
            }),
        ]);
    });

    test('a wrong password for an address no account has stores no address and no password', async () => {
        const email = `nobody-${crypto.randomUUID()}@test.eigen.is`;
        const password = `typed-${crypto.randomUUID()}`;
        const ip = freshIp();
        const before = securityLogLines().length;
        expect((await signIn(email, password, ip)).status).toBe(401);
        const [line] = securityLogLinesSince(before, { ip });
        expect(line).toMatchObject({ outcome: 'failed', reason: 'INVALID_EMAIL_OR_PASSWORD' });
        expect(line).not.toHaveProperty('who');
        expect(securityLogText()).not.toContain(email);
        expect(securityLogText()).not.toContain(password);
    });

    test('with 2FA the password writes code-needed, a wrong code failed with the account, the right code ok with totp', async () => {
        const { user, secret } = await twoFactorMember();
        const ip = freshIp();
        const browser: Browser = new Map();
        const before = securityLogLines().length;
        expect(await (await signIn(user.email, PASSWORD, ip, browser)).json()).toMatchObject({
            twoFactorRedirect: true,
        });
        expect((await post('/two-factor/verify-totp', { code: '000000' }, ip, browser)).status).toBe(401);
        const right = await post('/two-factor/verify-totp', { code: await createOTP(secret).totp() }, ip, browser);
        expect(right.status).toBe(200);
        expect(securityLogLinesSince(before, { who: user.id })).toEqual([
            expect.objectContaining({ method: 'password', outcome: 'code-needed', who: user.id, ip }),
            expect.objectContaining({ method: 'totp', outcome: 'failed', reason: 'INVALID_CODE', who: user.id }),
            expect.objectContaining({ method: 'totp', outcome: 'ok', who: user.id, browser: FIREFOX }),
        ]);
    });

    test('a backup code writes ok with backup-code', async () => {
        const { user, signedIn } = await twoFactorMember();
        const { backupCodes } = await auth.api.generateBackupCodes({
            body: { password: PASSWORD },
            headers: cookiesOf(signedIn),
        });
        const ip = freshIp();
        const browser: Browser = new Map();
        await signIn(user.email, PASSWORD, ip, browser);
        const before = securityLogLines().length;
        expect((await post('/two-factor/verify-backup-code', { code: backupCodes[0] }, ip, browser)).status).toBe(200);
        expect(securityLogLinesSince(before, { who: user.id })).toEqual([
            expect.objectContaining({ method: 'backup-code', outcome: 'ok', who: user.id }),
        ]);
        expect(securityLogText()).not.toContain(String(backupCodes[0]));
    });

    test('a trusted browser skips the code and writes ok with trustedDevice', async () => {
        const { user, secret } = await twoFactorMember();
        const browser: Browser = new Map();
        await signInTrusted(browser, user.email, secret);
        const before = securityLogLines().length;
        expect(await (await signIn(user.email, PASSWORD, freshIp(), browser)).json()).not.toHaveProperty(
            'twoFactorRedirect',
        );
        expect(securityLogLinesSince(before, { who: user.id })).toEqual([
            expect.objectContaining({ method: 'password', outcome: 'ok', who: user.id, trustedDevice: true }),
        ]);
    });

    test('a sign-in through auth.api on the server writes no line', async () => {
        const user = await member();
        const before = securityLogLines().length;
        await auth.api.signInEmail({ body: { email: user.email, password: PASSWORD } });
        await auth.api.signInEmail({ body: { email: user.email, password: 'wrong-password' } }).catch(() => {});
        expect(securityLogLinesSince(before, { who: user.id })).toEqual([]);
    });

    test('a log that cannot be written does not fail the sign-in', async () => {
        const user = await member();
        const folder = getServerDataPath(SERVER_FILES.securityLog);
        const aside = `${folder}.aside-${crypto.randomUUID()}`;
        mkdirSync(folder, { recursive: true });
        renameSync(folder, aside);
        writeFileSync(folder, 'not a folder');
        try {
            expect((await signIn(user.email, PASSWORD, freshIp())).status).toBe(200);
            expect((await signIn(user.email, 'not-the-password', freshIp())).status).toBe(401);
        } finally {
            rmSync(folder);
            renameSync(aside, folder);
        }
    });

    test('too many wrong codes writes failed with TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE and no who', async () => {
        const { user } = await twoFactorMember();
        const ip = freshIp();
        const browser: Browser = new Map();
        await signIn(user.email, PASSWORD, ip, browser);
        for (let i = 0; i < 5; i++) await post('/two-factor/verify-totp', { code: '000000' }, ip, browser);
        const before = securityLogLines().length;
        expect((await post('/two-factor/verify-totp', { code: '000000' }, ip, browser)).status).toBe(400);
        const [line] = securityLogLinesSince(before, { ip });
        expect(line).toMatchObject({ method: 'totp', outcome: 'failed', reason: 'TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE' });
        expect(line).not.toHaveProperty('who');
    });

    test('a locked account writes failed with ACCOUNT_TEMPORARILY_LOCKED and the account', async () => {
        const { user, secret } = await twoFactorMember();
        const ip = freshIp();
        const browser: Browser = new Map();
        await signIn(user.email, PASSWORD, ip, browser);
        getAuthDrizzleDb()
            .update(twoFactor)
            .set({ lockedUntil: new Date(Date.now() + 600_000) })
            .where(eq(twoFactor.userId, user.id))
            .run();
        const before = securityLogLines().length;
        const code = await createOTP(secret).totp();
        expect((await post('/two-factor/verify-totp', { code }, ip, browser)).status).toBe(429);
        expect(securityLogLinesSince(before, { who: user.id })).toEqual([
            expect.objectContaining({ outcome: 'failed', reason: 'ACCOUNT_TEMPORARILY_LOCKED', who: user.id }),
        ]);
    });

    test('a backup code sent with a session writes no line', async () => {
        const { signedIn } = await twoFactorMember();
        const { backupCodes } = await auth.api.generateBackupCodes({
            body: { password: PASSWORD },
            headers: cookiesOf(signedIn),
        });
        const ip = freshIp();
        const before = securityLogLines().length;
        await post('/two-factor/verify-backup-code', { code: backupCodes[0] }, ip, signedIn);
        expect(securityLogLinesSince(before, { ip })).toEqual([]);
    });
});
