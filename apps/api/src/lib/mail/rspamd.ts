// Teaches rspamd, the spam filter beside the mail server, what a user said about a message: Report spam learns it as
// spam, Not spam as ham. A mail move that carries the user's intent calls it after the move is done, and nothing
// waits for it, so a filter that is down or refuses costs a log line and never a user's action.

import type { SpamTraining } from '@workspace/lib/types/mail';
import { isSpamFilterEnabled } from '../config/env';

// rspamd's controller, by its compose service name on the network the API shares with it.
const CONTROLLER = 'http://rspamd:11334';
const LEARN_TIMEOUT_MS = 10_000;

export async function learn(message: ArrayBuffer, as: SpamTraining): Promise<void> {
    if (!isSpamFilterEnabled()) return;
    try {
        const res = await fetch(`${CONTROLLER}/learn${as}`, {
            method: 'POST',
            headers: { Password: process.env['RSPAMD_PASSWORD'] ?? '' },
            body: message,
            signal: AbortSignal.timeout(LEARN_TIMEOUT_MS),
        });
        // 208 is a message it learned before. 204 is one it would not learn, such as too short or already sure of.
        if (res.status === 204) console.info(`rspamd: did not learn a message as ${as}: ${await res.text()}`);
        else if (!res.ok)
            console.error(`rspamd: learning a message as ${as} failed: ${res.status} ${await res.text()}`);
    } catch (error) {
        console.error(`rspamd: learning a message as ${as} failed:`, error);
    }
}
