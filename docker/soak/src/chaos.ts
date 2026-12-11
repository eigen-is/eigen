// The soak's chaos while users work: MinIO paused now and then, after which the upload queues must drain, and
// eigen-api restarted gracefully or killed and started again, after which /health must answer, each after a gap drawn
// from the run's seed. Each act opens a window the op classes read, open until CHAOS_GRACE_S after the service is
// back, and leaves lines in the run's chaos log, such as its time and the crashes Docker counted before it, which the
// summary and a later final check read back. The final check drains the upload queues and Postfix's queue the same way.

import { join } from 'node:path';
import type { Stack } from './client';
import { pendingUploads } from './drive';
import type { Run, Window, WindowKind } from './lib';
import { jsonl, poll, rng, say, sh } from './lib';
import type { ChaosRow } from './summary';

export const HEALTH_MAX_MS = 10 * 60_000;
// What a graceful restart gives eigen-api to stop before Docker kills it.
const STOP_GRACE_S = 90;

// The wait from one chaos act's start to the next, uniform from half to one and a half times its interval.
export function gapMs(rand: () => number, everyS: number): number {
    return (0.5 + rand()) * everyS * 1000;
}

// Polls /health until it answers; false after HEALTH_MAX_MS.
export async function waitHealthy(stack: Stack): Promise<boolean> {
    const health = () =>
        fetch(`${stack.base}/health`, { signal: AbortSignal.timeout(10_000) }).then(
            (response) => response.status,
            () => 0,
        );
    return (await poll(Date.now() + HEALTH_MAX_MS, 1000, health, (status) => status === 200)) === 200;
}

// Null once every upload enqueued by `since` has left its queue, else what is left when `until` passes. A database
// copied as the API wrote it may not read, so a failed count is tried again.
export async function drained(stack: Stack, since: number, until: number): Promise<string | null> {
    const left = async (): Promise<string | null> => {
        try {
            const mounts = await pendingUploads(stack, since);
            const older = mounts.flatMap((mount) => (mount.older > 0 ? [`${mount.label} ${mount.older}`] : []));
            return older.length === 0 ? null : older.join(', ');
        } catch (error) {
            return String(error).slice(0, 300);
        }
    };
    return poll(until, 5000, left, (value) => value === null);
}

// One row of Postfix's queue, as `postqueue -j` writes it a JSON object a line, its arrival_time in Unix seconds.
type QueueRow = {
    queue_name: string;
    queue_id: string;
    arrival_time: number;
    recipients: { address: string; delay_reason?: string }[];
};

export async function mailQueue(stack: Stack): Promise<QueueRow[]> {
    const { code, out } = await sh(['docker', 'exec', stack.postfix, 'postqueue', '-j']);
    if (code !== 0) throw new Error(`postqueue -j: ${out}`);
    return out
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line));
}

// Null once Postfix's queue is empty, else each row's recipients and reasons when `until` passes. A row the API
// deferred during a restart or kill waits out Postfix's backoff, so each round has Postfix retry every row at once:
// a retry that met an API still starting is deferred under backoff again.
export async function mailDrained(stack: Stack, until: number): Promise<string | null> {
    const left = async (): Promise<string | null> => {
        const flushed = await sh(['docker', 'exec', stack.postfix, 'postqueue', '-f']);
        if (flushed.code !== 0) return `postqueue -f: ${flushed.out}`;
        try {
            const rows = (await mailQueue(stack)).flatMap((row) =>
                row.recipients.map((r) => `${row.queue_id} to ${r.address}: ${r.delay_reason ?? row.queue_name}`),
            );
            return rows.length === 0 ? null : rows.join('; ').slice(0, 500);
        } catch (error) {
            return String(error).slice(0, 300);
        }
    };
    return poll(until, 5000, left, (value) => value === null);
}

export function chaosEvent(run: Pick<Run, 'dir'>, row: Omit<ChaosRow, 't'>): void {
    jsonl(join(run.dir, 'chaos.jsonl'), { t: Date.now(), ...row });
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
    // A stream per loop, apart from the workers' seed * 1000 + 1 and up, so the schedule doesn't hang on which loop
    // draws first.
    const minioRand = rng(knobs.seed * 1000 + 998);
    const apiRand = rng(knobs.seed * 1000 + 999);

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
        await rest(gapMs(minioRand, knobs.chaosEveryS));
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
            await rest(gapMs(minioRand, knobs.chaosEveryS) - (Date.now() - window.start));
        }
    }

    async function apiLoop(): Promise<void> {
        if (knobs.apiChaosEveryS === 0) return;
        let kill = false;
        await rest(gapMs(apiRand, knobs.apiChaosEveryS));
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
            await rest(gapMs(apiRand, knobs.apiChaosEveryS) - (Date.now() - started));
        }
    }

    await Promise.all([minioLoop(), apiLoop()]);
}
