import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OpRow } from '../lib';
import { apiRoutes } from '../routes';
import type { HealthRow, RunLogs } from '../summary';
import { MIN_ACKED_OPS, report, trend, verdict } from '../summary';

const op = (cls: OpRow['cls'], status = 200): OpRow => ({
    t: 1000,
    user: 0,
    domain: 'drive',
    op: 'upload',
    n: 1,
    status,
    ms: 5,
    cls,
});

function clean(): RunLogs {
    return {
        ops: [op('ok'), op('ok')],
        chaos: [
            { t: 100, event: 'pause', kind: 'minio' },
            { t: 200, event: 'drained', ms: 50 },
            { t: 300, event: 'window', kind: 'restart', window: { kind: 'restart', start: 300, back: 350, end: 400 } },
        ],
        lag: [
            { t: 10, ms: 2 },
            { t: 20, ms: 4 },
            { t: 350, ms: 9000 },
        ],
        requests429: 0,
        preflight: { burst429: true, userStatus: 200 },
        final: { problems: [] },
        interrupted: false,
        health: [{ t: 0, stats: '' }],
        warmupShare: 0.2,
    };
}

test('clean logs pass', () => {
    const v = verdict(clean());
    expect(v.reasons).toEqual([]);
    expect(v.pass).toBe(true);
});

test('each failure class of an op fails the run, named and counted', () => {
    for (const cls of ['FAIL_5XX', 'FAIL_STATUS', 'FAIL_OUTCOME', 'FAIL_NET', 'FAIL_BACKUP', 'LEAK'] as const) {
        const logs = clean();
        logs.ops.push(op(cls, 500), op(cls, 500));
        const v = verdict(logs);
        expect(v.pass).toBe(false);
        expect(v.reasons).toEqual([`2 ${cls}`]);
    }
});

test('a backup that failed or did not verify fails the run; one a restart cut short is chaos', () => {
    const logs = clean();
    const backup = (cls: OpRow['cls']): OpRow => ({ ...op(cls), domain: 'heavy', op: 'verify', ms: 90_000 });
    logs.ops.push(backup('ok'), backup('chaos'));
    expect(verdict(logs).tolerated).toEqual({ chaos: 1 });
    logs.ops.push(backup('FAIL_BACKUP'));
    expect(verdict(logs).reasons).toEqual(['1 FAIL_BACKUP']);
});

test('a drain that timed out and a chaos act that failed fail the run', () => {
    const logs = clean();
    logs.chaos.push({ t: 500, event: 'drain-timeout', cls: 'FAIL_DRAIN' });
    logs.chaos.push({ t: 600, event: 'kill-failed', cls: 'FAIL_CHAOS' });
    expect(verdict(logs).reasons).toEqual(['1 FAIL_DRAIN', '1 FAIL_CHAOS']);
});

test('a final-check problem and a leak fail the run by name', () => {
    const logs = clean();
    logs.final = {
        problems: [
            { what: 'drive rows vs bytes', detail: 'u0' },
            { what: 'drive rows vs bytes', detail: 'u1' },
            { what: 'LEAK', detail: 'outsider read a canary' },
        ],
    };
    expect(verdict(logs).reasons).toEqual(['final check: 2 drive rows vs bytes', 'final check: 1 LEAK']);
});

test('a lost document marker or chat message fails the run, an uncertain one is counted', () => {
    const logs = clean();
    logs.final = {
        problems: [
            { what: 'LOST_EDIT', detail: 'team sheets stored state: dm0x1 by u0 acknowledged, missing' },
            { what: 'uncertain', detail: 'team sheets dm1x2' },
            { what: 'uncertain', detail: 'chat cm1x3' },
        ],
    };
    const v = verdict(logs);
    expect(v.reasons).toEqual(['final check: 1 LOST_EDIT']);
    expect(v.tolerated).toEqual({ uncertain: 2 });
});

test('a 429 to a user, a missing final check, a missing preflight 429 and an interrupt fail the run', () => {
    const logs = clean();
    logs.requests429 = 3;
    logs.final = undefined;
    logs.preflight = { burst429: false, userStatus: 200 };
    logs.interrupted = true;
    expect(verdict(logs).reasons).toEqual([
        'interrupted',
        'preflight: no 429 to the burst, the per-IP limit does not see X-Real-IP',
        '3 FAIL_STATUS (429 to a user)',
        'no final check',
    ]);
    logs.preflight = undefined;
    expect(verdict(logs).reasons).toContain('no preflight');
    logs.preflight = { burst429: true, userStatus: 429 };
    expect(verdict(logs).reasons).toContain('preflight: a user got 429 after the burst');
});

test('a run without a health sample fails, as when the probe could not sign in', () => {
    const logs = clean();
    logs.health = [];
    expect(verdict(logs).reasons).toEqual(['health: no samples, so the probe never ran']);
});

test('chaos answers and tolerated problems are counted, never a FAIL', () => {
    const logs = clean();
    logs.ops.push(op('chaos', 503), op('chaos', 0), op('chaos', 502), op('DOVECOT_RACE', 0), op('ACCESS_RACE', 403));
    logs.ops.push(op('refused', 403));
    logs.final = {
        problems: [
            { what: 'uncertain', detail: 'u0 file' },
            { what: 'uncertain', detail: 'u1 file' },
            { what: 'RELAY_LOST', detail: 'u2 copy of evt-u0-1 missing' },
            { what: 'DOVECOT_TWO_FOLDERS', detail: 'u1 soak-u1-9 in two folders: INBOX, Archive' },
        ],
    };
    const v = verdict(logs);
    expect(v.pass).toBe(true);
    expect(v.tolerated).toEqual({
        chaos: 3,
        DOVECOT_RACE: 1,
        ACCESS_RACE: 1,
        uncertain: 2,
        RELAY_LOST: 1,
        DOVECOT_TWO_FOLDERS: 1,
    });
});

test('the largest /health gap is reported outside restart and kill windows, never a FAIL', () => {
    const logs = clean();
    logs.lag.push({ t: 700, ms: 2500 }, { t: 800, ms: 0, err: 'refused' });
    logs.chaos.push({
        t: 750,
        event: 'window',
        kind: 'kill',
        window: { kind: 'kill', start: 750, back: 800, end: 850 },
    });
    const v = verdict(logs);
    expect(v.pass).toBe(true);
    expect(v.gap).toEqual({ samples: 3, max: 2500, p50: 4, p99: 2500, errors: 0 });
});

test("a restart Docker's policy made after a crash fails, summed over the counts a manual start resets", () => {
    const logs = clean();
    logs.chaos.push(
        { t: 10, event: 'crashes', n: 0 },
        { t: 20, event: 'restart', kind: 'restart' },
        { t: 30, event: 'crashes', n: 0 },
        { t: 40, event: 'kill', kind: 'kill' },
        { t: 50, event: 'crashes', n: 0 },
    );
    expect(verdict(logs).pass).toBe(true);
    logs.chaos.push(
        { t: 60, event: 'crashes', n: 1 },
        { t: 70, event: 'final-restart' },
        { t: 80, event: 'crashes', n: 2 },
    );
    expect(verdict(logs).reasons).toEqual(['3 eigen-api crashes, restarted by Docker']);
});

const MB = 2 ** 20;

// One health row every 30 s, as the probe writes them; with a warm-up share of 0.2, ten rows leave eight after it.
const healthRows = (values: readonly Omit<HealthRow, 't' | 'stats'>[]): HealthRow[] =>
    values.map((row, i) => ({ t: i * 30_000, stats: '', ...row }));

test('a trend takes start, end and peak from every sample and the medians from the thirds after the warm-up', () => {
    const series = [100, 50, 10, 12, 11, 13, 20, 22, 21, 30, 31, 36].map((v, i) => ({ t: i, v }));
    expect(trend(series, 3)).toEqual({
        start: 100,
        end: 36,
        peak: 100,
        first: 12,
        last: 31,
        rising: true,
    });
    const levelled = [10, 11, 12, 20, 21, 22, 30, 31, 31, 30].map((v, i) => ({ t: i, v }));
    expect(trend(levelled, 0)?.rising).toBe(false);
    expect(trend(series.slice(0, 2), 0)).toBeNull();
});

test('a flat memory passes, and its trend is reported', () => {
    const logs = clean();
    logs.health = healthRows(Array.from({ length: 30 }, (_, i) => ({ rss: (400 + (i % 3)) * MB, fds: 80 })));
    const v = verdict(logs);
    expect(v.reasons).toEqual([]);
    expect(v.health.find((s) => s.name === 'API RSS')?.trend.first).toBe(401 * MB);
});

test('memory or fds whose last third is over 1.5 times the first and still rising fail the run', () => {
    const logs = clean();
    const climb = (i: number) => (i < 20 ? 400 : 400 + (i - 19) * 40);
    logs.health = healthRows(Array.from({ length: 30 }, (_, i) => ({ rss: climb(i) * MB, fds: climb(i) })));
    expect(verdict(logs).reasons).toEqual([
        'API RSS grew 1.65 times from the first third to the last and still rises',
        'API open fds grew 1.65 times from the first third to the last and still rises',
    ]);
    const levelled = (i: number) => (i < 20 ? 400 : 800);
    logs.health = healthRows(Array.from({ length: 30 }, (_, i) => ({ rss: levelled(i) * MB })));
    expect(verdict(logs).reasons).toEqual([]);
});

test('a steady leak from the start fails, though no third is far over the one before it', () => {
    const logs = clean();
    logs.health = healthRows(Array.from({ length: 30 }, (_, i) => ({ rss: (10 + 10 * i) * MB })));
    expect(verdict(logs).reasons).toEqual(['API RSS grew 2.52 times from the first third to the last and still rises']);
});

test('a WAL that passes the bar in one sample fails, during the warm-up too; one just under it throughout passes', () => {
    const logs = clean();
    const wal = 'home/u0/mounts/m/metadata.db-wal';
    logs.health = healthRows(Array.from({ length: 10 }, () => ({ files: { [wal]: 250 * MB } })));
    expect(verdict(logs).reasons).toEqual([]);
    const spike = (i: number): Record<string, number> => ({ [wal]: i === 1 ? 300 * MB : 10 * MB });
    logs.health = healthRows(Array.from({ length: 10 }, (_, i) => ({ files: spike(i) })));
    expect(verdict(logs).reasons).toEqual([`WAL ${wal} reached 300 MB, over the 256 MB bar`]);
});

test('a mail queue that holds one deferred row through the last third passes while the row is young', () => {
    const logs = clean();
    logs.health = healthRows(
        Array.from({ length: 10 }, (_, i) =>
            i < 5 ? { mailQueue: 0 } : { mailQueue: 1, mailQueueAgeS: (i - 5) * 30 },
        ),
    );
    expect(verdict(logs).reasons).toEqual([]);
});

test('a mail queue row older than the bar after the warm-up fails the run, one during the warm-up passes', () => {
    const logs = clean();
    logs.health = healthRows(Array.from({ length: 10 }, (_, i) => ({ mailQueueAgeS: i === 0 ? 4000 : 0 })));
    expect(verdict(logs).reasons).toEqual([]);
    logs.health = healthRows(Array.from({ length: 10 }, (_, i) => ({ mailQueue: 1, mailQueueAgeS: 1700 + i * 30 })));
    expect(verdict(logs).reasons).toEqual(['mail queue held a row 1970 s old, over the 1800 s bar']);
});

test('each enabled domain needs enough acknowledged ops, and tolerated answers may excuse only a share of them', () => {
    const logs = clean();
    const of = (domain: string, cls: OpRow['cls'], n: number) =>
        Array.from({ length: n }, () => ({ ...op(cls), domain }));
    logs.chaos.push({ t: 1, event: 'work', domains: ['drive', 'chat'] });
    logs.ops = [...of('drive', 'ok', MIN_ACKED_OPS), ...of('chat', 'ok', MIN_ACKED_OPS)];
    expect(verdict(logs).reasons).toEqual([]);
    logs.ops = [...of('drive', 'ok', MIN_ACKED_OPS), ...of('chat', 'ok', MIN_ACKED_OPS - 1)];
    expect(verdict(logs).reasons).toEqual([`chat: ${MIN_ACKED_OPS - 1} acknowledged ops, under ${MIN_ACKED_OPS}`]);
    logs.ops = [...of('drive', 'ok', MIN_ACKED_OPS), ...of('chat', 'ok', 30), ...of('chat', 'chaos', 31)];
    expect(verdict(logs).reasons).toEqual(['chat: 31 of 61 ops tolerated, over 50%']);
    logs.ops = [...of('drive', 'ok', MIN_ACKED_OPS), ...of('chat', 'ok', 30), ...of('chat', 'chaos', 20)];
    logs.ops.push(...of('chat', 'ACCESS_RACE', 11));
    expect(verdict(logs).reasons).toEqual(['chat: 31 of 61 ops tolerated, over 50%']);
});

// A run folder as soak.sh starts it, the API served under /eigen.
function runDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'soak-summary-'));
    writeFileSync(join(dir, 'stack.env'), "BASE='http://localhost:9/eigen'\n");
    return dir;
}

test('the summary names the seed the run logged, near the top', () => {
    const dir = runDir();
    try {
        writeFileSync(
            join(dir, 'chaos.jsonl'),
            `${JSON.stringify({ t: 1, event: 'work', domains: [], seed: 123456789 })}\n`,
        );
        report(dir);
        const head = readFileSync(join(dir, 'summary.txt'), 'utf8').split('\n').slice(0, 5);
        expect(head).toContain('seed 123456789 — replay with SEED=123456789');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('the route table is every route call in the API, its paths literal', () => {
    const routes = apiRoutes();
    expect(routes.length).toBeGreaterThan(150);
    expect(routes.every((route) => route.path.startsWith('/'))).toBe(true);
    const named = routes.map((route) => `${route.method} ${route.path}`);
    expect(named).toContain('GET /drive/:ownerId/:mountId/root');
    expect(new Set(named).size).toBe(named.length);
});

test('the summary counts the routes the requests reached, a literal segment over a parameter', () => {
    const dir = runDir();
    try {
        const rows = [
            { method: 'GET', path: '/eigen/drive/u1/default/root', s: 200 },
            { method: 'GET', path: '/eigen/drive/u1/default/root', s: 200 },
            { method: 'GET', path: '/eigen/drive/u1/mime/trash', s: 200 },
            { method: 'POST', path: '/eigen/auth/sign-in/email', s: 200 },
        ];
        writeFileSync(join(dir, 'req-u0.jsonl'), rows.map((row) => `${JSON.stringify(row)}\n`).join(''));
        report(dir);
        const text = readFileSync(join(dir, 'summary.txt'), 'utf8');
        const counted = apiRoutes().filter((route) => route.logged).length;
        expect(text).toContain(`routes used 2/${counted}; never used, by area:`);
        const drive = text.split('\n').find((line) => line.startsWith('    drive: '));
        const unused = drive?.slice('    drive: '.length).split(', ');
        expect(unused).not.toContain('GET /drive/:ownerId/:mountId/root');
        expect(unused).not.toContain('GET /drive/:ownerId/mime/:mimeType');
        expect(unused).toContain('GET /drive/:ownerId/:mountId/trash');
        expect(text).toContain('WS /ws/collab/:ownerId/:mountId/:pathId');
        expect(text).toContain('POST /mail/deliver/:to');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
