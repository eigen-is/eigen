// The verdict of a soak run and its report. verdict() turns a run's logs into PASS or FAIL with the reasons, counting
// what chaos or a known race may cause, reporting the /health gap without failing on it, failing a health series,
// such as the API's memory, only on a gross ratio or bar, and failing a backup and restore round trip that broke;
// report() reads a run folder, writes its summary with the verdict on the first line into it and prints it, at the end
// of a run or again from its logs.

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { OpRow, Problem, Window, WindowKind } from './harness';
import { FAIL_CLASSES, isTolerated, lines, TOLERATED_CLASSES } from './harness';

const CHAOS_FAIL_CLASSES = ['FAIL_DRAIN', 'FAIL_CHAOS'] as const;

// One line of chaos.jsonl. A `window` line is written when a window closes; a `crashes` line holds the restarts
// Docker's restart policy made since the last manual start or restart.
export type ChaosRow = {
    t: number;
    event: string;
    kind?: WindowKind;
    window?: Window;
    n?: number;
    // On the `work` line: the domains the users' loops pick and the run's seed.
    domains?: string[];
    seed?: number;
    ms?: number;
    cls?: (typeof CHAOS_FAIL_CLASSES)[number];
    detail?: string;
};

export type LagRow = { t: number; ms: number; err?: string };

// One line of a client's req-<name>.jsonl, its status.
type RequestRow = { s: number };

// One line of health.jsonl, in bytes, seconds or a count. A probe that failed, such as during a restart, or that runs
// less often leaves its field out.
export type HealthRow = {
    t: number;
    rss?: number;
    fds?: number;
    diskFree?: number;
    mailQueue?: number;
    // The age of the mail queue's oldest row when sampled, 0 for an empty queue.
    mailQueueAgeS?: number;
    files?: Record<string, number>;
    dataRoot?: number;
};

export type Preflight = { burst429: boolean; userStatus: number };

// restore.json: the backup and restore round trip at the end of a run that passed, written by the soak's shell script.
// A failed one holds its error and the last lines of the command that failed.
export type RoundTrip = {
    archive: string;
    bytes: number;
    backupS: number;
    restoreS: number;
    error?: string;
    output?: string[];
};

export type RunLogs = {
    ops: OpRow[];
    chaos: ChaosRow[];
    lag: LagRow[];
    // 429s in every client's request log but the preflight burst's.
    requests429: number;
    preflight?: Preflight;
    final?: { problems: Problem[] };
    restore?: RoundTrip;
    interrupted: boolean;
    health: HealthRow[];
};

type Gap = { samples: number; max: number; p50: number; p99: number; errors: number };

type Trend = {
    start: number;
    end: number;
    peak: number;
    first: number;
    last: number;
    rising: boolean;
};

type SeriesTrend = { name: string; bytes: boolean; trend: Trend };

type Verdict = {
    pass: boolean;
    reasons: string[];
    tolerated: Record<string, number>;
    gap: Gap | null;
    health: SeriesTrend[];
};

// Memory follows the data the users add, so only growth well past that fails.
const GROWTH_BAR = 1.5;
// A WAL file keeps its largest size until its database closes, and a checkpoint only reuses it, so the bar is on the
// peak, which only a stuck checkpoint grows without end.
const WAL_BAR_BYTES = 256 * 2 ** 20;
// The share of the run, by its health rows, that warms up before the trends start.
const WARMUP_SHARE = 0.2;
// Postfix retries a deferred row within about 10 min, twice that if the API is down again then; an older one is stuck.
const QUEUE_AGE_BAR_S = 30 * 60;
// The work each domain the users pick must show: ops answered ok, and at most this share tolerated, such as chaos or
// a race, since a tolerated answer proves nothing about the server.
export const MIN_ACKED_OPS = 20;
const MAX_TOLERATED_SHARE = 0.5;

const sizeOf = (row: HealthRow, suffix: string): number | undefined =>
    row.files &&
    Object.entries(row.files)
        .filter(([file]) => file.endsWith(suffix))
        .reduce((sum, [, bytes]) => sum + bytes, 0);

// Memory and fds fail on growth; the rest is reported only.
const SERIES: { name: string; of: (row: HealthRow) => number | undefined; bytes?: true; grows?: true }[] = [
    { name: 'API RSS', of: (row) => row.rss, bytes: true, grows: true },
    { name: 'API open fds', of: (row) => row.fds, grows: true },
    { name: 'SQLite .db', of: (row) => sizeOf(row, '.db'), bytes: true },
    { name: 'SQLite WAL', of: (row) => sizeOf(row, '.db-wal'), bytes: true },
    { name: 'data root', of: (row) => row.dataRoot, bytes: true },
    { name: 'free disk', of: (row) => row.diskFree, bytes: true },
    { name: 'mail queue', of: (row) => row.mailQueue },
];

// The samples after the warm-up fall in thirds by count; the last third still rises when its second half's median
// is over its first half's.
export function trend(series: readonly { t: number; v: number }[], warmEnd: number): Trend | null {
    const after = series.filter((point) => point.t >= warmEnd).map((point) => point.v);
    if (after.length < 3) return null;
    const lastThird = after.slice(Math.floor((2 * after.length) / 3));
    const half = Math.floor(lastThird.length / 2);
    const all = series.map((point) => point.v);
    return {
        start: all[0],
        end: all[all.length - 1],
        peak: Math.max(...all),
        first: median(after.slice(0, Math.floor(after.length / 3))),
        last: median(lastThird),
        rising: half > 0 && median(lastThird.slice(-half)) > median(lastThird.slice(0, half)),
    };
}

function median(values: readonly number[]): number {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function healthOf(logs: RunLogs, reasons: string[]): SeriesTrend[] {
    const rows = logs.health;
    if (rows.length === 0) {
        reasons.push('health: no samples, so the probe never ran');
        return [];
    }
    const warmEnd = rows[0].t + WARMUP_SHARE * (rows[rows.length - 1].t - rows[0].t);
    const out: SeriesTrend[] = [];
    for (const { name, of, bytes, grows } of SERIES) {
        const series = rows.flatMap((row) => {
            const v = of(row);
            return v === undefined ? [] : [{ t: row.t, v }];
        });
        const t = trend(series, warmEnd);
        if (!t) continue;
        out.push({ name, bytes: bytes ?? false, trend: t });
        if (grows && t.last > GROWTH_BAR * t.first && t.rising)
            reasons.push(
                `${name} grew ${(t.last / t.first).toFixed(2)} times from the first third to the last and still rises`,
            );
    }
    const queueAge = Math.max(...rows.map((row) => (row.t >= warmEnd ? (row.mailQueueAgeS ?? 0) : 0)));
    if (queueAge > QUEUE_AGE_BAR_S)
        reasons.push(`mail queue held a row ${queueAge} s old, over the ${QUEUE_AGE_BAR_S} s bar`);
    const walPeaks = new Map<string, number>();
    for (const row of rows)
        for (const [file, bytes] of Object.entries(row.files ?? {}))
            if (file.endsWith('.db-wal')) walPeaks.set(file, Math.max(bytes, walPeaks.get(file) ?? 0));
    for (const [wal, peak] of walPeaks)
        if (peak > WAL_BAR_BYTES)
            reasons.push(
                `WAL ${wal} reached ${Math.round(peak / 2 ** 20)} MB, over the ${WAL_BAR_BYTES / 2 ** 20} MB bar`,
            );
    return out;
}

export function verdict(logs: RunLogs): Verdict {
    const reasons: string[] = [];
    if (logs.interrupted) reasons.push('interrupted');
    if (!logs.preflight) reasons.push('no preflight');
    else if (!logs.preflight.burst429)
        reasons.push('preflight: no 429 to the burst, the per-IP limit does not see X-Real-IP');
    else if (logs.preflight.userStatus === 429) reasons.push('preflight: a user got 429 after the burst');
    for (const cls of FAIL_CLASSES) {
        const n = logs.ops.filter((row) => row.cls === cls).length;
        if (n > 0) reasons.push(`${n} ${cls}`);
    }
    const byDomain = Map.groupBy(logs.ops, (row) => row.domain);
    const excuses = new Set<string>(TOLERATED_CLASSES);
    for (const domain of logs.chaos.find((row) => row.event === 'work')?.domains ?? []) {
        const rows = byDomain.get(domain) ?? [];
        const acked = rows.filter((row) => row.cls === 'ok').length;
        const excused = rows.filter((row) => excuses.has(row.cls)).length;
        if (acked < MIN_ACKED_OPS) reasons.push(`${domain}: ${acked} acknowledged ops, under ${MIN_ACKED_OPS}`);
        if (excused > MAX_TOLERATED_SHARE * rows.length)
            reasons.push(`${domain}: ${excused} of ${rows.length} ops tolerated, over ${MAX_TOLERATED_SHARE * 100}%`);
    }
    if (logs.requests429 > 0) reasons.push(`${logs.requests429} FAIL_STATUS (429 to a user)`);
    for (const cls of CHAOS_FAIL_CLASSES) {
        const n = logs.chaos.filter((row) => row.cls === cls).length;
        if (n > 0) reasons.push(`${n} ${cls}`);
    }
    const crashes = logs.chaos.reduce((sum, row) => sum + (row.event === 'crashes' ? (row.n ?? 0) : 0), 0);
    if (crashes > 0) reasons.push(`${crashes} eigen-api crashes, restarted by Docker`);
    if (!logs.final) reasons.push('no final check');
    const tolerated: Record<string, number> = {};
    for (const cls of TOLERATED_CLASSES) {
        const n = logs.ops.filter((row) => row.cls === cls).length;
        if (n > 0) tolerated[cls] = n;
    }
    const failing = new Map<string, number>();
    for (const problem of logs.final?.problems ?? []) {
        if (isTolerated(problem)) tolerated[problem.what] = (tolerated[problem.what] ?? 0) + 1;
        else failing.set(problem.what, (failing.get(problem.what) ?? 0) + 1);
    }
    for (const [what, n] of failing) reasons.push(`final check: ${n} ${what}`);
    if (logs.restore?.error) reasons.push(`backup and restore: ${logs.restore.error}`);
    const health = healthOf(logs, reasons);
    return { pass: reasons.length === 0, reasons, tolerated, gap: gapOf(logs), health };
}

// A restart or kill stops /health on purpose, so only the samples outside those windows count.
function gapOf(logs: RunLogs): Gap | null {
    const stops = windowsOf(logs.chaos).filter((w) => w.kind !== 'minio');
    const outside = logs.lag.filter((sample) => !stops.some((w) => sample.t >= w.start && sample.t <= w.end));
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

export function windowsOf(chaos: readonly ChaosRow[]): Window[] {
    return chaos.flatMap((row) => row.window ?? []);
}

function json<T>(file: string): T | undefined {
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined;
}

export function report(dir: string): Verdict {
    const files = readdirSync(dir);
    const ops = files.filter((f) => /^ops-.*\.jsonl$/.test(f)).flatMap((f) => lines<OpRow>(join(dir, f)));
    const requests = files
        .filter((f) => /^req-.*\.jsonl$/.test(f))
        .map((f): { client: string; rows: RequestRow[] } => ({
            client: f.slice(4, -6),
            rows: lines<RequestRow>(join(dir, f)),
        }));
    const chaos = lines<ChaosRow>(join(dir, 'chaos.jsonl'));
    const logs: RunLogs = {
        ops,
        chaos,
        lag: lines<LagRow>(join(dir, 'lag.jsonl')),
        requests429: requests
            .filter(({ client }) => client !== 'burst')
            .reduce((sum, { rows }) => sum + rows.filter((row) => row.s === 429).length, 0),
        preflight: json<Preflight>(join(dir, 'preflight.json')),
        final: json<{ problems: Problem[] }>(join(dir, 'final-check.json')),
        restore: json<RoundTrip>(join(dir, 'restore.json')),
        interrupted: existsSync(join(dir, 'interrupted')),
        health: lines<HealthRow>(join(dir, 'health.jsonl')),
    };
    const v = verdict(logs);
    const out: string[] = [v.pass ? 'PASS' : `FAIL: ${v.reasons.join('; ')}`, ''];
    const add = (line = '') => out.push(line);
    if (existsSync(join(dir, 'build-info.txt')))
        add(`build ${readFileSync(join(dir, 'build-info.txt'), 'utf8').trim()}`);
    add(`run ${dir}`);
    const seed = chaos.find((row) => row.event === 'work')?.seed;
    if (seed !== undefined) add(`seed ${seed} — replay with SEED=${seed}`);

    add('\nOPS');
    const groups = Map.groupBy(ops, (row) => `${row.domain} ${row.op}`);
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
    for (const cls of FAIL_CLASSES) {
        const rows = ops.filter((row) => row.cls === cls);
        if (rows.length === 0) continue;
        add(`\n${cls}: ${rows.length}`);
        for (const row of rows.slice(0, 8)) {
            add(
                `  ${new Date(row.t).toISOString()} u${row.user} ${row.domain} ${row.op} → ${row.status}: ${row.detail ?? ''}`,
            );
        }
    }

    const heavy = ops.filter((row) => row.domain === 'heavy');
    if (heavy.length > 0) add('\nHEAVY seed and backup times');
    for (const row of heavy) add(`  u${row.user} ${row.op}: ${row.n} in ${Math.round(row.ms / 1000)} s, ${row.cls}`);
    const roundTrip = logs.restore;
    if (roundTrip) {
        add('\nBACKUP AND RESTORE');
        add(
            `  ${roundTrip.archive || 'no archive'}, ${Math.round(roundTrip.bytes / 2 ** 20)} MB: backup ${roundTrip.backupS} s, restore ${roundTrip.restoreS} s`,
        );
        if (roundTrip.error) add(`  failed: ${roundTrip.error}`);
        for (const line of roundTrip.output ?? []) add(`    ${line}`);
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
    if (v.health.length > 0) {
        add(
            `  after a ${Math.round(WARMUP_SHARE * 100)}% warm-up: start → end (peak); first-third → last-third median, their ratio`,
        );
    }
    for (const { name, bytes, trend: t } of v.health) {
        const show = (n: number) => (bytes ? `${Math.round(n / 2 ** 20)} MB` : String(n));
        const ratio = t.first > 0 ? `${(t.last / t.first).toFixed(2)}×` : '-';
        add(
            `  ${name.padEnd(16)} ${show(t.start)} → ${show(t.end)} (peak ${show(t.peak)}); ${show(t.first)} → ${show(t.last)}, ${ratio}${t.rising ? ', still rising' : ''}`,
        );
    }
    let largest = { wal: '', bytes: 0 };
    for (const row of logs.health) {
        for (const [file, bytes] of Object.entries(row.files ?? {})) {
            if (file.endsWith('.db-wal') && bytes > largest.bytes) largest = { wal: file, bytes };
        }
    }
    if (largest.bytes > 0) add(`  largest WAL: ${largest.wal} ${Math.round(largest.bytes / 2 ** 20)} MB`);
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
    for (const problem of (logs.final?.problems ?? []).filter((p) => !isTolerated(p)).slice(0, 30)) {
        add(`  ${problem.what}: ${problem.detail.slice(0, 400)}`);
    }
    const text = `${out.join('\n')}\n`;
    writeFileSync(join(dir, 'summary.txt'), text);
    process.stdout.write(text);
    return v;
}

if (import.meta.main) {
    const dir = process.argv[2];
    if (!dir) throw new Error('give the run folder to report on');
    process.exit(report(dir).pass ? 0 : 1);
}
