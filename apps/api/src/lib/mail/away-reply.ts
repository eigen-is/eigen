// A person's away reply: the automatic answer delivery sends to each sender's first mail while the person is away.
// The settings route stamps when the reply turned on here, since the reply counts mail only from then.

import type { AwayReply } from '@workspace/lib/types/settings';

// A reply that turns on, or an ended one saved again, starts anew: whoever wrote before gets the next reply too.
export function withAwayReplySince(stored: AwayReply | undefined, change: AwayReply, now: number): AwayReply {
    const running = stored?.on === true && (stored.end == null || stored.end > now);
    return (change.on ?? stored?.on) && !running ? { ...change, since: now } : change;
}
