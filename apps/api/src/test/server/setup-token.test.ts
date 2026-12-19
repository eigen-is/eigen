import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { MEMBER_NAME_MAX_LENGTH } from '@workspace/lib/constants/auth';
import { ORG_NAME_MAX_LENGTH } from '@workspace/lib/constants/settings';
import type { S3Config } from '@workspace/lib/types/mount';
import { getServerDataPath } from '../../lib/config/paths';
import { getDomain, getPublicOrigin, getServedOrigin } from '../../lib/config/server-config';
import type { ControlStatus } from '../../lib/config/server-status';
import type { SetupLink } from '../../lib/setup/setup-token';
import { clearSetupToken, createSetupToken, verifySetupToken } from '../../lib/setup/setup-token';
import { LocalStorage } from '../../lib/storage/local-storage';
import type { ApiProcess } from '../api-process-helpers';
import { killSpawnedApis, spawnApi, stopApi, waitForListen } from '../api-process-helpers';
import { runCli } from '../cli-test-helpers';
import { restoreEnvAfterEach } from '../env-test-helpers';
import { FakeS3Server } from '../fake-s3-server';
import { rejectionOf } from '../rejection-test-helpers';
import { runSlow, TEST_DATA_DIR } from '../test-env';
import { eventually, present } from '../wait-test-helpers';

const RUN_DIR = join(TEST_DATA_DIR, 'setup-token');
const DOMAIN = 'setup-token.test';
const MAIL_DOMAIN = 'setup-token.example';
const ADMIN_EMAIL = `ada@${MAIL_DOMAIN}`;

describe('setup token', () => {
    test('verifies only the newest token, and nothing once cleared', () => {
        clearSetupToken();
        expect(verifySetupToken('anything')).toBe(false);

        const first = createSetupToken();
        expect(first).toMatch(/^[\w-]{43}$/);
        expect(verifySetupToken(first)).toBe(true);
        expect(verifySetupToken(`${first}x`)).toBe(false);

        const second = createSetupToken();
        expect(verifySetupToken(first)).toBe(false);
        expect(verifySetupToken(second)).toBe(true);

        clearSetupToken();
        expect(verifySetupToken(second)).toBe(false);
    });

    test('stores only a hash, readable by the server alone', () => {
        const token = createSetupToken();
        const file = getServerDataPath('setup-token');
        expect(statSync(file).mode & 0o777).toBe(0o600);
        const stored = readFileSync(file, 'utf8');
        expect(stored).not.toContain(token);
        expect(stored).toMatch(/^[0-9a-f]{64}$/);
        clearSetupToken();
    });

    test('a truncated or hand-edited token file holds no token', () => {
        const token = createSetupToken();
        const file = getServerDataPath('setup-token');
        const stored = readFileSync(file, 'utf8');
        for (const content of [stored.slice(0, 20), '', 'abcd', `${stored}00`, 'z'.repeat(64)]) {
            writeFileSync(file, content);
            expect(verifySetupToken(token)).toBe(false);
        }
        clearSetupToken();
    });
});

describe('the web address', () => {
    restoreEnvAfterEach(['DOMAIN']);

    test('is DOMAIN alone, so a localhost install never names the domain an older setup stored', () => {
        process.env['DOMAIN'] = 'localhost';
        expect(getDomain()).toBe('localhost');
        delete process.env['DOMAIN'];
        expect(getDomain()).toBe('localhost');
    });

    test('is the https origin of DOMAIN, and none on localhost', () => {
        process.env['DOMAIN'] = 'eigen.example.com';
        expect(getPublicOrigin()).toBe('https://eigen.example.com');
        process.env['DOMAIN'] = 'localhost';
        expect(getPublicOrigin()).toBeUndefined();
        delete process.env['DOMAIN'];
        expect(getPublicOrigin()).toBeUndefined();
    });

    test('is served at the https origin of DOMAIN, localhost included', () => {
        process.env['DOMAIN'] = 'eigen.example.com';
        expect(getServedOrigin()).toBe('https://eigen.example.com');
        delete process.env['DOMAIN'];
        expect(getServedOrigin()).toBe('https://localhost');
    });
});

// The routes answer differently only while setup is pending, which this worker's own server is past as soon as any file
// boots it. So each describe drives a `bun src/index.ts` of its own on a fresh data root, and no test leans on a step
// another one took. Starting an API takes seconds, past bun's 5 s on a busy machine, so these run on CI or on request.
const s3Requests = { count: 0 };
// An S3 endpoint that counts every request and fails it; a gated call must never add one.
const failingS3 = Bun.serve({
    port: 0,
    fetch: () => {
        s3Requests.count++;
        return new Response('no', { status: 500 });
    },
});
const s3Body = {
    endpoint: `http://127.0.0.1:${failingS3.port}`,
    bucket: 'probe',
    accessKeyId: 'key',
    secretAccessKey: 'secret',
};
// The bucket a setup that goes through stores files in.
const bucket = new FakeS3Server(new LocalStorage(join(RUN_DIR, 'bucket')));
let bucketConfig: S3Config;
const admin = {
    orgName: 'Setup Token',
    storageType: 'local-id',
    adminUsername: 'ada',
    adminPassword: 'setup-token-1',
    adminName: 'Ada Admin',
};

beforeAll(async () => {
    mkdirSync(join(RUN_DIR, 'bucket'), { recursive: true });
    bucketConfig = await bucket.start();
});

afterAll(async () => {
    await killSpawnedApis();
    failingS3.stop(true);
    await bucket.stop();
});

// One API process and what it keeps on disk. A restart reuses the data root and the control socket.
class SetupRun {
    public readonly dataRoot: string;
    public readonly socket: string;
    public api: ApiProcess | undefined;

    public constructor(name: string) {
        this.dataRoot = join(RUN_DIR, `${name}-${crypto.randomUUID()}`, 'data');
        // Short: a Unix socket path is capped at 104 bytes on macOS.
        this.socket = join(TEST_DATA_DIR, `st-${name}.sock`);
    }

    public get base(): string {
        return present(this.api, 'a started API').base;
    }

    public spawn(env: Record<string, string> = {}): ApiProcess {
        this.api = spawnApi(this.dataRoot, join(dirname(this.dataRoot), 'backups'), 'api', {
            EIGEN_CONTROL_SOCKET: this.socket,
            // As configure writes it: the API makes it absolute against API_URL.
            VITE_APP_ADMIN_URL: '/admin',
            DOMAIN,
            MAIL_DOMAIN,
            ...env,
        });
        return this.api;
    }

    // Listening, and the control socket answers.
    public async start(env: Record<string, string> = {}): Promise<void> {
        const api = this.spawn(env);
        await waitForListen(api);
        await eventually(async () => existsSync(this.socket) || undefined, 'the control socket', 10_000, api.log);
    }

    public async stop(): Promise<void> {
        if (this.api && this.api.proc.exitCode === null) await stopApi(this.api, 'SIGTERM');
        // A killed API leaves its socket file, which a later listen on the path would find in use.
        rmSync(this.socket, { force: true });
    }

    public async restart(env: Record<string, string> = {}): Promise<void> {
        await this.stop();
        await this.start(env);
    }

    public post(path: string, body: object): Promise<Response> {
        return fetch(`${this.base}/setup/${path}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
    }

    public async setupLink(): Promise<SetupLink> {
        const res = await fetch('http://eigen/setup-link', { method: 'POST', unix: this.socket });
        expect(res.status).toBe(200);
        return res.json();
    }

    public async freshToken(): Promise<string> {
        const { setupUrl } = await this.setupLink();
        return new URLSearchParams(new URL(present(setupUrl, 'a setup link')).hash.slice(1)).get('setup') ?? '';
    }

    public setupLinkCli() {
        return runCli(['setup-link'], { env: { EIGEN_CONTROL_SOCKET: this.socket, COMPOSE_PROFILES: 'edge,mail' } });
    }

    public async setupRequired(): Promise<boolean> {
        return (await (await fetch(`${this.base}/setup/status`)).json()).setupRequired;
    }

    public async complete(): Promise<void> {
        const res = await this.post('complete', { ...admin, setupToken: await this.freshToken() });
        expect(res.status).toBe(200);
    }

    public logLines(): Record<string, unknown>[] {
        const day = new Date().toISOString().slice(0, 10);
        return readFileSync(join(this.dataRoot, 'server/security-log', `${day}.jsonl`), 'utf8')
            .split('\n')
            .filter((line) => line !== '')
            .map((line) => JSON.parse(line));
    }

    public storedConfig() {
        return JSON.parse(readFileSync(join(this.dataRoot, 'server/config.json'), 'utf8'));
    }
}

describe.skipIf(!runSlow)('the /setup routes before setup', () => {
    const run = new SetupRun('pending');

    beforeAll(() => run.start());
    afterAll(() => run.stop());

    test('a development boot logs an absolute link to the admin app', () => {
        expect(present(run.api, 'the API').log()).toContain(`Finish the setup at ${run.base}/admin/#setup=`);
    });

    test('the control socket hands out the link on the web address', async () => {
        const { setupUrl, signInUrl } = await run.setupLink();
        expect(setupUrl).toMatch(new RegExp(`^${run.base}/admin/#setup=[\\w-]{43}$`));
        expect(signInUrl).toBe(`${run.base}/admin`);
    });

    test('/setup/status offers no domain to choose, only the mail domain of the admin address', async () => {
        const res = await fetch(`${run.base}/setup/status`);
        expect(await res.json()).toEqual({ setupRequired: true, mailDomain: MAIL_DOMAIN });
    });

    test('/p/config answers before setup, with no SSO domains', async () => {
        const res = await fetch(`${run.base}/p/config`);
        expect(res.status).toBe(200);
        expect((await res.json()).ssoDomains).toEqual([]);
    });

    test('./eigen setup-link prints the link and what the page asks', async () => {
        const { stdout, code } = await run.setupLinkCli();
        expect(code).toBe(0);
        const setupToken = present(stdout.match(/\/#setup=([\w-]{43})/)?.[1], 'a setup link in the output');
        expect((await run.post('s3check', { ...s3Body, setupToken })).status).toBe(200);
        expect(stdout).toContain('./eigen setup');
        expect(stdout).not.toContain('\x1b[');
    });

    for (const [path, body] of [
        ['s3check', s3Body],
        ['s3harden', { ...s3Body, noncurrentDays: 30 }],
        ['complete', admin],
    ] as const) {
        test(`/setup/${path} refuses a missing or wrong token before doing anything`, async () => {
            const token = await run.freshToken();
            const before = s3Requests.count;
            for (const setupToken of [undefined, '', `${token.slice(1)}x`, 'a'.repeat(43)]) {
                const res = await run.post(path, { ...body, setupToken });
                expect(res.status).toBe(403);
                expect(await res.text()).toContain('./eigen setup');
            }
            expect(s3Requests.count).toBe(before);
            expect(await run.setupRequired()).toBe(true);
        });
    }

    test("/setup/complete refuses an admin's name longer than a member's may be, and leaves the server to set up", async () => {
        const res = await run.post('complete', {
            ...admin,
            adminName: 'A'.repeat(MEMBER_NAME_MAX_LENGTH + 1),
            setupToken: await run.freshToken(),
        });
        expect(res.status).toBe(422);
        expect(await run.setupRequired()).toBe(true);
    });

    test('the right token reaches S3 on both checks', async () => {
        const setupToken = await run.freshToken();
        const before = s3Requests.count;
        const check = await run.post('s3check', { ...s3Body, setupToken });
        expect(check.status).toBe(200);
        expect((await check.json()).ok).toBe(false);
        const afterCheck = s3Requests.count;
        expect(afterCheck).toBeGreaterThan(before);
        const harden = await run.post('s3harden', { ...s3Body, noncurrentDays: 30, setupToken });
        expect(harden.status).toBe(200);
        expect(s3Requests.count).toBeGreaterThan(afterCheck);
    });

    test('hardening a bucket before setup writes storage.s3-hardened by setup', async () => {
        const harden = await run.post('s3harden', {
            ...bucketConfig,
            noncurrentDays: 30,
            setupToken: await run.freshToken(),
        });
        expect((await harden.json()).applied).toEqual({ versioning: true, lifecycle: true });
        expect(run.logLines().filter((line) => line['action'] === 'storage.s3-hardened')).toEqual([
            {
                at: expect.any(String),
                kind: 'admin',
                by: 'setup',
                action: 'storage.s3-hardened',
                bucket: bucketConfig.bucket,
                endpoint: bucketConfig.endpoint,
            },
        ]);
    });

    // Bun's S3Client would sign with the secret in the server's environment instead.
    test('a blank secret is refused on both checks before reaching S3', async () => {
        const setupToken = await run.freshToken();
        const before = s3Requests.count;
        const blank = { ...s3Body, secretAccessKey: '', setupToken };
        expect((await run.post('s3check', blank)).status).toBe(400);
        expect((await run.post('s3harden', { ...blank, noncurrentDays: 30 })).status).toBe(400);
        expect(s3Requests.count).toBe(before);
    });
});

describe.skipIf(!runSlow)('the /setup routes through setup', () => {
    const run = new SetupRun('through');

    beforeAll(() => run.start());
    afterAll(() => run.stop());

    test('a newer link replaces the older one, survives a failed attempt, and works once, keeping the S3 prefix', async () => {
        const older = await run.freshToken();
        const newer = await run.freshToken();
        expect((await run.post('complete', { ...admin, setupToken: older })).status).toBe(403);

        const failed = await run.post('complete', { ...admin, storageType: 's3', setupToken: newer });
        expect(failed.status).toBe(400);
        const badPrefix = await run.post('complete', {
            ...admin,
            storageType: 's3',
            s3Config: { ...s3Body, prefix: 'a\tb' },
            setupToken: newer,
        });
        expect(badPrefix.status).toBe(422);
        const blank = { ...admin, storageType: 's3', s3Config: { ...s3Body, secretAccessKey: '' }, setupToken: newer };
        expect((await run.post('complete', blank)).status).toBe(400);
        const badName = await run.post('complete', { ...admin, adminUsername: 'ada lovelace', setupToken: newer });
        expect(badName.status).toBe(400);
        expect(await badName.text()).toContain('Username must be lowercase alphanumeric');
        const reserved = await run.post('complete', { ...admin, adminUsername: 'Admin', setupToken: newer });
        expect(reserved.status).toBe(400);
        expect(await reserved.text()).toBe('This username is reserved');
        // Settings would refuse it, so setup does too.
        const longOrgName = { ...admin, orgName: 'a'.repeat(ORG_NAME_MAX_LENGTH + 1), setupToken: newer };
        expect((await run.post('complete', longOrgName)).status).toBe(422);
        const badSender = await run.post('complete', { ...admin, senderAddress: 'noreply', setupToken: newer });
        expect(badSender.status).toBe(400);
        expect(await badSender.text()).toContain('not a valid sender address');

        // A domain in the body is not the server's to take: ./eigen setup set it.
        // Two parallel requests, either may arrive first; exactly one wins.
        // The wizard prefills the sender address with the default, which stays empty, so it follows the domain.
        const sender = { senderName: 'Acme Mail', senderAddress: `noreply@${MAIL_DOMAIN}` };
        const storage = { storageType: 's3', s3Config: { ...bucketConfig, prefix: 'eigen-data' } };
        const orgName = 'a'.repeat(ORG_NAME_MAX_LENGTH);
        const body = { ...admin, orgName, ...sender, ...storage, domain: 'elsewhere.example', setupToken: newer };
        const [done, twice] = (await Promise.all([run.post('complete', body), run.post('complete', body)])).sort(
            (a, b) => a.status - b.status,
        );
        expect(done.status).toBe(200);
        expect(twice.status).toBe(409);
        expect((await done.json()).user.email).toBe(ADMIN_EMAIL);
        expect(run.storedConfig()).not.toHaveProperty('domain');
        expect(run.storedConfig().mailDomain).toBe(MAIL_DOMAIN);
        const storedSettings = JSON.parse(readFileSync(join(run.dataRoot, 'server/settings.json'), 'utf8'));
        expect(storedSettings.mail).toMatchObject({ senderName: 'Acme Mail', senderAddress: '' });
        expect(storedSettings.defaults.mount).toMatchObject({ storageType: 's3', s3Config: { prefix: 'eigen-data' } });
        expect(existsSync(join(run.dataRoot, 'server/setup-token'))).toBe(false);

        expect((await run.post('complete', { ...admin, setupToken: newer })).status).toBe(403);
        expect((await run.post('s3check', { ...s3Body, setupToken: newer })).status).toBe(403);
    });
});

describe.skipIf(!runSlow)('the /setup routes once set up', () => {
    const run = new SetupRun('done');
    let secretBeforeSetup = '';
    const storedSecret = (): string => run.storedConfig().secret;

    beforeAll(async () => {
        await run.start();
        secretBeforeSetup = storedSecret();
        await run.complete();
    });

    afterAll(() => run.stop());

    // A test before this one may have left the API stopped, such as the start that refuses.
    async function running(): Promise<void> {
        if (present(run.api, 'the API').proc.exitCode !== null) await run.start();
    }

    test('completing setup writes server.setup-completed by setup', () => {
        const lines = run.logLines();
        const completed = lines.filter((line) => line['action'] === 'server.setup-completed');
        expect(completed).toEqual([
            {
                at: expect.any(String),
                kind: 'admin',
                by: 'setup',
                action: 'server.setup-completed',
                target: expect.stringMatching(/^[A-Za-z0-9]{32}$/),
            },
        ]);
        expect(lines.filter((line) => line['action'] === 'server.setup-link-created').length).toBeGreaterThan(0);
    });

    test('once set up, the control socket and the CLI point at the sign-in page', async () => {
        await running();
        expect(await run.setupLink()).toEqual({ setupUrl: null, signInUrl: `${run.base}/admin` });
        expect(existsSync(join(run.dataRoot, 'server/setup-token'))).toBe(false);

        const { stdout, code } = await run.setupLinkCli();
        expect(code).toBe(0);
        expect(stdout).toContain('already set up');
        expect(stdout).toContain(`${run.base}/admin`);
        expect(stdout).not.toContain('setup=');
    });

    test('a session from right after setup outlives a restart', async () => {
        await running();
        const signIn = await fetch(`${run.base}/auth/sign-in/email`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: ADMIN_EMAIL, password: admin.adminPassword }),
        });
        expect(signIn.status).toBe(200);
        const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0];
        expect(secretBeforeSetup).toMatch(/^[\w+/=]{44}$/);
        expect(storedSecret()).toBe(secretBeforeSetup);

        await run.restart();

        const session = await fetch(`${run.base}/auth/get-session`, { headers: { cookie } });
        expect((await session.json())?.user?.email).toBe(ADMIN_EMAIL);
        expect(storedSecret()).toBe(secretBeforeSetup);
    });

    test('once set up, a development API on a mail domain the accounts are not on warns and starts', async () => {
        await run.restart({ MAIL_DOMAIN: 'elsewhere.example' });
        expect(present(run.api, 'the API').log()).toContain(
            `MAIL_DOMAIN is elsewhere.example, but the accounts Eigen made are on ${MAIL_DOMAIN}.`,
        );
    });

    test('once set up, a production API refuses to start on a mail domain the accounts are not on', async () => {
        await run.stop();
        const api = run.spawn({ MAIL_DOMAIN: 'elsewhere.example', PRODUCTION: '1' });
        const refusal = (await rejectionOf(waitForListen(api))).message;
        expect(refusal).toContain(
            `MAIL_DOMAIN is elsewhere.example, but the accounts Eigen made are on ${MAIL_DOMAIN}.`,
        );
        expect(refusal).toContain(`Set MAIL_DOMAIN=${MAIL_DOMAIN} in .env.production`);
        expect(api.proc.exitCode).toBe(1);
    });
});

describe.skipIf(!runSlow)('the /setup routes run again', () => {
    const run = new SetupRun('again');

    beforeAll(async () => {
        await run.start();
        await run.complete();
    });

    afterAll(() => run.stop());

    test('a setup that finds accounts keeps a copy of them for the server alone, which ./eigen status lists', async () => {
        await run.stop();
        // A team's address, which the run again must not keep.
        const users = new Database(join(run.dataRoot, 'server/users3.db'));
        users.run(`INSERT INTO "mail_address" ("address", "team_id") VALUES ('sales@${MAIL_DOMAIN}', 'team_old')`);
        users.close();
        const { setupCompleted: _, ...config } = run.storedConfig();
        writeFileSync(join(run.dataRoot, 'server/config.json'), JSON.stringify(config));
        await run.start();
        await run.complete();

        const copies = readdirSync(join(run.dataRoot, 'server')).filter((name) => name.startsWith('users3.backup-'));
        const [copy = ''] = copies;
        expect(copies).toHaveLength(1);
        expect(statSync(join(run.dataRoot, 'server', copy)).mode & 0o777).toBe(0o600);
        // Opened alone and read-only, as an admin restoring it would.
        const copied = new Database(join(run.dataRoot, 'server', copy), { readonly: true });
        expect(copied.query<{ n: number }, []>('SELECT count(*) AS n FROM "user"').get()?.n).toBeGreaterThan(0);
        copied.close();
        const status: ControlStatus = await (await fetch('http://eigen/status', { unix: run.socket })).json();
        expect(status.setupCopies.map(({ name }) => name)).toEqual([copy]);

        const rerun = new Database(join(run.dataRoot, 'server/users3.db'), { readonly: true });
        expect(rerun.query('SELECT * FROM "mail_address"').all()).toEqual([]);
        rerun.close();
    });
});
