import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { member as memberSchema } from '../../../auth-schema';
import { auth, getAuthDrizzleDb, getTrustedOrigins } from '../../lib/auth/auth';
import { getOrgRole, getUserByEmail } from '../../lib/user';
import { restoreEnvAfterEach } from '../env-test-helpers';
import type { TestContext } from '../setup';
import { app, authedRequest, getTestContext } from '../setup';

describe('Auth', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    test('health check returns OK', async () => {
        const response = await ctx.app.handle(new Request('http://localhost/health'));
        expect(response.status).toBe(200);
        expect(await response.text()).toBe('OK');
    });

    test('root returns welcome message', async () => {
        const response = await ctx.app.handle(new Request('http://localhost/'));
        expect(response.status).toBe(200);
        expect(await response.text()).toBe('eigen|api>');
    });

    test('unauthenticated request to protected route fails', async () => {
        const response = await ctx.app.handle(new Request(`http://localhost/drive/${ctx.alice.user.id}/mounts`));
        expect(response.status).toBe(401);
    });

    test('invalid session token cannot access protected route', async () => {
        const response = await ctx.app.handle(
            new Request(`http://localhost/drive/${ctx.alice.user.id}/mounts`, {
                headers: {
                    cookie: 'better-auth.session_token=invalid-token',
                },
            }),
        );
        expect(response.status).toBe(401);
    });

    test('authenticated request for a malformed drive owner returns 400', async () => {
        const response = await authedRequest(ctx.alice.user.sessionToken, '/drive/non-existent-owner/mounts');

        expect(response.status).toBe(400);
    });

    test('authenticated request for a well-formed but unknown drive owner returns 404', async () => {
        const response = await authedRequest(
            ctx.alice.user.sessionToken,
            '/drive/00000000000000000000000000000000/mounts',
        );

        expect(response.status).toBe(404);
    });

    test.each(['alice', 'bob'] as const)('%s reads their own drive mounts', async (name) => {
        const { user, api } = ctx[name];
        const { data, error } = await api.drive({ ownerId: user.id }).mounts.get();
        expect(error).toBeNull();
        expect(data?.map((mount) => mount.id)).toEqual(['default']);
    });
});

describe('user create hook', () => {
    beforeAll(async () => {
        await getTestContext();
    });

    test('a failing default-org join does not fail the created account', async () => {
        const email = `hook-org-fail-${crypto.randomUUID()}@test.eigen.is`;
        // The user.create.after hook auto-joins the default org via auth.api.addMember; make it fail.
        const spy = spyOn(auth.api, 'addMember').mockRejectedValue(new Error('boom'));
        try {
            const created = await auth.api.signUpEmail({
                body: { email, password: 'testpassword123', name: 'Hook Fail' },
            });
            expect(created.user.email).toBe(email);
            expect((await getUserByEmail(email))?.id).toBe(created.user.id);
        } finally {
            spy.mockRestore();
        }
    });
});

describe('sign-in org join', () => {
    beforeAll(async () => {
        await getTestContext();
    });

    test('a sign-in joins the default org when the sign-up hook never did', async () => {
        const email = `signin-org-retry-${crypto.randomUUID()}@test.eigen.is`;
        // Sign up with every join attempt failing: the account lands outside the org, the state
        // (invisible in Admin -> Users, no other repair path) the sign-in join has to heal.
        const spy = spyOn(auth.api, 'addMember').mockRejectedValue(new Error('boom'));
        const created = await auth.api
            .signUpEmail({ body: { email, password: 'testpassword123', name: 'Retry Join' } })
            .finally(() => spy.mockRestore());
        expect(await getOrgRole(created.user.id)).toBeNull();

        await auth.api.signInEmail({ body: { email, password: 'testpassword123' } });

        expect(await getOrgRole(created.user.id)).toBe('member');
    });

    test('a sign-in by an existing member adds no second membership', async () => {
        const email = `signin-org-once-${crypto.randomUUID()}@test.eigen.is`;
        const created = await auth.api.signUpEmail({ body: { email, password: 'testpassword123', name: 'Join Once' } });
        expect(await getOrgRole(created.user.id)).toBe('member');

        await auth.api.signInEmail({ body: { email, password: 'testpassword123' } });

        const rows = await getAuthDrizzleDb()
            .select()
            .from(memberSchema)
            .where(eq(memberSchema.userId, created.user.id))
            .all();
        expect(rows.length).toBe(1);
    });
});

describe('trusted origins', () => {
    restoreEnvAfterEach(['PRODUCTION', 'NODE_ENV', 'DOMAIN']);

    test('outside production the dev apps on their localhost ports are trusted too', () => {
        process.env['DOMAIN'] = 'eigen.example.org';
        delete process.env['PRODUCTION'];
        expect(getTrustedOrigins()).toEqual(
            expect.arrayContaining([
                'https://eigen.example.org',
                'http://localhost',
                'https://localhost',
                'http://localhost:3000',
                'http://localhost:3014',
            ]),
        );
    });

    test('in production only the served origin is trusted', () => {
        process.env['DOMAIN'] = 'eigen.example.org';
        process.env['PRODUCTION'] = '1';
        expect(getTrustedOrigins()).toEqual(['https://eigen.example.org']);
    });

    // A release install with --domain localhost serves the apps at https://localhost.
    test('a production install on localhost trusts https://localhost and no dev port', () => {
        process.env['DOMAIN'] = 'localhost';
        process.env['PRODUCTION'] = '1';
        expect(getTrustedOrigins()).toEqual(['https://localhost']);
    });

    test("the API answers a trusted origin's preflight and no other", async () => {
        const preflight = (origin: string) =>
            app.handle(
                new Request('http://localhost/auth/get-session', {
                    method: 'OPTIONS',
                    headers: { Origin: origin, 'Access-Control-Request-Method': 'GET' },
                }),
            );
        expect((await preflight('http://localhost:3000')).headers.get('access-control-allow-origin')).toBe(
            'http://localhost:3000',
        );
        expect((await preflight('https://elsewhere.example')).headers.get('access-control-allow-origin')).toBeNull();
    });
});
