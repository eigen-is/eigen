// The limits on guest sign-in codes. Asking for a code costs a slot per email and per IP for an hour, so open
// signup cannot be used to mail codes to anyone without end, and each code gets a fixed number of guesses. A
// successful sign-in hands its email's slots back. The state lives in this process, which is enough while Eigen runs
// one API process.

import { ApiError } from '../core/errors';
import { WindowLimiter } from '../core/window-limiter';

const WINDOW_MS = 60 * 60 * 1000;
export const MAX_OTP_REQUESTS_PER_EMAIL = 10;
export const MAX_OTP_REQUESTS_PER_IP = 100;
export const MAX_OTP_GUESSES = 10;

const emailRequests = new WindowLimiter(WINDOW_MS, MAX_OTP_REQUESTS_PER_EMAIL);
const ipRequests = new WindowLimiter(WINDOW_MS, MAX_OTP_REQUESTS_PER_IP);
// The window outlasts a code, and a new code resets its email, so the count is per code.
const guesses = new WindowLimiter(WINDOW_MS, MAX_OTP_GUESSES);

export function checkOtpRateLimit(email: string, ip: string): void {
    const emailKey = email.toLowerCase();
    if (emailRequests.isFull(emailKey)) throw new ApiError(429, 'Too many requests for this email — try again later');
    if (ipRequests.isFull(ip)) throw new ApiError(429, 'Too many requests from this network — try again later');
    emailRequests.record(emailKey);
    ipRequests.record(ip);
}

// A verified sign-in proves the mailbox, so the requests that led to it stop counting.
export function refundOtpRequests(email: string): void {
    emailRequests.release(email.toLowerCase());
}

// Counts one guess against the email's live code; false once the code is out of guesses.
export function countOtpGuess(email: string): boolean {
    return guesses.take(email.toLowerCase());
}

export function resetOtpGuesses(email: string): void {
    guesses.release(email.toLowerCase());
}
