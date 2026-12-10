// The soak's health probe, a worker thread with an event loop of its own, so a busy worker loop never delays a
// sample. Every 50 ms it times /health into the run's lag log. Every 30 s it logs, all from outside eigen-api's
// process, its Bun's memory, threads and open fds, `docker stats` of the run's containers, the free disk and Postfix's
// queue with its oldest row's age, and less often the database files' sizes and the data root's size. The run starts
// it beside the users and ends it with them.

import { join } from 'node:path';
import { isMainThread, workerData } from 'node:worker_threads';
import { chaosEvent } from './chaos';
import { ipOf, signIn } from './client';
import { DATA_ROOT } from './drive';
import type { Run } from './lib';
import { jsonl, sh } from './lib';
import type { HealthRow, LagRow } from './summary';

type Probe = Pick<Run, 'dir' | 'stack'>;

const LAG_EVERY_MS = 50;
const SAMPLE_EVERY_MS = 30_000;
const FILES_EVERY = 2;
const DATA_ROOT_EVERY = 10;
// Per Bun process its VmRSS and VmHWM in kB, threads and open fds; the API's is the largest, a check script's smaller.
const PROC =
    'for d in /proc/[0-9]*; do awk -v fds="$(ls $d/fd 2>/dev/null | wc -l)" \'/^Name:/{n=$2} /^VmRSS:/{r=$2} /^VmHWM:/{h=$2} /^Threads:/{t=$2} END{if (n ~ /^bun/ && r) print r, h, t, fds + 0}\' $d/status 2>/dev/null; done';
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
    const lines = async (cmd: readonly string[]) => {
        const { code, out } = await sh(cmd);
        return code === 0 ? out.split('\n').filter((line) => line.trim() !== '') : undefined;
    };
    const inApi = (script: string) => lines(['docker', 'exec', stack.api, 'sh', '-c', script]);
    const spec = { dir, stack, name: 'health', ip: ipOf('admin'), ratePerMin: 10 };
    const admin = await signIn(spec, stack.adminEmail, stack.adminPassword);
    const format = '{{.Name}}={{.MemUsage}} {{.CPUPerc}}';
    for (let i = 0; ; i++) {
        const t = Date.now();
        const ids = await lines([
            'docker',
            'ps',
            '-q',
            '--filter',
            `label=com.docker.compose.project=${stack.project}`,
        ]);
        const [procs, stats, status, queue, files, du] = await Promise.all([
            inApi(PROC),
            lines(['docker', 'stats', '--no-stream', '--format', format, ...(ids ?? []), stack.minio]),
            admin.api.settings.status.get(),
            lines(['docker', 'exec', stack.postfix, 'postqueue', '-j']),
            i % FILES_EVERY === 0 ? inApi(FILES) : undefined,
            i % DATA_ROOT_EVERY === 0 ? inApi(`du -sk ${DATA_ROOT}`) : undefined,
        ]);
        const api = procs
            ?.map((line) => line.split(' ').map(Number))
            .sort((a, b) => b[0] - a[0])
            .at(0);
        const row: HealthRow = {
            t,
            stats: (stats ?? []).join('; '),
            ...(api && { rss: api[0] * 1024, hwm: api[1] * 1024, threads: api[2], fds: api[3] }),
            diskFree: status.data?.diskFree,
            mailQueue: queue?.length,
            // postqueue -j writes a JSON object per row, its arrival_time in Unix seconds.
            mailQueueAgeS:
                queue && Math.max(0, ...queue.map((line) => Math.round(t / 1000 - JSON.parse(line).arrival_time))),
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
