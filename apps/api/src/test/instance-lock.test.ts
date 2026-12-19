import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DATA_LOCK_FILE } from '../lib/config/data-lock';
import { SERVER_DIR } from '../lib/config/paths';
import { TEST_DATA_DIR } from './test-env';

const DATA_ROOT = join(TEST_DATA_DIR, 'instance-lock');
const LOCK_MODULE = resolve(import.meta.dir, '../instance-lock.ts');

// What index.ts runs first, in a process of its own: the lock is per process, so only a second process can contend.
const HOLDER_SCRIPT = `
import ${JSON.stringify(LOCK_MODULE)};
console.log('held');
if (process.env.HOLD) setInterval(() => {}, 1000);
`;

function spawnHolder(hold: boolean, dataRoot = DATA_ROOT) {
    return Bun.spawn([process.execPath, '-e', HOLDER_SCRIPT], {
        env: { ...process.env, EIGEN_DATA_ROOT: dataRoot, ...(hold ? { HOLD: '1' } : {}) },
        stdout: 'pipe',
        stderr: 'pipe',
    });
}

// A racer reads the lock file, as a starting API's first look at it does, and takes the lock once told to go.
const RACER_SCRIPT = `
import { Database } from 'bun:sqlite';
const reader = new Database(process.env.LOCK_FILE);
reader.run('BEGIN;');
reader.query('SELECT count(*) FROM sqlite_master').get();
console.log('ready');
for await (const go of console) break;
await import(${JSON.stringify(LOCK_MODULE)});
reader.close();
console.log('held');
setInterval(() => {}, 1000);
`;

function spawnRacer(dataRoot: string) {
    return Bun.spawn([process.execPath, '-e', RACER_SCRIPT], {
        env: { ...process.env, EIGEN_DATA_ROOT: dataRoot, LOCK_FILE: join(dataRoot, SERVER_DIR, DATA_LOCK_FILE) },
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'pipe',
    });
}

describe('instance lock', () => {
    test('a second process on the same data dir is refused until the first one dies', async () => {
        const first = spawnHolder(true);
        try {
            const reader = first.stdout.getReader();
            expect(new TextDecoder().decode((await reader.read()).value)).toBe('held\n');

            const refused = spawnHolder(false);
            expect(await refused.exited).toBe(1);
            expect(await new Response(refused.stdout).text()).toBe('');
            expect(await new Response(refused.stderr).text()).toContain(resolve(DATA_ROOT));
        } finally {
            first.kill('SIGKILL');
        }
        await first.exited;

        const next = spawnHolder(false);
        expect(await next.exited).toBe(0);
        expect(await new Response(next.stdout).text()).toBe('held\n');
    });

    test('a bundled build, as the release image runs, holds the lock after the garbage collector ran', async () => {
        const dataRoot = join(DATA_ROOT, 'bundled');
        const dir = mkdtempSync(join(TEST_DATA_DIR, 'instance-lock-build-'));
        try {
            // What the entry point and the server do with the module.
            const entry = join(dir, 'entry.ts');
            writeFileSync(
                entry,
                `import ${JSON.stringify(LOCK_MODULE)};
import { releaseInstanceLock } from ${JSON.stringify(LOCK_MODULE)};
process.on('SIGTERM', () => { releaseInstanceLock(); process.exit(0); });
for (let i = 0; i < 5; i++) { Bun.gc(true); await new Promise((resolve) => setImmediate(resolve)); }
console.log('held');
setInterval(() => {}, 1000);
`,
            );
            const built = await Bun.build({
                entrypoints: [entry],
                outdir: join(dir, 'out'),
                target: 'bun',
                splitting: true,
                minify: true,
            });
            expect(built.success).toBe(true);
            const holder = Bun.spawn([process.execPath, join(dir, 'out/entry.js')], {
                env: { ...process.env, EIGEN_DATA_ROOT: dataRoot },
                stdout: 'pipe',
                stderr: 'pipe',
            });
            try {
                expect(new TextDecoder().decode((await holder.stdout.getReader().read()).value)).toBe('held\n');
                const refused = spawnHolder(false, dataRoot);
                expect(await refused.exited).toBe(1);
            } finally {
                holder.kill('SIGKILL');
            }
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    // Two APIs starting together both read the empty lock file (a SHARED lock) before either escalates.
    // BEGIN EXCLUSIVE needs every other SHARED lock gone, so both got SQLITE_BUSY and both exited;
    // BEGIN IMMEDIATE only needs the RESERVED lock, which exactly one of them gets. Staggered test spawns
    // rarely hit that window, so this holds the SHARED lock a racing peer would.
    test('a process that is only reading the lock file does not keep the lock from being taken', async () => {
        const dataRoot = join(DATA_ROOT, 'reader');
        mkdirSync(join(dataRoot, SERVER_DIR), { recursive: true });
        const reader = new Database(join(dataRoot, SERVER_DIR, DATA_LOCK_FILE), { create: true });
        try {
            reader.run('BEGIN;');
            reader.query('SELECT count(*) FROM sqlite_master').get();
            const holder = spawnHolder(false, dataRoot);
            expect(await holder.exited).toBe(0);
            expect(await new Response(holder.stdout).text()).toBe('held\n');
        } finally {
            reader.close();
        }
    });

    // Two APIs starting together each read the lock file, holding its SHARED lock, before either takes the lock.
    // Spawns alone rarely line that up, so each racer holds the read open until both have it, then both take the lock.
    test('two processes started at the same moment leave exactly one holder', async () => {
        const dataRoot = join(DATA_ROOT, 'race');
        mkdirSync(join(dataRoot, SERVER_DIR), { recursive: true });
        const racers = [spawnRacer(dataRoot), spawnRacer(dataRoot)];
        try {
            const lines = racers.map((racer) => racer.stdout.getReader());
            for (const line of lines) expect(new TextDecoder().decode((await line.read()).value)).toBe('ready\n');
            for (const racer of racers) {
                racer.stdin.write('go\n');
                racer.stdin.end();
            }
            const outcomes = await Promise.all(
                racers.map(async (racer, at) => {
                    const line = await lines[at].read();
                    return line.done ? await racer.exited : new TextDecoder().decode(line.value);
                }),
            );
            expect(outcomes.sort()).toEqual([1, 'held\n']);
        } finally {
            for (const racer of racers) racer.kill('SIGKILL');
        }
    });
});
