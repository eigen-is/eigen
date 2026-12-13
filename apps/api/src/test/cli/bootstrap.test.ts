import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pkg from '../../../../../package.json' with { type: 'json' };
import { ROOT } from '../../cli/install';
import { runCli } from '../cli-test-helpers';

const { version } = pkg;

const dirs: string[] = [];
afterAll(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const REGISTRY = 'localhost:5055/eigen-is/eigen';

function runBootstrap(out: string, ...args: string[]) {
    return runCli(['bootstrap', '--out', out, ...args], {
        env: { EIGEN_REGISTRY: REGISTRY, EIGEN_CHANNEL: undefined },
    });
}

// Each test bootstraps a folder of its own.
function freshDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'eigen-bootstrap-'));
    dirs.push(dir);
    return dir;
}

async function bootstrapped(): Promise<string> {
    const out = freshDir();
    expect((await runBootstrap(out)).code).toBe(0);
    return out;
}

const modeIn = (dir: string, file: string) => statSync(join(dir, file)).mode & 0o777;

describe('bootstrap', () => {
    test('writes the bundle and a starter env file pinned to this version', async () => {
        const out = freshDir();
        const run = await runBootstrap(out);
        expect(run.stderr).toBe('');
        expect(run.code).toBe(0);
        for (const file of ['eigen', 'docker-compose.yml', '.env.example']) {
            expect(readFileSync(join(out, file), 'utf8')).toBe(readFileSync(join(ROOT, file), 'utf8'));
        }
        expect(existsSync(join(out, 'docker/fail2ban/filter.d'))).toBe(true);
        for (const file of ['scripts/systemd/eigen-demo-reset.service', 'scripts/systemd/eigen-demo-reset.timer']) {
            expect(readFileSync(join(out, file), 'utf8')).toBe(readFileSync(join(ROOT, file), 'utf8'));
            expect(modeIn(out, file)).toBe(0o644);
        }
        expect(modeIn(out, 'scripts/demo-reset.sh')).toBe(0o755);
        expect(modeIn(out, 'eigen')).toBe(0o755);
        expect(modeIn(out, 'docker-compose.yml')).toBe(0o644);
        expect(modeIn(out, '.env.production')).toBe(0o600);
        expect(readFileSync(join(out, '.env.production'), 'utf8')).toBe(
            `EIGEN_REGISTRY=${REGISTRY}\nEIGEN_VERSION=${version}\nEIGEN_API_IMAGE=${REGISTRY}/api:${version}\n`,
        );
    });

    test('a build of a channel pins the channel', async () => {
        const dir = freshDir();
        const run = await runCli(['bootstrap', '--out', dir], {
            env: { EIGEN_REGISTRY: REGISTRY, EIGEN_CHANNEL: 'main' },
        });
        expect(run.code).toBe(0);
        expect(readFileSync(join(dir, '.env.production'), 'utf8')).toBe(
            `EIGEN_REGISTRY=${REGISTRY}\nEIGEN_VERSION=main\nEIGEN_API_IMAGE=${REGISTRY}/api:main\n`,
        );
    });

    test('an env file that names a registry keeps it, and its pins use it', async () => {
        const dir = freshDir();
        writeFileSync(join(dir, '.env.production'), 'EIGEN_REGISTRY=example.test/eigen\n', { mode: 0o600 });
        const run = await runBootstrap(dir);
        expect(run.code).toBe(0);
        expect(readFileSync(join(dir, '.env.production'), 'utf8')).toBe(
            `EIGEN_REGISTRY=example.test/eigen\nEIGEN_VERSION=${version}\nEIGEN_API_IMAGE=example.test/eigen/api:${version}\n`,
        );
    });

    test('an env file that names an api image but no version gets the starter pins', async () => {
        const dir = freshDir();
        writeFileSync(join(dir, '.env.production'), 'EIGEN_API_IMAGE=example.test/other/api:0.1.0\n', { mode: 0o600 });
        const run = await runBootstrap(dir);
        expect(run.code).toBe(0);
        expect(readFileSync(join(dir, '.env.production'), 'utf8')).toBe(
            `EIGEN_API_IMAGE=${REGISTRY}/api:${version}\nEIGEN_REGISTRY=${REGISTRY}\nEIGEN_VERSION=${version}\n`,
        );
    });

    test('refuses a folder that already has a bundle', async () => {
        const out = await bootstrapped();
        writeFileSync(join(out, 'docker-compose.yml'), 'edited\n');
        const run = await runBootstrap(out);
        expect(run.code).toBe(1);
        expect(run.stderr).toContain('--force');
        expect(readFileSync(join(out, 'docker-compose.yml'), 'utf8')).toBe('edited\n');
    });

    test('--force rewrites the bundle files and leaves an env file that names a release alone', async () => {
        const out = await bootstrapped();
        writeFileSync(join(out, 'docker-compose.yml'), 'edited\n');
        const env = 'DOMAIN=eigen.example.org\nEIGEN_VERSION=0.1.0\n';
        writeFileSync(join(out, '.env.production'), env, { mode: 0o600 });
        const run = await runBootstrap(out, '--force');
        expect(run.code).toBe(0);
        expect(readFileSync(join(out, 'docker-compose.yml'), 'utf8')).toBe(
            readFileSync(join(ROOT, 'docker-compose.yml'), 'utf8'),
        );
        expect(readFileSync(join(out, '.env.production'), 'utf8')).toBe(env);
        expect(modeIn(out, 'eigen')).toBe(0o755);
    });

    test('--force adds the release pins to an env file that names none, and keeps its lines', async () => {
        const out = await bootstrapped();
        writeFileSync(join(out, '.env.production'), '# Local build\nDOMAIN=eigen.example.org\n', { mode: 0o600 });
        const run = await runBootstrap(out, '--force');
        expect(run.code).toBe(0);
        expect(readFileSync(join(out, '.env.production'), 'utf8')).toBe(
            `# Local build\nDOMAIN=eigen.example.org\nEIGEN_REGISTRY=${REGISTRY}\nEIGEN_VERSION=${version}\nEIGEN_API_IMAGE=${REGISTRY}/api:${version}\n`,
        );
        expect(modeIn(out, '.env.production')).toBe(0o600);
    });
});
