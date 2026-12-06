import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { ROOT } from '../../cli/install';
import { getPublicApiUrl, getSsoPrivateOrigins } from '../../lib/config/env';
import { restoreEnvAfterEach } from '../env-test-helpers';

const MOUNTED = '/app/install/.env.production';

describe('the install env file', () => {
    test('eigen-api alone mounts it, read-only, where EIGEN_ENV_FILE points', async () => {
        const compose = Bun.YAML.parse(await Bun.file(join(ROOT, 'docker-compose.yml')).text());
        // Counted first: toMatchObject writes its matchers into the object it matched.
        const json = JSON.stringify(compose);
        expect(json.match(/"\.\/\.env\.production:/g)).toHaveLength(1);
        // A mount of the whole install folder would hand the file to that container too.
        expect(json).not.toMatch(/"\.\/?:/);
        expect(compose).toMatchObject({
            services: {
                'eigen-api': {
                    volumes: expect.arrayContaining([`./.env.production:${MOUNTED}:ro`]),
                    environment: { EIGEN_ENV_FILE: MOUNTED },
                },
            },
        });
    });
});

describe('EIGEN_SSO_PRIVATE_ORIGINS', () => {
    restoreEnvAfterEach(['EIGEN_SSO_PRIVATE_ORIGINS']);

    function readWith(value: string): string[] {
        process.env['EIGEN_SSO_PRIVATE_ORIGINS'] = value;
        return getSsoPrivateOrigins();
    }

    test('a comma-separated list of origins is read as written', () => {
        expect(readWith(' https://auth.home.lan, http://10.0.0.5:9000 ')).toEqual([
            'https://auth.home.lan',
            'http://10.0.0.5:9000',
        ]);
        expect(readWith('')).toEqual([]);
    });

    // better-auth would match none of these, or match too much, and say nothing.
    test('an entry that is not a bare origin throws', () => {
        for (const entry of [
            'https://auth.home.lan/',
            'https://auth.home.lan/application/o/eigen',
            'https://*.home.lan',
            'https://auth.home.lan:443',
            'HTTPS://Auth.home.lan',
            'auth.home.lan',
        ]) {
            expect(() => readWith(entry)).toThrow('EIGEN_SSO_PRIVATE_ORIGINS');
        }
    });
});

describe('the API address a browser outside reaches', () => {
    restoreEnvAfterEach(['API_URL', 'VITE_API_HOST']);

    function readWith(apiUrl: string, apiHost: string): string {
        process.env['API_URL'] = apiUrl;
        process.env['VITE_API_HOST'] = apiHost;
        return getPublicApiUrl();
    }

    // Caddy serves the API under the path and strips it, so an address the API hands out must carry it.
    test("an install's API_URL with the proxy's path, as setup writes them", () => {
        expect(readWith('https://eigen.example.org', '/eigen')).toBe('https://eigen.example.org/eigen');
    });

    test('a dev API on its own port is that address', () => {
        expect(readWith('http://localhost:8000', 'http://localhost:8000')).toBe('http://localhost:8000');
        expect(readWith('http://localhost:8000', '')).toBe('http://localhost:8000');
    });

    test('a path or a trailing slash in either form ends without a slash', () => {
        expect(readWith('https://eigen.example.org', '/eigen/')).toBe('https://eigen.example.org/eigen');
        expect(readWith('http://localhost:8000', 'https://demo.example/eigen/')).toBe('https://demo.example/eigen');
    });
});
