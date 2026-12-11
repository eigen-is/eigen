// What every part of the soak shares beyond its client: the knobs, an answer classed against the chaos windows and,
// for an op through a share, against the grant's access log, with each op's class logged, the seeded random tools,
// the seam each domain, such as Drive or Mail, plugs into, and the helpers several domains share, such as the team's
// drive or a change to a drive grant.

import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { BulkResult } from '@workspace/lib/types/bulk';
import type { CalendarShare } from '@workspace/lib/types/calendar';
import type { DriveACL, DriveACLDelta } from '@workspace/lib/types/drive-access';
import { DEFAULT_MOUNT_ID } from '@workspace/lib/types/mount';
import { teamOwnerId } from '@workspace/lib/types/owner';
import type { Answer, Client, Stack } from './client';
import { must, said } from './client';

// A knob is a number from the environment, which a person wrote.
export function knob(name: string, fallback: number): number {
    const raw = Bun.env[name];
    const value = raw === undefined || raw === '' ? fallback : Number(raw);
    if (!Number.isFinite(value) || value < 0) throw new Error(`${name}=${raw} is not a number of zero or more`);
    return value;
}

type Knobs = ReturnType<typeof readKnobs>;

export type User = Client & { i: number; tools: Tools };

export function readKnobs() {
    return {
        durationMin: knob('DURATION_MIN', 120),
        users: knob('USERS', 20),
        // Unset, a fresh 31-bit seed, so each run makes other choices; the run logs it for a replay.
        seed: knob('SEED', 1 + Math.floor(Math.random() * (2 ** 31 - 1))),
        thinkMs: knob('THINK_MS', 400),
        userRate: knob('USER_RATE', 600),
        maxBulk: knob('MAX_BULK', 50),
        chaosEveryS: knob('CHAOS_EVERY_S', 600),
        chaosPauseS: knob('CHAOS_PAUSE_S', 60),
        chaosGraceS: knob('CHAOS_GRACE_S', 180),
        apiChaosEveryS: knob('API_CHAOS_EVERY_S', 900),
        drainMaxS: knob('DRAIN_MAX_S', 300),
        mailSettleS: knob('MAIL_SETTLE_S', 180),
        finalDrainS: knob('FINAL_DRAIN_S', 300),
        searchSettleS: knob('SEARCH_SETTLE_S', 180),
        heavy: knob('HEAVY', 0) > 0,
        heavyFiles: knob('HEAVY_FILES', 30_000),
        heavyDepth: knob('HEAVY_DEPTH', 8),
        heavyBig: knob('HEAVY_BIG', 3),
        heavyBigMB: knob('HEAVY_BIG_MB', 500),
        heavyMails: knob('HEAVY_MAILS', 100_000),
        warmupShare: knob('WARMUP_SHARE', 0.2),
    };
}

// A chaos window runs from the chaos act until the service is back, the raw outage, and on for CHAOS_GRACE_S after;
// back and end are Infinity until then.
export type WindowKind = 'minio' | 'restart' | 'kill';
export type Window = { kind: WindowKind; start: number; back: number; end: number };

export const FAIL_CLASSES = ['FAIL_5XX', 'FAIL_STATUS', 'FAIL_OUTCOME', 'FAIL_NET', 'FAIL_BACKUP', 'LEAK'] as const;
// `chaos` is an answer a chaos window allows, `DOVECOT_RACE` Dovecot refusing a move the soak raced with a flag change
// in Eigen, the known race, and `ACCESS_RACE` a refusal while a change to the grant was in flight; the op's targets
// may then be in either state. All are counted, never a FAIL.
export const TOLERATED_CLASSES = ['chaos', 'DOVECOT_RACE', 'ACCESS_RACE'] as const;
// `refused` is a refusal the op expected, as of a grant that is certainly gone.
export type OpClass = 'ok' | 'refused' | (typeof TOLERATED_CLASSES)[number] | (typeof FAIL_CLASSES)[number];

type Span = { from: number; to: number };
type OpSpan = Span & { s3: boolean };

// No answer or a 502 from Caddy means eigen-api was down, so only the raw outage forgives it; a 503 may come from a
// store still warming up, so the grace does too. Once a grant is certainly gone, a refusal is the op's right answer
// and a 2xx with content a LEAK.
export function classify(
    status: number,
    span: OpSpan,
    windows: readonly Window[],
    access?: Access,
    content = true,
): OpClass {
    if (status === 429) return 'FAIL_STATUS';
    if (status >= 200 && status < 300) {
        if (access !== 'none') return 'ok';
        return content ? 'LEAK' : 'refused';
    }
    if ((status === 403 || status === 404) && access === 'none') return 'refused';
    if ((status === 403 || status === 404) && access === 'race') return 'ACCESS_RACE';
    const inOutage = windows.some((w) => w.kind !== 'minio' && overlap(span, w.start, w.back));
    if ((status === 0 || status === 502) && inOutage) return 'chaos';
    if (status === 503 && overlaps(span, windows, ['restart', 'kill'])) return 'chaos';
    if ((status === 0 || status === 503) && span.s3 && overlaps(span, windows, ['minio'])) return 'chaos';
    if (status === 0) return 'FAIL_NET';
    return status >= 500 ? 'FAIL_5XX' : 'FAIL_STATUS';
}

// Whether an op ran inside a window that may have left its targets half changed, such as a bulk's refused items.
export function inChaos(span: OpSpan, windows: readonly Window[]): boolean {
    return overlaps(span, windows, ['restart', 'kill']) || (span.s3 && overlaps(span, windows, ['minio']));
}

function overlaps(span: OpSpan, windows: readonly Window[], kinds: readonly WindowKind[]): boolean {
    return windows.some((w) => kinds.includes(w.kind) && overlap(span, w.start, w.end));
}

function overlap(span: Span, from: number, to: number): boolean {
    return span.from <= to && span.to >= from;
}

// What a grant gives: a drive ACL entry's read and write or read only, a chat room's member or a calendar share's
// level. What an op through a grant may count on is one of them, none, or a race.
export type ShareLevel = 'rw' | 'r';
export type CalendarLevel = CalendarShare['permission'];
type Level = ShareLevel | 'member' | CalendarLevel;
type Access = Level | 'none' | 'race';

// One change to a grant, such as a share, a revoke or a room's member, sent at `from` and answered at `to`, which is
// Infinity while it is in flight. An unclear answer logs it as 'unknown', since the server may have made it or not.
export type AccessChange<L extends Level> = Span & { level: L | 'none' | 'unknown' };

// The level a grant certainly gives through the span: that of the change sent last before it, when every change in
// flight then agrees and none overlaps the span; else 'race'. An unclear change stays in flight until the chaos
// window it fell in ends, and a grant with no change gives none.
export function expectedAccess<L extends Level>(
    log: readonly AccessChange<L>[],
    span: Span,
    windows: readonly Window[],
): L | 'none' | 'race' {
    const changes = log.map((c) =>
        c.level === 'unknown'
            ? { ...c, to: Math.max(c.to, ...windows.filter((w) => overlap(c, w.start, w.end)).map((w) => w.end)) }
            : c,
    );
    if (changes.some((c) => overlap(c, span.from, span.to))) return 'race';
    const before = changes.filter((c) => c.to < span.from);
    if (before.length === 0) return 'none';
    const last = before.reduce((a, b) => (b.from > a.from ? b : a));
    const { level } = last;
    if (level === 'unknown' || before.some((c) => c.to >= last.from && c.level !== level)) return 'race';
    return level;
}

export function startChange<L extends Level>(log: AccessChange<L>[], level: L | 'none'): AccessChange<L> {
    const change = { from: Date.now(), to: Number.POSITIVE_INFINITY, level };
    log.push(change);
    return change;
}

export function endChange<L extends Level>(change: AccessChange<L>, cls: OpClass): void {
    change.to = Date.now();
    if (cls !== 'ok') change.level = 'unknown';
}

// The seeded random tools of one worker, so a run replays with the same SEED.
export function rng(seed: number): () => number {
    let state = seed >>> 0 || 1;
    return () => {
        state = (Math.imul(state, 1103515245) + 12345) >>> 0;
        return state / 4294967296;
    };
}

type Tools = ReturnType<typeof tools>;

export function tools(rand: () => number) {
    const int = (lo: number, hi: number): number => lo + Math.floor(rand() * (hi - lo + 1));
    function pick<T>(items: readonly T[]): T {
        return items[Math.floor(rand() * items.length)];
    }
    function sample<T>(items: readonly T[], k: number): T[] {
        const copy = [...items];
        const n = Math.min(k, copy.length);
        for (let i = 0; i < n; i++) {
            const j = i + Math.floor(rand() * (copy.length - i));
            [copy[i], copy[j]] = [copy[j], copy[i]];
        }
        return copy.slice(0, n);
    }
    function weighted<T extends { weight: number }>(items: readonly T[]): T {
        const live = items.filter((item) => item.weight > 0);
        let left = rand() * live.reduce((sum, item) => sum + item.weight, 0);
        for (const item of live) {
            left -= item.weight;
            if (left < 0) return item;
        }
        return live[0];
    }
    // One item most of the time, else a bulk of 2 up to max, skewed small.
    const subsetSize = (available: number, max: number): number =>
        Math.max(1, Math.min(available, rand() < 0.4 ? 1 : 2 + Math.floor(rand() * rand() * max)));
    function bytes(n: number): Uint8Array<ArrayBuffer> {
        const out = new Uint8Array(n);
        for (let i = 0; i < n; i++) out[i] = Math.floor(rand() * 256);
        return out;
    }
    return { rand, int, pick, sample, weighted, subsetSize, bytes };
}

// The users either side of user i in a ring of n, each once.
export function neighbours(i: number, n: number): number[] {
    return [...new Set([(i + 1) % n, (i + n - 1) % n])].filter((j) => j !== i);
}

export function hex(bytes: Uint8Array): string {
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function sha256(bytes: Uint8Array | ArrayBuffer): string {
    return new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
}

export function say(...parts: unknown[]): void {
    console.log(new Date().toISOString(), ...parts);
}

export function jsonl(file: string, row: object): void {
    appendFileSync(file, `${JSON.stringify(row)}\n`);
}

// The rows of a .jsonl file the soak wrote; none when it doesn't exist yet.
export function lines<T>(file: string): T[] {
    if (!existsSync(file)) return [];
    return readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line));
}

// Tries `attempt` every `everyMs` until `done` holds or `until` has passed, and answers its last try.
export async function poll<T>(
    until: number,
    everyMs: number,
    attempt: () => Promise<T>,
    done: (value: T) => boolean,
): Promise<T> {
    for (;;) {
        const value = await attempt();
        if (done(value) || Date.now() > until) return value;
        await Bun.sleep(everyMs);
    }
}

export async function sh(cmd: readonly string[], stdin?: string | Uint8Array): Promise<{ code: number; out: string }> {
    const child = Bun.spawn([...cmd], {
        stdin: stdin === undefined ? 'ignore' : 'pipe',
        stdout: 'pipe',
        stderr: 'pipe',
    });
    if (stdin !== undefined && child.stdin) {
        child.stdin.write(stdin);
        await child.stdin.end();
    }
    const [out, err, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
    ]);
    return { code, out: code === 0 ? out : `${out}${err}`.trim() };
}

// Runs one soak script, such as the drive check, with Bun inside eigen-api, its input on stdin; answers its stdout.
export async function inContainer(stack: Stack, script: string, input: string): Promise<string> {
    const target = `/tmp/soak-${basename(script)}`;
    const put = await sh(['docker', 'exec', '-i', stack.api, 'sh', '-c', `cat > ${target}`], readFileSync(script));
    if (put.code !== 0) throw new Error(`copying ${script} into ${stack.api}: ${put.out}`);
    const ran = await sh(['docker', 'exec', '-i', stack.api, 'bun', target], input);
    if (ran.code !== 0) throw new Error(`${script} in ${stack.api}: ${ran.out.slice(0, 500)}`);
    return ran.out;
}

// One line of ops-w<i>.jsonl.
export type OpRow = {
    t: number;
    user: number;
    domain: string;
    op: string;
    n: number;
    status: number;
    ms: number;
    cls: OpClass;
    detail?: string;
};

// A finding of a final check or the sweep. An uncertain item, a relay push an outage lost and a message the known
// Dovecot race left in two folders are counted, never a FAIL; every other finding fails.
export type Problem = { what: string; detail: string };

export const UNCERTAIN = 'uncertain';
export const RELAY_LOST = 'RELAY_LOST';
export const DOVECOT_TWO_FOLDERS = 'DOVECOT_TWO_FOLDERS';

const TOLERATED = new Set([UNCERTAIN, RELAY_LOST, DOVECOT_TWO_FOLDERS]);

export const isTolerated = (problem: Problem): boolean => TOLERATED.has(problem.what);

export type CanaryToken = {
    token: string;
    owner: number;
    searchable: boolean;
    team: boolean;
    paths: readonly string[];
};

export const CANARY_TOKEN = /\bcnry[0-9a-f]{16}\b/;

export function canaryToken(user: User): string {
    return `cnry${hex(user.tools.bytes(8))}`;
}

// A domain's seed and beliefs in <name>.json, read back when it exists, such as by a later `soak.sh final`.
export function persisted<T>(run: Pick<Run, 'dir'>, name: string, initial: () => T): { state: T; save: () => void } {
    const file = join(run.dir, `${name}.json`);
    const state: T = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : initial();
    return { state, save: () => writeFileSync(file, JSON.stringify(state)) };
}

export function searchFor(client: Client, q: string) {
    return client.api.search({ ownerId: client.id }).get({ query: { q, teams: '1', limit: 50 } });
}

export async function ownRoot(user: Client): Promise<string> {
    const root = user.api.drive({ ownerId: user.id })({ mountId: DEFAULT_MOUNT_ID }).root.get();
    return (await must(`${user.email}'s drive root`, root)).id;
}

// One path of an owner's drive, such as a share's root or a shared document.
export type PathAt = { ownerId: string; mountId: string; pathId: string };

const pathOf = (client: Client, at: PathAt) =>
    client.api.drive({ ownerId: at.ownerId })({ mountId: at.mountId }).path({ pathId: at.pathId });

// The ACL change that gives the grantee a level; the server replaces an entry it holds for the same id.
export function grantDelta(level: ShareLevel | 'none', ref: string): DriveACLDelta {
    if (level === 'none') return { remove: [ref] };
    return { add: [{ id: ref, read: true, write: level === 'rw' }] };
}

export function levelIn(acl: readonly DriveACL[] | null, ref: string): ShareLevel | 'none' {
    const entry = acl?.find((e) => e.id === ref);
    if (!entry?.read) return 'none';
    return entry.write ? 'rw' : 'r';
}

// The owner gives the grantee another level, logged on the grant from the moment it is sent; the change answers
// 'unknown' as its level when its answer was unclear.
export async function changeGrant(
    run: Run,
    owner: User,
    op: OpSpec,
    at: PathAt,
    grantee: Client,
    log: AccessChange<ShareLevel>[],
    level: ShareLevel | 'none',
): Promise<AccessChange<ShareLevel>> {
    const change = startChange(log, level);
    const answer = await pathOf(owner, at).acl.put(grantDelta(level, grantee.id));
    endChange(change, await judge(run, owner, op, answer));
    return change;
}

// After a change with no clear answer, the stored ACL says which level it left: the change takes that level and
// ends with this read's answer, so it no longer races what comes after.
export async function settleGrant<L extends Level>(
    run: Run,
    owner: User,
    op: OpSpec,
    at: PathAt,
    log: AccessChange<L>[],
    levelOf: (acl: readonly DriveACL[] | null) => L | 'none',
): Promise<boolean> {
    const answer = await pathOf(owner, at).get();
    if ((await judge(run, owner, op, answer)) !== 'ok' || answer.data === null) return false;
    settleChanges(log, levelOf(answer.data.acl));
    return true;
}

// The level a read of the stored grant found, which every change without a clear answer left, answered now.
export function settleChanges<L extends Level>(log: AccessChange<L>[], level: L | 'none'): void {
    for (const change of log.filter((c) => c.level === 'unknown')) {
        change.level = level;
        change.to = Date.now();
    }
}

// A change the seed or the final step makes outside chaos, which must answer.
export async function setGrant(
    owner: Client,
    at: PathAt,
    grantee: Client,
    log: AccessChange<ShareLevel>[],
    level: ShareLevel | 'none',
): Promise<void> {
    const change = startChange(log, level);
    await must(
        `grant ${level} to ${grantee.email} on ${at.pathId}`,
        pathOf(owner, at).acl.put(grantDelta(level, grantee.id)),
    );
    endChange(change, 'ok');
}

// The name of the team's S3 drive the Drive seed adds, which every domain finds among the user's teams.
export const TEAM_MOUNT = 'Soak S3';

type TeamDrive = { teamId: string; ownerId: string; mountId: string; rootId: string };

export async function teamDrive(user: Client): Promise<TeamDrive> {
    const teams = await user.api.home({ ownerId: user.id })['my-teams'].get();
    for (const team of teams.data ?? []) {
        const mount = team.mounts.find((m) => m.name === TEAM_MOUNT);
        if (mount)
            return { teamId: team.id, ownerId: teamOwnerId(team.id), mountId: mount.id, rootId: mount.rootPathId };
    }
    throw new Error(`${user.email} finds no ${TEAM_MOUNT} drive: ${teams.status} ${await said(teams)}`);
}

export type Domain = {
    name: string;
    // The default of its W_<NAME> knob: how often a user's loop picks this domain.
    weight: number;
    seed: () => Promise<void>;
    ops: readonly { name: string; weight: number; run: (user: User) => Promise<void> }[];
    canaryTokens: () => readonly CanaryToken[];
    final: () => Promise<Problem[]>;
    // Revokes every grant the domain's ops changed, after every final check and before the sweep, so its canaries
    // can cover each revoked resource.
    revokeAll?: () => Promise<void>;
    save: () => void;
};

export type Run = {
    dir: string;
    stack: Stack;
    knobs: Knobs;
    admin: Client;
    outsider: Client;
    users: readonly User[];
    windows: Window[];
};

export type OpSpec = { domain: string; op: string; from: number; n?: number; s3?: boolean };

// `access` is what the grant an op goes through gives for its span, as `expectedAccess` answers it; any level but
// 'none' and 'race' grants the op.
export async function judge(
    run: Run,
    user: User,
    spec: OpSpec,
    answer: Response | Pick<Answer, 'status' | 'error'>,
    access?: Access,
): Promise<OpClass> {
    const { status } = answer;
    const span = { from: spec.from, to: Date.now(), s3: spec.s3 ?? false };
    const body = access === 'none' ? await bodyOf(answer) : undefined;
    const cls = classify(status, span, run.windows, access, access !== 'none' || hasContent(body));
    // A LEAK names what leaked; Eden's answer to a 2xx holds it in its data, not its error.
    const detail = cls === 'LEAK' && body !== undefined ? body.slice(0, 300) : await said(answer);
    record(run, user, spec, { status, cls, detail: cls === 'ok' ? undefined : detail });
    return cls;
}

// A read of another owner's item may answer 2xx with an empty body; an answer without its body has content.
export const hasContent = (body: string | undefined): boolean =>
    body === undefined || !['', 'null', '[]'].includes(body);

async function bodyOf(answer: Response | Pick<Answer, 'status' | 'error'>): Promise<string | undefined> {
    if (answer instanceof Response) return (await answer.clone().text()).trim();
    return 'data' in answer ? JSON.stringify(answer.data) : undefined;
}

// A row beside an op's own, such as a 2xx with a wrong result (FAIL_OUTCOME) or a bulk's refusals with a reason.
export function record(run: Run, user: User, spec: OpSpec, result: Pick<OpRow, 'status' | 'cls' | 'detail'>): void {
    const row: OpRow = {
        t: spec.from,
        user: user.i,
        domain: spec.domain,
        op: spec.op,
        n: spec.n ?? 1,
        ms: Date.now() - spec.from,
        ...result,
    };
    jsonl(join(run.dir, `ops-w${user.i}.jsonl`), row);
    if (row.cls !== 'ok' && row.cls !== 'refused' && row.cls !== 'chaos')
        say(`${row.cls} u${user.i} ${row.domain} ${row.op} ${row.status} ${row.detail}`);
}

// Null with every target uncertain when the answer isn't clear; else the refused ids, uncertain when `fails` names one
// (a FAIL_OUTCOME) or chaos may have half changed them.
export async function settleBulk(
    run: Run,
    user: User,
    op: OpSpec,
    answer: Answer<BulkResult>,
    targets: readonly string[],
    unsure: (ids: readonly string[]) => void,
    fails: (refusal: BulkResult['failed'][number]) => boolean,
): Promise<string[] | null> {
    if ((await judge(run, user, op, answer)) !== 'ok' || answer.data === null) {
        unsure(targets);
        return null;
    }
    const { failed } = answer.data;
    if (failed.length === 0) return [];
    const failing = failed.some(fails);
    const refusals = { ...op, op: `${op.op}-refused`, n: failed.length };
    const detail = JSON.stringify(failed.slice(0, 3));
    record(run, user, refusals, { status: answer.status, cls: failing ? 'FAIL_OUTCOME' : 'ok', detail });
    const refused = failed.map((f) => f.id);
    if (failing || inChaos({ from: op.from, to: Date.now(), s3: op.s3 ?? false }, run.windows)) unsure(refused);
    return refused;
}
