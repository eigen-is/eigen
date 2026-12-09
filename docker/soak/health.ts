// The soak's health probe, a worker thread with an event loop of its own, so a busy worker loop never delays a
// sample. Every 50 ms it times /health into lag.jsonl; every 30 s it reads the API's largest Bun RSS and `docker stats`
// of the run's containers into health.jsonl. run.ts starts it with the stack in workerData and terminates it at the end.

import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMainThread, workerData } from 'node:worker_threads';

export type HealthSpec = { base: string; dir: string; api: string; project: string; minio: string };

const LAG_EVERY_MS = 50;
const SAMPLE_EVERY_MS = 30_000;

async function probeLag(spec: HealthSpec): Promise<void> {
    const file = join(spec.dir, 'lag.jsonl');
    for (;;) {
        const t = Date.now();
        let row: { t: number; ms: number; err?: string };
        try {
            const response = await fetch(`${spec.base}/health`, { signal: AbortSignal.timeout(10_000) });
            await response.arrayBuffer();
            row = { t, ms: Date.now() - t, ...(response.status !== 200 && { err: String(response.status) }) };
        } catch (error) {
            row = { t, ms: Date.now() - t, err: String(error).slice(0, 100) };
        }
        appendFileSync(file, `${JSON.stringify(row)}\n`);
        await Bun.sleep(Math.max(0, LAG_EVERY_MS - (Date.now() - t)));
    }
}

async function output(cmd: string[]): Promise<string> {
    const child = Bun.spawn(cmd, { stdout: 'pipe', stderr: 'ignore' });
    const text = await new Response(child.stdout).text();
    await child.exited;
    return text.trim();
}

async function sample(spec: HealthSpec): Promise<void> {
    const file = join(spec.dir, 'health.jsonl');
    const rss =
        "for d in /proc/[0-9]*; do awk '/^Name:/{n=$2} /^VmRSS:/{r=$2} END{if (n ~ /^bun/ && r) print r}' $d/status 2>/dev/null; done";
    for (;;) {
        const t = Date.now();
        const kb = (await output(['docker', 'exec', spec.api, 'sh', '-c', rss]))
            .split('\n')
            .map(Number)
            .filter((n) => n > 0);
        const ids = (
            await output(['docker', 'ps', '-q', '--filter', `label=com.docker.compose.project=${spec.project}`])
        ).split('\n');
        const stats = await output([
            'docker',
            'stats',
            '--no-stream',
            '--format',
            '{{.Name}}={{.MemUsage}} {{.CPUPerc}}',
            ...ids,
            spec.minio,
        ]);
        const row = { t, rssKb: kb.length > 0 ? Math.max(...kb) : null, stats: stats.split('\n').join('; ') };
        appendFileSync(file, `${JSON.stringify(row)}\n`);
        await Bun.sleep(Math.max(0, SAMPLE_EVERY_MS - (Date.now() - t)));
    }
}

if (!isMainThread) {
    const spec: HealthSpec = workerData;
    void probeLag(spec);
    void sample(spec);
}
