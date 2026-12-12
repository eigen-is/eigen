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
describe('OTP rate limiter', () => {
    test('allows up to the per-email limit for one email', () => {
        for (let i = 0; i < MAX_OTP_REQUESTS_PER_EMAIL; i++) {
            expect(() => checkOtpRateLimit('a@t1.example', '192.0.2.1')).not.toThrow();
        }
    });

    test('rejects the request past the per-email limit', () => {
        for (let i = 0; i < MAX_OTP_REQUESTS_PER_EMAIL; i++) {
            checkOtpRateLimit('a@t2.example', `198.51.2.${i}`);
        }
        expect(() => checkOtpRateLimit('a@t2.example', '203.0.113.2')).toThrow(/Too many/);
    });

    test('allows different emails from the same IP up to the per-IP limit', () => {
        for (let i = 0; i < MAX_OTP_REQUESTS_PER_IP; i++) {
            checkOtpRateLimit(`u${i}@t3.example`, '192.0.2.3');
        }
        expect(() => checkOtpRateLimit('one-more@t3.example', '192.0.2.3')).toThrow(/Too many/);
    });

    test('different IPs are tracked independently', () => {
        for (let i = 0; i < MAX_OTP_REQUESTS_PER_IP; i++) {
            checkOtpRateLimit(`u${i}@t4.example`, '192.0.2.4');
        }
        expect(() => checkOtpRateLimit('v@t4.example', '203.0.113.4')).not.toThrow();
    });

    test("a refund hands back the email and the slots it took from the network, not other emails'", () => {
        const fromHere = MAX_OTP_REQUESTS_PER_EMAIL - 1;
        for (let i = 0; i < fromHere; i++) {
            checkOtpRateLimit('a@t6.example', '192.0.2.6');
        }
        checkOtpRateLimit('a@t6.example', '203.0.113.6');
        for (let i = 0; i < MAX_OTP_REQUESTS_PER_IP - fromHere; i++) {
            checkOtpRateLimit(`u${i}@t6.example`, '192.0.2.6');
        }
        expect(() => checkOtpRateLimit('late@t6.example', '192.0.2.6')).toThrow(/network/);
        expect(() => checkOtpRateLimit('a@t6.example', '198.51.100.6')).toThrow(/email/);

        refundOtpRequests('a@t6.example', '192.0.2.6');
        expect(() => checkOtpRateLimit('a@t6.example', '198.51.100.6')).not.toThrow();
        for (let i = 0; i < fromHere; i++) {
            checkOtpRateLimit(`late${i}@t6.example`, '192.0.2.6');
        }
        expect(() => checkOtpRateLimit('later@t6.example', '192.0.2.6')).toThrow(/network/);
    });

    test('a refund keeps the network under its cap when strangers asked after the email', () => {
        const start = Date.now();
        try {
            for (let i = 0; i < MAX_OTP_REQUESTS_PER_EMAIL; i++) checkOtpRateLimit('a@t10.example', '192.0.2.10');
            setSystemTime(new Date(start + 59 * 60 * 1000));
            const strangers = MAX_OTP_REQUESTS_PER_IP - MAX_OTP_REQUESTS_PER_EMAIL;
            for (let i = 0; i < strangers; i++) checkOtpRateLimit(`u${i}@t10.example`, '192.0.2.10');
            refundOtpRequests('a@t10.example', '192.0.2.10');
            for (let i = 0; i < MAX_OTP_REQUESTS_PER_EMAIL; i++) checkOtpRateLimit(`v${i}@t10.example`, '192.0.2.10');

            setSystemTime(new Date(start + 60 * 60 * 1000));
            expect(() => checkOtpRateLimit('late@t10.example', '192.0.2.10')).toThrow(/network/);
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
            for (let i = 0; i < MAX_OTP_GUESSES; i++) {
                expect(countOtpGuess('a@t7.example')).toBe(true);
            }
            expect(countOtpGuess('a@t7.example')).toBe(false);
        });

        test('emails are counted independently', () => {
            for (let i = 0; i < MAX_OTP_GUESSES; i++) countOtpGuess('a@t8.example');
            expect(countOtpGuess('b@t8.example')).toBe(true);
        });

        test('a reset gives a new code its own guesses', () => {
            for (let i = 0; i <= MAX_OTP_GUESSES; i++) countOtpGuess('a@t9.example');
            resetOtpGuesses('a@t9.example');
            expect(countOtpGuess('a@t9.example')).toBe(true);
        });
    });
});
