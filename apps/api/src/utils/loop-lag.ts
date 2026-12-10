// Watches the API's event loop for blocks. A timer that should fire every 20 ms logs how late it fired, when that is
// over 50 ms, with the label of the last work that started, such as a request, a collab frame or a fold, so a blocked
// loop can be told apart from a slow await. The server starts it once at boot; that work sets the label as it starts.

const TICK_MS = 20;
const LAG_THRESHOLD_MS = 50;
const LOG_INTERVAL_MS = 1000;

let lastLabel = 'boot';

export function setLoopLabel(label: string): void {
    lastLabel = label;
}

// Unref'd, so it never keeps the process alive. A coarser tick would read a 150 ms block as less.
export function startLoopLagSampler(): void {
    const reporter = new LagReporter();
    let previous = performance.now();
    setInterval(() => {
        const now = performance.now();
        const line = reporter.observe(now - previous - TICK_MS, now, lastLabel);
        if (line) console.warn(line);
        previous = now;
    }, TICK_MS).unref();
}

// One line a second at most; the worst lag held back meanwhile goes out with the next one.
export class LagReporter {
    private worstMs = 0;
    private worstLabel = '';
    private loggedAt = Number.NEGATIVE_INFINITY;

    public observe(lagMs: number, nowMs: number, label: string): string | undefined {
        if (lagMs > LAG_THRESHOLD_MS && lagMs > this.worstMs) {
            this.worstMs = lagMs;
            this.worstLabel = label;
        }
        if (this.worstMs === 0 || nowMs - this.loggedAt < LOG_INTERVAL_MS) return undefined;
        const line = `[loop] lag=${Math.round(this.worstMs)}ms last=${this.worstLabel}`;
        this.worstMs = 0;
        this.loggedAt = nowMs;
        return line;
    }
}
