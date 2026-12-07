import { beforeAll, describe, expect, test } from 'bun:test';
import { base32 } from '@better-auth/utils/base32';
import { createOTP } from '@better-auth/utils/otp';
import { auth } from '../../lib/auth/auth';
import type { TestUser } from '../setup';
import { createTestUser, getTestContext, rejectionOf } from '../setup';
import { trustedDevices, twoFactorState } from '../two-factor-test-helpers';

const PASSWORD = 'testpassword123';

// A browser's cookies, kept as better-auth sets and clears them.
type Browser = Map<string, string>;

function keepCookies(browser: Browser, headers: Headers): void {
    for (const cookie of headers.getSetCookie()) {
        const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(cookie) ?? [];
        if (value === '' || /max-age=0/i.test(cookie)) browser.delete(name);
        else browser.set(name, value);
    }
}

function cookiesOf(browser: Browser): Headers {
    return new Headers({ cookie: [...browser].map(([name, value]) => `${name}=${value}`).join('; ') });
}

function signedInBrowser(user: TestUser): Browser {
    return new Map([['better-auth.session_token', user.sessionToken]]);
}

// Set up as Space does it: the secret from the QR code, then the authenticator's first code.
async function setUpTotp(browser: Browser): Promise<Uint8Array> {
    const enabled = await auth.api.enableTwoFactor({
        body: { password: PASSWORD },
        headers: cookiesOf(browser),
        returnHeaders: true,
    });
    keepCookies(browser, enabled.headers);
    if (enabled.response.method !== 'totp') throw new Error('expected a TOTP setup');
    const secret = base32.decode(new URL(enabled.response.totpURI).searchParams.get('secret') ?? '');
    const verified = await auth.api.verifyTOTP({
        body: { code: await createOTP(secret).totp() },
        headers: cookiesOf(browser),
        returnHeaders: true,
    });
    keepCookies(browser, verified.headers);
    return secret;
}

// A password sign-in in this browser, answering the code with Trust this device ticked.
async function signInTrusted(browser: Browser, email: string, secret: Uint8Array): Promise<void> {
    const signIn = await auth.api.signInEmail({ body: { email, password: PASSWORD }, returnHeaders: true });
    keepCookies(browser, signIn.headers);
    const verified = await auth.api.verifyTOTP({
        body: { code: await createOTP(secret).totp(), trustDevice: true },
        headers: cookiesOf(browser),
        returnHeaders: true,
    });
    keepCookies(browser, verified.headers);
}

// True when a password sign-in in this browser stops to ask for a code. A trusted sign-in renews the trust cookie.
async function asksForCode(browser: Browser, email: string): Promise<boolean> {
    const signIn = await auth.api.signInEmail({
        body: { email, password: PASSWORD },
        headers: cookiesOf(browser),
        returnHeaders: true,
    });
    keepCookies(browser, signIn.headers);
    return 'twoFactorRedirect' in signIn.response && signIn.response.twoFactorRedirect === true;
}

function address(local: string): string {
    return `${local}-${crypto.randomUUID().slice(0, 8)}@test.eigen.is`;
}

describe('turning 2FA off in Space', () => {
    beforeAll(async () => {
        await getTestContext();
    });

    test('forgets every trusted browser, so a fresh 2FA asks for the code everywhere', async () => {
        const dana = await createTestUser(address('dana'), PASSWORD, 'Dana');
        const desk = signedInBrowser(dana);
        const secret = await setUpTotp(desk);
        const laptop: Browser = new Map();
        await signInTrusted(laptop, dana.email, secret);
        expect(trustedDevices(dana.id)).toHaveLength(1);
        expect(await asksForCode(laptop, dana.email)).toBe(false);

        const disabled = await auth.api.disableTwoFactor({
            body: { password: PASSWORD },
            headers: cookiesOf(desk),
            returnHeaders: true,
        });
        keepCookies(desk, disabled.headers);
        expect(trustedDevices(dana.id)).toEqual([]);

        await setUpTotp(desk);
        expect(await asksForCode(laptop, dana.email)).toBe(true);
    });

    test('a wrong password changes nothing', async () => {
        const eli = await createTestUser(address('eli'), PASSWORD, 'Eli');
        const desk = signedInBrowser(eli);
        const secret = await setUpTotp(desk);
        await signInTrusted(new Map(), eli.email, secret);
        const trusted = trustedDevices(eli.id);
        expect(trusted).toHaveLength(1);

        const refused = await rejectionOf(
            auth.api.disableTwoFactor({ body: { password: 'wrong-password' }, headers: cookiesOf(desk) }),
        );
        expect(refused.message).toContain('Invalid password');
        expect(trustedDevices(eli.id)).toEqual(trusted);
        expect(twoFactorState(eli.id)).toEqual({ enabled: true, secrets: 1 });
    });
});
