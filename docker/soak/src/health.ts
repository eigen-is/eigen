// The soak's health probe, a worker thread with an event loop of its own, so a busy worker loop never delays a
// sample. Every 50 ms it times /health into the run's lag log. Every 30 s it logs, all from outside eigen-api's
// process, its Bun's memory and open fds, the free disk and Postfix's queue with its oldest row's age, and less often
// the database files' sizes and the data root's size. The run starts it beside the users and ends it with them.

import { join } from 'node:path';
import { isMainThread, workerData } from 'node:worker_threads';
import { chaosEvent } from './chaos';
import { ipOf, jsonl, signIn } from './client';
import type { Run } from './harness';
import { sh } from './harness';
import { DATA_ROOT, mailQueue } from './queues';
import type { HealthRow, LagRow } from './summary';

type Probe = Pick<Run, 'dir' | 'stack'>;

const LAG_EVERY_MS = 50;
const SAMPLE_EVERY_MS = 30_000;
const FILES_EVERY = 2;
const DATA_ROOT_EVERY = 10;
// Per Bun process its VmRSS in kB and open fds; the API's is the largest, a check script's smaller.
const PROC =
    'for d in /proc/[0-9]*; do awk -v fds="$(ls $d/fd 2>/dev/null | wc -l)" \'/^Name:/{n=$2} /^VmRSS:/{r=$2} END{if (n ~ /^bun/ && r) print r, fds + 0}\' $d/status 2>/dev/null; done';
const FILES = `find ${DATA_ROOT} \\( -name '*.db' -o -name '*.db-wal' \\) -printf '%s %P\\n'`;

async function probeLag({ dir, stack }: Probe): Promise<void> {
    const file = join(dir, 'lag.jsonl');
    for (;;) {
        const t = Date.now();
        let row: LagRow;
        try {
            const response = await fetch(`${stack.base}/health`, { signal: AbortSignal.timeout(10_000) });
            await response.arrayBuffer();
            row = { t, ms: Date.now() - t, ...(response.status !== 200 && { err: String(response.status) }) };
        } catch (error) {
            row = { t, ms: Date.now() - t, err: String(error).slice(0, 100) };
        }
        jsonl(file, row);
        await Bun.sleep(Math.max(0, LAG_EVERY_MS - (Date.now() - t)));
    }
}

async function sample({ dir, stack }: Probe): Promise<void> {
    const file = join(dir, 'health.jsonl');
    const output = async (cmd: readonly string[]) => {
        const { code, out } = await sh(cmd);
        return code === 0 ? out.split('\n').filter((line) => line.trim() !== '') : undefined;
    };
    const inApi = (script: string) => output(['docker', 'exec', stack.api, 'sh', '-c', script]);
    const spec = { dir, stack, name: 'health', ip: ipOf('admin'), ratePerMin: 10 };
    const admin = await signIn(spec, stack.adminEmail, stack.adminPassword);
    for (let i = 0; ; i++) {
        const t = Date.now();
        const [procs, status, queue, files, du] = await Promise.all([
            inApi(PROC),
            admin.api.settings.status.get(),
            mailQueue(stack).catch(() => undefined),
            i % FILES_EVERY === 0 ? inApi(FILES) : undefined,
            i % DATA_ROOT_EVERY === 0 ? inApi(`du -sk ${DATA_ROOT}`) : undefined,
        ]);
        const api = procs
            ?.map((line) => line.split(' ').map(Number))
            .sort((a, b) => b[0] - a[0])
            .at(0);
        const row: HealthRow = {
            t,
            ...(api && { rss: api[0] * 1024, fds: api[1] }),
            diskFree: status.data?.diskFree,
            mailQueue: queue?.length,
            mailQueueAgeS: queue && Math.max(0, ...queue.map((row) => Math.round(t / 1000 - row.arrival_time))),
            files:
                files &&
                Object.fromEntries(
                    files.map((line) => [line.slice(line.indexOf(' ') + 1), Number(line.slice(0, line.indexOf(' ')))]),
                ),
            dataRoot: du && Number(du[0].split('\t')[0]) * 1024,
        };
        jsonl(file, row);
        await Bun.sleep(Math.max(0, SAMPLE_EVERY_MS - (Date.now() - t)));
    }
}

if (!isMainThread) {
    const probe: Probe = workerData;
    // A probe that stops leaves the trends judged on part of the run, so it fails the run.
    const stopped = (error: unknown) =>
        chaosEvent(probe, { event: 'health-stopped', cls: 'FAIL_CHAOS', detail: String(error) });
    probeLag(probe).catch(stopped);
    sample(probe).catch(stopped);
}
