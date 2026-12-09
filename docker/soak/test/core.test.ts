import { expect, test } from 'bun:test';
import type { Window } from '../lib';
import { classify, ipOf, rng, routeKey, tools } from '../lib';

const minio: Window = { kind: 'minio', start: 1000, end: 2000 };
const restart: Window = { kind: 'restart', start: 5000, end: 6000 };
const kill: Window = { kind: 'kill', start: 8000, end: Number.POSITIVE_INFINITY };
const windows = [minio, restart, kill];
const span = (from: number, to: number, s3 = false) => ({ from, to, s3 });

test('a 2xx or an allowed status is ok, anywhere', () => {
    expect(classify(200, span(0, 10), windows)).toBe('ok');
    expect(classify(204, span(1500, 1600, true), windows)).toBe('ok');
    expect(classify(404, { ...span(0, 10), allow: [404] }, windows)).toBe('ok');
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
    expect(classify(429, { ...span(0, 10), allow: [429] }, windows)).toBe('FAIL_STATUS');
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

test('routeKey hides owners and ids, keeps the route', () => {
    const owners = new Set(['team_abc']);
    expect(routeKey('GET', '/drive/0b6f7a1c2d3e4f508a9b0c1d/default/folder/7f3c9a1011112222?x=1', owners)).toBe(
        'GET /drive/:id/default/folder/:id',
    );
    expect(routeKey('POST', '/drive/team_abc/m1/path/delete', owners)).toBe('POST /drive/:owner/m1/path/delete');
    expect(routeKey('GET', '/mail/u1/mailbox/INBOX', owners)).toBe('GET /mail/u1/mailbox/INBOX');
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
        const size = t.subsetSize(10, 50);
        expect(size).toBeGreaterThanOrEqual(1);
        expect(size).toBeLessThanOrEqual(10);
        const k = t.int(2, 6);
        expect(k).toBeGreaterThanOrEqual(2);
        expect(k).toBeLessThanOrEqual(6);
    }
    expect(new Set(t.sample([1, 2, 3, 4, 5], 3)).size).toBe(3);
    expect(t.sample([1, 2], 5)).toHaveLength(2);
    const seen = new Map<string, number>();
    for (let i = 0; i < 2000; i++) {
        const key = t.weighted({ a: 1, b: 3, c: 0 });
        seen.set(key, (seen.get(key) ?? 0) + 1);
    }
    expect(seen.has('c')).toBe(false);
    expect(seen.get('b') ?? 0).toBeGreaterThan(seen.get('a') ?? 0);
    expect(t.bytes(17)).toHaveLength(17);
    expect(tools(rng(9)).bytes(32)).toEqual(tools(rng(9)).bytes(32));
});
