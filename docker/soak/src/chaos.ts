// The soak's chaos while users work: MinIO paused now and then, after which the upload queues must drain, and
// eigen-api restarted gracefully or killed and started again, after which /health must answer. Each act opens a
// window the op classes read, open until CHAOS_GRACE_S after the service is back, and leaves lines in the run's
// chaos log, which a later final check reads its windows back from.

import { join } from 'node:path';
import type { PendingReport } from './drive-check';
import type { Run, Stack, Window, WindowKind } from './lib';
import { DATA_ROOT, inContainer, jsonl, say, sh } from './lib';
import type { ChaosRow } from './summary';
import { lines, windowsOf } from './summary';

export const HEALTH_MAX_MS = 10 * 60_000;
// What a graceful restart gives eigen-api to stop before Docker kills it.
const STOP_GRACE_S = 90;

// Polls /health until it answers; false after 10 minutes.
export async function waitHealthy(stack: Stack): Promise<boolean> {
    const deadline = Date.now() + HEALTH_MAX_MS;
    while (Date.now() < deadline) {
        const status = await fetch(`${stack.base}/health`, { signal: AbortSignal.timeout(10_000) }).then(
            (response) => response.status,
            () => 0,
        );
        if (status === 200) return true;
        await Bun.sleep(1000);
    }
    return false;
}

// The pending uploads of every mount, and how many were enqueued at or before `since`.
export async function pendingUploads(stack: Stack, since: number): Promise<PendingReport[]> {
    const out = await inContainer(
        stack,
        join(import.meta.dir, 'drive-check.ts'),
        JSON.stringify({ mode: 'pending', root: DATA_ROOT, since }),
    );
    return JSON.parse(out);
}

// Null once every upload enqueued by `since` has left its queue, else what is left when `until` passes. A database
// copied as the API wrote it may not read, so a failed count is tried again.
export async function drained(stack: Stack, since: number, until: number): Promise<string | null> {
    for (;;) {
        let left: string;
        try {
            const mounts = await pendingUploads(stack, since);
            left = mounts.flatMap((mount) => (mount.older > 0 ? [`${mount.label} ${mount.older}`] : [])).join(', ');
            if (left === '') return null;
        } catch (error) {
            left = String(error).slice(0, 300);
        }
        if (Date.now() > until) return left;
        await Bun.sleep(5000);
    }
}

export function chaosEvent(run: Pick<Run, 'dir'>, row: Omit<ChaosRow, 't'>): void {
    jsonl(join(run.dir, 'chaos.jsonl'), { t: Date.now(), ...row });
}

export function readWindows(run: Pick<Run, 'dir'>): Window[] {
    return windowsOf(lines(join(run.dir, 'chaos.jsonl')));
}

// Docker counts only the restarts its restart policy makes, which follow a crash, and a manual start or restart sets
// the count back to 0, so it is read before each of those and at the end.
export async function countCrashes(run: Pick<Run, 'dir' | 'stack'>): Promise<void> {
    const inspected = await sh(['docker', 'inspect', '-f', '{{.RestartCount}}', run.stack.api]);
    if (inspected.code === 0) chaosEvent(run, { event: 'crashes', n: Number(inspected.out.trim()) });
    else chaosEvent(run, { event: 'crashes-unread', cls: 'FAIL_CHAOS', detail: inspected.out });
}

// A restart or kill of eigen-api, its time logged. A graceful restart that took its whole grace was killed at the end
// of it, so its shutdown hung.
export async function actOnApi(
    run: Pick<Run, 'dir' | 'stack'>,
    act: 'restart' | 'kill' | 'final-restart',
): Promise<void> {
    const { api } = run.stack;
    const commands =
        act === 'kill'
            ? [
                  ['docker', 'kill', '-s', 'KILL', api],
                  ['docker', 'start', api],
              ]
            : [['docker', 'restart', '-t', String(STOP_GRACE_S), api]];
    await countCrashes(run);
    const from = Date.now();
    let failed = '';
    for (const command of commands) {
        const done = await sh(command);
        if (done.code !== 0) failed ||= `${command.join(' ')}: ${done.out}`;
    }
    const ms = Date.now() - from;
    chaosEvent(run, { event: act, ms });
    if (failed) chaosEvent(run, { event: `${act}-failed`, cls: 'FAIL_CHAOS', detail: failed });
    else if (act !== 'kill' && ms >= STOP_GRACE_S * 1000)
        chaosEvent(run, {
            event: `${act}-hung`,
            cls: 'FAIL_CHAOS',
            detail: `${ms} ms, past its ${STOP_GRACE_S} s grace`,
        });
}

export async function chaos(run: Run, until: number): Promise<void> {
    const { stack, knobs } = run;
    const event = (row: Omit<ChaosRow, 't'>) => chaosEvent(run, row);
    // The loops only sleep up to the end of the run, so they stop on their own once it comes.
    const rest = (ms: number) => Bun.sleep(Math.max(0, Math.min(ms, until - Date.now())));

    const open = (kind: WindowKind): Window => {
        const window = { kind, start: Date.now(), back: Number.POSITIVE_INFINITY, end: Number.POSITIVE_INFINITY };
        run.windows.push(window);
        return window;
    };
    const close = (window: Window, at: number) => {
        window.back = at;
        window.end = at + knobs.chaosGraceS * 1000;
        event({ event: 'window', kind: window.kind, window });
    };
    async function drain(since: number): Promise<void> {
        const left = await drained(stack, since, since + knobs.drainMaxS * 1000);
        if (left === null) event({ event: 'drained', ms: Date.now() - since });
        else event({ event: 'drain-timeout', cls: 'FAIL_DRAIN', ms: Date.now() - since, detail: left.slice(0, 500) });
    }

    async function minioLoop(): Promise<void> {
        await rest((knobs.chaosEveryS * 1000) / 2);
        while (Date.now() + knobs.chaosPauseS * 1000 < until) {
            const window = open('minio');
            const paused = await sh(['docker', 'pause', stack.minio]);
            if (paused.code !== 0) {
                event({ event: 'pause-failed', cls: 'FAIL_CHAOS', detail: paused.out });
                close(window, Date.now());
            } else {
                event({ event: 'pause', kind: 'minio' });
                say(`chaos: MinIO paused for ${knobs.chaosPauseS} s`);
                await Bun.sleep(knobs.chaosPauseS * 1000);
                const resumed = await sh(['docker', 'unpause', stack.minio]);
                const at = Date.now();
                close(window, at);
                if (resumed.code !== 0) event({ event: 'unpause-failed', cls: 'FAIL_CHAOS', detail: resumed.out });
                else event({ event: 'unpause', kind: 'minio' });
                await drain(at);
            }
            await rest(knobs.chaosEveryS * 1000 - (Date.now() - window.start));
        }
    }

    async function apiLoop(): Promise<void> {
        if (knobs.apiChaosEveryS === 0) return;
        let kill = false;
        await rest((knobs.apiChaosEveryS * 1000) / 2);
        while (Date.now() < until) {
            const kind = kill ? 'kill' : 'restart';
            const window = open(kind);
            const started = Date.now();
            say(`chaos: eigen-api ${kind}`);
            await actOnApi(run, kind);
            if (await waitHealthy(stack)) event({ event: 'healthy', ms: Date.now() - started });
            else
                event({ event: 'unhealthy', cls: 'FAIL_CHAOS', detail: `no /health 200 in ${HEALTH_MAX_MS / 1000} s` });
            close(window, Date.now());
            kill = !kill;
            await rest(knobs.apiChaosEveryS * 1000 - (Date.now() - started));
        }
    }

    await Promise.all([minioLoop(), apiLoop()]);
}
