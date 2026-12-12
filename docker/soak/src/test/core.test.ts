import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gapMs } from '../chaos';
import { ipOf } from '../client';
import type { OpRow, Window } from '../harness';
import { classify, lines, neighbours, readKnobs, rng, settleBulk, tools } from '../harness';
import { fakeRun } from './fake';

const minio: Window = { kind: 'minio', start: 1000, back: 1500, end: 2000 };
const restart: Window = { kind: 'restart', start: 5000, back: 5500, end: 6000 };
const kill: Window = { kind: 'kill', start: 8000, back: Number.POSITIVE_INFINITY, end: Number.POSITIVE_INFINITY };
const windows = [minio, restart, kill];
const span = (from: number, to: number, s3 = false) => ({ from, to, s3 });

test('a 2xx is ok, anywhere', () => {
    expect(classify(200, span(0, 10), windows)).toBe('ok');
    expect(classify(204, span(1500, 1600, true), windows)).toBe('ok');
});

test('outside a window, failures keep their class', () => {
    expect(classify(404, span(0, 10), windows)).toBe('FAIL_STATUS');
    expect(classify(500, span(0, 10), windows)).toBe('FAIL_5XX');
    expect(classify(503, span(0, 10, true), windows)).toBe('FAIL_5XX');
    expect(classify(502, span(0, 10), windows)).toBe('FAIL_5XX');
    expect(classify(0, span(0, 10), windows)).toBe('FAIL_NET');
});

test('a minio window tolerates a 503 or no answer on an S3 op only', () => {
    expect(classify(503, span(1500, 1600, true), windows)).toBe('chaos');
    expect(classify(0, span(1500, 1600, true), windows)).toBe('chaos');
    expect(classify(503, span(1500, 1600, false), windows)).toBe('FAIL_5XX');
    expect(classify(0, span(1500, 1600, false), windows)).toBe('FAIL_NET');
    expect(classify(500, span(1500, 1600, true), windows)).toBe('FAIL_5XX');
    expect(classify(502, span(1500, 1600, true), windows)).toBe('FAIL_5XX');
});

test('a restart or kill window tolerates a 502, 503 or no answer on any op', () => {
    for (const at of [5500, 9000]) {
        expect(classify(502, span(at, at + 10), windows)).toBe('chaos');
        expect(classify(503, span(at, at + 10), windows)).toBe('chaos');
        expect(classify(0, span(at, at + 10), windows)).toBe('chaos');
        expect(classify(500, span(at, at + 10), windows)).toBe('FAIL_5XX');
        expect(classify(404, span(at, at + 10), windows)).toBe('FAIL_STATUS');
    }
});

test('after the API is back, the grace forgives a 503 but no longer a 502 or no answer', () => {
    expect(classify(503, span(5800, 5900), windows)).toBe('chaos');
    expect(classify(502, span(5800, 5900), windows)).toBe('FAIL_5XX');
    expect(classify(0, span(5800, 5900), windows)).toBe('FAIL_NET');
});

test('an op that overlaps a window at either end is in it', () => {
    expect(classify(503, span(900, 1001, true), windows)).toBe('chaos');
    expect(classify(503, span(1999, 3000, true), windows)).toBe('chaos');
    expect(classify(503, span(2001, 3000, true), windows)).toBe('FAIL_5XX');
    expect(classify(502, span(4000, 5000), windows)).toBe('chaos');
    expect(classify(502, span(4000, 4999), windows)).toBe('FAIL_5XX');
});

test('a 429 to a user fails in every window', () => {
    expect(classify(429, span(0, 10), windows)).toBe('FAIL_STATUS');
    expect(classify(429, span(5500, 5600), windows)).toBe('FAIL_STATUS');
});

test('ipOf gives each client its own RFC 2544 address', () => {
    expect(ipOf('admin')).toBe('198.18.0.1');
    expect(ipOf('outsider')).toBe('198.18.1.1');
    expect(ipOf('burst')).toBe('198.18.2.1');
    expect(ipOf(0)).toBe('198.18.0.10');
    expect(ipOf(19)).toBe('198.18.0.29');
    const all = new Set([
        ipOf('admin'),
        ipOf('outsider'),
        ipOf('burst'),
        ...Array.from({ length: 245 }, (_, i) => ipOf(i)),
    ]);
    expect(all.size).toBe(248);
});

test('neighbours are the users either side in the ring, each once', () => {
    expect(neighbours(0, 5)).toEqual([1, 4]);
    expect(neighbours(1, 2)).toEqual([0]);
});

test('rng replays a sequence from its seed', () => {
    const a = rng(5);
    const b = rng(5);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
    expect(rng(6)()).not.toBe(rng(5)());
});

test('tools stay in range and replay', () => {
    const t = tools(rng(3));
    for (let i = 0; i < 500; i++) {
        const size = t.subsetSize(10);
        expect(size).toBeGreaterThanOrEqual(1);
        expect(size).toBeLessThanOrEqual(10);
        const k = t.int(2, 6);
        expect(k).toBeGreaterThanOrEqual(2);
        expect(k).toBeLessThanOrEqual(6);
    }
    expect(new Set(t.sample([1, 2, 3, 4, 5], 3)).size).toBe(3);
    expect(t.sample([1, 2], 5)).toHaveLength(2);
    const seen = new Map<string, number>();
    const items = [
        { key: 'a', weight: 1 },
        { key: 'b', weight: 3 },
        { key: 'c', weight: 0 },
    ];
    for (let i = 0; i < 2000; i++) {
        const { key } = t.weighted(items);
        seen.set(key, (seen.get(key) ?? 0) + 1);
    }
    expect(seen.has('c')).toBe(false);
    expect(seen.get('b') ?? 0).toBeGreaterThan(seen.get('a') ?? 0);
    expect(t.bytes(17)).toHaveLength(17);
    expect(tools(rng(9)).bytes(32)).toEqual(tools(rng(9)).bytes(32));
});

test('without SEED each run draws a fresh seed, and SEED=n replays n', () => {
    const before = Bun.env.SEED;
    try {
        delete Bun.env.SEED;
        const seeds = [readKnobs().seed, readKnobs().seed];
        expect(seeds[0]).not.toBe(seeds[1]);
        for (const seed of seeds) {
            expect(Number.isInteger(seed)).toBe(true);
            expect(seed).toBeGreaterThan(0);
            expect(seed).toBeLessThan(2 ** 31);
        }
        Bun.env.SEED = '123456789';
        expect(readKnobs().seed).toBe(123456789);
    } finally {
        if (before === undefined) delete Bun.env.SEED;
        else Bun.env.SEED = before;
    }
});

test('a chaos gap is drawn uniformly from half to one and a half times its interval, the same for the same seed', () => {
    expect(gapMs(() => 0, 600)).toBe(300_000);
    expect(gapMs(() => 0.5, 600)).toBe(600_000);
    const schedule = (seed: number) => {
        const rand = rng(seed);
        return Array.from({ length: 200 }, () => gapMs(rand, 900));
    };
    const gaps = schedule(7);
    for (const gap of gaps) {
        expect(gap).toBeGreaterThanOrEqual(450_000);
        expect(gap).toBeLessThan(1_350_000);
    }
    expect(Math.min(...gaps)).toBeLessThan(550_000);
    expect(Math.max(...gaps)).toBeGreaterThan(1_250_000);
    expect(schedule(7)).toEqual(gaps);
    expect(schedule(8)).not.toEqual(gaps);
});

const root = mkdtempSync(join(tmpdir(), 'soak-core-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

test("a bulk's refusals a chaos window may have caused are chaos, and outside one a FAIL_OUTCOME", async () => {
    const { run, stop } = fakeRun(mkdtempSync(join(root, 'run-')), () => new Response());
    stop();
    const user = run.users[0];
    const answer = { status: 200, data: { failed: [{ id: 'x', message: 'failed' }] }, error: null };
    const unsure: string[] = [];
    const bulk = () =>
        settleBulk(
            run,
            user,
            { domain: 'mail', op: 'move', from: Date.now() },
            answer,
            ['x', 'y'],
            (ids) => unsure.push(...ids),
            () => true,
        );
    expect(await bulk()).toEqual(['x']);
    run.windows.push({ kind: 'kill', start: Date.now() - 10, back: Date.now(), end: Date.now() + 60_000 });
    expect(await bulk()).toEqual(['x']);
    expect(unsure).toEqual(['x', 'x']);
    const rows = lines<OpRow>(join(run.dir, 'ops-w0.jsonl')).filter((row) => row.op === 'move-refused');
    expect(rows.map((row) => row.cls)).toEqual(['FAIL_OUTCOME', 'chaos']);
});
