// A sliding window per key: a key is full once `max` of its hits fall inside the window. Process-local, fine while
// Eigen runs as one API process. Callers such as the protocol sign-in and OTP limits key it by address or account.
// A key drops its aged-out hits when touched, and once the limiter holds many keys a hit sweeps every aged-out one.

const SWEEP_ABOVE_KEYS = 2000;

export class WindowLimiter {
    private readonly hits = new Map<string, number[]>();
    // Twice the keys a sweep left, so a spray of fresh keys pays for a walk over them only now and then.
    private sweepAbove = SWEEP_ABOVE_KEYS;

    public constructor(
        private readonly windowMs: number,
        private readonly max: number,
    ) {}

    public isFull(key: string): boolean {
        return this.fresh(key, Date.now()).length >= this.max;
    }

    public record(key: string): void {
        const now = Date.now();
        this.hits.set(key, [...this.fresh(key, now), now]);
        if (this.hits.size <= this.sweepAbove) return;
        // Hits go in oldest-first, so the last one dates the whole key.
        for (const [k, times] of this.hits) if (now - times[times.length - 1] >= this.windowMs) this.hits.delete(k);
        this.sweepAbove = Math.max(SWEEP_ABOVE_KEYS, 2 * this.hits.size);
    }

    // Records a hit when the key has room; false when it is full.
    public take(key: string): boolean {
        if (this.isFull(key)) return false;
        this.record(key);
        return true;
    }

    // Takes back up to `count` of the key's hits, the newest first, and says how many it took.
    public release(key: string, count = Number.POSITIVE_INFINITY): number {
        const fresh = this.fresh(key, Date.now());
        const kept = fresh.slice(0, Math.max(0, fresh.length - count));
        if (kept.length > 0) this.hits.set(key, kept);
        else this.hits.delete(key);
        return fresh.length - kept.length;
    }

    private fresh(key: string, now: number): number[] {
        const fresh = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
        if (fresh.length > 0) this.hits.set(key, fresh);
        else this.hits.delete(key);
        return fresh;
    }
}
