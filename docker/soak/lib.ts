// The soak's shared ground: the stack and the knobs, a client per simulated person (an Eden treaty over the API's own
// route types, sent with that person's session cookie and X-Real-IP, and a raw fetch beside it), the request and op
// logs, the chaos windows and how an answer inside one is classed, the seeded random tools, docker calls and a script
// run inside the API container, and the seam each domain, such as Drive or Mail, plugs into. It starts nothing on
// import.

import { appendFileSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { app } from '@apps/api';
import { treaty } from '@elysiajs/eden';

export type S3Config = {
    endpoint: string;
    bucket: string;
    prefix: string;
    accessKeyId: string;
    secretAccessKey: string;
    region: string;
};

// What soak.sh wrote to stack.env about the install it started.
export type Stack = {
    run: string;
    project: string;
    base: string;
    origin: string;
    api: string;
    minio: string;
    postfix: string;
    dovecot: string;
    adminEmail: string;
    adminPassword: string;
    s3: S3Config;
};

export function readStack(file: string): Stack {
    const env = new Map<string, string>();
    for (const line of readFileSync(file, 'utf8').split('\n')) {
        const match = line.match(/^([A-Z0-9_]+)='(.*)'$/);
        if (match) env.set(match[1], match[2]);
    }
    const get = (key: string): string => {
        const value = env.get(key);
        if (value === undefined) throw new Error(`${file} has no ${key}`);
        return value;
    };
    return {
        run: get('RUN'),
        project: get('PROJECT'),
        base: get('BASE'),
        origin: get('ORIGIN'),
        api: get('API_CONTAINER'),
        minio: get('MINIO_CONTAINER'),
        postfix: get('POSTFIX_CONTAINER'),
        dovecot: get('DOVECOT_CONTAINER'),
        adminEmail: get('ADMIN_EMAIL'),
        adminPassword: get('ADMIN_PASSWORD'),
        s3: {
            endpoint: get('S3_ENDPOINT'),
            bucket: get('S3_BUCKET'),
            prefix: get('S3_PREFIX'),
            accessKeyId: get('S3_KEY'),
            secretAccessKey: get('S3_SECRET'),
            region: get('S3_REGION'),
        },
    };
}

export type Knobs = {
    durationMin: number;
    users: number;
    seed: number;
    thinkMs: number;
    userRate: number;
    maxBulk: number;
    chaosEveryS: number;
    chaosPauseS: number;
    chaosGraceS: number;
    apiChaosEveryS: number;
    drainMaxS: number;
    mailSettleS: number;
    finalDrainS: number;
    searchSettleS: number;
};

// A knob is a number from the environment, which a person wrote.
export function knob(name: string, fallback: number): number {
    const raw = Bun.env[name];
    const value = raw === undefined || raw === '' ? fallback : Number(raw);
    if (!Number.isFinite(value) || value < 0) throw new Error(`${name}=${raw} is not a number of zero or more`);
    return value;
}

export function readKnobs(): Knobs {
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
    };
}

// RFC 2544's benchmark range, so no address is anyone's. Caddy trusts the header from the harness's private peer, and
// every limiter keys on it, so each person has a bucket of its own.
export function ipOf(who: 'admin' | 'outsider' | 'burst' | number): string {
    if (who === 'admin') return '198.18.0.1';
    if (who === 'outsider') return '198.18.1.1';
    if (who === 'burst') return '198.18.2.1';
    if (who > 245) throw new Error(`no address for user ${who}: at most 246 users`);
    return `198.18.0.${10 + who}`;
}

// A route as the request log counts it: owners and long ids become placeholders.
export function routeKey(method: string, path: string, owners: ReadonlySet<string>): string {
    const parts = path
        .split('?')[0]
        .split('/')
        .map((part) => {
            if (owners.has(part)) return ':owner';
            return part.length >= 16 && /\d/.test(part) && /^[\w.-]+$/.test(part) ? ':id' : part;
        });
    return `${method} ${parts.join('/')}`;
}

export type Api = ReturnType<typeof treaty<app>>;

export type Client = {
    name: string;
    id: string;
    email: string;
    ip: string;
    cookie: string;
    api: Api;
    // A raw request on the API's base, for uploads, downloads, better-auth and the sweep.
    fetch: (path: string, init?: RequestInit) => Promise<Response>;
};

export type User = Client & { i: number; tools: Tools };

// A request that got no answer: the connection dropped or the 5-minute timeout ran out.
export class NetError extends Error {}

const TIMEOUT_MS = 5 * 60_000;
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

type ClientSpec = {
    dir: string;
    stack: Stack;
    owners: ReadonlySet<string>;
    name: string;
    ip: string;
    ratePerMin: number;
    session?: { cookie: string; id: string; email: string };
};

export function makeClient(spec: ClientSpec): Client {
    const { stack, name, ip } = spec;
    const cookie = spec.session?.cookie ?? '';
    const log = join(spec.dir, `req-${name}.jsonl`);
    const prefix = new URL(stack.base).pathname;
    const stamps: number[] = [];

    // Stays under the API's 1,000 a minute per address with room for a burst, so a 429 to a user is a finding.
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

    // The whole body is read here, so a connection that drops mid-body is a NetError too, and the time includes it.
    async function send(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
        await gate();
        const request = new Request(input, init);
        request.headers.set('X-Real-IP', ip);
        request.headers.set('Origin', stack.origin);
        if (cookie) request.headers.set('Cookie', cookie);
        const url = new URL(request.url);
        const key = routeKey(request.method, url.pathname.slice(prefix.length), spec.owners);
        const t = Date.now();
        try {
            const response = await fetch(request, { signal: AbortSignal.timeout(TIMEOUT_MS) });
            const body = await response.arrayBuffer();
            appendFileSync(log, `${JSON.stringify({ t, k: key, s: response.status, ms: Date.now() - t })}\n`);
            return new Response(NULL_BODY_STATUSES.has(response.status) ? null : body, response);
        } catch (error) {
            appendFileSync(log, `${JSON.stringify({ t, k: key, s: 0, ms: Date.now() - t })}\n`);
            throw new NetError(`${key}: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    return {
        name,
        id: spec.session?.id ?? '',
        email: spec.session?.email ?? '',
        ip,
        cookie,
        api: treaty<app>(stack.base, {
            fetcher: Object.assign(send, { preconnect: fetch.preconnect }),
            parseDate: false,
        }),
        fetch: (path, init) => send(`${stack.base}${path}`, init),
    };
}

// Signs in through better-auth from the client's own address and answers the same client with its session.
export async function signIn(spec: ClientSpec, email: string, password: string): Promise<Client> {
    const anonymous = makeClient({ ...spec, session: undefined });
    const response = await anonymous.fetch('/auth/sign-in/email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
    });
    const body = await response.json();
    if (response.status !== 200) throw new Error(`sign-in of ${email}: ${response.status} ${JSON.stringify(body)}`);
    const cookie = response.headers
        .getSetCookie()
        .map((line) => line.split(';')[0])
        .join('; ');
    return makeClient({ ...spec, session: { cookie, id: body.user.id, email } });
}

// Eden's answer, or a stand-in when the request got none, so an op can class it like any other status.
export type Dropped = { data: null; error: NetError; status: 0 };

export async function reach<T>(call: Promise<T>): Promise<T | Dropped> {
    try {
        return await call;
    } catch (error) {
        if (error instanceof NetError) return { data: null, error, status: 0 };
        throw error;
    }
}

// What a refusal or a dropped request said, short enough for a log line.
export function said(answer: { error: unknown }): string {
    const { error } = answer;
    const text = error instanceof Error ? error.message : JSON.stringify(error);
    return (text ?? '').slice(0, 300);
}

// The same for a raw request; its body stays readable.
export async function saidRaw(answer: Response | Dropped): Promise<string> {
    return answer instanceof Response
        ? (await answer.clone().text()).slice(0, 300)
        : answer.error.message.slice(0, 300);
}

// A chaos window runs from the chaos act until CHAOS_GRACE_S after /health answers again; end is Infinity until then.
export type WindowKind = 'minio' | 'restart' | 'kill';
export type Window = { kind: WindowKind; start: number; end: number };

export type FailClass = 'FAIL_5XX' | 'FAIL_STATUS' | 'FAIL_OUTCOME' | 'FAIL_NET';
// `chaos` is an answer a chaos window allows; the op's targets may then be in either state.
export type OpClass = 'ok' | 'chaos' | FailClass;

type Span = { from: number; to: number; s3: boolean; allow?: readonly number[] };

export function classify(status: number, span: Span, windows: readonly Window[]): OpClass {
    if (status === 429) return 'FAIL_STATUS';
    if ((status >= 200 && status < 300) || span.allow?.includes(status)) return 'ok';
    if ((status === 0 || status === 502 || status === 503) && overlaps(span, windows, ['restart', 'kill']))
        return 'chaos';
    if ((status === 0 || status === 503) && span.s3 && overlaps(span, windows, ['minio'])) return 'chaos';
    if (status === 0) return 'FAIL_NET';
    return status >= 500 ? 'FAIL_5XX' : 'FAIL_STATUS';
}

// Whether an op ran inside a window that may have left its targets half changed, such as a bulk's refused items.
export function inChaos(span: Span, windows: readonly Window[]): boolean {
    return overlaps(span, windows, ['restart', 'kill']) || (span.s3 && overlaps(span, windows, ['minio']));
}

function overlaps(span: Span, windows: readonly Window[], kinds: readonly WindowKind[]): boolean {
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
    function weighted<K extends string>(weights: Readonly<Record<K, number>>): K {
        const entries = Object.entries<number>(weights).filter(([, weight]) => weight > 0);
        let left = rand() * entries.reduce((sum, [, weight]) => sum + weight, 0);
        for (const [key, weight] of entries) {
            left -= weight;
            if (left < 0) return keyOf(weights, key);
        }
        return keyOf(weights, entries[0][0]);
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

function keyOf<K extends string>(record: Readonly<Record<K, number>>, key: string): K {
    const found = Object.keys(record).find((candidate): candidate is K => candidate === key);
    if (found === undefined) throw new Error(`no key ${key}`);
    return found;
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

// A command such as `docker pause`, without blocking the workers' event loop.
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

export type Op = { weight: number; run: (user: User) => Promise<void> };

// A finding of a final check or the sweep. A tolerated one, such as an uncertain item, is counted, never a FAIL.
export type Problem = { what: string; detail: string; tolerated: boolean };

// A canary carries a token no other item has; the sweep checks the outsider is refused on each path and finds no
// token, and that its owner's search finds the token when searchable.
export type CanaryToken = { token: string; owner: number; searchable: boolean; paths: readonly string[] };

export type Domain = {
    name: string;
    seed: () => Promise<void>;
    ops: Record<string, Op>;
    canaryTokens: () => readonly CanaryToken[];
    final: () => Promise<Problem[]>;
    // Writes the domain's seed and beliefs to <name>.json, which a later `soak.sh final` reads back.
    save: () => void;
};

export type Run = {
    dir: string;
    stack: Stack;
    knobs: Knobs;
    admin: Client;
    outsider: Client;
    users: readonly User[];
    // Owner ids the request log hides, such as the team's, which the seed adds.
    owners: Set<string>;
    windows: Window[];
};

export type OpSpec = { domain: string; op: string; from: number; n?: number; s3?: boolean; allow?: readonly number[] };

// Classes one answer of a worker op and logs it.
export function judge(run: Run, user: User, spec: OpSpec, status: number, detail = ''): OpClass {
    const to = Date.now();
    const cls = classify(status, { from: spec.from, to, s3: spec.s3 ?? false, allow: spec.allow }, run.windows);
    record(run, user, spec, { status, cls, detail: cls === 'ok' ? undefined : detail });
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
