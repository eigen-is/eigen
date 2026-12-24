// How the soak reaches the stack: where it runs, and a client for one simulated person, an Eden treaty over the API's
// own route types sent with that person's session and address, which logs each request to its own log and turns a
// dropped one into status 0. Every part of the soak, such as a domain, the sweep or the health probe, calls through it.

import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { app } from '@apps/api';
import { treaty } from '@elysiajs/eden';
import { parseJsonReply } from '@workspace/lib/revive-timestamp';
import type { S3Config } from '@workspace/lib/types/mount';

export type Stack = {
    run: string;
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

// The app password signs in over IMAP.
export type Client = Caller & { id: string; email: string; appPassword: string };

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

    // At most ratePerMin requests in any 60 s, as the API's per-address limit counts them.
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
            onResponse: parseJsonReply,
        }),
        fetch: (path, init) => send(`${stack.base}${path}`, init),
        socket: async (path) => {
            await gate();
            // Bun's WebSocket takes headers, but the API's dependencies load the DOM's type, which takes none.
            const socket: WebSocket = Reflect.construct(WebSocket, [
                `${stack.base.replace(/^http/, 'ws')}${path}`,
                { headers },
            ]);
            return socket;
        },
    };
}

export function jsonl(file: string, row: object): void {
    appendFileSync(file, `${JSON.stringify(row)}\n`);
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

// Signs in from the client's own address and answers the same client with its session and a new app password.
export async function signIn(spec: ClientSpec, email: string, password: string): Promise<Client> {
    const response = await authPost(makeClient(spec), 'sign-in/email', { email, password });
    const body: { user: { id: string } } = await response.json();
    const cookie = response.headers
        .getSetCookie()
        .map((line) => line.split(';')[0])
        .join('; ');
    const client = makeClient(spec, cookie);
    const made: { key: string } = await (await authPost(client, 'api-key/create', { name: 'soak' })).json();
    return { ...client, id: body.user.id, email, appPassword: made.key };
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

// The data of an answer that must be there, such as a seed's; anything else stops the run.
export async function must<T>(what: string, call: Promise<Answer<T>>): Promise<T> {
    const answer = await call;
    if (answer.data === null) throw new Error(`${what}: ${answer.status} ${await said(answer)}`);
    return answer.data;
}
