// The limit on failed sign-ins over the mail and DAV protocols. verifyProtocolAuth checks passwords itself, outside
// better-auth's HTTP rate limit, so without this the protocol servers would take unlimited password guesses. Only
// failures count, per email in any spelling and per IP, over a 15-minute window, because protocol clients sign in again
// on every poll and a limit on every attempt would lock out busy clients and offices behind one address.

import { cleanAddress } from '@workspace/lib/validation';
import { ApiError } from '../core/errors';
import { WindowLimiter } from '../core/window-limiter';

const WINDOW_MS = 15 * 60 * 1000;
const emailFailures = new WindowLimiter(WINDOW_MS, 10);
const ipFailures = new WindowLimiter(WINDOW_MS, 50);

// Called before any password work, so a full bucket costs no hash.
export function checkProtocolAuthLimit(email: string, ip?: string): void {
    if (emailFailures.isFull(cleanAddress(email)) || (ip && ipFailures.isFull(ip))) {
        throw new ApiError(429, 'Too many failed authentication attempts — try again later');
    }
}

export function recordProtocolAuthFailure(email: string, ip?: string): void {
    emailFailures.record(cleanAddress(email));
    if (ip) ipFailures.record(ip);
}

// Never the IP's, or one valid account could reset the count for guesses across many emails.
export function clearProtocolAuthFailures(email: string): void {
    emailFailures.release(cleanAddress(email));
}
