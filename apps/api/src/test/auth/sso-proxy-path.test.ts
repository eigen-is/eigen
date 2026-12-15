import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import type { SsoProvider } from '@workspace/lib/types/sso';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { ssoProvider } from '../../../auth-schema';
import { SERVER_DATABASES } from '../../lib/config/paths';
import type { Admin, ApiProcess } from '../api-process-helpers';
import {
    ADMIN_EMAIL,
    apiFetch,
    completeSetup,
    json,
    killSpawnedApis,
    PROCESS_TEST_TIMEOUT_MS,
    signIn,
    startApi,
} from '../api-process-helpers';
import { TEST_DATA_DIR } from '../setup';
import { codeFor, LOGIN_PAGE, startLoginSystem } from '../sso-test-helpers';
import { runSlow, SSO_STUB_ORIGIN } from '../test-env';

// An install serves the API under a path, such as /eigen, behind a proxy that strips it, as Caddy's handle_path does.
// The API reads that path as it starts, so it is spawned with it, and every request here arrives as the proxy hands it
// on, without the path.
const RUN_DIR = join(TEST_DATA_DIR, 'sso-proxy-path');
const DATA_ROOT = join(RUN_DIR, 'data');
const PROXY_PATH = '/eigen';

// Spawning and setting up an API process takes longer than 5 s.
describe.skipIf(!runSlow)('the auth routes behind a proxy path', () => {
    let api: ApiProcess;
    let admin: Admin;
    let stub: ReturnType<typeof Bun.serve>;

    beforeAll(async () => {
        stub = startLoginSystem();
        api = await startApi(DATA_ROOT, join(RUN_DIR, 'backups'), 'sso-proxy-path', { VITE_API_HOST: PROXY_PATH });
        await completeSetup(api);
        admin = await signIn(api);
    }, PROCESS_TEST_TIMEOUT_MS + 5_000);

    afterAll(async () => {
        stub.stop(true);
        await killSpawnedApis();
    });

    test('the password sign-in gives a session that get-session reads', async () => {
        const res = await apiFetch(api, '/auth/get-session', admin.token);
        expect((await json<{ user: { email: string } }>(res)).user.email).toBe(ADMIN_EMAIL);
    });

    test("the password sign-in's own rate limit still applies", async () => {
        const statuses: number[] = [];
        for (let attempt = 0; attempt < 11; attempt++) {
            const res = await fetch(`${api.base}/auth/sign-in/email`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Real-IP': '203.0.113.7' },
                body: JSON.stringify({ email: ADMIN_EMAIL, password: 'wrong-password' }),
            });
            statuses.push(res.status);
        }
        expect(statuses).toEqual([...Array<number>(10).fill(401), 429]);
    });

    test("an SSO sign-in returns to the provider's own address under the path, and ends in a session", async () => {
        const added = await json<SsoProvider>(
            await apiFetch(api, '/settings/sso/providers', admin.token, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    domain: 'test.eigen.is',
                    issuer: SSO_STUB_ORIGIN,
                    clientId: 'eigen',
                    clientSecret: 'secret',
                }),
            }),
        );
        const [listed] = await json<SsoProvider[]>(await apiFetch(api, '/settings/sso/providers', admin.token));
        expect(listed.redirectUrl).toBe(`${api.base}${PROXY_PATH}/auth/sso/callback/${added.providerId}`);
        // The DNS check asks public DNS, so the proof is written as the plugin writes it.
        const users = drizzle(join(DATA_ROOT, 'server', SERVER_DATABASES.users));
        users
            .update(ssoProvider)
            .set({ domainVerified: true })
            .where(eq(ssoProvider.providerId, added.providerId))
            .run();
        users.$client.close();

        const start = await fetch(`${api.base}/auth/sign-in/sso`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                providerId: added.providerId,
                callbackURL: LOGIN_PAGE,
                errorCallbackURL: LOGIN_PAGE,
            }),
        });
        const cookies = start.headers.getSetCookie().map((cookie) => cookie.split(';')[0]);
        const authorize = new URL((await json<{ url: string }>(start)).url).searchParams;
        expect(authorize.get('redirect_uri')).toBe(listed.redirectUrl);

        const back = new URL(listed.redirectUrl.replace(`${PROXY_PATH}/`, '/'));
        const email = `sol-${crypto.randomUUID()}@test.eigen.is`;
        back.searchParams.set('code', codeFor({ sub: crypto.randomUUID(), email, name: 'Sol' }));
        back.searchParams.set('state', authorize.get('state') ?? '');
        const res = await fetch(back, { headers: { cookie: cookies.join('; ') }, redirect: 'manual' });
        expect(res.headers.get('location')).toBe(LOGIN_PAGE);
        const session = res.headers.getSetCookie().find((cookie) => cookie.startsWith('better-auth.session_token='));
        expect(session).toMatch(/; Path=\/(;|$)/);
    });
});
