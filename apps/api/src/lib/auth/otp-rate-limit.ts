// The limits on guest sign-in codes. Asking for a code costs a slot per email and per IP for an hour, so open
// signup cannot be used to mail codes to anyone without end, and each request brings a fixed number of guesses. A
// successful sign-in hands back its email's slots, and the network's slots of the codes that email asked for from
// there. The state lives in this process, which is enough while Eigen runs one API process.

import { ApiError } from '../core/errors';
import { WindowLimiter } from '../core/window-limiter';

const WINDOW_MS = 60 * 60 * 1000;
export const MAX_OTP_REQUESTS_PER_EMAIL = 10;
export const MAX_OTP_REQUESTS_PER_IP = 100;
export const MAX_OTP_GUESSES = 10;

const emailRequests = new WindowLimiter(WINDOW_MS, MAX_OTP_REQUESTS_PER_EMAIL);
const ipRequests = new WindowLimiter(WINDOW_MS, MAX_OTP_REQUESTS_PER_IP);
// Never checked, only counted: how many of an IP's hits a sign-in by one of its emails hands back.
const ipEmailRequests = new WindowLimiter(WINDOW_MS, MAX_OTP_REQUESTS_PER_EMAIL);
// A request starts both the count and the code's hour anew, so no guess ages out while its code lives.
const guesses = new WindowLimiter(WINDOW_MS, MAX_OTP_GUESSES);

export function checkOtpRateLimit(email: string, ip: string): void {
    if (emailRequests.isFull(email)) throw new ApiError(429, 'Too many requests for this email — try again later');
    if (ipRequests.isFull(ip)) throw new ApiError(429, 'Too many requests from this network — try again later');
    emailRequests.record(email);
    ipRequests.record(ip);
    ipEmailRequests.record(`${ip} ${email}`);
}

// A verified sign-in proves the mailbox, so the requests that led to it stop counting.
export function refundOtpRequests(email: string, ip: string): void {
    emailRequests.release(email);
    ipRequests.release(ip, ipEmailRequests.release(`${ip} ${email}`));
}

// Counts one guess against the email's live code; false once it is out of guesses.
export function countOtpGuess(email: string): boolean {
    return guesses.take(email);
}

export function resetOtpGuesses(email: string): void {
    guesses.release(email);
}
