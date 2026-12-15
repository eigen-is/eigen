// The core of the soak harness, which every domain, such as Drive or Mail, is built on: the Run they share, with its
// knobs and chaos windows, the Domain seam each plugs into, and judge, which classes an op's answer against the windows
// and the grant it went through and logs it. The run's process, the sweep and the summary work on the same types.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { BulkResult } from '@workspace/lib/types/bulk';
import { DEFAULT_MOUNT_ID } from '@workspace/lib/types/mount';
import { teamOwnerId } from '@workspace/lib/types/owner';
import type { Expected, Level } from './access';
import type { Answer, Client, Stack } from './client';
import { jsonl, must, said } from './client';

// A knob is a number from the environment, which a person wrote.
function knob(name: string, fallback: number): number {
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
        chaosEveryS: knob('CHAOS_EVERY_S', 600),
        chaosPauseS: knob('CHAOS_PAUSE_S', 60),
        apiChaosEveryS: knob('API_CHAOS_EVERY_S', 900),
        heavy: knob('HEAVY', 0) > 0,
        heavyMails: knob('HEAVY_MAILS', 100_000),
    };
}

// A chaos window runs from the chaos act until the service is back, the raw outage, and on for CHAOS_GRACE_S after;
// back and end are Infinity until then.
export type WindowKind = 'minio' | 'restart' | 'kill';
export type Window = { kind: WindowKind; start: number; back: number; end: number };

export const FAIL_CLASSES = ['FAIL_5XX', 'FAIL_STATUS', 'FAIL_OUTCOME', 'FAIL_NET', 'FAIL_BACKUP', 'LEAK'] as const;
// Counted, never a FAIL: the op's targets may be in either state after one.
export const TOLERATED_CLASSES = ['chaos', 'DOVECOT_RACE', 'ACCESS_RACE'] as const;
// `refused` is a refusal the op expected, as of a grant that is certainly gone.
export type OpClass = 'ok' | 'refused' | (typeof TOLERATED_CLASSES)[number] | (typeof FAIL_CLASSES)[number];

export type Span = { from: number; to: number };
type OpSpan = Span & { s3: boolean };

// No answer or a 502 from Caddy means eigen-api was down, so only the raw outage forgives it; a 503 may come from a
// store still warming up, so the grace does too.
export function classify(
    status: number,
    span: OpSpan,
    windows: readonly Window[],
    access?: Expected<Level>,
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

export function overlap(span: Span, from: number, to: number): boolean {
    return span.from <= to && span.to >= from;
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

const MAX_BULK = 50;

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
    // One item most of the time, else a bulk of 2 up to MAX_BULK, skewed small.
    const subsetSize = (available: number): number =>
        Math.max(1, Math.min(available, rand() < 0.4 ? 1 : 2 + Math.floor(rand() * rand() * MAX_BULK)));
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

// The rows of a .jsonl file the soak wrote; none when it doesn't exist yet.
export function lines<T>(file: string): T[] {
    return existsSync(file) ? jsonLines(readFileSync(file, 'utf8')) : [];
}

// One JSON value a line, as a .jsonl file or `postqueue -j` writes them.
export function jsonLines<T>(text: string): T[] {
    return text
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

// A finding of a final check or the sweep; every one fails but the tolerated kinds below, which are counted.
export type Problem = { what: string; detail: string };

export const UNCERTAIN = 'uncertain';
export const RELAY_LOST = 'RELAY_LOST';
export const DOVECOT_TWO_FOLDERS = 'DOVECOT_TWO_FOLDERS';
export const REDELIVERED = 'REDELIVERED';

const TOLERATED = new Set([UNCERTAIN, RELAY_LOST, DOVECOT_TWO_FOLDERS, REDELIVERED]);

export const isTolerated = (problem: Problem): boolean => TOLERATED.has(problem.what);

// Whether work that follows an answer at `at` for up to `slackMs`, such as the home relay's push or Postfix's hand-off
// to the API, may have run into a kill's outage. A graceful restart lets running requests finish, so only a kill counts.
export function killedNear(at: number, slackMs: number, windows: readonly Window[]): boolean {
    return windows.some((w) => w.kind === 'kill' && at <= w.back && at + slackMs >= w.start);
}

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

// How long a final check waits for the search index to find what it holds.
export const SEARCH_SETTLE_S = 180;

export function searchFor(client: Client, q: string) {
    return client.api.search({ ownerId: client.id }).get({ query: { q, teams: '1', limit: 50 } });
}

// One path of an owner's drive, such as a share's root or a shared document.
export type PathAt = { ownerId: string; mountId: string; pathId: string };

export async function ownRoot(user: Client): Promise<string> {
    const root = user.api.drive({ ownerId: user.id })({ mountId: DEFAULT_MOUNT_ID }).root.get();
    return (await must(`${user.email}'s drive root`, root)).id;
}

// A folder a seed or a canary needs, which must be made; answers its id.
export async function makeFolder(user: Client, at: { owner: string; mount: string }, parent: string, name: string) {
    const folder = user.api.drive({ ownerId: at.owner })({ mountId: at.mount }).folder({ pathId: parent });
    return (await must(`mkdir ${name}`, folder.post({ folderName: name }))).id;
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
    // How often a user's loop picks this domain; 0 never.
    weight: number;
    seed: () => Promise<void>;
    ops: readonly { name: string; weight: number; run: (user: User) => Promise<void> }[];
    canaryTokens: () => readonly CanaryToken[];
    final: () => Promise<Problem[]>;
    // Revokes every grant the domain's ops changed, so its canaries can cover each revoked resource.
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

// A raw response or Eden's answer, whose data a LEAK names.
type Judged = Response | (Pick<Answer, 'status' | 'error'> & { data?: unknown });

// `access` is what the grant an op goes through gives for its span, as `expectedAccess` answers it; any level but
// 'none' and 'race' grants the op.
export async function judge(
    run: Run,
    user: User,
    spec: OpSpec,
    answer: Judged,
    access?: Expected<Level>,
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

async function bodyOf(answer: Judged): Promise<string | undefined> {
    if (answer instanceof Response) return (await answer.clone().text()).trim();
    return answer.data === undefined ? undefined : JSON.stringify(answer.data);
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

// The bytes an op read back must be the ones sent, or the op records a FAIL_OUTCOME beside its own row.
export async function sameBytes(run: Run, user: User, op: OpSpec, answer: Response, sha: string, what: string) {
    const got = sha256(await answer.arrayBuffer());
    if (got === sha) return;
    const detail = `${what}: sha ${got.slice(0, 12)}, sent ${sha.slice(0, 12)}`;
    record(run, user, op, { status: answer.status, cls: 'FAIL_OUTCOME', detail });
}

// Null with every target uncertain when the answer isn't clear; else the refused ids, uncertain when `fails` names one
// or chaos may have half changed them. A refusal `fails` names is a FAIL_OUTCOME outside chaos.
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
    const chaos = inChaos({ from: op.from, to: Date.now(), s3: op.s3 ?? false }, run.windows);
    const refusals = { ...op, op: `${op.op}-refused`, n: failed.length };
    const cls = !failing ? 'ok' : chaos ? 'chaos' : 'FAIL_OUTCOME';
    record(run, user, refusals, { status: answer.status, cls, detail: JSON.stringify(failed.slice(0, 3)) });
    const refused = failed.map((f) => f.id);
    if (failing || chaos) unsure(refused);
    return refused;
}
