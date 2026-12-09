import { expect, test } from 'bun:test';
import type { OpRow } from '../lib';
import type { RunLogs } from '../summary';
import { verdict } from '../summary';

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
    };
}

test('clean logs pass', () => {
    const v = verdict(clean());
    expect(v.reasons).toEqual([]);
    expect(v.pass).toBe(true);
});

test('each failure class of an op fails the run, named and counted', () => {
    for (const cls of ['FAIL_5XX', 'FAIL_STATUS', 'FAIL_OUTCOME', 'FAIL_NET'] as const) {
        const logs = clean();
        logs.ops.push(op(cls, 500), op(cls, 500));
        const v = verdict(logs);
        expect(v.pass).toBe(false);
        expect(v.reasons).toEqual([`2 ${cls}`]);
    }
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

test('chaos answers and tolerated problems are counted, never a FAIL', () => {
    const logs = clean();
    logs.ops.push(op('chaos', 503), op('chaos', 0), op('chaos', 502));
    logs.final = {
        problems: [
            { what: 'uncertain', detail: 'u0 file' },
            { what: 'uncertain', detail: 'u1 file' },
            { what: 'RELAY_LOST', detail: 'u2 copy of evt-u0-1 missing' },
        ],
    };
    const v = verdict(logs);
    expect(v.pass).toBe(true);
    expect(v.tolerated).toEqual({ chaos: 3, uncertain: 2, RELAY_LOST: 1 });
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

test('eigen-api starts once per restart, kill and final restart; another start fails', () => {
    const logs = clean();
    logs.chaos.push(
        { t: 10, event: 'api-starts', n: 2 },
        { t: 20, event: 'restart', kind: 'restart' },
        { t: 30, event: 'kill', kind: 'kill' },
        { t: 40, event: 'final-restart' },
        { t: 50, event: 'api-starts', n: 5 },
    );
    expect(verdict(logs).pass).toBe(true);
    logs.chaos.push({ t: 60, event: 'final-restart' }, { t: 70, event: 'api-starts', n: 7 });
    expect(verdict(logs).reasons).toEqual(['1 eigen-api starts no restart, kill or final restart explains']);
});
