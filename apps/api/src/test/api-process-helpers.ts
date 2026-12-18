// A real API process for the promises only a process can keep, such as its boot order and its exit code. Each one is
// `bun src/index.ts` on a data root, backups folder and port of its own, driven over HTTP.

import { closeSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { reviveTimestamp } from '@workspace/lib/revive-timestamp';

const API_DIR = join(import.meta.dir, '../..');
export const ADMIN_EMAIL = 'alice@test.eigen.is';
export const PASSWORD = 'testpassword123';
// A test's budget for each start it waits on. The helpers' own deadlines sit well under it, so a stuck child fails
// with the helper's message and its log rather than with the test's timeout.
export const PROCESS_TEST_TIMEOUT_MS = 60_000;
const LISTEN_DEADLINE_MS = 25_000;
const EXIT_DEADLINE_MS = 20_000;
// Slow enough that a minute of polling stays far under the API's 1000-requests-per-minute rate
// limit, fast enough to catch a restore the moment it starts working.
export const POLL_MS = 150;

export type ApiProcess = { proc: Bun.Subprocess; base: string; log: () => string };
export type Admin = { id: string; token: string };

const spawned: ApiProcess[] = [];

// Bun hands out a free port and gives it straight back; the child binds it a moment later.
function freePort(): number {
    const probe = Bun.serve({ port: 0, fetch: () => new Response('') });
    const { port } = probe;
    probe.stop(true);
    if (!port) throw new Error('Bun.serve handed out no port');
    return port;
}

// Starts the process and returns at once, for a start that is not expected to listen. The log goes beside the data root.
export function spawnApi(
    dataRoot: string,
    backupsDir: string,
    label: string,
    env: Record<string, string> = {},
): ApiProcess {
    mkdirSync(join(dataRoot, 'server'), { recursive: true });
    mkdirSync(join(dataRoot, 'home'), { recursive: true });
    const logPath = join(dirname(dataRoot), `${label}.log`);
    const logFd = openSync(logPath, 'w');
    const port = freePort();
    const proc = Bun.spawn(['bun', 'src/index.ts'], {
        cwd: API_DIR,
        // Everything the child could share with this worker is its own. `bun src/index.ts` loads no .env; only the
        // dev script passes one.
        env: {
            ...process.env,
            EIGEN_DATA_ROOT: dataRoot,
            EIGEN_BACKUPS_DIR: backupsDir,
            EIGEN_API_PORT: String(port),
            API_URL: `http://localhost:${port}`,
            DOMAIN: 'test.eigen.is',
            ...env,
        },
        stdin: 'ignore',
        stdout: logFd,
        stderr: logFd,
    });
    closeSync(logFd);
    const api: ApiProcess = {
        proc,
        base: `http://localhost:${port}`,
        log: () => readFileSync(logPath, 'utf8'),
    };
    spawned.push(api);
    return api;
}

export async function startApi(
    dataRoot: string,
    backupsDir: string,
    label: string,
    env: Record<string, string> = {},
): Promise<ApiProcess> {
    const api = spawnApi(dataRoot, backupsDir, label, env);
    await waitForListen(api);
    return api;
}

export async function waitForListen(api: ApiProcess): Promise<void> {
    const deadline = Date.now() + LISTEN_DEADLINE_MS;
    while (Date.now() < deadline) {
        if (api.proc.exitCode !== null) {
            throw new Error(`the API exited (${api.proc.exitCode}) before it listened:\n${api.log()}`);
        }
        try {
            const res = await fetch(`${api.base}/health`, { signal: AbortSignal.timeout(deadline - Date.now()) });
            if ((await res.text()) === 'OK') return;
        } catch {
            // Not listening yet: the port refuses the connection until Bun.serve is up.
        }
        await Bun.sleep(POLL_MS);
    }
    throw new Error(`the API did not listen within ${LISTEN_DEADLINE_MS}ms:\n${api.log()}`);
}

export async function stopApi(api: ApiProcess, signal: NodeJS.Signals): Promise<void> {
    api.proc.kill(signal);
    await waitForExit(api, `of ${signal}`);
}

// The exit of a process that ends by itself, or was told to.
export async function waitForExit(api: ApiProcess, after: string): Promise<void> {
    const timedOut = Promise.withResolvers<'timeout'>();
    const deadline = setTimeout(() => timedOut.resolve('timeout'), EXIT_DEADLINE_MS);
    try {
        const outcome = await Promise.race([api.proc.exited, timedOut.promise]);
        if (outcome === 'timeout') {
            throw new Error(`the API did not exit within ${EXIT_DEADLINE_MS}ms ${after}:\n${api.log()}`);
        }
    } finally {
        clearTimeout(deadline);
    }
}

export function apiFetch(api: ApiProcess, path: string, token: string, init?: RequestInit): Promise<Response> {
    return fetch(`${api.base}${path}`, {
        ...init,
        headers: { ...init?.headers, cookie: `better-auth.session_token=${token}` },
    });
}

// A plain fetch has no Eden, so the body is parsed with its reviver: a timestamp is a Date as its type says.
export async function json<T>(res: Response): Promise<T> {
    const text = await res.text();
    if (!res.ok) throw new Error(`${res.url} answered ${res.status}: ${text}`);
    return JSON.parse(text, reviveTimestamp);
}

// A development boot logs the one-time setup link, as `bun run dev` does.
export async function completeSetup(api: ApiProcess): Promise<void> {
    const setupToken = api.log().match(/#setup=([\w-]+)/)?.[1];
    if (!setupToken) throw new Error(`the API logged no setup link:\n${api.log()}`);
    const res = await fetch(`${api.base}/setup/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            setupToken,
            orgName: 'Test Organization',
            storageType: 'local-id',
            adminUsername: 'alice',
            adminPassword: PASSWORD,
            adminName: 'Alice Test',
        }),
    });
    if (!res.ok) throw new Error(`setup failed (${res.status}): ${await res.text()}`);
}

// A sign-in per process, so no test depends on a token outliving the process that issued it.
export async function signIn(api: ApiProcess): Promise<Admin> {
    const res = await fetch(`${api.base}/auth/sign-in/email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: ADMIN_EMAIL, password: PASSWORD }),
    });
    const match = (res.headers.get('set-cookie') ?? '').match(/better-auth\.session_token=([^;]+)/);
    if (!match) throw new Error(`no session cookie (${res.status}): ${await res.text()}`);
    const body = await json<{ user: { id: string } }>(res);
    return { id: body.user.id, token: match[1] };
}

// For a file's afterAll: no process outlives its test file.
export async function killSpawnedApis(): Promise<void> {
    for (const api of spawned) api.proc.kill('SIGKILL');
    await Promise.all(spawned.map((api) => waitForExit(api, 'of SIGKILL')));
}
