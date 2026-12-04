// Teaches rspamd, the spam filter beside the mail server, what a user said about a message: a move into Junk learns
// it as spam, a move from Junk to the inbox as ham. The mail move calls it after the move is done, and nothing waits
// for it, so a filter that is down or refuses costs a log line and never a user's action.

// rspamd's controller, by its compose service name on the network the API shares with it.
const CONTROLLER = 'http://rspamd:11334';
const LEARN_TIMEOUT_MS = 10_000;

export async function learn(message: ArrayBuffer, verdict: 'spam' | 'ham'): Promise<void> {
    try {
        const res = await fetch(`${CONTROLLER}/learn${verdict}`, {
            method: 'POST',
            headers: { Password: process.env['RSPAMD_PASSWORD'] ?? '' },
            body: message,
            signal: AbortSignal.timeout(LEARN_TIMEOUT_MS),
        });
        // 208 and 204 are ok: a message learned before, and one rspamd would not learn, such as one too short.
        if (!res.ok)
            console.error(`rspamd: learning a message as ${verdict} failed: ${res.status} ${await res.text()}`);
    } catch (error) {
        console.error(`rspamd: learning a message as ${verdict} failed:`, error);
    }
}
