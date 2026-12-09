// The verdict of a soak run and its report. verdict() turns a run's logs into PASS or FAIL with the reasons, counting
// what chaos may cause and reporting the /health gap without failing on it; report() reads a run folder, writes
// summary.txt with the verdict on its first line, and prints it. run.ts calls report() at the end of a run, and
// `bun docker/soak/summary.ts <run dir>` writes it again from the logs.

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { OpRow, Problem, WindowKind } from './lib';

// One line of chaos.jsonl. A `window` line is written when a window closes; end null means it stayed open to the end.
export type ChaosRow = {
    t: number;
    event: string;
    kind?: WindowKind;
    start?: number;
    end?: number | null;
    ms?: number;
    cls?: 'FAIL_DRAIN' | 'FAIL_CHAOS';
    detail?: string;
};

export type LagRow = { t: number; ms: number; err?: string };

export type HealthRow = { t: number; rssKb: number | null; stats: string };

export type Preflight = { burst429: boolean; userStatus: number };

export type FinalCheck = { problems: Problem[] };

export type RunLogs = {
    ops: OpRow[];
    chaos: ChaosRow[];
    lag: LagRow[];
    // 429s in every client's request log but the preflight burst's.
    requests429: number;
    preflight?: Preflight;
    final?: FinalCheck;
    interrupted: boolean;
};

export type Gap = { samples: number; max: number; p50: number; p99: number; errors: number };

export type Verdict = { pass: boolean; reasons: string[]; tolerated: Record<string, number>; gap: Gap | null };

const OP_FAILS = ['FAIL_5XX', 'FAIL_STATUS', 'FAIL_OUTCOME', 'FAIL_NET'] as const;

export function verdict(logs: RunLogs): Verdict {
    const reasons: string[] = [];
    if (logs.interrupted) reasons.push('interrupted');
    if (!logs.preflight) reasons.push('no preflight');
    else if (!logs.preflight.burst429)
        reasons.push('preflight: no 429 to the burst, the per-IP limit does not see X-Real-IP');
    else if (logs.preflight.userStatus === 429) reasons.push('preflight: a user got 429 after the burst');
    for (const cls of OP_FAILS) {
        const n = logs.ops.filter((row) => row.cls === cls).length;
        if (n > 0) reasons.push(`${n} ${cls}`);
    }
    if (logs.requests429 > 0) reasons.push(`${logs.requests429} FAIL_STATUS (429 to a user)`);
    for (const cls of ['FAIL_DRAIN', 'FAIL_CHAOS'] as const) {
        const n = logs.chaos.filter((row) => row.cls === cls).length;
        if (n > 0) reasons.push(`${n} ${cls}`);
    }
    if (!logs.final) reasons.push('no final check');
    const tolerated: Record<string, number> = {};
    const chaosAnswers = logs.ops.filter((row) => row.cls === 'chaos').length;
    if (chaosAnswers > 0) tolerated.chaos = chaosAnswers;
    const failing = new Map<string, number>();
    for (const problem of logs.final?.problems ?? []) {
        if (problem.tolerated) tolerated[problem.what] = (tolerated[problem.what] ?? 0) + 1;
        else failing.set(problem.what, (failing.get(problem.what) ?? 0) + 1);
    }
    for (const [what, n] of failing) reasons.push(`final check: ${n} ${what}`);
    return { pass: reasons.length === 0, reasons, tolerated, gap: gapOf(logs) };
}

// A restart or kill stops /health on purpose, so only the samples outside those windows count.
function gapOf(logs: RunLogs): Gap | null {
    const stops = logs.chaos.filter((row) => row.event === 'window' && row.kind !== 'minio');
    const outside = logs.lag.filter(
        (sample) => !stops.some((w) => sample.t >= (w.start ?? 0) && sample.t <= (w.end ?? Number.POSITIVE_INFINITY)),
    );
    if (outside.length === 0) return null;
    const ms = outside.map((sample) => sample.ms).sort((a, b) => a - b);
    return {
        samples: ms.length,
        max: ms[ms.length - 1],
        p50: percentile(ms, 50),
        p99: percentile(ms, 99),
        errors: outside.filter((sample) => sample.err !== undefined).length,
    };
}

function percentile(sorted: readonly number[], p: number): number {
    return sorted[Math.min(sorted.length - 1, Math.round((p / 100) * (sorted.length - 1)))];
}

function lines(file: string) {
    if (!existsSync(file)) return [];
    return readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line));
}

function json(file: string) {
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined;
}

export function report(dir: string): Verdict {
    const files = readdirSync(dir);
    const ops: OpRow[] = files.filter((f) => /^ops-.*\.jsonl$/.test(f)).flatMap((f) => lines(join(dir, f)));
    const requests = files
        .filter((f) => /^req-.*\.jsonl$/.test(f))
        .map((f): { client: string; rows: { k: string; s: number }[] } => ({
            client: f.slice(4, -6),
            rows: lines(join(dir, f)),
        }));
    const chaos: ChaosRow[] = lines(join(dir, 'chaos.jsonl'));
    const logs: RunLogs = {
        ops,
        chaos,
        lag: lines(join(dir, 'lag.jsonl')),
        requests429: requests
            .filter(({ client }) => client !== 'burst')
            .reduce((sum, { rows }) => sum + rows.filter((row) => row.s === 429).length, 0),
        preflight: json(join(dir, 'preflight.json')),
        final: json(join(dir, 'final-check.json')),
        interrupted: existsSync(join(dir, 'interrupted')),
    };
    const v = verdict(logs);
    const out: string[] = [v.pass ? 'PASS' : `FAIL: ${v.reasons.join('; ')}`, ''];
    const add = (line = '') => out.push(line);
    if (existsSync(join(dir, 'build-info.txt')))
        add(`build ${readFileSync(join(dir, 'build-info.txt'), 'utf8').trim()}`);
    add(`run ${dir}`);

    add('\nOPS');
    const groups = new Map<string, OpRow[]>();
    for (const row of ops)
        groups.set(`${row.domain} ${row.op}`, [...(groups.get(`${row.domain} ${row.op}`) ?? []), row]);
    add(
        `  ${'domain op'.padEnd(28)} ${'n'.padStart(6)} ${'ids'.padStart(7)} ${'p50'.padStart(6)} ${'p95'.padStart(6)} ${'max'.padStart(7)}  classes`,
    );
    for (const [name, rows] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
        const ms = rows.map((row) => row.ms).sort((a, b) => a - b);
        const classes = new Map<string, number>();
        for (const row of rows) classes.set(row.cls, (classes.get(row.cls) ?? 0) + 1);
        const ids = rows.reduce((sum, row) => sum + row.n, 0);
        add(
            `  ${name.padEnd(28)} ${String(rows.length).padStart(6)} ${String(ids).padStart(7)} ${String(percentile(ms, 50)).padStart(6)} ${String(percentile(ms, 95)).padStart(6)} ${String(ms[ms.length - 1]).padStart(7)}  ${[...classes].map(([cls, n]) => `${cls} ${n}`).join(', ')}`,
        );
    }
    for (const cls of OP_FAILS) {
        const rows = ops.filter((row) => row.cls === cls);
        if (rows.length === 0) continue;
        add(`\n${cls}: ${rows.length}`);
        for (const row of rows.slice(0, 8)) {
            add(
                `  ${new Date(row.t).toISOString()} u${row.user} ${row.domain} ${row.op} → ${row.status}: ${row.detail ?? ''}`,
            );
        }
    }

    add('\nCHAOS');
    const count = (event: string) => chaos.filter((row) => row.event === event).length;
    const drains = chaos.filter((row) => row.event === 'drained').map((row) => row.ms ?? 0);
    add(
        `  ${count('pause')} MinIO pauses, ${drains.length} drained (max ${drains.length ? Math.max(...drains) : '-'} ms), ${count('restart')} restarts, ${count('kill')} kills`,
    );
    for (const row of chaos.filter((r) => r.cls)) add(`  ${row.cls} ${row.event}: ${row.detail ?? ''}`);

    add('\nREQUESTS');
    const all = requests.flatMap(({ rows }) => rows);
    add(
        `  ${all.length} requests, ${all.filter((r) => r.s >= 500).length} 5xx, ${all.filter((r) => r.s === 0).length} without an answer, ${logs.requests429} 429 to users`,
    );
    if (logs.preflight) {
        add(`  preflight: burst drew a 429: ${logs.preflight.burst429}; a user after it: ${logs.preflight.userStatus}`);
    }

    add('\nHEALTH');
    if (v.gap) {
        add(
            `  /health outside restart and kill windows: ${v.gap.samples} samples, max ${v.gap.max} ms, p50 ${v.gap.p50} ms, p99 ${v.gap.p99} ms, ${v.gap.errors} errors`,
        );
    }
    const health: HealthRow[] = lines(join(dir, 'health.jsonl'));
    const rss = health.flatMap((row) => (row.rssKb === null ? [] : [row.rssKb]));
    if (rss.length > 0) {
        add(
            `  API RSS start ${Math.round(rss[0] / 1024)} MB, end ${Math.round(rss[rss.length - 1] / 1024)} MB, peak ${Math.round(Math.max(...rss) / 1024)} MB (${rss.length} samples)`,
        );
        add(`  docker stats first: ${health[0].stats}`);
        add(`  docker stats last:  ${health[health.length - 1].stats}`);
    }
    if (existsSync(join(dir, 'api.log'))) {
        const apiLines = readFileSync(join(dir, 'api.log'), 'utf8').split('\n');
        const errors = apiLines.filter((line) => /\b(error|Error|ERROR|panic|Unhandled|SQLITE_\w+)\b/.test(line));
        add(
            `  api.log: ${apiLines.length} lines, ${apiLines.filter((l) => l.includes('[slow]')).length} [slow], ${errors.length} error-like`,
        );
        for (const line of errors.slice(0, 8)) add(`    ${line.slice(0, 240)}`);
    }

    add('\nFINAL CHECK');
    if (Object.keys(v.tolerated).length > 0) {
        add(
            `  tolerated: ${Object.entries(v.tolerated)
                .map(([what, n]) => `${what} ${n}`)
                .join(', ')}`,
        );
    }
    for (const problem of (logs.final?.problems ?? []).filter((p) => !p.tolerated).slice(0, 30)) {
        add(`  ${problem.what}: ${problem.detail.slice(0, 400)}`);
    }
    const text = `${out.join('\n')}\n`;
    writeFileSync(join(dir, 'summary.txt'), text);
    process.stdout.write(text);
    return v;
}

if (import.meta.main) {
    const dir = process.argv[2];
    if (!dir) throw new Error('usage: bun docker/soak/summary.ts <run dir>');
    process.exit(report(dir).pass ? 0 : 1);
}
