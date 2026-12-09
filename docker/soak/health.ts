// The soak's health probe, a worker thread with an event loop of its own, so a busy worker loop never delays a
// sample. Every 50 ms it times /health into lag.jsonl; every 30 s it reads the API's largest Bun RSS and `docker stats`
// of the run's containers into health.jsonl. run.ts starts it with the run's folder and stack and terminates it at the
// end.

import { join } from 'node:path';
import { isMainThread, workerData } from 'node:worker_threads';
import type { Run } from './lib';
import { jsonl, sh } from './lib';
import type { HealthRow, LagRow } from './summary';

type Probe = Pick<Run, 'dir' | 'stack'>;

const LAG_EVERY_MS = 50;
const SAMPLE_EVERY_MS = 30_000;
const RSS =
    "for d in /proc/[0-9]*; do awk '/^Name:/{n=$2} /^VmRSS:/{r=$2} END{if (n ~ /^bun/ && r) print r}' $d/status 2>/dev/null; done";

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
    const lines = async (cmd: readonly string[]) =>
        (await sh(cmd)).out.split('\n').filter((line) => line.trim() !== '');
    for (;;) {
        const t = Date.now();
        const kb = (await lines(['docker', 'exec', stack.api, 'sh', '-c', RSS])).map(Number).filter((n) => n > 0);
        const ids = await lines([
            'docker',
            'ps',
            '-q',
            '--filter',
            `label=com.docker.compose.project=${stack.project}`,
        ]);
        const format = '{{.Name}}={{.MemUsage}} {{.CPUPerc}}';
        const stats = await lines(['docker', 'stats', '--no-stream', '--format', format, ...ids, stack.minio]);
        const row: HealthRow = { t, rssKb: kb.length > 0 ? Math.max(...kb) : null, stats: stats.join('; ') };
        jsonl(file, row);
        await Bun.sleep(Math.max(0, SAMPLE_EVERY_MS - (Date.now() - t)));
    }
}

if (!isMainThread) {
    const probe: Probe = workerData;
    void probeLag(probe);
    void sample(probe);
}
