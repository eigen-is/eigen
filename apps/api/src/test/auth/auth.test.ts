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
        expect(response.status).not.toBe(200);
    });

    test('invalid session token cannot access protected route', async () => {
        const response = await ctx.app.handle(
            new Request(`http://localhost/drive/${ctx.alice.user.id}/mounts`, {
                headers: {
                    cookie: 'better-auth.session_token=invalid-token',
                },
            }),
        );
        expect(response.status).not.toBe(200);
    });

    test('authenticated request for a malformed drive owner returns 400', async () => {
        // 'non-existent-owner' isn't a valid ownerId shape (not a 32-char id / team_/org_ prefix),
        // so parseOwnerId flags it invalid and the route rejects the bad request (was a 404 before
        // the audit finding-26 fix, which made a malformed id a 400 instead of a not-found).
        const response = await authedRequest(ctx.alice.user.sessionToken, '/drive/non-existent-owner/mounts');

        expect(response.status).toBe(400);
    });

    test('authenticated request for a well-formed but unowned drive owner is not a 400', async () => {
        // A valid-shaped id Alice doesn't own passes parseOwnerId (so no 400) and is rejected by the
        // access/existence check instead — confirms finding-26's 400 only catches malformed ids.
        const response = await authedRequest(
            ctx.alice.user.sessionToken,
            '/drive/00000000000000000000000000000000/mounts',
        );

        expect([403, 404]).toContain(response.status);
    });

    test('Alice can access authenticated routes', async () => {
        const { data, error } = await ctx.alice.api.drive({ ownerId: ctx.alice.user.id }).mounts.get();
        expect(error).toBeNull();
        expect(data).toBeDefined();
    });

    test('Bob can access authenticated routes', async () => {
        const { data, error } = await ctx.bob.api.drive({ ownerId: ctx.bob.user.id }).mounts.get();
        expect(error).toBeNull();
        expect(data).toBeDefined();
    });

    test('Alice and Bob are different users', () => {
        expect(ctx.alice.user.id).not.toBe(ctx.bob.user.id);
        expect(ctx.alice.user.email).not.toBe(ctx.bob.user.email);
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
            await expect(
                auth.api.signUpEmail({ body: { email, password: 'testpassword123', name: 'Hook Fail' } }),
            ).resolves.toBeDefined();
            expect(await getUserByEmail(email)).not.toBeNull();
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
        try {
            await auth.api.signUpEmail({ body: { email, password: 'testpassword123', name: 'Retry Join' } });
        } finally {
            spy.mockRestore();
        }
        const created = await getUserByEmail(email);
        expect(created).not.toBeNull();
        expect(await getOrgRole(created!.id)).toBeNull();

        await auth.api.signInEmail({ body: { email, password: 'testpassword123' } });

        expect(await getOrgRole(created!.id)).toBe('member');
    });

    test('a sign-in by an existing member adds no second membership', async () => {
        const email = `signin-org-once-${crypto.randomUUID()}@test.eigen.is`;
        await auth.api.signUpEmail({ body: { email, password: 'testpassword123', name: 'Join Once' } });
        const created = await getUserByEmail(email);
        expect(created).not.toBeNull();

        await auth.api.signInEmail({ body: { email, password: 'testpassword123' } });

        const rows = await getAuthDrizzleDb()
            .select()
            .from(memberSchema)
            .where(eq(memberSchema.userId, created!.id))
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
