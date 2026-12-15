import { describe, expect, setSystemTime, test } from 'bun:test';
import {
    checkOtpRateLimit,
    countOtpGuess,
    MAX_OTP_GUESSES,
    MAX_OTP_REQUESTS_PER_EMAIL,
    MAX_OTP_REQUESTS_PER_IP,
    refundOtpRequests,
    resetOtpGuesses,
} from '../../lib/auth/otp-rate-limit';

// The limiter's state lasts as long as the process, so every test counts on emails and IPs of its own.
function freshNames(): { at: string; ip: (n: number) => string } {
    const tag = crypto.randomUUID().slice(0, 8);
    return { at: `${tag}.example`, ip: (n) => `2001:db8:${tag.slice(0, 4)}:${tag.slice(4)}::${n}` };
}

describe('OTP rate limiter', () => {
    test('allows up to the per-email limit for one email', () => {
        const { at, ip } = freshNames();
        for (let i = 0; i < MAX_OTP_REQUESTS_PER_EMAIL; i++) {
            expect(() => checkOtpRateLimit(`a@${at}`, ip(1))).not.toThrow();
        }
    });

    test('rejects the request past the per-email limit', () => {
        const { at, ip } = freshNames();
        for (let i = 0; i < MAX_OTP_REQUESTS_PER_EMAIL; i++) {
            checkOtpRateLimit(`a@${at}`, ip(100 + i));
        }
        expect(() => checkOtpRateLimit(`a@${at}`, ip(1))).toThrow('Too many requests for this email — try again later');
    });

    test('allows different emails from the same IP up to the per-IP limit', () => {
        const { at, ip } = freshNames();
        for (let i = 0; i < MAX_OTP_REQUESTS_PER_IP; i++) {
            checkOtpRateLimit(`u${i}@${at}`, ip(1));
        }
        expect(() => checkOtpRateLimit(`one-more@${at}`, ip(1))).toThrow(
            'Too many requests from this network — try again later',
        );
    });

    test('different IPs are tracked independently', () => {
        const { at, ip } = freshNames();
        for (let i = 0; i < MAX_OTP_REQUESTS_PER_IP; i++) {
            checkOtpRateLimit(`u${i}@${at}`, ip(1));
        }
        expect(() => checkOtpRateLimit(`v@${at}`, ip(2))).not.toThrow();
    });

    test("a refund hands back the email and the slots it took from the network, not other emails'", () => {
        const { at, ip } = freshNames();
        const fromHere = MAX_OTP_REQUESTS_PER_EMAIL - 1;
        for (let i = 0; i < fromHere; i++) {
            checkOtpRateLimit(`a@${at}`, ip(1));
        }
        checkOtpRateLimit(`a@${at}`, ip(2));
        for (let i = 0; i < MAX_OTP_REQUESTS_PER_IP - fromHere; i++) {
            checkOtpRateLimit(`u${i}@${at}`, ip(1));
        }
        expect(() => checkOtpRateLimit(`late@${at}`, ip(1))).toThrow(/network/);
        expect(() => checkOtpRateLimit(`a@${at}`, ip(3))).toThrow(/email/);

        refundOtpRequests(`a@${at}`, ip(1));
        expect(() => checkOtpRateLimit(`a@${at}`, ip(3))).not.toThrow();
        for (let i = 0; i < fromHere; i++) {
            checkOtpRateLimit(`late${i}@${at}`, ip(1));
        }
        expect(() => checkOtpRateLimit(`later@${at}`, ip(1))).toThrow(/network/);
    });

    test('a refund keeps the network under its cap when strangers asked after the email', () => {
        const { at, ip } = freshNames();
        const start = Date.now();
        try {
            for (let i = 0; i < MAX_OTP_REQUESTS_PER_EMAIL; i++) checkOtpRateLimit(`a@${at}`, ip(1));
            setSystemTime(new Date(start + 59 * 60 * 1000));
            const strangers = MAX_OTP_REQUESTS_PER_IP - MAX_OTP_REQUESTS_PER_EMAIL;
            for (let i = 0; i < strangers; i++) checkOtpRateLimit(`u${i}@${at}`, ip(1));
            refundOtpRequests(`a@${at}`, ip(1));
            for (let i = 0; i < MAX_OTP_REQUESTS_PER_EMAIL; i++) checkOtpRateLimit(`v${i}@${at}`, ip(1));

            setSystemTime(new Date(start + 60 * 60 * 1000));
            expect(() => checkOtpRateLimit(`late@${at}`, ip(1))).toThrow(/network/);
        } finally {
            setSystemTime();
        }
    });

    // A spray of new addresses from new IPs, an hour apart in batches, must not leave a key behind for each.
    test('requests whose window has passed are forgotten', () => {
        Bun.gc(true);
        const before = process.memoryUsage().heapUsed;
        for (let batch = 0; batch < 50; batch++) {
            setSystemTime(new Date(Date.now() + 2 * 60 * 60 * 1000));
            for (let i = 0; i < 2000; i++) {
                checkOtpRateLimit(`s${batch}-${i}@t11.example`, `10.${batch}.${i >> 8}.${i & 255}`);
            }
        }
        setSystemTime();
        Bun.gc(true);
        expect(process.memoryUsage().heapUsed - before).toBeLessThan(10_000_000);
    });

    describe('guesses per code', () => {
        test('allows the full set of guesses, then refuses', () => {
            const { at } = freshNames();
            for (let i = 0; i < MAX_OTP_GUESSES; i++) {
                expect(countOtpGuess(`a@${at}`)).toBe(true);
            }
            expect(countOtpGuess(`a@${at}`)).toBe(false);
        });

        test('emails are counted independently', () => {
            const { at } = freshNames();
            for (let i = 0; i < MAX_OTP_GUESSES; i++) countOtpGuess(`a@${at}`);
            expect(countOtpGuess(`b@${at}`)).toBe(true);
        });

        test('a reset gives a new code its own guesses', () => {
            const { at } = freshNames();
            for (let i = 0; i <= MAX_OTP_GUESSES; i++) countOtpGuess(`a@${at}`);
            resetOtpGuesses(`a@${at}`);
            expect(countOtpGuess(`a@${at}`)).toBe(true);
        });
    });
});
