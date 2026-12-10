import { base32 } from '@better-auth/utils/base32';
import { createOTP } from '@better-auth/utils/otp';
import { and, eq, like } from 'drizzle-orm';
import { twoFactor, user as userSchema, verification } from '../../auth-schema';
import { auth, getAuthDrizzleDb } from '../lib/auth/auth';
import type { TestUser } from './setup';

export const PASSWORD = 'testpassword123';

// 2FA on as better-auth's own setup leaves it: the flag, and a verified secret row.
export function turnOnTwoFactor(userId: string): void {
    const db = getAuthDrizzleDb();
    db.update(userSchema).set({ twoFactorEnabled: true }).where(eq(userSchema.id, userId)).run();
    db.insert(twoFactor)
        .values({ id: crypto.randomUUID(), secret: 'seeded', backupCodes: 'seeded', userId, verified: true })
        .run();
}

// 2FA off past better-auth, as an older release's disable left it in every browser but its own: trust rows stay.
export function turnOffTwoFactor(userId: string): void {
    const db = getAuthDrizzleDb();
    db.update(userSchema).set({ twoFactorEnabled: false }).where(eq(userSchema.id, userId)).run();
    db.delete(twoFactor).where(eq(twoFactor.userId, userId)).run();
}

// A row as better-auth writes it when someone ticks Trust this device.
export function trustDevice(userId: string): string {
    const identifier = `trust-device-${crypto.randomUUID()}`;
    const now = new Date();
    getAuthDrizzleDb()
        .insert(verification)
        .values({
            id: crypto.randomUUID(),
            identifier,
            value: userId,
            expiresAt: new Date(now.getTime() + 86_400_000),
            createdAt: now,
            updatedAt: now,
        })
        .run();
    return identifier;
}

export function trustedDevices(userId: string): string[] {
    return getAuthDrizzleDb()
        .select({ identifier: verification.identifier })
        .from(verification)
        .where(and(like(verification.identifier, 'trust-device-%'), eq(verification.value, userId)))
        .all()
        .map((row) => row.identifier);
}

export function twoFactorState(userId: string) {
    const db = getAuthDrizzleDb();
    return {
        enabled: db.select().from(userSchema).where(eq(userSchema.id, userId)).get()?.twoFactorEnabled,
        secrets: db.select().from(twoFactor).where(eq(twoFactor.userId, userId)).all().length,
    };
}

// A browser's cookies, kept as better-auth sets and clears them.
export type Browser = Map<string, string>;

export function cookiesOf(browser: Browser): Headers {
    return new Headers({ cookie: [...browser].map(([name, value]) => `${name}=${value}`).join('; ') });
}

export function signedInBrowser(user: TestUser): Browser {
    return new Map([['better-auth.session_token', user.sessionToken]]);
}

export function keepCookies(browser: Browser, headers: Headers): void {
    for (const cookie of headers.getSetCookie()) {
        const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(cookie) ?? [];
        if (value === '' || /max-age=0/i.test(cookie)) browser.delete(name);
        else browser.set(name, value);
    }
}

// Set up as Space does it: the secret from the QR code, then the authenticator's first code.
export async function setUpTotp(browser: Browser): Promise<Uint8Array> {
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
export async function signInTrusted(browser: Browser, email: string, secret: Uint8Array): Promise<void> {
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
export async function asksForCode(browser: Browser, email: string): Promise<boolean> {
    const signIn = await auth.api.signInEmail({
        body: { email, password: PASSWORD },
        headers: cookiesOf(browser),
        returnHeaders: true,
    });
    keepCookies(browser, signIn.headers);
    return 'twoFactorRedirect' in signIn.response && signIn.response.twoFactorRedirect === true;
}
