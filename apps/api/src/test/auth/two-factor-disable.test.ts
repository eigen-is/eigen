import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { auth } from '../../lib/auth/auth';
import * as mailer from '../../lib/mailer/mailer';
import { rejectionOf } from '../rejection-test-helpers';
import type { TestUser } from '../setup';
import { createTestUser, getTestContext } from '../setup';
import type { Browser } from '../two-factor-test-helpers';
import {
    asksForCode,
    cookiesOf,
    keepCookies,
    PASSWORD,
    setUpTotp,
    signedInBrowser,
    signInTrusted,
    trustDevice,
    trustedDevices,
    turnOffTwoFactor,
    twoFactorState,
} from '../two-factor-test-helpers';

function address(local: string): string {
    return `${local}-${crypto.randomUUID().slice(0, 8)}@test.eigen.is`;
}

// 2FA on, and a second browser that ticked Trust this device.
async function trustedLaptop(user: TestUser): Promise<{ desk: Browser; laptop: Browser }> {
    const desk = signedInBrowser(user);
    const secret = await setUpTotp(desk);
    const laptop: Browser = new Map();
    await signInTrusted(laptop, user.email, secret);
    expect(trustedDevices(user.id)).toHaveLength(1);
    expect(await asksForCode(laptop, user.email)).toBe(false);
    return { desk, laptop };
}

describe('setting 2FA up again', () => {
    beforeAll(async () => {
        await getTestContext();
    });

    test('after turning it off in Space, the other browser asks for the code', async () => {
        const dana = await createTestUser(address('dana'), PASSWORD, 'Dana');
        const { desk, laptop } = await trustedLaptop(dana);

        const disabled = await auth.api.disableTwoFactor({
            body: { password: PASSWORD },
            headers: cookiesOf(desk),
            returnHeaders: true,
        });
        keepCookies(desk, disabled.headers);

        await setUpTotp(desk);
        expect(await asksForCode(laptop, dana.email)).toBe(true);
    });

    test("forgets every trust row left while 2FA was off, and only this person's", async () => {
        const eli = await createTestUser(address('eli'), PASSWORD, 'Eli');
        const { desk, laptop } = await trustedLaptop(eli);
        turnOffTwoFactor(eli.id);
        trustDevice(eli.id);
        const other = await createTestUser(address('otto'), PASSWORD, 'Otto');
        const othersDevice = trustDevice(other.id);
        expect(trustedDevices(eli.id)).toHaveLength(2);

        await setUpTotp(desk);
        expect(trustedDevices(eli.id)).toEqual([]);
        expect(trustedDevices(other.id)).toEqual([othersDevice]);
        expect(await asksForCode(laptop, eli.email)).toBe(true);
    });
});

describe('an emailed code as the second factor', () => {
    test('is refused, so a signed-in session cannot turn 2FA on without the password and an authenticator', async () => {
        await getTestContext();
        const sent = spyOn(mailer, 'sendMail').mockResolvedValue(true);
        try {
            const fay = await createTestUser(address('fay'), PASSWORD, 'Fay');
            const headers = cookiesOf(signedInBrowser(fay));
            const send = await rejectionOf(auth.api.sendTwoFactorOTP({ body: {}, headers }));
            expect(send.message).toBe("otp isn't configured");
            const enable = await rejectionOf(
                auth.api.enableTwoFactor({ body: { password: PASSWORD, method: 'otp' }, headers }),
            );
            expect(enable.message).toBe('OTP is not available');
            expect(sent).not.toHaveBeenCalled();
            expect(twoFactorState(fay.id)).toEqual({ enabled: false, secrets: 0 });
        } finally {
            sent.mockRestore();
        }
    });
});
