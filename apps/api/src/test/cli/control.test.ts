import { afterAll, afterEach, beforeAll, describe, expect, jest, setSystemTime, spyOn, test } from 'bun:test';
import {
    copyFileSync,
    existsSync,
    mkdirSync,
    readFileSync,
    rmSync,
    statfsSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { SETUP_LINK_PARAM } from '@workspace/lib/constants/setup';
import { reviveTimestamp } from '@workspace/lib/revive-timestamp';
import type { BackupJob } from '@workspace/lib/types/backup';
import { orgOwnerId } from '@workspace/lib/types/owner';
import { eq } from 'drizzle-orm';
import pkg from '../../../../../package.json' with { type: 'json' };
import { account as accountSchema, user as userSchema } from '../../../auth-schema';
import { callControl } from '../../cli/control-socket';
import { auth, getAuthDrizzleDb } from '../../lib/auth/auth';
import { verifyProtocolAuth } from '../../lib/auth/protocol-auth';
import * as backupJobs from '../../lib/backup/jobs';
import { buildServerArchiveName, getBackupsDir } from '../../lib/backup/paths';
import type { ControlBackupJob } from '../../lib/backup/server-job';
import * as serverJob from '../../lib/backup/server-job';
import { startServerBackup } from '../../lib/backup/server-job';
import { getDataRoot, getServerDataPath, SERVER_RUNTIME_FILES } from '../../lib/config/paths';
import type { AnnouncedRestart } from '../../lib/config/restart-notice';
import { buildRestartNoticeEvent, clearRestartNotice } from '../../lib/config/restart-notice';
import * as serverConfig from '../../lib/config/server-config';
import { getPublicConfig } from '../../lib/config/server-config';
import { updateServerSettings } from '../../lib/config/server-settings';
import type { ControlStatus } from '../../lib/config/server-status';
import { getHome } from '../../lib/home/get-home';
import * as homeJobs from '../../lib/home/home-jobs';
import * as homeRelay from '../../lib/home/home-relay';
import * as mailer from '../../lib/mailer/mailer';
import type { SetupLink } from '../../lib/setup/setup-token';
import { getOrgOwner } from '../../lib/user';
import { controlRouter, startControlSocket } from '../../routes/control';
import {
    holdCaptures,
    removeServerRecords,
    serverManifestOf,
    serverRecords,
    writeServerRecord,
} from '../backup/backup-test-helpers';
import * as cli from '../cli-test-helpers';
import { CLEARED_S3, DUMMY_S3 } from '../fault-storage-helpers';
import { securityLogLines, securityLogLinesSince, securityLogText } from '../security-log-test-helpers';
import {
    collectSSE,
    createTestUser,
    ensureServer,
    eventually,
    getTestContext,
    hasSession,
    present,
    rejectionOf,
    signsIn,
    TEST_DATA_DIR,
} from '../setup';
import { turnOnTwoFactor, twoFactorState } from '../two-factor-test-helpers';

const FIXTURE_CERT = join(import.meta.dir, '../fixtures/control/expires-2036.crt');
// Short: a Unix socket path is capped at 104 bytes on macOS.
const SOCKET = join(TEST_DATA_DIR, 'c.sock');
const OLD_PASSWORD = 'old-password-1';
// Nothing listens there; the secret is one no output may carry.
const UNREACHABLE = { ...DUMMY_S3, secretAccessKey: 'backup-secret-never-shown' };
// The CLI's give-up timeouts are constants of ten seconds and Bun's idle check takes seconds to pass, so the tests that
// wait them out run on CI and locally only on request.
const runSlow = Boolean(process.env['CI'] || process.env['EIGEN_SLOW_TESTS']);

// Each run its own address, so a rerun of the file finds no account left by the last.
const uniqueEmail = (name: string) => `${name}-${crypto.randomUUID().slice(0, 8)}@test.eigen.is`;

function post(path: string, body: unknown): Promise<Response> {
    return controlRouter.handle(
        new Request(`http://eigen${path}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        }),
    );
}

async function getStatus(): Promise<ControlStatus> {
    const res = await controlRouter.handle(new Request('http://eigen/status'));
    expect(res.status).toBe(200);
    return JSON.parse(await res.text(), reviveTimestamp);
}

// Online commands, run while beforeAll's control socket is up.
const runCli = (args: string[], input?: string, env: cli.CliEnv = {}) => cli.runCli(args, { input, env });
const runInTerminal = (args: string[], env: cli.CliEnv, answers: { when: string; keys: string }[] = []) =>
    cli.runCliInTerminal(args, { env }, answers);

let socket: ReturnType<typeof startControlSocket>;

beforeAll(async () => {
    await ensureServer();
    process.env['EIGEN_CONTROL_SOCKET'] = SOCKET;
    socket = startControlSocket();
});

afterAll(() => {
    socket.stop(true);
    delete process.env['EIGEN_CONTROL_SOCKET'];
});

describe('control socket', () => {
    test('is created with mode 0600 over a stale file, answers, and is removed when stopped', async () => {
        const path = join(TEST_DATA_DIR, 's.sock');
        writeFileSync(path, 'left over by a killed process');
        process.env['EIGEN_CONTROL_SOCKET'] = path;
        const server = startControlSocket();
        process.env['EIGEN_CONTROL_SOCKET'] = SOCKET;
        try {
            expect(statSync(path).isSocket()).toBe(true);
            expect(statSync(path).mode & 0o777).toBe(0o600);
            const res = await fetch('http://eigen/status', { unix: path });
            expect(res.status).toBe(200);
        } finally {
            server.stop(true);
        }
        expect(existsSync(path)).toBe(false);
    });

    test('a folder it cannot bind in is named, with who must be able to write it', () => {
        process.env['EIGEN_CONTROL_SOCKET'] = join(TEST_DATA_DIR, 'no-such-folder', 'c.sock');
        try {
            expect(() => startControlSocket()).toThrow(
                `Could not open the control socket ${join(TEST_DATA_DIR, 'no-such-folder', 'c.sock')}: its folder must be writable by the API user (uid 1000).`,
            );
        } finally {
            process.env['EIGEN_CONTROL_SOCKET'] = SOCKET;
        }
    });

    test('a call keeps the fetch idle timeout, so a hung API fails it instead of hanging it', async () => {
        const spy = spyOn(globalThis, 'fetch');
        try {
            const res = await callControl('/status', (): never => {
                throw new Error('not answering');
            });
            expect(res.status).toBe(200);
            expect(spy.mock.calls[0]?.[1]).not.toHaveProperty('timeout');
        } finally {
            spy.mockRestore();
        }
    });
});

describe('GET /status', () => {
    test('reports the build, the setup state and the disk of the data root', async () => {
        const status = await getStatus();
        expect(status.version).toBe(pkg.version);
        expect(status.setupRequired).toBe(false);
        expect(status.mailEnabled).toBe(true);
        expect(status.relayHost).toBeNull();
        expect(status.domain).toBe('test.eigen.is');
        const disk = statfsSync(getDataRoot());
        expect(status.diskTotal).toBe(disk.blocks * disk.bsize);
        expect(status.diskFree).toBeGreaterThan(0);
        expect(status.diskFree).toBeLessThanOrEqual(status.diskTotal);
    });

    test('has no certificate when there is none', async () => {
        expect((await getStatus()).certExpiresAt).toBeNull();
    });

    test('reads the certificate expiry', async () => {
        const certs = join(getDataRoot(), 'certs');
        mkdirSync(certs, { recursive: true });
        copyFileSync(FIXTURE_CERT, join(certs, 'cert.pem'));
        try {
            expect((await getStatus()).certExpiresAt).toEqual(new Date('2036-12-31T23:59:59.000Z'));
        } finally {
            rmSync(certs, { recursive: true });
        }
    });

    test('a certificate file that does not parse reads as none', async () => {
        const certs = join(getDataRoot(), 'certs');
        mkdirSync(certs, { recursive: true });
        writeFileSync(join(certs, 'cert.pem'), readFileSync(FIXTURE_CERT, 'utf8').slice(0, 100));
        try {
            expect((await getStatus()).certExpiresAt).toBeNull();
        } finally {
            rmSync(certs, { recursive: true });
        }
    });
});

describe('POST /reset-password', () => {
    test('sets the new password and signs every session and app password out', async () => {
        const dave = await createTestUser(uniqueEmail('dave-reset'), OLD_PASSWORD, 'Dave Reset');
        expect(await hasSession(dave.sessionToken)).toBe(true);
        const appPassword = await auth.api.createApiKey({
            body: { name: 'phone' },
            headers: { cookie: `better-auth.session_token=${dave.sessionToken}` },
        });
        expect((await verifyProtocolAuth(dave.email, appPassword.key, 'mail')).id).toBe(dave.id);

        const res = await post('/reset-password', { email: dave.email.toUpperCase(), password: 'new-password-1' });
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ email: dave.email });

        expect(await hasSession(dave.sessionToken)).toBe(false);
        expect((await rejectionOf(verifyProtocolAuth(dave.email, appPassword.key, 'mail'))).message).toBe(
            'Unauthorized',
        );
        expect(await signsIn(dave.email, OLD_PASSWORD)).toBe(false);
        expect(await signsIn(dave.email, 'new-password-1')).toBe(true);
    });

    test('gives a user without a password one', async () => {
        const erin = await createTestUser(uniqueEmail('erin-reset'), OLD_PASSWORD, 'Erin Reset');
        getAuthDrizzleDb().delete(accountSchema).where(eq(accountSchema.userId, erin.id)).run();
        expect(await signsIn(erin.email, OLD_PASSWORD)).toBe(false);

        const res = await post('/reset-password', { email: erin.email, password: 'new-password-2' });
        expect(res.status).toBe(200);
        expect(await signsIn(erin.email, 'new-password-2')).toBe(true);
    });

    test('an unknown address is a 404 that names it', async () => {
        const res = await post('/reset-password', { email: 'nobody@test.eigen.is', password: 'new-password-1' });
        expect(res.status).toBe(404);
        expect(await res.text()).toContain('nobody@test.eigen.is');
    });

    test('a guest has no password to reset', async () => {
        const guest = await createTestUser(uniqueEmail('guest-reset'), OLD_PASSWORD, 'Guest Reset');
        getAuthDrizzleDb().update(userSchema).set({ role: 'guest' }).where(eq(userSchema.id, guest.id)).run();
        const res = await post('/reset-password', { email: guest.email, password: 'new-password-1' });
        expect(res.status).toBe(400);
        expect(await res.text()).toContain('guest');
        expect(await hasSession(guest.sessionToken)).toBe(true);
    });

    test('a password under 8 characters is refused', async () => {
        const fay = await createTestUser(uniqueEmail('fay-reset'), OLD_PASSWORD, 'Fay Reset');
        const res = await post('/reset-password', { email: fay.email, password: 'short' });
        expect(res.status).toBe(400);
        expect(await res.text()).toContain('8 characters');
        expect(await signsIn(fay.email, OLD_PASSWORD)).toBe(true);
    });
});

describe('POST /reset-two-factor', () => {
    test("turns 2FA off, the owner's too, keeping the sessions", async () => {
        const owner = present(await getOrgOwner(), 'the org owner');
        const lou = await createTestUser(uniqueEmail('lou-2fa'), OLD_PASSWORD, 'Lou Reset');
        for (const user of [owner, lou]) {
            turnOnTwoFactor(user.id);
            const res = await post('/reset-two-factor', { email: user.email.toUpperCase() });
            expect(res.status).toBe(200);
            expect(await res.json()).toEqual({ email: user.email, removed: true });
            expect(twoFactorState(user.id)).toEqual({ enabled: false, secrets: 0 });
        }
        expect(await hasSession(lou.sessionToken)).toBe(true);
    });

    test('the mail says it was removed from the command line', async () => {
        const sent = spyOn(mailer, 'sendMail').mockResolvedValue(true);
        try {
            const max = await createTestUser(uniqueEmail('max-2fa'), OLD_PASSWORD, 'Max Reset');
            turnOnTwoFactor(max.id);
            await post('/reset-two-factor', { email: max.email });
            expect(sent.mock.calls[0]?.[0].text).toStartWith('Whoever runs this server, from its command line,');
        } finally {
            sent.mockRestore();
        }
    });

    test('an account with 2FA off is left as it was, and says so', async () => {
        const ned = await createTestUser(uniqueEmail('ned-2fa'), OLD_PASSWORD, 'Ned Reset');
        const res = await post('/reset-two-factor', { email: ned.email });
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ email: ned.email, removed: false });
    });

    test('an unknown address is a 404 that names it', async () => {
        const res = await post('/reset-two-factor', { email: 'nobody@test.eigen.is' });
        expect(res.status).toBe(404);
        expect(await res.text()).toContain('nobody@test.eigen.is');
    });
});

// ./eigen reaches the API over the control socket, so its commands are logged by the API as the CLI's.
describe('the security log of ./eigen', () => {
    function adminLines(before: number): Record<string, unknown>[] {
        return securityLogLinesSince(before, { kind: 'admin', by: 'cli' });
    }

    test('reset-password writes user.password-reset by cli, without the password', async () => {
        const gil = await createTestUser(uniqueEmail('gil-log'), OLD_PASSWORD, 'Gil Reset');
        const before = securityLogLines().length;
        expect((await post('/reset-password', { email: gil.email, password: 'new-password-9' })).status).toBe(200);
        expect(adminLines(before)).toEqual([
            { at: expect.any(String), kind: 'admin', by: 'cli', action: 'user.password-reset', target: gil.id },
        ]);
        expect(securityLogText()).not.toContain('new-password-9');
    });

    test('reset-two-factor writes a line only when 2FA was on', async () => {
        const ida = await createTestUser(uniqueEmail('ida-log'), OLD_PASSWORD, 'Ida Reset');
        turnOnTwoFactor(ida.id);
        const before = securityLogLines().length;
        expect(await (await post('/reset-two-factor', { email: ida.email })).json()).toEqual({
            email: ida.email,
            removed: true,
        });
        expect(await (await post('/reset-two-factor', { email: ida.email })).json()).toEqual({
            email: ida.email,
            removed: false,
        });
        expect(adminLines(before)).toEqual([
            { at: expect.any(String), kind: 'admin', by: 'cli', action: 'user.two-factor-removed', target: ida.id },
        ]);
    });

    test('backup writes server.backup-started by cli with its level, reason and job', async () => {
        const job: BackupJob = {
            id: crypto.randomUUID(),
            kind: 'server-backup',
            ownerId: 'server',
            state: 'running',
            progress: { step: '', done: 0, total: 0 },
            startedAt: new Date(),
        };
        const started = spyOn(serverJob, 'startServerBackup').mockResolvedValue(job);
        const before = securityLogLines().length;
        try {
            expect((await post('/backup', { level: 'full', reason: 'pre-update' })).status).toBe(200);
        } finally {
            started.mockRestore();
        }
        expect(adminLines(before)).toEqual([
            {
                at: expect.any(String),
                kind: 'admin',
                by: 'cli',
                action: 'server.backup-started',
                level: 'full',
                reason: 'pre-update',
                jobId: job.id,
            },
        ]);
    });

    test('the setup link writes a line only when it made a token', async () => {
        const before = securityLogLines().length;
        const none: SetupLink = await (await post('/setup-link', {})).json();
        expect(none.setupUrl).toBe(null);
        expect(adminLines(before)).toEqual([]);
        const required = spyOn(serverConfig, 'isSetupRequired').mockReturnValue(true);
        try {
            const made: SetupLink = await (await post('/setup-link', {})).json();
            expect(made.setupUrl).toStartWith(`${made.signInUrl}/#${SETUP_LINK_PARAM}=`);
        } finally {
            required.mockRestore();
            rmSync(getServerDataPath(SERVER_RUNTIME_FILES.setupToken), { force: true });
        }
        expect(adminLines(before)).toEqual([
            { at: expect.any(String), kind: 'admin', by: 'cli', action: 'server.setup-link-created' },
        ]);
    });
});

describe('eigen status', () => {
    const SERVICES = ['eigen-api\trunning\thealthy', 'caddy\trunning\t', 'postfix\texited\t'].join('\n');

    test('prints one report of what the API and the launcher know, glyphs without color off a terminal', async () => {
        const { stdout, stderr, code } = await runCli([
            'status',
            `--services=${SERVICES}`,
            '--latest=99.0.0',
            '--mail-queue=-- 2 Kbytes in 2 Requests.',
            // The launcher's listing counts only while the API does not run.
            '--backups=server-manual-full-20260101-120000.tar',
        ]);
        expect(stderr).toBe('');
        expect(code).toBe(0);
        expect(stdout).toContain(`◇  Version      ${pkg.version}`);
        expect(stdout).toMatch(/◇ {2}eigen-api +running, healthy/);
        expect(stdout).toMatch(/caddy +running\n/);
        expect(stdout).toMatch(/■ {2}postfix +exited/);
        // In name order, whatever order Compose listed them in.
        expect(stdout).toMatch(/caddy .+\n.+eigen-api .+\n.+postfix /);
        expect(stdout).toMatch(/▲ {2}Update +Eigen 99\.0\.0 is out; \.\/eigen update installs it/);
        expect(stdout).toMatch(/Disk +\d+\.\d [KMGT]B free of \d+\.\d [KMGT]B\n/);
        expect(stdout).toMatch(/Backup +/);
        expect(stdout).not.toContain('server-manual-full-20260101-120000.tar');
        expect(stdout).toMatch(/Mail queue +2 messages waiting/);
        expect(stdout).toContain('\n│\n');
        expect(stdout).not.toContain('\x1b[');
    });

    test('names a newer release, and not an older one or its own', async () => {
        const newer = await runCli(['status', `--services=${SERVICES}`, '--latest=99.0.0']);
        expect(newer.code).toBe(0);
        expect(newer.stdout).toMatch(/▲ {2}Update +Eigen 99\.0\.0 is out; \.\/eigen update installs it/);
        for (const latest of [pkg.version, '0.0.1']) {
            const { stdout } = await runCli(['status', `--services=${SERVICES}`, `--latest=${latest}`]);
            expect(stdout).toMatch(/◇ {2}Update +up to date/);
        }
    });

    test('says when the update check failed, leaves out one that could not run, and tells an unreadable queue from a stopped postfix', async () => {
        const services = '--services=eigen-api\trunning\thealthy\npostfix\trunning\t';
        const failed = await runCli(['status', services, '--latest=', '--mail-queue=']);
        expect(failed.code).toBe(0);
        expect(failed.stdout).toMatch(/▲ {2}Update +could not check/);
        expect(failed.stdout).toMatch(/Mail queue +could not be read; \.\/eigen logs postfix shows why/);
        const { stdout } = await runCli(['status', services]);
        expect(stdout).not.toContain('Update');
    });

    test('colors the glyphs on a terminal, and not with NO_COLOR', async () => {
        const args = ['status', `--services=${SERVICES}`, `--latest=${pkg.version}`];
        const colored = await runInTerminal(args, {
            NO_COLOR: undefined,
            FORCE_COLOR: undefined,
            TERM: 'xterm-256color',
        });
        expect(colored.code).toBe(0);
        expect(colored.output).toContain('◇');
        expect(colored.output).toContain('■');
        expect(colored.output).toContain('\x1b[');
        expect(colored.output).toContain('up to date');

        const plain = await runInTerminal(args, { NO_COLOR: '1' });
        expect(plain.code).toBe(0);
        expect(plain.output).not.toContain('\x1b[3');
        expect(plain.output).toContain('◇');
    });

    test('with Eigen stopped, reports what the launcher knows and says where to look', async () => {
        const { stdout, stderr, code } = await runCli(
            [
                'status',
                '--services=eigen-api\texited\t\ncaddy\trunning\t',
                '--backups=server-manual-full-20260101-120000.tar',
            ],
            undefined,
            { EIGEN_CONTROL_SOCKET: join(TEST_DATA_DIR, 'none.sock') },
        );
        expect(code).toBe(1);
        expect(stdout).toMatch(/■ {2}eigen-api +exited\n/);
        expect(stdout).toMatch(/◇ {2}caddy +running\n/);
        expect(stdout).toMatch(/Backup +server-manual-full-20260101-120000\.tar, Full, /);
        expect(stdout).not.toContain('Version');
        expect(stderr).toBe('■  Eigen is not running.\n└  Run ./eigen logs eigen-api to see why.\n');
    });

    test('with Eigen running but not answering, says to wait', async () => {
        const { stdout, stderr, code } = await runCli(
            ['status', '--services=eigen-api\trunning\tstarting'],
            undefined,
            {
                EIGEN_CONTROL_SOCKET: join(TEST_DATA_DIR, 'none.sock'),
            },
        );
        expect(code).toBe(1);
        expect(stdout).toMatch(/▲ {2}eigen-api +running, starting/);
        expect(stderr).toContain('■  Eigen is not answering.\n└  Wait a moment and try again');
    });
});

describe('eigen reset-password', () => {
    test('reads the new password from a pipe', async () => {
        const gus = await createTestUser(uniqueEmail('gus-reset'), OLD_PASSWORD, 'Gus Reset');
        const { stdout, code } = await runCli(['reset-password', gus.email], 'piped-password-1\n');
        expect(code).toBe(0);
        expect(stdout).toContain(gus.email);
        expect(await hasSession(gus.sessionToken)).toBe(false);
        expect(await signsIn(gus.email, 'piped-password-1')).toBe(true);
    });

    test('--generate prints the password it set, once', async () => {
        const hal = await createTestUser(uniqueEmail('hal-reset'), OLD_PASSWORD, 'Hal Reset');
        const { stdout, code } = await runCli(['reset-password', hal.email, '--generate']);
        expect(code).toBe(0);
        expect(stdout).toStartWith('┌  Reset a password\n│  New password: ');
        const password = stdout.match(/New password: (\S+)/)?.[1] ?? '';
        // Twelve random bytes in base64url.
        expect(password).toMatch(/^[\w-]{16}$/);
        expect(stdout.split(password).length).toBe(2);
        expect(await signsIn(hal.email, password)).toBe(true);
    });

    test('asks twice on a terminal', async () => {
        const ivy = await createTestUser(uniqueEmail('ivy-reset'), OLD_PASSWORD, 'Ivy Reset');
        const { output, code } = await runInTerminal(['reset-password', ivy.email], { NO_COLOR: undefined }, [
            { when: 'New password', keys: 'typed-password-1\r' },
            { when: 'Again', keys: 'typed-password-1\r' },
        ]);
        expect(code).toBe(0);
        expect(output).toContain(`Password changed for ${ivy.email}. Signed out everywhere.`);
        // Opens with its title, so the first question's bar hangs from it.
        expect(output.split('\n')[0]).toContain('Reset a password');
        expect(await signsIn(ivy.email, 'typed-password-1')).toBe(true);
    });

    test('with NO_COLOR on a terminal it takes the plain path, which will not echo a password', async () => {
        const kim = await createTestUser(uniqueEmail('kim-reset'), OLD_PASSWORD, 'Kim Reset');
        const { output, code } = await runInTerminal(['reset-password', kim.email], { NO_COLOR: '1' });
        expect(code).toBe(1);
        expect(output).toContain('A password typed here would show on screen.');
        expect(output).toContain('--generate');
        expect(output).not.toContain('\x1b[3');
        expect(await signsIn(kim.email, OLD_PASSWORD)).toBe(true);
    });

    test('an unknown address fails with what to do next', async () => {
        const { stderr, code } = await runCli(['reset-password', 'nobody@test.eigen.is'], 'piped-password-1\n');
        expect(code).toBe(1);
        expect(stderr).toBe(
            '■  No account uses nobody@test.eigen.is.\n└  Check the address, then run ./eigen reset-password again.\n',
        );
    });

    test('a short piped password is refused before anything changes', async () => {
        const jo = await createTestUser(uniqueEmail('jo-reset'), OLD_PASSWORD, 'Jo Reset');
        const { stderr, code } = await runCli(['reset-password', jo.email], 'short\n');
        expect(code).toBe(1);
        expect(stderr).toContain('8 characters');
        expect(await signsIn(jo.email, OLD_PASSWORD)).toBe(true);
    });

    test('without an address it says how to name one', async () => {
        const { stderr, code } = await runCli(['reset-password']);
        expect(code).toBe(1);
        expect(stderr).toBe('■  Name the account.\n└  Run ./eigen reset-password <email>.\n');
    });
});

describe('eigen reset-2fa', () => {
    test('turns 2FA off and says the account signs in with its password alone', async () => {
        const ola = await createTestUser(uniqueEmail('ola-2fa'), OLD_PASSWORD, 'Ola Reset');
        turnOnTwoFactor(ola.id);
        const { stdout, code } = await runCli(['reset-2fa', ola.email]);
        expect(code).toBe(0);
        expect(stdout).toStartWith('┌  Remove 2FA\n');
        expect(stdout).toContain(`2FA removed for ${ola.email}. They sign in with their password alone.`);
        expect(twoFactorState(ola.id)).toEqual({ enabled: false, secrets: 0 });
    });

    test('an account with 2FA off says so', async () => {
        const pia = await createTestUser(uniqueEmail('pia-2fa'), OLD_PASSWORD, 'Pia Reset');
        const { stdout, code } = await runCli(['reset-2fa', pia.email]);
        expect(code).toBe(0);
        expect(stdout).toContain(`2FA was already off for ${pia.email}.`);
    });

    test('an unknown address fails with what to do next', async () => {
        const { stderr, code } = await runCli(['reset-2fa', 'nobody@test.eigen.is']);
        expect(code).toBe(1);
        expect(stderr).toBe(
            '■  No account uses nobody@test.eigen.is.\n└  Check the address, then run ./eigen reset-2fa again.\n',
        );
    });

    test('without an address it says how to name one', async () => {
        const { stderr, code } = await runCli(['reset-2fa']);
        expect(code).toBe(1);
        expect(stderr).toBe('■  Name the account.\n└  Run ./eigen reset-2fa <email>.\n');
    });
});

describe('the restart notice on the control socket', () => {
    const clear = () => controlRouter.handle(new Request('http://eigen/restart-notice', { method: 'DELETE' }));
    const notice = () => buildRestartNoticeEvent().notice;

    afterEach(() => {
        jest.useRealTimers();
        setSystemTime();
        clearRestartNotice();
    });

    describe('POST /restart-notice', () => {
        test('announces the restart to the open streams and answers when it comes', async () => {
            const ctx = await getTestContext();
            const alice = await collectSSE(ctx.alice.user.id);
            const now = new Date('2026-09-01T12:00:00.000Z');
            setSystemTime(now);
            const res = await post('/restart-notice', { inSeconds: 600, reason: 'update', message: 'Back in five' });
            expect(res.status).toBe(200);
            const { at }: AnnouncedRestart = await res.json();
            alice.stop();
            expect(at).toBe('2026-09-01T12:10:00.000Z');
            const announced = {
                reason: 'update' as const,
                message: 'Back in five',
                msLeft: 600_000,
                msSinceAnnounced: 0,
            };
            expect(alice.events).toContainEqual({ type: 'server:restart-notice', notice: announced });
            expect(notice()).toEqual(announced);
        });

        test('replaces the notice there is, and a notice without a message has null', async () => {
            setSystemTime(new Date('2026-09-01T12:00:00.000Z'));
            await post('/restart-notice', { inSeconds: 600, reason: 'update', message: 'Back in five' });
            setSystemTime(new Date('2026-09-01T12:00:05.000Z'));
            await post('/restart-notice', { inSeconds: 0, reason: 'rollback' });
            expect(notice()).toEqual({ reason: 'rollback', message: null, msLeft: 0, msSinceAnnounced: 0 });
        });

        // A stream that opens later, such as a tab that reloads, still says when the notice came.
        test('a stream that opens later is told how long ago the notice came', async () => {
            setSystemTime(new Date('2026-09-01T12:00:00.000Z'));
            await post('/restart-notice', { inSeconds: 600, reason: 'update' });
            setSystemTime(new Date('2026-09-01T12:00:50.000Z'));
            expect(notice()?.msSinceAnnounced).toBe(50_000);
            expect(notice()?.msLeft).toBe(550_000);
        });

        test('takes whole seconds up to an hour, the two reasons, and a short line of text without control characters', async () => {
            for (const body of [
                { inSeconds: -1, reason: 'update' },
                { inSeconds: 3601, reason: 'update' },
                { inSeconds: 1.5, reason: 'update' },
                { inSeconds: 60, reason: 'restart' },
                { inSeconds: 60, reason: 'update', message: '' },
                { inSeconds: 60, reason: 'update', message: 'x'.repeat(201) },
                { inSeconds: 60, reason: 'update', message: 'Back\nin five' },
                { inSeconds: 60, reason: 'update', message: 'Back \x1b[31min five' },
                { inSeconds: 60, reason: 'update', message: 'Back \x9b31min five' },
                { inSeconds: 60, reason: 'update', message: 'Back\x85in five' },
                { inSeconds: 60, reason: 'update', message: ' \u00a0 ' },
            ]) {
                expect({ body, status: (await post('/restart-notice', body)).status }).toEqual({ body, status: 422 });
            }
            expect(notice()).toBeNull();
            expect(
                (await post('/restart-notice', { inSeconds: 3600, reason: 'update', message: 'x'.repeat(200) })).status,
            ).toBe(200);
        });

        test('a notice whose restart has not come five minutes after its time drops itself, and says so', async () => {
            const ctx = await getTestContext();
            const alice = await collectSSE(ctx.alice.user.id);
            jest.useFakeTimers();
            await post('/restart-notice', { inSeconds: 60, reason: 'update' });
            jest.advanceTimersByTime(60_000 + 5 * 60_000 - 1);
            expect(notice()?.reason).toBe('update');
            jest.advanceTimersByTime(1);
            alice.stop();
            expect(notice()).toBeNull();
            expect(alice.events.at(-1)).toEqual({ type: 'server:restart-notice', notice: null });
        });

        test('a new notice starts the expiry over', async () => {
            jest.useFakeTimers();
            await post('/restart-notice', { inSeconds: 60, reason: 'update' });
            jest.advanceTimersByTime(60_000 + 4 * 60_000);
            await post('/restart-notice', { inSeconds: 0, reason: 'update' });
            jest.advanceTimersByTime(2 * 60_000);
            expect(notice()?.reason).toBe('update');
            jest.advanceTimersByTime(3 * 60_000);
            expect(notice()).toBeNull();
        });
    });

    describe('DELETE /restart-notice', () => {
        test('takes the notice back, tells the open streams, and answers the same when there is none', async () => {
            const ctx = await getTestContext();
            await post('/restart-notice', { inSeconds: 600, reason: 'update' });
            const alice = await collectSSE(ctx.alice.user.id);
            expect((await clear()).status).toBe(204);
            expect((await clear()).status).toBe(204);
            alice.stop();
            expect(notice()).toBeNull();
            expect(alice.events).toEqual([{ type: 'server:restart-notice', notice: null }]);
        });

        // The stream opens before the fake clock, so the ten minutes do not idle its Home out. The last notice shows
        // the stream still heard the Home after them.
        test('a cleared notice does not expire into a second event', async () => {
            const ctx = await getTestContext();
            const alice = await collectSSE(ctx.alice.user.id);
            jest.useFakeTimers();
            await post('/restart-notice', { inSeconds: 60, reason: 'update' });
            await clear();
            jest.advanceTimersByTime(10 * 60_000);
            await post('/restart-notice', { inSeconds: 0, reason: 'rollback' });
            alice.stop();
            expect(
                alice.events.map((event) => ('notice' in event ? (event.notice?.reason ?? null) : event.type)),
            ).toEqual(['update', null, 'rollback']);
        });
    });

    describe('eigen restart-notice', () => {
        test('announces a restart and prints when it comes, then --clear takes it back', async () => {
            const { stdout, code } = await runCli(['restart-notice', '--in', '600', '--reason', 'rollback']);
            expect(code).toBe(0);
            expect(stdout).toMatch(/^at=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z\n$/);
            expect(notice()).toMatchObject({ reason: 'rollback', message: null });
            const cleared = await runCli(['restart-notice', '--clear']);
            expect(cleared).toEqual({ stdout: '', stderr: '', code: 0 });
            expect(notice()).toBeNull();
        });

        test("takes demo-reset, the reason of a demo box's hourly reset", async () => {
            const { code } = await runCli(['restart-notice', '--in', '300', '--reason', 'demo-reset']);
            expect(code).toBe(0);
            expect(notice()).toMatchObject({ reason: 'demo-reset', message: null });
            await runCli(['restart-notice', '--clear']);
        });

        test('passes the message on with each control character a space', async () => {
            const { code } = await runCli([
                'restart-notice',
                '--in',
                '0',
                '--reason',
                'update',
                '--message',
                ' Back\tin\x1b[31m five\n',
            ]);
            expect(code).toBe(0);
            expect(notice()?.message).toBe('Back in [31m five');
        });

        test('a wrong flag is a usage error that announces nothing', async () => {
            for (const args of [
                ['--reason', 'update'],
                ['--in', '10m', '--reason', 'update'],
                ['--in', '3601', '--reason', 'update'],
                ['--in', '60'],
                ['--in', '60', '--reason', 'restart'],
                ['--in', '60', '--reason', 'update', '--message', 'x'.repeat(201)],
                ['--in', '60', '--reason', 'update', '--clear'],
            ]) {
                const { stdout, stderr, code } = await runCli(['restart-notice', ...args]);
                expect({ args, code, stdout }).toEqual({ args, code: 2, stdout: '' });
                expect(stderr).toContain('Usage: restart-notice');
            }
            expect(notice()).toBeNull();
        });

        test('with Eigen down it says so', async () => {
            const { stderr, code } = await runCli(['restart-notice', '--clear'], undefined, {
                EIGEN_CONTROL_SOCKET: join(TEST_DATA_DIR, 'none.sock'),
            });
            expect(code).toBe(1);
            expect(stderr).toContain('Eigen is not running');
        });

        // The launcher takes a notice back as it exits, so a hung API must not hold that exit. Without the CLI's own
        // timeout the call hangs past the test's. Slow: each call waits out that ten-second timeout.
        test.skipIf(!runSlow)('gives up on a socket that takes the call and never answers', async () => {
            const hung = Bun.listen({ unix: join(TEST_DATA_DIR, 'hung-notice.sock'), socket: { data: () => {} } });
            try {
                // Each run gives up at ten seconds; the rest is room for a loaded runner to start the CLI.
                const started = Date.now();
                const runs = await Promise.all(
                    [['--clear'], ['--in', '60', '--reason', 'update']].map(async (args) => {
                        const run = await runCli(['restart-notice', ...args], undefined, {
                            EIGEN_CONTROL_SOCKET: hung.unix,
                        });
                        return { ...run, took: Date.now() - started };
                    }),
                );
                for (const { stdout, stderr, code, took } of runs) {
                    expect(code).toBe(1);
                    expect(stdout).toBe('');
                    expect(stderr).toContain('Eigen is not answering.');
                    expect(took).toBeLessThan(15_000);
                }
            } finally {
                hung.stop(true);
            }
        });
    });
});

// Every server backup in this file captures the few homes of the test context, for real.
function getJob(id: string): Promise<Response> {
    return controlRouter.handle(new Request(`http://eigen/backup/jobs/${id}`));
}

function waitForControlJob(id: string): Promise<ControlBackupJob> {
    return eventually(
        async () => {
            const job: ControlBackupJob = await (await getJob(id)).json();
            return job.state === 'running' ? undefined : job;
        },
        `server backup ${id} to end`,
        25_000,
    );
}

// A start that asked to wait has reached the wait for the org's slot: resolves then, with the wait itself.
function parkedStarts(): { parked: Promise<{ wait: Promise<unknown> }>; restore(): void } {
    const orgSlot = orgOwnerId(getPublicConfig().orgId);
    const parked = Promise.withResolvers<{ wait: Promise<unknown> }>();
    const real = backupJobs.whenHomeSlotFree;
    const spy = spyOn(backupJobs, 'whenHomeSlotFree').mockImplementation((ownerId, take) => {
        const waiting = real(ownerId, take);
        if (ownerId === orgSlot) parked.resolve({ wait: waiting });
        return waiting;
    });
    return { parked: parked.promise, restore: () => spy.mockRestore() };
}

describe('the server backup on the control socket', () => {
    const spies: { mockRestore(): void }[] = [];

    beforeAll(async () => {
        const ctx = await getTestContext();
        await getHome(ctx.alice.user.id);
        spies.push(spyOn(homeRelay, 'pushToHomes').mockResolvedValue(undefined));
    });

    afterEach(() => {
        removeServerRecords();
    });

    afterAll(() => {
        for (const spy of spies.splice(0)) spy.mockRestore();
    });

    describe('POST /backup', () => {
        test('starts one and reports it until it ends, with the size of its archive', async () => {
            const res = await post('/backup', { level: 'full', reason: 'manual' });
            expect(res.status).toBe(200);
            const started: ControlBackupJob = await res.json();
            expect(started.state).toBe('running');
            expect(started.artifact).toStartWith('server-manual-full-');
            const job = await waitForControlJob(started.id);
            expect(job.error).toBeUndefined();
            expect(job).toMatchObject({ state: 'done', artifact: started.artifact });
            const artifact = present(started.artifact, 'the archive name');
            expect(job.bytes).toBe(statSync(join(getBackupsDir(), artifact)).size);
        });

        test('a start while one runs is refused naming it, and a pre-update start that waits runs once it has ended', async () => {
            const held = holdCaptures();
            const starts = parkedStarts();
            try {
                const first: ControlBackupJob = await (
                    await post('/backup', { level: 'full', reason: 'manual' })
                ).json();
                const refused = await post('/backup', { level: 'full', reason: 'pre-update' });
                expect(refused.status).toBe(409);
                expect(await refused.text()).toContain(present(first.artifact, 'the running archive'));

                let answered = false;
                const waiting = post('/backup', { level: 'full', reason: 'pre-update', wait: true }).then((res) => {
                    answered = true;
                    return res;
                });
                await starts.parked;
                expect(answered).toBe(false);
                held.release();

                const res = await waiting;
                expect(res.status).toBe(200);
                const second: ControlBackupJob = await res.json();
                expect(backupJobs.getBackupJob(first.id)?.state).toBe('done');
                expect(second.artifact).toStartWith('server-pre-update-full-');
                expect((await waitForControlJob(second.id)).state).toBe('done');
            } finally {
                held.restore();
                starts.restore();
            }
        });

        test('takes no scheduled reason, no Light level and no level it does not know', async () => {
            expect((await post('/backup', { level: 'full', reason: 'scheduled' })).status).toBe(422);
            expect((await post('/backup', { level: 'light', reason: 'manual' })).status).toBe(422);
            expect((await post('/backup', { level: 'all', reason: 'manual' })).status).toBe(422);
            expect(serverRecords()).toEqual([]);
        });

        test('an unknown job is a 404', async () => {
            expect((await getJob('no-such-job')).status).toBe(404);
        });
    });

    describe('GET /status', () => {
        function writeRecord(reason: 'scheduled' | 'manual', at: string, record: object) {
            return writeServerRecord(buildServerArchiveName(reason, 'full', new Date(at)), {
                startedAt: at,
                ...record,
            });
        }

        test('has no backup when there is none', async () => {
            expect((await getStatus()).backup).toEqual({
                scheduleEnabled: false,
                newest: null,
                scheduledFailure: null,
                scheduledNotUploaded: null,
                warned: null,
                newestGoodAt: null,
                running: [],
            });
        });

        test('names the newest record, the failed scheduled attempt and the newest Full that verified', async () => {
            const goodAt = '2026-09-01T02:00:00.000Z';
            const manifest = serverManifestOf('scheduled', goodAt, 'complete');
            writeFileSync(writeRecord('scheduled', goodAt, { state: 'done', manifest }), 'archive bytes');
            writeFileSync(writeRecord('manual', '2026-09-01T12:00:00.000Z', { state: 'done' }), 'manual bytes');
            const failed = writeRecord('scheduled', '2026-09-02T02:00:00.000Z', {
                state: 'failed',
                error: 'no room',
            });
            const name = failed.slice(failed.lastIndexOf('/') + 1);
            const failedAt = new Date('2026-09-02T02:00:00.000Z');
            expect((await getStatus()).backup).toEqual({
                scheduleEnabled: false,
                newest: { name, createdAt: failedAt, state: 'failed', bytes: null, error: 'no room' },
                scheduledFailure: { name, createdAt: failedAt, error: 'no room' },
                scheduledNotUploaded: null,
                warned: null,
                newestGoodAt: new Date('2026-09-01T02:00:00.000Z'),
                running: [],
            });
        });

        test('names the newest archive backed up with warnings, which is no good Full', async () => {
            const at = '2026-09-04T02:00:00.000Z';
            const manifest = serverManifestOf('scheduled', at, 'warned');
            const archivePath = writeRecord('scheduled', at, { state: 'done', manifest });
            const name = archivePath.slice(archivePath.lastIndexOf('/') + 1);
            const { backup } = await getStatus();
            expect(backup.warned).toEqual({ name, createdAt: new Date(at), error: 'alice' });
            expect(backup.newestGoodAt).toBeNull();
        });

        test('names the newest scheduled archive that saved but did not reach the bucket', async () => {
            const at = '2026-09-03T02:00:00.000Z';
            const upload = { state: 'failed', at, key: 'nightly/x.tar', error: 'bucket refused' };
            const archivePath = writeRecord('scheduled', at, { state: 'done', upload });
            writeFileSync(archivePath, 'archive bytes');
            const name = archivePath.slice(archivePath.lastIndexOf('/') + 1);
            const { backup } = await getStatus();
            expect(backup.scheduledFailure).toBeNull();
            expect(backup.scheduledNotUploaded).toEqual({ name, createdAt: new Date(at), error: 'bucket refused' });

            writeRecord('scheduled', at, {
                state: 'done',
                upload: { ...upload, state: 'done', error: undefined },
            });
            expect((await getStatus()).backup.scheduledNotUploaded).toBeNull();
        });
    });

    describe('eigen backup', () => {
        test('refuses the Light level, which is gone, with exit code 2 and starts nothing', async () => {
            const { stderr, code } = await runCli(['backup', '--level', 'light']);
            expect(code).toBe(2);
            expect(stderr).toContain('Unknown level "light".');
            expect(serverRecords()).toEqual([]);
        });

        test('prints the steps it sees, then what it saved, and ends with the archive', async () => {
            // The first home's capture waits until the CLI has polled the job on that step.
            const pull = homeJobs.snapshotHomeHeld;
            const getJobReal = backupJobs.getBackupJob;
            let polls = 0;
            const polled = spyOn(backupJobs, 'getBackupJob').mockImplementation((id) => {
                polls++;
                return getJobReal(id);
            });
            let first = true;
            const slow = spyOn(homeJobs, 'snapshotHomeHeld').mockImplementation(async (...args) => {
                if (first) {
                    first = false;
                    const seen = polls;
                    await eventually(async () => (polls > seen ? true : undefined), 'the CLI to poll the job');
                }
                return pull(...args);
            });
            const { stdout, stderr, code } = await runCli(['backup', '--level', 'full']).finally(() => {
                slow.mockRestore();
                polled.mockRestore();
            });
            expect(stderr).toBe('');
            expect(code).toBe(0);
            expect(stdout).toMatch(/^┌ {2}Backing up the server into server-manual-full-/);
            expect(stdout).toMatch(/│ {2}home 1 of \d+\n/);
            const archiveLine = /\narchive=(server-manual-full-\d{8}-\d{6}\.tar)\n$/;
            expect(stdout).toMatch(archiveLine);
            const archive = stdout.match(archiveLine)?.[1] ?? '';
            expect(stdout).toContain(`└  Saved ${archive}: Full, `);
            expect(existsSync(join(getBackupsDir(), archive))).toBe(true);
        });

        test('a backup with a home backed up with warnings names them and exits 0, so the update after it goes on', async () => {
            const pull = homeJobs.snapshotHomeHeld;
            const warned = spyOn(homeJobs, 'snapshotHomeHeld').mockImplementation(async (...args) => ({
                ...(await pull(...args)),
                warnings: ['mount default: files with no object in storage, archived without their bytes: a.png'],
            }));
            const { stdout, stderr, code } = await runCli([
                'backup',
                '--level',
                'full',
                '--reason',
                'pre-update',
            ]).finally(() => warned.mockRestore());
            expect(code).toBe(0);
            expect(stdout).toMatch(/\narchive=server-pre-update-full-\d{8}-\d{6}\.tar\n$/);
            expect(stderr).toMatch(
                /^▲ {2}Backed up with warnings: .+ \(mount default: files with no object in storage, archived without their bytes: a\.png\)$/m,
            );
        });

        test('a level or reason it does not take is a usage error', async () => {
            for (const args of [
                ['--level', 'all'],
                ['--reason', 'scheduled'],
            ]) {
                const { stderr, code } = await runCli(['backup', ...args]);
                expect(code).toBe(2);
                expect(stderr).toContain('Usage: backup');
            }
            expect(serverRecords()).toEqual([]);
        });

        test('an archive it saved but could not upload exits 4, still naming the archive', async () => {
            await updateServerSettings({ backups: { upload: { enabled: true, s3: UNREACHABLE } } });
            try {
                const { stdout, stderr, code } = await runCli(['backup', '--level', 'full']);
                expect(code).toBe(4);
                expect(stderr).toContain('Not uploaded');
                expect(stderr).not.toContain(UNREACHABLE.secretAccessKey);
                const archiveLine = /\narchive=(server-manual-full-\d{8}-\d{6}\.tar)\n$/;
                expect(stdout).toMatch(archiveLine);
                const archive = stdout.match(archiveLine)?.[1] ?? '';
                expect(existsSync(join(getBackupsDir(), archive))).toBe(true);
            } finally {
                await updateServerSettings({ backups: { upload: { enabled: false, s3: CLEARED_S3 } } });
            }
        });

        test('with Eigen down it refuses, and says a plain copy is a backup too', async () => {
            const { stderr, code } = await runCli(['backup'], undefined, {
                EIGEN_CONTROL_SOCKET: join(TEST_DATA_DIR, 'none.sock'),
            });
            expect(code).toBe(1);
            expect(stderr).toContain('Eigen is not running');
            expect(stderr).toContain('a copy of data/ and .env.production');
        });

        test('a start while one runs fails with the reason, and --wait waits it out', async () => {
            const held = holdCaptures();
            const starts = parkedStarts();
            try {
                const running = await startServerBackup({ level: 'full', reason: 'manual' });
                const refused = await runCli(['backup']);
                expect(refused.code).toBe(1);
                expect(refused.stderr).toContain(present(running.artifact, 'the running archive'));

                const waiting = runCli(['backup', '--level', 'full', '--reason', 'pre-update', '--wait']);
                await starts.parked;
                held.release();
                const { stdout, code } = await waiting;
                expect(code).toBe(0);
                expect(stdout).toStartWith('◆  Waiting for the running server backup to end\n');
                expect(stdout).toMatch(/\narchive=server-pre-update-full-\d{8}-\d{6}\.tar\n$/);
            } finally {
                held.restore();
                starts.restore();
            }
        });

        // Slow: only time passing Bun's idle check, which runs every few seconds, shows the wait sets no timeout.
        test.skipIf(!runSlow)(
            '--wait outlasts the fetch idle timeout, however long the running backup takes',
            async () => {
                const held = holdCaptures();
                const starts = parkedStarts();
                try {
                    await startServerBackup({ level: 'full', reason: 'manual' });
                    const waiting = runCli(
                        ['backup', '--level', 'full', '--reason', 'pre-update', '--wait'],
                        undefined,
                        {
                            BUN_CONFIG_HTTP_IDLE_TIMEOUT: '1',
                        },
                    );
                    await starts.parked;
                    // The stimulus, not a wait for work: the parked call must sit idle past two of Bun's idle checks.
                    await Bun.sleep(10_000);
                    held.release();
                    const { stdout, stderr, code } = await waiting;
                    expect(stderr).toBe('');
                    expect(code).toBe(0);
                    expect(stdout).toStartWith('◆  Waiting for the running server backup to end\n');
                    expect(stdout).toMatch(/\narchive=server-pre-update-full-\d{8}-\d{6}\.tar\n$/);
                } finally {
                    held.restore();
                    starts.restore();
                }
            },
        );

        test('a caller who stops waiting starts no backup once the running one ends', async () => {
            const held = holdCaptures();
            const starts = parkedStarts();
            try {
                const running = await startServerBackup({ level: 'full', reason: 'manual' });
                const caller = new AbortController();
                const waiting = fetch('http://eigen/backup', {
                    unix: SOCKET,
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ level: 'full', reason: 'pre-update', wait: true }),
                    signal: caller.signal,
                }).catch(() => null);
                const parked = await starts.parked;
                caller.abort();
                expect(await waiting).toBeNull();
                held.release();
                expect((await waitForControlJob(running.id)).state).toBe('done');
                // The parked start settles once the slot frees: refused, since its caller is gone.
                expect((await rejectionOf(parked.wait)).name).toBe('AbortError');
                expect(serverRecords().filter((name) => name.startsWith('server-pre-update-'))).toEqual([]);
            } finally {
                held.restore();
                starts.restore();
            }
        });

        test('a job that fails exits 1 with its error', async () => {
            const failing = spyOn(homeJobs, 'snapshotHomeHeld').mockRejectedValue(new Error('disk on fire'));
            try {
                const { stdout, stderr, code } = await runCli(['backup', '--level', 'full']);
                expect(code).toBe(1);
                expect(stderr).toContain('disk on fire');
                expect(stdout).not.toContain('archive=');
            } finally {
                failing.mockRestore();
            }
        });
    });
});
