// The small helpers any API test file may want without booting the app, as a unit test of a parser does: eventually,
// the one poll for work that lands after a call answers, such as a cross-home fan-out or a storage upload; present and
// findOrFail for a value the test's own setup guarantees; and event-loop probes such as countLoopTurns. It imports
// nothing, so a file that needs only these loads in milliseconds.

// A value the test's own setup guarantees, such as a row it just wrote; throws naming `what` when it is missing.
export function present<T>(value: T | null | undefined, what: string): T {
    if (value === null || value === undefined) throw new Error(`Expected ${what}`);
    return value;
}

export function findOrFail<T>(arr: T[], pred: (t: T) => boolean, msg?: string): T {
    const result = arr.find(pred);
    if (result === undefined) throw new Error(msg ?? 'Item not found in array');
    return result;
}

// A cross-home fan-out (an invitation, a share) lands a moment after the call that triggered it answers: the receiving
// Home writes its own file. So does background work, such as a preview regeneration served stale. Poll for what it
// promises rather than reading once or sleeping a guess; work that spawns a child (a document transform) gets a longer
// budget, and `diagnostics`, such as the child's log, goes into the error. A read that costs a request of a child's
// rate limit asks less often. `read` answers undefined or false while the work has not landed.
export async function eventually<T>(
    read: () => T | false | undefined | Promise<T | false | undefined>,
    what = 'the expected state',
    timeoutMs = 2_000,
    diagnostics?: () => string,
    intervalMs = 20,
): Promise<T> {
    // A timer, not a clock read: a test may hold Date still with setSystemTime while it waits.
    let expired = false;
    const deadline = setTimeout(() => {
        expired = true;
    }, timeoutMs);
    try {
        for (;;) {
            const found = await read();
            if (found !== undefined && found !== false) return found;
            if (expired) break;
            await new Promise((resolve) => setTimeout(resolve, intervalMs));
        }
    } finally {
        clearTimeout(deadline);
    }
    throw new Error(`Timed out after ${timeoutMs}ms waiting for ${what}${diagnostics ? `:\n${diagnostics()}` : ''}`);
}

// Counts event-loop turns with a setImmediate chain rather than time, so a slow disk or a busy machine changes nothing.
export function countLoopTurns(): { read: () => number; stop: () => void } {
    let turns = 0;
    let running = true;
    const turn = () => {
        if (!running) return;
        turns++;
        setImmediate(turn);
    };
    setImmediate(turn);
    return {
        read: () => turns,
        stop: () => {
            running = false;
        },
    };
}

// The longest wait between two event-loop turns so far, the one still open included, from a setImmediate chain.
export function longestLoopGap(): { read: () => number; stop: () => void } {
    let longest = 0;
    let lastTurnAt = performance.now();
    let running = true;
    const turn = () => {
        if (!running) return;
        const now = performance.now();
        longest = Math.max(longest, now - lastTurnAt);
        lastTurnAt = now;
        setImmediate(turn);
    };
    setImmediate(turn);
    return {
        read: () => Math.max(longest, performance.now() - lastTurnAt),
        stop: () => {
            running = false;
        },
    };
}
