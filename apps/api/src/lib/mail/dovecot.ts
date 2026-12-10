// Ends a person's open IMAP sessions through Dovecot's doveadm HTTP API. Dovecot checks a password only at login, so a
// mail app on IDLE would keep reading after a sign-out, a new password or a deleted app password; the app that
// reconnects meets the new state. The code that ends access awaits it after the change, and a Dovecot that is down or
// refuses costs a log line, never the caller's action. Without a key, such as in a dev clone with no Dovecot, it sends
// nothing.

import { isRecord } from '@workspace/lib/guards';
import { parseJson } from '@workspace/lib/validation';
import { isMailEnabled } from '../config/env';
import type { User } from '../user';

// doveadm's HTTP API, by its compose service name on the network the API shares with Dovecot.
const DOVEADM = 'http://dovecot:8080/doveadm/v1';
const KICK_TIMEOUT_MS = 5_000;
// doveadm's exit code for a user without a session, which is what most kicks find.
const NO_SESSION_EXIT_CODE = 68;

export async function kickImap(user: User): Promise<void> {
    const key = process.env['DOVEADM_API_KEY'];
    if (!isMailEnabled() || !key) return;
    try {
        const res = await fetch(DOVEADM, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `X-Dovecot-API ${Buffer.from(key).toString('base64')}`,
            },
            // Dovecot names a session by the lower-cased login, and a stored address may keep upper case.
            body: JSON.stringify([['kick', { mask: user.email.toLowerCase() }, 'kick']]),
            signal: AbortSignal.timeout(KICK_TIMEOUT_MS),
        });
        const body = await res.text();
        if (!res.ok || !isKicked(parseJson(body))) {
            console.error(`dovecot: ending the IMAP sessions of user ${user.id} failed: ${res.status} ${body}`);
        }
    } catch (error) {
        console.error(`dovecot: ending the IMAP sessions of user ${user.id} failed:`, error);
    }
}

// doveadm answers each command with ["doveadmResponse", result, tag] or ["error", { exitCode }, tag].
function isKicked(reply: unknown): boolean {
    const answer: unknown = Array.isArray(reply) ? reply[0] : undefined;
    if (!Array.isArray(answer)) return false;
    const [type, result] = answer;
    return (
        type === 'doveadmResponse' ||
        (type === 'error' && isRecord(result) && result['exitCode'] === NO_SESSION_EXIT_CODE)
    );
}
