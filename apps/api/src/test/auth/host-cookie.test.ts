import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import type { ApiProcess } from '../api-process-helpers';
import { ADMIN_EMAIL, completeSetup, killSpawnedApis, PASSWORD, startApi } from '../api-process-helpers';
import { TEST_DATA_DIR } from '../setup';
import { runSlow } from '../test-env';

// The API reads its address as it starts, and the tests' own runs on http, so this one is spawned with an https one.
const RUN_DIR = join(TEST_DATA_DIR, 'host-cookie');

// Spawning and setting up an API process can take longer than 5 s.
describe.skipIf(!runSlow)('the login cookie on https', () => {
    let api: ApiProcess;
    let signedIn: string[];

    beforeAll(async () => {
        api = await startApi(join(RUN_DIR, 'data'), join(RUN_DIR, 'backups'), 'host-cookie', {
            API_URL: 'https://test.eigen.is',
        });
        await completeSetup(api);
        signedIn = await signIn();
    });

    afterAll(killSpawnedApis);

    async function signIn(): Promise<string[]> {
        const res = await fetch(`${api.base}/auth/sign-in/email`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: ADMIN_EMAIL, password: PASSWORD }),
        });
        return res.headers.getSetCookie();
    }

    async function sessionOf(cookie: string): Promise<unknown> {
        const res = await fetch(`${api.base}/auth/get-session`, { headers: { cookie } });
        expect(res.status).toBe(200);
        return res.json();
    }

    // What a browser asks of a __Host- cookie. It drops one that misses any of the three.
    function expectHostCookies(cookies: string[]) {
        expect(cookies).not.toBeEmpty();
        for (const cookie of cookies) {
            expect(cookie).toStartWith('__Host-better-auth.');
            expect(cookie).toMatch(/; Path=\/(;|$)/);
            expect(cookie).toMatch(/; Secure(;|$)/);
            expect(cookie).not.toMatch(/; Domain=/i);
        }
    }

    test('a sign-in sets one that only this host can set, and it signs the person in', async () => {
        expectHostCookies(signedIn);
        const cookie = signedIn.map((entry) => entry.split(';')[0]).join('; ');
        expect(await sessionOf(cookie)).toMatchObject({ user: { email: ADMIN_EMAIL } });
    });

    test('a login under a name that a sibling subdomain can set signs nobody in', async () => {
        const [, value] = signedIn[0].split(';')[0].split(/=(.*)/s);
        for (const name of ['better-auth.session_token', '__Secure-better-auth.session_token']) {
            expect(await sessionOf(`${name}=${value}`)).toBeNull();
        }
    });

    // To Chrome, Firefox and WebKit a name behind the byte A0 is no __Host- name, so a sibling subdomain can set it.
    test('a login whose name only looks like the __Host- one is refused', async () => {
        const own = signedIn[0].split(';')[0];
        for (const cookie of [`\xa0${own}`, `\xa0 ${own}`, `theme=dark; \xa0${own}; ${own}`]) {
            const res = await fetch(`${api.base}/auth/get-session`, { headers: { cookie } });
            expect({ cookie, status: res.status }).toEqual({ cookie, status: 400 });
        }
        expect(await sessionOf(`theme=dark; ${own}`)).toMatchObject({ user: { email: ADMIN_EMAIL } });
    });

    // Its own session, as the other tests go on using the one beforeAll signed in.
    test('a sign-out clears it', async () => {
        const [own] = await signIn();
        const res = await fetch(`${api.base}/auth/sign-out`, {
            method: 'POST',
            headers: { cookie: own.split(';')[0], Origin: 'https://test.eigen.is' },
        });
        expect(res.status).toBe(200);
        const cleared = res.headers.getSetCookie();
        expectHostCookies(cleared);
        expect(cleared.some((entry) => entry.startsWith('__Host-better-auth.session_token=;'))).toBe(true);
    });
});
