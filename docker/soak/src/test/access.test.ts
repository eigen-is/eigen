import { afterAll, afterEach, expect, setSystemTime, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AccessChange } from '../access';
import {
    accessFor,
    endChange,
    entryLevel,
    expectedAccess,
    levelIn,
    mustChange,
    settleChanges,
    settleGrant,
    startChange,
} from '../access';
import type { Stack } from '../client';
import { ipOf, makeClient } from '../client';
import type { Domain, OpClass, OpRow, Run, User, Window } from '../harness';
import { classify, judge, lines, readKnobs, tools } from '../harness';
import { checkDomains } from '../run';

type Drive = 'rw' | 'r';

const span = (from: number, to: number) => ({ from, to, s3: false });
const granted: AccessChange<Drive> = { from: 0, to: 10, level: 'rw' };

afterEach(() => setSystemTime());

test('a grant with no change gives none, and one changed before an op gives that change', () => {
    expect(expectedAccess<Drive>([], span(20, 30), [])).toBe('none');
    expect(expectedAccess([granted], span(20, 30), [])).toBe('rw');
    const log: AccessChange<Drive>[] = [granted, { from: 40, to: 45, level: 'r' }, { from: 60, to: 70, level: 'none' }];
    expect(expectedAccess(log, span(50, 55), [])).toBe('r');
    expect(expectedAccess(log, span(80, 90), [])).toBe('none');
});

test('a change that overlaps the op, ends as it starts or is still in flight is a race', () => {
    const log: AccessChange<Drive>[] = [granted, { from: 25, to: 35, level: 'none' }];
    expect(expectedAccess(log, span(20, 30), [])).toBe('race');
    expect(expectedAccess(log, span(30, 40), [])).toBe('race');
    expect(expectedAccess(log, span(35, 40), [])).toBe('race');
    expect(expectedAccess(log, span(10, 24), [])).toBe('race');
    expect(expectedAccess(log, span(11, 24), [])).toBe('rw');
    const inFlight: AccessChange<Drive>[] = [granted, { from: 50, to: Number.POSITIVE_INFINITY, level: 'none' }];
    expect(expectedAccess(inFlight, span(60, 70), [])).toBe('race');
});

test('changes in flight together are a race unless they agree', () => {
    const apart: AccessChange<Drive>[] = [
        granted,
        { from: 10, to: 20, level: 'rw' },
        { from: 12, to: 14, level: 'none' },
    ];
    expect(expectedAccess(apart, span(30, 40), [])).toBe('race');
    const agree: AccessChange<Drive>[] = [
        granted,
        { from: 10, to: 20, level: 'none' },
        { from: 12, to: 14, level: 'none' },
    ];
    expect(expectedAccess(agree, span(30, 40), [])).toBe('none');
});

test('an unclear change is a race until the window it fell in ends, and until a later change is sent', () => {
    const kill: Window = { kind: 'kill', start: 90, back: 120, end: 300 };
    const log: AccessChange<Drive>[] = [granted, { from: 100, to: 110, level: 'unknown' }];
    expect(expectedAccess(log, span(200, 210), [kill])).toBe('race');
    expect(expectedAccess(log, span(400, 410), [kill])).toBe('race');
    const open: Window = { ...kill, back: Number.POSITIVE_INFINITY, end: Number.POSITIVE_INFINITY };
    log.push({ from: 500, to: 510, level: 'r' });
    expect(expectedAccess(log, span(600, 610), [open])).toBe('race');
    expect(expectedAccess(log, span(600, 610), [kill])).toBe('r');
});

test('a change is logged in flight as it is sent, then ends with its answer, unknown when that was unclear', () => {
    const log: AccessChange<Drive>[] = [];
    const sent = startChange(log, 'none');
    expect(log).toEqual([{ from: sent.from, to: Number.POSITIVE_INFINITY, level: 'none' }]);
    endChange(sent, 'ok');
    expect(sent.level).toBe('none');
    expect(sent.to).toBeGreaterThanOrEqual(sent.from);
    const unclear = startChange(log, 'rw');
    endChange(unclear, 'chaos');
    expect(unclear.level).toBe('unknown');
    expect(unclear.to).toBeLessThan(Number.POSITIVE_INFINITY);
});

test('an op counts on its grant from its start until now, and a write only on a level that writes', () => {
    setSystemTime(new Date(60));
    const log: AccessChange<Drive>[] = [granted, { from: 40, to: 45, level: 'r' }];
    expect(accessFor(log, { from: 50 }, [])).toBe('r');
    expect(accessFor(log, { from: 50 }, [], 'rw')).toBe('none');
    expect(accessFor(log, { from: 30 }, [], 'rw')).toBe('race');
    expect(accessFor([granted], { from: 50 }, [], 'rw')).toBe('rw');
    expect(accessFor<Drive>([], { from: 50 }, [], 'rw')).toBe('none');
    const calendar: AccessChange<'write' | 'read' | 'free-busy'>[] = [{ from: 0, to: 10, level: 'free-busy' }];
    expect(accessFor(calendar, { from: 50 }, [])).toBe('free-busy');
    expect(accessFor(calendar, { from: 50 }, [], 'write')).toBe('none');
});

test('an ACL entry and an effective member give their level the same way', () => {
    expect(entryLevel({ read: true, write: true })).toBe('rw');
    expect(entryLevel({ read: true, write: false })).toBe('r');
    expect(entryLevel({ read: false, write: true })).toBe('none');
    expect(entryLevel(undefined)).toBe('none');
});

test('a change that must answer is in flight while it is sent and ends as sent', async () => {
    const log: AccessChange<Drive>[] = [granted];
    const data = await mustChange(log, 'none', 'revoke', async () => {
        expect(log.at(-1)).toMatchObject({ level: 'none', to: Number.POSITIVE_INFINITY });
        return { status: 200, data: 'done', error: null };
    });
    expect(data).toBe('done');
    expect(log.at(-1)?.level).toBe('none');
    expect(log.at(-1)?.to).toBeLessThan(Number.POSITIVE_INFINITY);
    const refused = mustChange(log, 'rw', 'grant', async () => ({ status: 403, data: null, error: 'Forbidden' }));
    await expect(refused).rejects.toThrow('grant: 403');
});

test('a log whose last change answered clearly is settled already, without a read', async () => {
    let reads = 0;
    const read = async () => {
        reads++;
        return 'r' as const;
    };
    expect(await settleChanges<Drive>([granted], read)).toBe(true);
    expect(await settleChanges<Drive>([], read)).toBe(true);
    expect(reads).toBe(0);
    const unclear: AccessChange<Drive>[] = [granted, { from: 20, to: 25, level: 'unknown' }];
    expect(await settleChanges(unclear, async () => null)).toBe(false);
    expect(unclear[1].level).toBe('unknown');
    expect(await settleChanges(unclear, read)).toBe(true);
    expect(reads).toBe(1);
    expect(unclear[1].level).toBe('r');
});

test('a change sent in the millisecond a settle ended gets its own level', async () => {
    setSystemTime(new Date(1000));
    const log: AccessChange<Drive>[] = [granted, { from: 20, to: 25, level: 'unknown' }];
    await settleChanges(log, async () => 'r');
    endChange(startChange(log, 'none'), 'ok');
    setSystemTime(new Date(1020));
    expect(expectedAccess(log, span(1010, 1020), [])).toBe('none');
});

test('under an expected level a refusal is right when access is gone, a race when it changed, else a FAIL', () => {
    for (const status of [403, 404]) {
        expect(classify(status, span(0, 10), [], 'none')).toBe('refused');
        expect(classify(status, span(0, 10), [], 'race')).toBe('ACCESS_RACE');
        expect(classify(status, span(0, 10), [], 'rw')).toBe('FAIL_STATUS');
        expect(classify(status, span(0, 10), [])).toBe('FAIL_STATUS');
    }
    expect(classify(401, span(0, 10), [], 'none')).toBe('FAIL_STATUS');
    expect(classify(400, span(0, 10), [], 'race')).toBe('FAIL_STATUS');
    expect(classify(500, span(0, 10), [], 'race')).toBe('FAIL_5XX');
    const restart: Window = { kind: 'restart', start: 0, back: 5, end: 20 };
    expect(classify(503, span(0, 10), [restart], 'none')).toBe('chaos');
});

test('under an expected level a 2xx is ok, unless access is certainly gone: a LEAK with content', () => {
    expect(classify(200, span(0, 10), [], 'rw')).toBe('ok');
    expect(classify(200, span(0, 10), [], 'race')).toBe('ok');
    expect(classify(200, span(0, 10), [], 'none')).toBe('LEAK');
    expect(classify(204, span(0, 10), [], 'none', false)).toBe('refused');
    // A misspelled level fails to compile rather than grant.
    // @ts-expect-error
    expect(classify(200, span(0, 10), [], 'nnone')).toBe('ok');
});

const root = mkdtempSync(join(tmpdir(), 'soak-access-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function runWith(base: string): { run: Run; user: User } {
    const dir = mkdtempSync(join(root, 'run-'));
    const stack: Stack = {
        run: 'test',
        base,
        origin: 'http://localhost',
        api: '',
        minio: '',
        postfix: '',
        dovecot: '',
        imapsPort: 0,
        adminEmail: '',
        adminPassword: '',
        s3: { endpoint: '', bucket: '', prefix: '', accessKeyId: '', secretAccessKey: '', region: '' },
    };
    const client = (name: string) => ({
        ...makeClient({ dir, stack, name, ip: ipOf(0), ratePerMin: 600 }),
        id: name,
        email: `${name}@eigen.test`,
        appPassword: 'pw',
    });
    const user: User = { ...client('u0'), i: 0, tools: tools(() => 0) };
    const run: Run = {
        dir,
        stack,
        knobs: readKnobs(),
        admin: client('admin'),
        outsider: client('outsider'),
        users: [user],
        windows: [],
    };
    return { run, user };
}

test('judge reads the body of a 2xx the grantee may no longer see: content is a LEAK, an empty body a refusal', async () => {
    const { run, user } = runWith('http://127.0.0.1:9');
    const op = { domain: 'drive', op: 'download', from: Date.now() };
    const answers = [
        new Response('{"name":"x"}'),
        new Response('[]'),
        { status: 200, data: [], error: null },
        { status: 200, data: { name: 'x' }, error: null },
        { status: 200, error: null },
        { status: 403, error: 'Forbidden' },
    ];
    const classes: OpClass[] = [];
    for (const answer of answers) classes.push(await judge(run, user, op, answer, 'none'));
    expect(classes).toEqual(['LEAK', 'refused', 'refused', 'LEAK', 'LEAK', 'refused']);
    expect(await judge(run, user, op, { status: 404, error: 'Not found' }, 'race')).toBe('ACCESS_RACE');
    const rows = lines<OpRow>(join(run.dir, 'ops-w0.jsonl'));
    expect(rows.map((row) => row.cls)).toEqual([...classes, 'ACCESS_RACE']);
    // A LEAK row names what leaked, from a raw body or from Eden's data.
    expect(rows[0].detail).toBe('{"name":"x"}');
    expect(rows[3].detail).toBe('{"name":"x"}');
});

test('every final check runs, then every domain revokes its grants, then the sweep reads the canaries', async () => {
    const eigen = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => Response.json([]) });
    const { run } = runWith(`http://127.0.0.1:${eigen.port}`);
    const steps: string[] = [];
    const domain = (name: string, revokes: boolean): Domain => ({
        name,
        weight: 1,
        seed: async () => {},
        ops: [],
        canaryTokens: () => {
            steps.push(`${name} canaries`);
            return [];
        },
        final: async () => {
            steps.push(`${name} final`);
            return [];
        },
        ...(revokes && {
            revokeAll: async () => {
                steps.push(`${name} revoke`);
            },
        }),
        save: () => {},
    });
    const problems = await checkDomains(run, [domain('drive', true), domain('mail', false), domain('calendar', true)]);
    eigen.stop(true);
    expect(problems).toEqual([]);
    expect(steps).toEqual([
        'drive final',
        'mail final',
        'calendar final',
        'drive revoke',
        'calendar revoke',
        'drive canaries',
        'mail canaries',
        'calendar canaries',
    ]);
});

test('a read of the stored ACL settles an unclear change itself, so nothing races once it answered', async () => {
    const eigen = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => Response.json({ id: 'S', acl: [] }) });
    const { run, user } = runWith(`http://127.0.0.1:${eigen.port}`);
    const sent = Date.now() - 1000;
    run.windows.push({ kind: 'kill', start: sent - 10, back: sent + 10, end: Date.now() + 3_600_000 });
    const log: AccessChange<Drive>[] = [granted, { from: sent, to: sent + 5, level: 'unknown' }];
    const op = { domain: 'drive', op: 'grant read', from: Date.now() };
    const at = { ownerId: 'u0', mountId: 'default', pathId: 'S' };
    const settled = await settleGrant(run, user, op, at, log, (acl) => levelIn(acl, 'u1'));
    eigen.stop(true);
    expect(settled).toBe(true);
    expect(log.map((change) => change.level)).toEqual(['rw', 'none']);
    const after = Date.now() + 1;
    expect(expectedAccess(log, { from: after, to: after + 10 }, run.windows)).toBe('none');
});
