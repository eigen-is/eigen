import { beforeAll, describe, expect, test } from 'bun:test';
import { base32 } from '@better-auth/utils/base32';
import { createOTP } from '@better-auth/utils/otp';
import { app } from '../../app';
import { securityLogLines, securityLogLinesSince, securityLogText } from '../security-log-test-helpers';
import type { TestUser } from '../setup';
import { createTestUser, ensureServer } from '../setup';
import type { Browser } from '../two-factor-test-helpers';
import { cookiesOf, keepCookies, PASSWORD, setUpTotp, signedInBrowser } from '../two-factor-test-helpers';

const BROWSER = 'Mozilla/5.0 (Macintosh) Safari/605.1.15';

function freshIp(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(3));
    return `10.${bytes[0]}.${bytes[1]}.${bytes[2]}`;
}

// A request from the person's own browser, which keeps the cookies better-auth sets.
async function send(browser: Browser, path: string, body: object, ip = freshIp()): Promise<Response> {
    const headers = cookiesOf(browser);
    headers.set('Content-Type', 'application/json');
    headers.set('X-Real-IP', ip);
    headers.set('User-Agent', BROWSER);
    const res = await app.handle(
        new Request(`http://localhost/auth${path}`, { method: 'POST', headers, body: JSON.stringify(body) }),
    );
    keepCookies(browser, res.headers);
    return res;
}

function member(): Promise<TestUser> {
    return createTestUser(`own-${crypto.randomUUID()}@test.eigen.is`, PASSWORD, 'Own Member');
}

describe("the security log of a person's own changes", () => {
    beforeAll(ensureServer);

    test('changing the password writes password with signedOutOthers', async () => {
        const user = await member();
        const ip = freshIp();
        const before = securityLogLines().length;
        const body = { currentPassword: PASSWORD, newPassword: 'a-new-password-1', revokeOtherSessions: true };
        expect((await send(signedInBrowser(user), '/change-password', body, ip)).status).toBe(200);
        expect(securityLogLinesSince(before, { who: user.id })).toEqual([
            {
                at: expect.any(String),
                kind: 'own-change',
                who: user.id,
                ip,
                browser: BROWSER,
                change: 'password',
                signedOutOthers: true,
            },
        ]);
        expect(securityLogText()).not.toContain('a-new-password-1');
    });

    test('turning 2FA on writes two-factor-on and no sign-in line, and a code with 2FA already on writes nothing', async () => {
        const user = await member();
        const browser = signedInBrowser(user);
        const ip = freshIp();
        const enabled = await send(browser, '/two-factor/enable', { password: PASSWORD }, ip);
        const { totpURI } = await enabled.json();
        const secret = base32.decode(new URL(totpURI).searchParams.get('secret') ?? '');
        const before = securityLogLines().length;
        for (let i = 0; i < 2; i++) {
            const code = await createOTP(secret).totp();
            expect((await send(browser, '/two-factor/verify-totp', { code }, ip)).status).toBe(200);
        }
        expect(securityLogLinesSince(before, { who: user.id })).toEqual([
            expect.objectContaining({ kind: 'own-change', who: user.id, change: 'two-factor-on' }),
        ]);
    });

    test('turning 2FA off writes two-factor-off', async () => {
        const user = await member();
        const browser = signedInBrowser(user);
        await setUpTotp(browser);
        const before = securityLogLines().length;
        expect((await send(browser, '/two-factor/disable', { password: PASSWORD })).status).toBe(200);
        expect(securityLogLinesSince(before, { who: user.id })).toEqual([
            expect.objectContaining({ kind: 'own-change', who: user.id, change: 'two-factor-off' }),
        ]);
    });

    test('new backup codes write backup-codes', async () => {
        const user = await member();
        const browser = signedInBrowser(user);
        await setUpTotp(browser);
        const before = securityLogLines().length;
        const res = await send(browser, '/two-factor/generate-backup-codes', { password: PASSWORD });
        const { backupCodes } = await res.json();
        expect(securityLogLinesSince(before, { who: user.id })).toEqual([
            expect.objectContaining({ kind: 'own-change', who: user.id, change: 'backup-codes' }),
        ]);
        expect(securityLogText()).not.toContain(String(backupCodes[0]));
    });

    test('creating, renaming and deleting an app password write their lines and never the key', async () => {
        const user = await member();
        const browser = signedInBrowser(user);
        const before = securityLogLines().length;
        const created = await (await send(browser, '/api-key/create', { name: 'Thunderbird' })).json();
        await send(browser, '/api-key/update', { keyId: created.id, name: 'Thunderbird at home' });
        await send(browser, '/api-key/delete', { keyId: created.id });
        expect(securityLogLinesSince(before, { who: user.id })).toEqual([
            expect.objectContaining({
                who: user.id,
                change: 'app-password-created',
                keyId: created.id,
                name: 'Thunderbird',
            }),
            expect.objectContaining({
                who: user.id,
                change: 'app-password-changed',
                keyId: created.id,
                turnedOff: false,
            }),
            expect.objectContaining({ who: user.id, change: 'app-password-deleted', keyId: created.id }),
        ]);
        expect(securityLogText()).not.toContain(created.key);
    });

    test('turning an app password off writes app-password-changed with turnedOff', async () => {
        const user = await member();
        const browser = signedInBrowser(user);
        const created = await (await send(browser, '/api-key/create', { name: 'Old phone' })).json();
        const before = securityLogLines().length;
        await send(browser, '/api-key/update', { keyId: created.id, enabled: false });
        expect(securityLogLinesSince(before, { who: user.id })).toEqual([
            expect.objectContaining({ change: 'app-password-changed', keyId: created.id, turnedOff: true }),
        ]);
    });

    test('a refused change, such as a wrong current password, writes nothing', async () => {
        const user = await member();
        const before = securityLogLines().length;
        const body = { currentPassword: 'not-the-password', newPassword: 'a-new-password-2' };
        expect((await send(signedInBrowser(user), '/change-password', body)).status).toBe(400);
        expect(securityLogLinesSince(before, { who: user.id })).toEqual([]);
    });
});
