import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Domain, Problem } from '../lib';
import * as lib from '../lib';
import { fakeRun } from './fake';

// Every docker command goes through `sh`, so a fake one stands in for the stack's containers. Postfix holds the row
// the API deferred during a kill, as on CI run 48793270629, until it is told to retry its queue; a queue it is told to
// keep holds it anyway.
const ROW = {
    queue_name: 'deferred',
    queue_id: 'AB4B9957FCB',
    arrival_time: 1,
    recipients: [{ address: 'soak8@eigen.test', delay_reason: 'Command died with status 7' }],
};
const steps: string[] = [];
let stuck = false;
let flushed = false;
let delivered = false;

mock.module('../lib', () => ({
    ...lib,
    sh: async (cmd: readonly string[]) => {
        // A docker command takes a moment, so a drain bound of 0 s has passed by its first answer.
        await Bun.sleep(2);
        const line = cmd.join(' ');
        if (line.endsWith('postqueue -f')) {
            steps.push('flush');
            flushed = true;
        }
        if (line.endsWith('postqueue -j')) {
            delivered = flushed && !stuck;
            return { code: 0, out: delivered ? '' : `${JSON.stringify(ROW)}\n` };
        }
        if (line.includes(' bun /tmp/')) return { code: 0, out: '[]' };
        return { code: 0, out: line.includes('RestartCount') ? '0' : '' };
    },
}));

const { finalCheck } = await import('../run');

const dirs: string[] = [];
afterAll(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
    steps.length = 0;
    stuck = false;
    flushed = false;
    delivered = false;
});

async function check(finalDrainS: number): Promise<Problem[]> {
    const dir = mkdtempSync(join(tmpdir(), 'soak-final-'));
    dirs.push(dir);
    const { run, stop } = fakeRun(dir, (request) =>
        new URL(request.url).pathname === '/health' ? new Response('ok') : Response.json([]),
    );
    run.knobs.finalDrainS = finalDrainS;
    // The summary reads the stack's base from the run folder, as on a real run.
    writeFileSync(join(dir, 'stack.env'), `BASE='${run.stack.base}'\n`);
    const mail: Domain = {
        name: 'mail',
        weight: 1,
        seed: async () => {},
        ops: [],
        canaryTokens: () => [],
        final: async () => {
            steps.push(delivered ? 'mail final, the queue delivered' : 'mail final, the queue still holding');
            return [];
        },
        save: () => {},
    };
    await finalCheck(run, [mail]);
    stop();
    return JSON.parse(readFileSync(join(dir, 'final-check.json'), 'utf8')).problems;
}

test('the final check has Postfix retry its queue and waits for it to empty before the mail check', async () => {
    const problems = await check(300);
    expect(steps).toEqual(['flush', 'mail final, the queue delivered']);
    expect(problems).toEqual([]);
});

test('a queue still holding a row at the final drain bound is a problem that names the row', async () => {
    stuck = true;
    const problems = await check(0);
    expect(problems).toEqual([
        { what: 'mail queue left', detail: 'AB4B9957FCB to soak8@eigen.test: Command died with status 7' },
    ]);
});
