// The limit on failed sign-ins over the mail and DAV protocols, which pass outside better-auth's HTTP rate limit. A good
// app password is taken before the limit, so the limit only answers a flood of refusals with 429 and keeps it out of the
// security log. Only failures count, per account and per IP, over a 15-minute window, because protocol clients sign in
// again on every poll. An account is the email a person signs in with, in any spelling, or the owner id of a team whose
// mailbox is opened. The refusals are counted for the monitor's metrics.

import type { ProtocolVia } from '@workspace/lib/types/security-log';
import { cleanAddress } from '@workspace/lib/validation';
import { ApiError } from '../core/errors';
import { WindowLimiter } from '../core/window-limiter';

const WINDOW_MS = 15 * 60 * 1000;
const accountFailures = new WindowLimiter(WINDOW_MS, 10);
const ipFailures = new WindowLimiter(WINDOW_MS, 50);
// Since this process started, as a Prometheus counter is: a restart starts it at zero.
const refusals: Record<ProtocolVia, number> = { mail: 0, dav: 0 };

export function checkProtocolAuthLimit(account: string, via: ProtocolVia, ip?: string): void {
    if (accountFailures.isFull(cleanAddress(account)) || (ip && ipFailures.isFull(ip))) {
        refusals[via] += 1;
        throw new ApiError(429, 'Too many failed authentication attempts — try again later');
    }
}

export function recordProtocolAuthFailure(account: string, ip?: string): void {
    accountFailures.record(cleanAddress(account));
    if (ip) ipFailures.record(ip);
}

export function getProtocolRefusals(): Readonly<Record<ProtocolVia, number>> {
    return refusals;
}
