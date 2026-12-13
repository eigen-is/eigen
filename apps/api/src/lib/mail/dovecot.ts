// Ends open IMAP sessions through Dovecot's doveadm HTTP API, a person's or a team mailbox's. Dovecot checks a password
// only at login, so a mail app on IDLE would keep reading after a sign-out, a deleted app password or a member's
// leaving; the app that reconnects meets the new state. The code that ends access awaits it after the change, and a
// Dovecot that is down or refuses costs a log line, never the caller's action. It sends nothing without a key, such as
// in a dev clone with no Dovecot, or for an address with no mailbox here, such as a guest's.

import { isRecord } from '@workspace/lib/guards';
import { teamOwnerId } from '@workspace/lib/types/owner';
import { parseJson } from '@workspace/lib/validation';
import { isMailEnabled } from '../config/env';
import { isHostedAddress } from '../config/server-config';
import { getTeamAddress } from '../team/team-address';
import type { User } from '../user';
import { getMemberships } from '../user';

// doveadm's HTTP API, by its compose service name on the network the API shares with Dovecot.
const DOVEADM = 'http://dovecot:8080/doveadm/v1';
const KICK_TIMEOUT_MS = 5_000;
// doveadm's exit code for a user without a session, which is what most kicks find.
const NO_SESSION_EXIT_CODE = 68;

// The person's own sessions, and those of every team mailbox they are in: a team's sessions all carry its address, so
// the other members' apps are cut off too and sign in again.
export async function kickImap(user: User): Promise<void> {
    const { teamIds } = await getMemberships(user.id);
    await Promise.all([kickAddress(user.email, user.id), ...teamIds.map(kickTeam)]);
}

export async function kickTeam(teamId: string): Promise<void> {
    const { address, mailbox } = getTeamAddress(teamId);
    if (address && mailbox) await kickAddress(address, teamOwnerId(teamId));
}

// `ownerId` names the mailbox in the log, which never holds an address.
export async function kickAddress(address: string, ownerId: string): Promise<void> {
    const key = process.env['DOVEADM_API_KEY'];
    if (!isMailEnabled() || !key || !isHostedAddress(address)) return;
    try {
        const res = await fetch(DOVEADM, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `X-Dovecot-API ${Buffer.from(key).toString('base64')}`,
            },
            body: JSON.stringify([['kick', { mask: address }, 'kick']]),
            signal: AbortSignal.timeout(KICK_TIMEOUT_MS),
        });
        const body = await res.text();
        // doveadm answers each command with ["doveadmResponse", result, tag] or ["error", { exitCode }, tag].
        const reply = parseJson(body);
        const [type, result]: unknown[] = Array.isArray(reply) && Array.isArray(reply[0]) ? reply[0] : [];
        const kicked =
            type === 'doveadmResponse' ||
            (type === 'error' && isRecord(result) && result['exitCode'] === NO_SESSION_EXIT_CODE);
        if (!res.ok || !kicked) {
            console.error(`dovecot: ending the IMAP sessions of ${ownerId} failed: ${res.status} ${body}`);
        }
    } catch (error) {
        console.error(`dovecot: ending the IMAP sessions of ${ownerId} failed:`, error);
    }
}
