// `bun run check`: every gate CI runs and every workspace's tests, side by side on the machine's cores, the API suite
// on several isolated workers in CI's one shuffled order with its slow tests on, with CI's 30 s test timeout. Each
// step's output is printed whole when the step ends, so steps that run together never interleave. Every step runs to
// its end, the summary names each failed step, and the exit code is 1 when any failed. `bun run check` starts it with
// --no-env-file, so no step inherits the root .env files' settings.

import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { listWorkspaces } from './workspaces';

type Step = { name: string; cmd: string[]; cwd?: string; cores?: number; env?: Record<string, string> };
type Result = Step & { ok: boolean; seconds: number };

// On a 10-core Apple Silicon Mac the API suite took 243 s on 8 workers, 290 s on 6, and 298 s on 10, where tests that
// wait on a transform child timed out.
const API_WORKERS = 8;

const GATES: Step[] = [
    { name: 'dedupe', cmd: ['bun', 'dedupe', '--check'] },
    { name: 'lint', cmd: ['bun', 'run', 'lint'] },
    { name: 'typecheck', cmd: ['bun', 'run', 'typecheck'] },
    { name: 'typecheck scripts', cmd: ['bun', 'check', '--no-script', '-p', 'scripts/tsconfig.json'] },
    { name: 'home imports', cmd: ['bun', 'scripts/check-home-imports.ts'] },
    { name: 'test layout', cmd: ['bun', 'scripts/check-test-layout.ts'] },
    { name: 'docs links', cmd: ['bun', 'scripts/check-docs-links.ts'] },
    { name: 'standards', cmd: ['bun', 'run', 'standards'] },
    { name: 'primitives', cmd: ['bun', 'run', 'primitives:check'] },
];

// Every workspace with a `test` script, as `bun --filter '*' test` finds them. The API suite takes the workers and
// the per-file timings CI uses, which start its slowest files first, and CI's seed, so an order bug fails here alike.
const suites: Step[] = [];
for (const workspace of await listWorkspaces()) {
    const pkg = await Bun.file(`${workspace}/package.json`).json();
    if (!pkg.scripts?.test) continue;
    const api = workspace === 'apps/api';
    const cmd = ['bun', 'run', 'test', '--timeout=30000'];
    if (api) cmd.push(`--parallel=${API_WORKERS}`, '--timings=src/test/timings.json', '--randomize', '--seed=11');
    // Without the flag the API suite skips its slow tests, such as a backup killed halfway.
    const env = api ? { EIGEN_SLOW_TESTS: '1' } : undefined;
    suites.push({ name: `test ${workspace}`, cmd, cwd: workspace, cores: api ? API_WORKERS : 1, env });
}
// The longest suites start first, so the shorter ones fill the cores around them. The sheet suite runs its files one
// after another, so a late start would set the whole check's time.
const LONGEST = ['apps/api', 'packages/sheet', 'packages/formula'];
const rank = (step: Step) => {
    const index = LONGEST.indexOf(step.cwd ?? '');
    return index < 0 ? LONGEST.length : index;
};
suites.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));

const logs = mkdtempSync(join(tmpdir(), 'eigen-check-'));
const started = performance.now();

async function run(step: Step, index: number): Promise<Result> {
    const log = join(logs, `${index}.log`);
    // One descriptor for both streams keeps stdout and stderr in the order the step wrote them.
    const fd = openSync(log, 'a');
    const begin = performance.now();
    const env = { ...process.env, ...step.env };
    const child = Bun.spawn(step.cmd, { cwd: step.cwd, env, stdin: 'ignore', stdout: fd, stderr: fd });
    const ok = (await child.exited) === 0;
    closeSync(fd);
    const seconds = (performance.now() - begin) / 1000;
    console.log(`\n── ${step.name}: ${ok ? 'ok' : 'FAILED'} in ${seconds.toFixed(1)} s ──\n`);
    process.stdout.write(readFileSync(log));
    return { ...step, ok, seconds };
}

// Tests that time a run or sit near the timeout fail by turns on a machine with more processes than cores, and all at
// once the steps would run some fifty on ten cores. So a step starts, in order, only while the cores it takes are free.
const CORES = availableParallelism();
const coresOf = (step: Step) => Math.min(step.cores ?? 1, CORES);

async function runAll(steps: Step[]): Promise<Result[]> {
    const results: Result[] = [];
    const running = new Set<Promise<void>>();
    let free = CORES;
    let next = 0;
    while (next < steps.length || running.size > 0) {
        while (next < steps.length && coresOf(steps[next]) <= free) {
            const index = next++;
            const cores = coresOf(steps[index]);
            free -= cores;
            const task = run(steps[index], index).then((result) => {
                results[index] = result;
                free += cores;
                running.delete(task);
            });
            running.add(task);
        }
        await Promise.race(running);
    }
    return results;
}

const results = await runAll([...suites, ...GATES]);
rmSync(logs, { recursive: true, force: true });

console.log(`\n── check: ${((performance.now() - started) / 1000).toFixed(1)} s ──`);
for (const result of results) {
    console.log(`  ${result.ok ? 'ok    ' : 'FAILED'}  ${result.name} (${result.seconds.toFixed(1)} s)`);
}
const failed = results.filter((result) => !result.ok);
if (failed.length > 0) {
    console.error(
        `\n${failed.length} of ${results.length} steps failed: ${failed.map((step) => step.name).join(', ')}`,
    );
    process.exit(1);
}
