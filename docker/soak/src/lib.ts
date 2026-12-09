// What every part of the soak shares. A client stands for one simulated person: an Eden treaty over the API's own
// route types, sent with that person's session and address, which logs each request and turns a dropped one into a
// status 0. An answer is classed against the chaos windows, and each op's class is logged. The seam each domain, such
// as Drive or Mail, plugs into, and the seed helpers several share, such as the team's drive, live here too.

import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { app } from '@apps/api';
import { treaty } from '@elysiajs/eden';
import type { BulkResult } from '@workspace/lib/types/bulk';
import { DEFAULT_MOUNT_ID } from '@workspace/lib/types/mount';
import { teamOwnerId } from '@workspace/lib/types/owner';

export type S3Config = {
    endpoint: string;
    bucket: string;
    prefix: string;
    accessKeyId: string;
    secretAccessKey: string;
    region: string;
};

export type Stack = {
    run: string;
    project: string;
    base: string;
    origin: string;
    api: string;
    minio: string;
    postfix: string;
    dovecot: string;
    // Dovecot's IMAPS port on 127.0.0.1.
    imapsPort: number;
    adminEmail: string;
    adminPassword: string;
    s3: S3Config;
};

// stack.env as soak.sh wrote it.
export function readStack(file: string): Stack {
    const env: Record<string, string> = Object.fromEntries(
        readFileSync(file, 'utf8')
            .split('\n')
            .flatMap((line) => {
                const match = line.match(/^([A-Z0-9_]+)='(.*)'$/);
                return match ? [[match[1], match[2]]] : [];
            }),
    );
    return {
        run: env.RUN,
        project: env.PROJECT,
        base: env.BASE,
        origin: env.ORIGIN,
        api: env.API_CONTAINER,
        minio: env.MINIO_CONTAINER,
        postfix: env.POSTFIX_CONTAINER,
        dovecot: env.DOVECOT_CONTAINER,
        imapsPort: Number(env.PORT_IMAPS),
        adminEmail: env.ADMIN_EMAIL,
        adminPassword: env.ADMIN_PASSWORD,
        s3: {
            endpoint: env.S3_ENDPOINT,
            bucket: env.S3_BUCKET,
            prefix: env.S3_PREFIX,
            accessKeyId: env.S3_KEY,
            secretAccessKey: env.S3_SECRET,
            region: env.S3_REGION,
        },
    };
}

// A knob is a number from the environment, which a person wrote.
export function knob(name: string, fallback: number): number {
    const raw = Bun.env[name];
    const value = raw === undefined || raw === '' ? fallback : Number(raw);
    if (!Number.isFinite(value) || value < 0) throw new Error(`${name}=${raw} is not a number of zero or more`);
    return value;
}

export type Knobs = ReturnType<typeof readKnobs>;

export function readKnobs() {
    return {
        durationMin: knob('DURATION_MIN', 120),
        users: knob('USERS', 20),
        seed: knob('SEED', 1),
        thinkMs: knob('THINK_MS', 400),
        userRate: knob('USER_RATE', 600),
        maxBulk: knob('MAX_BULK', 50),
        chaosEveryS: knob('CHAOS_EVERY_S', 600),
        chaosPauseS: knob('CHAOS_PAUSE_S', 60),
        chaosGraceS: knob('CHAOS_GRACE_S', 180),
        apiChaosEveryS: knob('API_CHAOS_EVERY_S', 1800),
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
    };
}

// User i is 198.18.0.(10 + i), so the last octet runs out at 255.
export const MAX_USERS = 246;

// RFC 2544's benchmark range, so no address is anyone's. Caddy trusts the header from the harness's private peer, and
// every limiter keys on it, so each person has a bucket of its own.
export function ipOf(who: 'admin' | 'outsider' | 'burst' | number): string {
    if (who === 'admin') return '198.18.0.1';
    if (who === 'outsider') return '198.18.1.1';
    if (who === 'burst') return '198.18.2.1';
    return `198.18.0.${10 + who}`;
}

// A client without a session, such as the one that signs in or the preflight's burst.
export type Caller = {
    api: ReturnType<typeof treaty<app>>;
    // A raw request on the API's base, for uploads, downloads, better-auth and the sweep.
    fetch: (path: string, init?: RequestInit) => Promise<Response>;
    // A WebSocket on the API's base, such as a collab document's, opened after the same gate with the same headers.
    socket: (path: string) => Promise<WebSocket>;
};

// The password signs in over IMAP too.
export type Client = Caller & { id: string; email: string; password: string };

export type User = Client & { i: number; tools: Tools };

const TIMEOUT_MS = 5 * 60_000;
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

type ClientSpec = {
    dir: string;
    stack: Stack;
    name: string;
    ip: string;
    ratePerMin: number;
};

export function makeClient(spec: ClientSpec, cookie?: string): Caller {
    const { stack, ip } = spec;
    const log = join(spec.dir, `req-${spec.name}.jsonl`);
    const stamps: number[] = [];

    // Stays under the API's RATE_LIMIT_PER_MINUTE per address with room to spare, so a 429 to a user is a finding.
    async function gate(): Promise<void> {
        for (;;) {
            const now = Date.now();
            while (stamps.length > 0 && now - stamps[0] > 60_000) stamps.shift();
            if (stamps.length < spec.ratePerMin) {
                stamps.push(now);
                return;
            }
            await Bun.sleep(60_000 - (now - stamps[0]) + 25);
        }
    }

    const headers = { 'X-Real-IP': ip, Origin: stack.origin, ...(cookie && { Cookie: cookie }) };

    // The whole body is read here, so a connection that drops mid-body counts as no answer too, and the time
    // includes it. No answer is Response.error(), status 0, which Eden hands on as an error like any other.
    async function send(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
        await gate();
        const request = new Request(input, init);
        for (const [name, value] of Object.entries(headers)) request.headers.set(name, value);
        const row = { t: Date.now(), method: request.method, path: new URL(request.url).pathname };
        try {
            const response = await fetch(request, { signal: AbortSignal.timeout(TIMEOUT_MS) });
            const body = await response.arrayBuffer();
            jsonl(log, { ...row, s: response.status, ms: Date.now() - row.t });
            return new Response(NULL_BODY_STATUSES.has(response.status) ? null : body, response);
        } catch (error) {
            jsonl(log, { ...row, s: 0, ms: Date.now() - row.t, err: String(error).slice(0, 200) });
            return Response.error();
        }
    }

    return {
        api: treaty<app>(stack.base, {
            fetcher: Object.assign(send, { preconnect: fetch.preconnect }),
            parseDate: false,
        }),
        fetch: (path, init) => send(`${stack.base}${path}`, init),
        socket: async (path) => {
            await gate();
            // Bun's WebSocket takes headers, which the DOM type the compiler sees does not know.
            const socket: WebSocket = Reflect.construct(WebSocket, [
                `${stack.base.replace(/^http/, 'ws')}${path}`,
                { headers },
            ]);
            return socket;
        },
    };
}

// better-auth's routes, which the Eden types don't cover: a JSON POST that must answer 200.
export async function authPost(client: Caller, path: string, body: object): Promise<Response> {
    const response = await client.fetch(`/auth/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    if (response.status !== 200) throw new Error(`/auth/${path}: ${response.status} ${await said(response)}`);
    return response;
}

// Signs in from the client's own address and answers the same client with its session.
export async function signIn(spec: ClientSpec, email: string, password: string): Promise<Client> {
    const response = await authPost(makeClient(spec), 'sign-in/email', { email, password });
    const body: { user: { id: string } } = await response.json();
    const cookie = response.headers
        .getSetCookie()
        .map((line) => line.split(';')[0])
        .join('; ');
    return { ...makeClient(spec, cookie), id: body.user.id, email, password };
}

// An answer as Eden hands it on: data on a 2xx, else an error.
export type Answer<T = unknown> = { status: number; data: T | null; error: unknown };

// What a refusal said, short enough for a log line; a raw answer's body stays readable.
export async function said(answer: Response | Pick<Answer, 'status' | 'error'>): Promise<string> {
    if (answer.status === 0) return 'no answer';
    if (answer instanceof Response) return (await answer.clone().text()).slice(0, 300);
    const { error } = answer;
    return ((error instanceof Error ? error.message : JSON.stringify(error)) ?? '').slice(0, 300);
}

// A chaos window runs from the chaos act until the service is back, the raw outage, and on for CHAOS_GRACE_S after;
// back and end are Infinity until then.
export type WindowKind = 'minio' | 'restart' | 'kill';
export type Window = { kind: WindowKind; start: number; back: number; end: number };

export const FAIL_CLASSES = ['FAIL_5XX', 'FAIL_STATUS', 'FAIL_OUTCOME', 'FAIL_NET', 'FAIL_BACKUP'] as const;
// `chaos` is an answer a chaos window allows; the op's targets may then be in either state.
export type OpClass = 'ok' | 'chaos' | (typeof FAIL_CLASSES)[number];

type OpSpan = { from: number; to: number; s3: boolean };

// No answer or a 502 from Caddy means eigen-api was down, so only the raw outage forgives it; a 503 may come from a
// store still warming up, so the grace does too.
export function classify(status: number, span: OpSpan, windows: readonly Window[]): OpClass {
    if (status === 429) return 'FAIL_STATUS';
    if (status >= 200 && status < 300) return 'ok';
    const inOutage = windows.some((w) => w.kind !== 'minio' && span.from <= w.back && span.to >= w.start);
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
    return windows.some((w) => kinds.includes(w.kind) && span.from <= w.end && span.to >= w.start);
}

// The seeded random tools of one worker, so a run replays with the same SEED.
export function rng(seed: number): () => number {
    let state = seed >>> 0 || 1;
    return () => {
        state = (Math.imul(state, 1103515245) + 12345) >>> 0;
        return state / 4294967296;
    };
}

export type Tools = ReturnType<typeof tools>;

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

// The data of an answer that must be there, such as a seed's; anything else stops the run.
export async function must<T>(what: string, call: Promise<Answer<T>>): Promise<T> {
    const answer = await call;
    if (answer.data === null) throw new Error(`${what}: ${answer.status} ${await said(answer)}`);
    return answer.data;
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

// Every path must answer its owner with the token.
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

// Where eigen-api keeps a mount's database and bytes inside its container.
export const DATA_ROOT = '/app/data';

export function mountDir(home: 'home' | 'team', id: string, mountId: string): string {
    return `${DATA_ROOT}/${home}/${id}/mounts/${mountId}`;
}

export function searchFor(client: Client, q: string) {
    return client.api.search({ ownerId: client.id }).get({ query: { q, teams: '1', limit: 50 } });
}

export async function ownRoot(user: Client): Promise<string> {
    const root = user.api.drive({ ownerId: user.id })({ mountId: DEFAULT_MOUNT_ID }).root.get();
    return (await must(`${user.email}'s drive root`, root)).id;
}

// Shares one of the owner's own items with another user, who may read and write it.
export async function share(owner: Client, pathId: string, to: Client): Promise<void> {
    const acl = owner.api.drive({ ownerId: owner.id })({ mountId: DEFAULT_MOUNT_ID }).path({ pathId }).acl;
    await must(`share ${pathId} to ${to.email}`, acl.put({ add: [{ id: to.id, read: true, write: true }] }));
}

// The name of the team's S3 drive the Drive seed adds, which every domain finds among the user's teams.
export const TEAM_MOUNT = 'Soak S3';

export type TeamDrive = { teamId: string; ownerId: string; mountId: string; rootId: string };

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

export async function judge(
    run: Run,
    user: User,
    spec: OpSpec,
    answer: Response | Pick<Answer, 'status' | 'error'>,
): Promise<OpClass> {
    const { status } = answer;
    const span = { from: spec.from, to: Date.now(), s3: spec.s3 ?? false };
    const cls = classify(status, span, run.windows);
    record(run, user, spec, { status, cls, detail: cls === 'ok' ? undefined : await said(answer) });
    return cls;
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
    if (row.cls !== 'ok' && row.cls !== 'chaos')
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
