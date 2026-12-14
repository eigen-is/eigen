// The limit on failed sign-ins over the mail and DAV protocols. Protocol auth checks passwords itself, outside
// better-auth's HTTP rate limit, so without this the protocol servers would take unlimited password guesses. Only
// failures count, per account and per IP, over a 15-minute window, because protocol clients sign in again on every
// poll and a limit on every attempt would lock out busy clients and offices behind one address. An account is the email
// a person signs in with, in any spelling, or the owner id of a team whose mailbox is opened.

import { cleanAddress } from '@workspace/lib/validation';
import { ApiError } from '../core/errors';
import { WindowLimiter } from '../core/window-limiter';

const WINDOW_MS = 15 * 60 * 1000;
const accountFailures = new WindowLimiter(WINDOW_MS, 10);
const ipFailures = new WindowLimiter(WINDOW_MS, 50);

// Called before any password work, so a full bucket costs no hash.
export function checkProtocolAuthLimit(account: string, ip?: string): void {
    if (accountFailures.isFull(cleanAddress(account)) || (ip && ipFailures.isFull(ip))) {
        throw new ApiError(429, 'Too many failed authentication attempts — try again later');
    }
}

export function recordProtocolAuthFailure(account: string, ip?: string): void {
    accountFailures.record(cleanAddress(account));
    if (ip) ipFailures.record(ip);
}

// A person's success clears their bucket, so a polling client never fills it. The IP's only ages out, or one valid
// account could reset the count for guesses across many accounts.
export function clearProtocolAuthFailures(account: string): void {
    accountFailures.release(cleanAddress(account));
}
