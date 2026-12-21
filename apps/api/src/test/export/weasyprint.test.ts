import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eventLoopTurn } from '../../lib/core';
import { htmlToPdf, shebangPython } from '../../lib/export/weasyprint';
import renderScript from '../../lib/export/weasyprint-render.py' with { type: 'file' };
import { weasyPrintPython } from '../pdf-test-helpers';
import { rejectionOf } from '../rejection-test-helpers';

const suite = weasyPrintPython ? describe : describe.skip;

const HTML = '<!DOCTYPE html><html><body>x</body></html>';

describe('shebangPython', () => {
    test.each([
        ['#!/usr/bin/python3\nimport sys', '/usr/bin/python3'],
        [
            '#!/opt/homebrew/Cellar/weasyprint/68.1/libexec/bin/python\r\n',
            '/opt/homebrew/Cellar/weasyprint/68.1/libexec/bin/python',
        ],
        ['#!/opt/weasyprint/bin/python3.13\n', '/opt/weasyprint/bin/python3.13'],
        ['#! /usr/bin/env python3\n', 'python3'],
        ['#!/usr/bin/env -S python3 -X utf8\n', 'python3'],
        ['#!/usr/bin/env -S PYTHONUTF8=1 python3.13\n', 'python3.13'],
    ])('%j names %s', (head, python) => {
        expect(shebangPython(head)).toBe(python);
    });

    test.each([
        // pip's launcher for a venv whose path is long or holds a space.
        `#!/bin/sh\n'''exec' "/srv/my venv/bin/python3" "$0" "$@"\n' '''\nimport sys`,
        '#!/usr/bin/env node\n',
        '#!/usr/bin/env -S\n',
        'import sys\n',
        '',
    ])('%j names no python', (head) => {
        expect(shebangPython(head)).toBeNull();
    });
});

// A fresh process, since the probe is cached, with only a stub on PATH: a `weasyprint` launcher whose shebang names a
// stub python. Not python3, which the probe would try next. Its `probe` answers the version probe and its `render` a
// render. `script` runs with htmlToPdf, HTML and `outcome` (a render's PDF text or its status and message) in scope, and
// what it writes last to stdout, after the runner's log lines, comes back parsed. A stub that runs ANNOUNCE settles the
// script's `started()`, as both ends of a pipe in the file system wait for the other, and adds its pid to
// `spawnedPids()`. Only the first render writes to the pipe, so one that should never run hangs on no reader.
const ANNOUNCE =
    'if [ ! -e "$0.pids" ]; then echo $$ > "$0.pids"; echo started > "$0.started"; else echo $$ >> "$0.pids"; fi';

async function runWithStubPython(probe: string, render: string, script: string) {
    const dir = mkdtempSync(join(tmpdir(), 'stub-weasyprint-'));
    const python = join(dir, 'python3.13');
    writeFileSync(python, `#!/bin/sh\nif [ "$2" = -c ]; then\n${probe}\nfi\n/bin/cat > /dev/null\n${render}\n`, {
        mode: 0o755,
    });
    writeFileSync(join(dir, 'weasyprint'), `#!${python}\n`, { mode: 0o755 });
    execFileSync('mkfifo', [`${python}.started`]);
    try {
        const module = JSON.stringify(Bun.resolveSync('../../lib/export/weasyprint', import.meta.dir));
        const proc = Bun.spawn(
            [
                process.execPath,
                '-e',
                `const { htmlToPdf } = await import(${module});
                const { readFile, writeFile } = await import('node:fs/promises');
                const started = () => readFile(${JSON.stringify(`${python}.started`)});
                const spawnedPids = async () => (await readFile(${JSON.stringify(`${python}.pids`)}, 'utf8')).trim().split('\\n').map(Number);
                const HTML = ${JSON.stringify(HTML)};
                const outcome = (render) => render.then(
                    (pdf) => ({ pdf: pdf.toString() }),
                    ({ status, message }) => ({ status, message }),
                );
                ${script}`,
            ],
            { env: { ...process.env, PATH: dir }, stdout: 'pipe', stderr: 'pipe' },
        );
        const [stdout, stderr] = await Promise.all([
            new Response(proc.stdout).text(),
            new Response(proc.stderr).text(),
        ]);
        return { result: JSON.parse(stdout.slice(stdout.lastIndexOf('\n') + 1)), stderr, dir };
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

// One export's outcome.
async function exportWithStubPython(probe: string, render: string) {
    const { result, stderr } = await runWithStubPython(
        probe,
        render,
        'process.stdout.write(JSON.stringify(await outcome(htmlToPdf(HTML))));',
    );
    return { exported: result, stderr };
}

describe('htmlToPdf with a stub WeasyPrint', () => {
    test('one older than 68 answers 501 naming what it found and the minimum', async () => {
        const { exported } = await exportWithStubPython('echo 62.3; exit 0', "printf '%%PDF-'");
        expect(exported).toEqual({ status: 501, message: expect.stringContaining('WeasyPrint 68 or later, not 62.3') });
    });

    test('a crash answers a bare 500 and logs the traceback', async () => {
        const { exported, stderr } = await exportWithStubPython(
            'echo 70.0; exit 0',
            "echo 'Traceback (most recent call last):' >&2; exit 1",
        );
        expect(exported).toEqual({ status: 500, message: 'PDF generation failed' });
        expect(stderr).toContain('Traceback');
    });

    test('a render that segfaults renders once more', async () => {
        const { exported, stderr } = await exportWithStubPython(
            'echo 70.0; exit 0',
            `if [ ! -e "$0.crashed" ]; then : > "$0.crashed"; kill -SEGV $$; fi\nprintf '%%PDF-'`,
        );
        expect(exported).toEqual({ pdf: '%PDF-' });
        expect(stderr).toContain('SIGSEGV');
    });

    test('what a render that succeeds says on stderr goes to the log, its PDF whole', async () => {
        const { exported, stderr } = await exportWithStubPython(
            'echo 70.0; exit 0',
            "echo 'bands grow no margin' >&2; printf '%%PDF-'",
        );
        expect(exported).toEqual({ pdf: '%PDF-' });
        expect(stderr).toContain('[export] WeasyPrint: bands grow no margin');
    });

    test("a launcher's python without WeasyPrint leaves the render to python3", async () => {
        const { result } = await runWithStubPython(
            'case "$0" in */python3) echo 70.0; exit 0;; *) exit 1;; esac',
            '/usr/bin/basename "$0"',
            `const { copyFile } = await import('node:fs/promises');
            await copyFile(process.env.PATH + '/python3.13', process.env.PATH + '/python3');
            process.stdout.write(JSON.stringify(await outcome(htmlToPdf(HTML))));`,
        );
        expect(result).toEqual({ pdf: 'python3\n' });
    });

    test('a render that segfaults twice answers a bare 500', async () => {
        const { exported } = await exportWithStubPython('echo 70.0; exit 0', 'kill -SEGV $$');
        expect(exported).toEqual({ status: 500, message: 'PDF generation failed' });
    });

    test('a render that fails otherwise renders no more', async () => {
        const { exported } = await exportWithStubPython(
            'echo 70.0; exit 0',
            `if [ -e "$0.failed" ]; then printf '%%PDF-'; exit 0; fi\n: > "$0.failed"; exit 1`,
        );
        expect(exported).toEqual({ status: 500, message: 'PDF generation failed' });
    });

    // `exec`, so the timeout kills the sleep itself and nothing holds the probe's stdout open. The script cuts the
    // first spawn's timeout, so the probe's thirty seconds pass in one, and reports the one it was given.
    test('a probe that hangs answers 501 and the next export probes again', async () => {
        const { result } = await runWithStubPython(
            `if [ ! -e "$0.hung" ]; then : > "$0.hung"; exec /bin/sleep 30; fi\necho 70.0; exit 0`,
            "printf '%%PDF-'",
            `const { spawn } = Bun;
            const timeouts = [];
            Bun.spawn = (command, options) => {
                timeouts.push(options.timeout);
                return spawn(command, timeouts.length === 1 ? { ...options, timeout: 1_000 } : options);
            };
            const outcomes = [await outcome(htmlToPdf(HTML)), await outcome(htmlToPdf(HTML))];
            process.stdout.write(JSON.stringify({ outcomes, probeTimeout: timeouts[0] }));`,
        );
        expect(result).toEqual({
            outcomes: [{ status: 501, message: expect.stringContaining('WeasyPrint 68 or later.') }, { pdf: '%PDF-' }],
            probeTimeout: 30_000,
        });
    });

    // A render holds GBs, as a transform child does, so it holds the runner's one slot: each stub render takes a lock
    // dir and reports whether another render held it.
    test('renders run one at a time', async () => {
        const { result } = await runWithStubPython(
            'echo 70.0; exit 0',
            `if /bin/mkdir "$0.lock" 2>/dev/null; then /bin/sleep 0.2; /bin/rmdir "$0.lock"; printf alone; else printf overlap; fi`,
            `const outcomes = await Promise.all(Array.from({ length: 4 }, () => outcome(htmlToPdf(HTML))));
            process.stdout.write(JSON.stringify(outcomes));`,
        );
        expect(result).toEqual(Array(4).fill({ pdf: 'alone' }));
    });

    // A waiting render is priced as an export in the runner's queue: the sixth predicts 150 s of wait, past the bound.
    test('past the waiting renders an export answers 503 busy', async () => {
        const { result } = await runWithStubPython(
            'echo 70.0; exit 0',
            "/bin/sleep 0.2; printf '%%PDF-'",
            `const outcomes = await Promise.all(Array.from({ length: 6 }, () => outcome(htmlToPdf(HTML))));
            process.stdout.write(JSON.stringify(outcomes));`,
        );
        expect(result).toEqual([
            ...Array(5).fill({ pdf: '%PDF-' }),
            { status: 503, message: 'The server is busy, please try again in a moment' },
        ]);
    });

    // The aborted waiter leaves the queue at once, its HTML with it, and never spawns.
    test('a waiting export whose request aborts leaves the queue before the render ahead of it ends', async () => {
        const { result } = await runWithStubPython(
            'echo 70.0; exit 0',
            `${ANNOUNCE}; while [ ! -e "$0.go" ]; do /bin/sleep 0.05; done; printf '%%PDF-'`,
            `const controller = new AbortController();
            const order = [];
            const first = htmlToPdf(HTML).then(() => order.push('the first rendered'));
            const second = htmlToPdf(HTML, 1, controller.signal).then(
                () => order.push('the second rendered'),
                () => order.push('the second left'),
            );
            await started();
            controller.abort();
            await writeFile(process.env.PATH + '/python3.13.go', '');
            await Promise.all([first, second]);
            process.stdout.write(JSON.stringify({ order, spawned: (await spawnedPids()).length }));`,
        );
        expect(result).toEqual({ order: ['the second left', 'the first rendered'], spawned: 1 });
    });

    // The stub execs a sleep far longer than the test, so its pid is the render's: an abort must leave no such process.
    test('an aborted export kills its render, and one still waiting never starts', async () => {
        const { result } = await runWithStubPython(
            'echo 70.0; exit 0',
            `${ANNOUNCE}; exec /bin/sleep 120`,
            `const controller = new AbortController();
            const renders = [outcome(htmlToPdf(HTML, 1, controller.signal)), outcome(htmlToPdf(HTML, 1, controller.signal))];
            await started();
            controller.abort();
            const outcomes = await Promise.all(renders);
            const pids = await spawnedPids();
            const alive = pids.filter((pid) => { try { process.kill(pid, 0); return true; } catch { return false; } });
            process.stdout.write(JSON.stringify({ spawned: pids.length, alive, failed: outcomes.every((o) => !o.pdf) }));`,
        );
        expect(result).toEqual({ spawned: 1, alive: [], failed: true });
    });

    // The wrapper the transform child runs under: the OOM killer takes the render before the API, a data limit, and no core.
    test.skipIf(!existsSync('/proc/self/oom_score_adj'))(
        'a render runs under the limits a transform child takes',
        async () => {
            const { exported } = await exportWithStubPython(
                'echo 70.0; exit 0',
                '/bin/cat /proc/self/oom_score_adj /proc/self/coredump_filter; /bin/grep -E "^Max (data size|core file size)" /proc/self/limits',
            );
            const { pdf } = exported;
            expect(pdf).toStartWith('1000\n00000000\n');
            expect(pdf).not.toMatch(/Max data size\s+unlimited/);
            expect(pdf).toMatch(/Max core file size\s+0\s/);
        },
    );
});

suite('htmlToPdf', () => {
    // A first render caches the probe, so a test's first spawn is its render.
    beforeAll(() => htmlToPdf(HTML));

    test('a render killed by the timeout is the export that was too big, not a failed render', async () => {
        const spawn = spyOn(Bun, 'spawn');
        try {
            const pending = htmlToPdf(HTML);
            // A turn later htmlToPdf has spawned WeasyPrint.
            await eventLoopTurn();
            // SIGTERM is what the spawn timeout sends.
            const spawned = spawn.mock.results.at(-1);
            if (spawned?.type === 'return') spawned.value.kill();
            expect(await rejectionOf(pending)).toMatchObject({
                status: 413,
                message: 'Export failed: the document is too big, or it used too much memory',
            });
        } finally {
            spawn.mockRestore();
        }
    });

    test('a render that finishes returns the PDF', async () => {
        const pdf = await htmlToPdf(HTML);
        expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    });

    // As after a Homebrew upgrade, which removes the Cellar path the launcher named.
    test('a cached interpreter that is gone is probed again', async () => {
        const spawn = spyOn(Bun, 'spawn').mockImplementationOnce(() => {
            throw Object.assign(new Error('ENOENT: no such file or directory, posix_spawn'), { code: 'ENOENT' });
        });
        try {
            const pdf = await htmlToPdf(HTML);
            expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
            expect(spawn.mock.calls.slice(1).some(([cmd]) => cmd.includes('-c'))).toBe(true);
        } finally {
            spawn.mockRestore();
        }
    });

    // A spawn inherits the environment the process started with, and the probe is cached, so a fresh process.
    test('neither the probe nor the render loads a weasyprint.py on PYTHONPATH or in the cwd', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'planted-weasyprint-'));
        const marker = join(dir, 'ran');
        writeFileSync(join(dir, 'weasyprint.py'), `open(${JSON.stringify(marker)}, 'w').write('x')\n`);
        try {
            const module = JSON.stringify(Bun.resolveSync('../../lib/export/weasyprint', import.meta.dir));
            const proc = Bun.spawn(
                [
                    process.execPath,
                    '-e',
                    `const { htmlToPdf } = await import(${module}); process.stdout.write((await htmlToPdf(${JSON.stringify(HTML)})).subarray(0, 5));`,
                ],
                { cwd: dir, env: { ...process.env, PYTHONPATH: dir }, stdout: 'pipe', stderr: 'inherit' },
            );
            const [exitCode, stdout] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
            expect(existsSync(marker)).toBe(false);
            expect(exitCode).toBe(0);
            expect(stdout).toEndWith('\n%PDF-');
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});

// Python's own exit unloads WeasyPrint's C libraries under a glib thread that may still run, which died of a SIGSEGV
// now and then after the whole PDF was out. The script leaves before that exit: an atexit handler that ran would say
// so. It leaves at once, so it removes the temporary folder WeasyPrint writes a document's fonts into itself.
suite('weasyprint-render.py', () => {
    test("a render leaves before Python's exit, its PDF whole and no temporary folder left", async () => {
        const python = weasyPrintPython;
        if (python === null) throw new Error('no Python that imports WeasyPrint');
        const font = readFileSync(
            Bun.resolveSync('@workspace/ui/assets/fonts/inter/Inter-Variable.latin.woff2', import.meta.dir),
        );
        const html = `<!DOCTYPE html><html><head><style>
@font-face { font-family: Probe; src: url(data:font/woff2;base64,${font.toString('base64')}); }
</style></head><body><p style="font-family: Probe">x</p></body></html>`;
        const run = `import atexit, runpy, sys
atexit.register(lambda: sys.stderr.write('python exited'))
sys.argv = sys.argv[1:]
runpy.run_path(sys.argv[0], run_name='__main__')`;
        const dir = mkdtempSync(join(tmpdir(), 'render-exit-'));
        try {
            const proc = Bun.spawn([python, '-I', '-c', run, renderScript], {
                env: { ...process.env, TMPDIR: dir },
                stdin: 'pipe',
                stdout: 'pipe',
                stderr: 'pipe',
            });
            proc.stdin.write(html);
            await proc.stdin.end();
            const [exitCode, pdf, stderr] = await Promise.all([
                proc.exited,
                new Response(proc.stdout).arrayBuffer(),
                new Response(proc.stderr).text(),
            ]);
            expect(exitCode).toBe(0);
            expect(stderr).not.toContain('python exited');
            expect(Buffer.from(pdf).toString('latin1').trimEnd()).toEndWith('%%EOF');
            expect(readdirSync(dir)).toEqual([]);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});
