// The soak's chaos while users work: MinIO paused now and then, after which the upload queues must drain, and
// eigen-api restarted gracefully or killed and started again, after which /health must answer. Each act opens a
// window the classes of lib.ts read, open until CHAOS_GRACE_S after the service is back, and leaves lines in
// chaos.jsonl. run.ts starts it beside the worker loops and stops it before the final check.

import { join } from 'node:path';
import type { PendingReport } from './drive-check';
import type { Run, Stack, Window, WindowKind } from './lib';
import { inContainer, jsonl, say, sh } from './lib';

const HEALTH_MAX_MS = 10 * 60_000;

export async function healthy(stack: Stack): Promise<boolean> {
    try {
        const response = await fetch(`${stack.base}/health`, { signal: AbortSignal.timeout(10_000) });
        return response.status === 200;
    } catch {
        return false;
    }
}

// Polls /health until it answers; false after 10 minutes.
export async function waitHealthy(stack: Stack): Promise<boolean> {
    const deadline = Date.now() + HEALTH_MAX_MS;
    while (Date.now() < deadline) {
        if (await healthy(stack)) return true;
        await Bun.sleep(1000);
    }
    return false;
}

// The pending uploads of every mount, and how many were enqueued at or before `since`.
export async function pendingUploads(stack: Stack, since: number): Promise<PendingReport[]> {
    const out = await inContainer(
        stack,
        join(import.meta.dir, 'drive-check.ts'),
        JSON.stringify({ mode: 'pending', root: '/app/data', since }),
    );
    return JSON.parse(out);
}

export function startChaos(run: Run, until: number): { stop: () => Promise<void> } {
    const { stack, knobs } = run;
    const file = join(run.dir, 'chaos.jsonl');
    let stopped = false;
    const event = (row: object) => jsonl(file, { t: Date.now(), ...row });

    const open = (kind: WindowKind): Window => {
        const window = { kind, start: Date.now(), end: Number.POSITIVE_INFINITY };
        run.windows.push(window);
        return window;
    };
    const close = (window: Window, at: number) => {
        window.end = at + knobs.chaosGraceS * 1000;
        event({ event: 'window', kind: window.kind, start: window.start, end: window.end });
    };
    // Sleeps in short steps, so a stop is not held up; false once stopped or past the end.
    const nap = async (ms: number): Promise<boolean> => {
        const end = Date.now() + ms;
        while (Date.now() < end) {
            if (stopped) return false;
            await Bun.sleep(Math.min(1000, end - Date.now()));
        }
        return !stopped;
    };

    async function drain(since: number): Promise<void> {
        const deadline = since + knobs.drainMaxS * 1000;
        let last: PendingReport[] | string = [];
        while (Date.now() < deadline) {
            try {
                last = await pendingUploads(stack, since);
                if (last.every((mount) => mount.older === 0)) {
                    event({ event: 'drained', ms: Date.now() - since });
                    return;
                }
            } catch (error) {
                last = String(error).slice(0, 300);
            }
            await Bun.sleep(5000);
        }
        event({
            event: 'drain-timeout',
            cls: 'FAIL_DRAIN',
            ms: Date.now() - since,
            detail: JSON.stringify(last).slice(0, 500),
        });
    }

    async function minioLoop(): Promise<void> {
        if (!(await nap((knobs.chaosEveryS * 1000) / 2))) return;
        while (Date.now() + knobs.chaosPauseS * 1000 < until) {
            const window = open('minio');
            const paused = await sh(['docker', 'pause', stack.minio]);
            if (paused.code !== 0) {
                event({ event: 'pause-failed', cls: 'FAIL_CHAOS', detail: paused.out });
                close(window, Date.now());
            } else {
                event({ event: 'pause', kind: 'minio' });
                say(`chaos: MinIO paused for ${knobs.chaosPauseS} s`);
                await nap(knobs.chaosPauseS * 1000);
                const resumed = await sh(['docker', 'unpause', stack.minio]);
                const at = Date.now();
                close(window, at);
                if (resumed.code !== 0) event({ event: 'unpause-failed', cls: 'FAIL_CHAOS', detail: resumed.out });
                else event({ event: 'unpause', kind: 'minio' });
                await drain(at);
            }
            if (!(await nap(knobs.chaosEveryS * 1000 - (Date.now() - window.start)))) return;
        }
    }

    async function apiLoop(): Promise<void> {
        if (knobs.apiChaosEveryS === 0) return;
        let kill = false;
        if (!(await nap((knobs.apiChaosEveryS * 1000) / 2))) return;
        while (Date.now() < until) {
            const kind = kill ? 'kill' : 'restart';
            const window = open(kind);
            const started = Date.now();
            say(`chaos: eigen-api ${kind}`);
            const acts = kill
                ? [
                      ['docker', 'kill', '-s', 'KILL', stack.api],
                      ['docker', 'start', stack.api],
                  ]
                : [['docker', 'restart', '-t', '90', stack.api]];
            let failed = '';
            for (const act of acts) {
                const done = await sh(act);
                if (done.code !== 0) failed ||= `${act.join(' ')}: ${done.out}`;
            }
            event({ event: kind, kind });
            if (failed) event({ event: `${kind}-failed`, cls: 'FAIL_CHAOS', detail: failed });
            if (await waitHealthy(stack)) event({ event: 'healthy', ms: Date.now() - started });
            else
                event({ event: 'unhealthy', cls: 'FAIL_CHAOS', detail: `no /health 200 in ${HEALTH_MAX_MS / 1000} s` });
            close(window, Date.now());
            kill = !kill;
            if (!(await nap(knobs.apiChaosEveryS * 1000 - (Date.now() - started)))) return;
        }
    }

    const loops = Promise.all([minioLoop(), apiLoop()]);
    return {
        async stop() {
            stopped = true;
            await loops;
            await sh(['docker', 'unpause', stack.minio]);
        },
    };
}
