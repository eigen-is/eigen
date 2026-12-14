// The environment every API test file runs in, set by the preload before any test file loads: a run folder of the
// worker's own as EIGEN_DATA_ROOT, set before the app and auth modules open their SQLite files, and the switch for
// the suites that run only on CI or on request. setup.ts imports it first too.

import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

// Each worker gets a run folder of its own, so no worker unlinks another's open databases.
const TEST_DATA_ROOT = join(import.meta.dir, '../../../../data-test');
// Longer than any run, so a folder this old belongs to a dead one and a live worker's never is.
const STALE_MS = 10 * 60 * 1000;

mkdirSync(TEST_DATA_ROOT, { recursive: true });

// Prunes by age alone: workers share this root, so deleting a young folder would pull open SQLite files from under a
// peer. Every test file reruns this preload, and two workers can pick the same stale folder, so one may lose the race.
const now = Date.now();
for (const name of readdirSync(TEST_DATA_ROOT)) {
    const dir = join(TEST_DATA_ROOT, name);
    try {
        if (now - statSync(dir).mtimeMs <= STALE_MS) continue;
        rmSync(dir, { recursive: true, force: true });
    } catch {
        // A peer removed it first.
    }
}

export const TEST_DATA_DIR = mkdtempSync(join(TEST_DATA_ROOT, `test-${process.pid}-`));
process.env['EIGEN_DATA_ROOT'] = TEST_DATA_DIR;
// Production keeps backups outside the data root; here they sit in the run folder, so workers never share one and
// the prune takes them with the rest.
process.env['EIGEN_BACKUPS_DIR'] = join(TEST_DATA_DIR, 'backups');
process.env['API_URL'] = 'http://localhost';
// The SSO tests' OIDC stub is on a private address, which the SSO plugin reaches only when it is listed. auth.ts reads
// the list once at start, so it is set here, on a port the OS just found free, so two runs don't share one.
const freePort = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
export const SSO_STUB_ORIGIN = `http://127.0.0.1:${freePort.port}`;
freePort.stop(true);
process.env['EIGEN_SSO_PRIVATE_ORIGINS'] = SSO_STUB_ORIGIN;

mkdirSync(join(TEST_DATA_DIR, 'server'), { recursive: true });
mkdirSync(join(TEST_DATA_DIR, 'home'), { recursive: true });

// A suite of tens of seconds runs on CI and when EIGEN_SLOW_TESTS=1 asks, which takes --timeout=30000 too.
export const runSlow = Boolean(process.env['CI'] || process.env['EIGEN_SLOW_TESTS']);
