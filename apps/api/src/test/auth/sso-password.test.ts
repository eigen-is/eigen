import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { CREDENTIAL_PROVIDER_ID } from '@workspace/lib/constants/auth';
import { eq } from 'drizzle-orm';
import { account, member, user as userSchema } from '../../../auth-schema';
import { auth, getAuthDrizzleDb } from '../../lib/auth/auth';
import { verifyProtocolAuth } from '../../lib/auth/protocol-auth';
import { removePasswordsOfSsoMembers } from '../../lib/auth/sso';
import { updateServerConfig } from '../../lib/config/server-config';
import { getUserByEmail } from '../../lib/user';
import { ADMIN_EMAIL, completeSetup, killSpawnedApis, signIn, startApi, stopApi } from '../api-process-helpers';
import { mailing } from '../mail-test-helpers';
import { securityLogLines, securityLogLinesSince } from '../security-log-test-helpers';
import type { TestContext, TestUser } from '../setup';
import { createTestUser, extractSessionToken, getTestContext, hasSession, sendJson, signsIn } from '../setup';
import type { Profile } from '../sso-test-helpers';
import {
    LOGIN_PAGE,
    loginsOf,
    mark,
    refusal,
    registerProvider,
    setDeactivatedAt,
    setDomainVerified,
    setOrgRole,
    signInAs,
    startLoginSystem,
} from '../sso-test-helpers';
import { runSlow, TEST_DATA_DIR } from '../test-env';
import { PASSWORD, turnOnTwoFactor, twoFactorState } from '../two-factor-test-helpers';
import { present } from '../wait-test-helpers';

describe('a member who signs in by SSO has no password', () => {
    let ctx: TestContext;
    let stub: ReturnType<typeof Bun.serve>;
    const domain = `stub-${crypto.randomUUID()}.com`;
    const providerId = crypto.randomUUID();

    beforeAll(async () => {
        stub = startLoginSystem();
        ctx = await getTestContext();
        await registerProvider(ctx.alice.user.sessionToken, providerId, domain);
        setDomainVerified(providerId, true);
        await updateServerConfig({ memberDomains: { [domain]: true } });
    });

    afterAll(() => stub.stop(true));

    // A member with a password and 2FA, as one from before the move to SSO.
    async function passwordMember(name: string): Promise<TestUser> {
        const person = await createTestUser(`${crypto.randomUUID()}@${domain}`, PASSWORD, name);
        turnOnTwoFactor(person.id);
        return person;
    }

    const profileOf = ({ email, name }: TestUser): Profile => ({ sub: crypto.randomUUID(), email, name });
    const providersOf = (userId: string) => loginsOf(userId).map((login) => login.providerId);
    const removals = (before: number, userId: string) =>
        securityLogLinesSince(before, { kind: 'password-removed', target: userId });

    // An SSO login as an earlier version left it, beside whatever the account has.
    function addSsoLogin(userId: string, provider: string = providerId): void {
        const now = new Date();
        const login = { id: crypto.randomUUID(), accountId: crypto.randomUUID(), createdAt: now, updatedAt: now };
        getAuthDrizzleDb()
            .insert(account)
            .values({ ...login, providerId: provider, userId })
            .run();
    }

    // Runs with every delete of a session failing, a late step of the removal.
    async function withFailingSessions(run: () => Promise<void>): Promise<void> {
        const { $client } = getAuthDrizzleDb();
        $client.run(`CREATE TRIGGER fail_sessions BEFORE DELETE ON "session" BEGIN SELECT RAISE(ABORT, 'forced'); END`);
        try {
            await run();
        } finally {
            $client.run('DROP TRIGGER fail_sessions');
        }
    }

    test('their first SSO sign-in deletes the password, 2FA and the other sessions, and keeps the app passwords', async () => {
        await mailing(async ({ spy: sent }) => {
            const ida = await passwordMember('Ida');
            const appPassword = await auth.api.createApiKey({
                body: { name: 'phone' },
                headers: { cookie: `better-auth.session_token=${ida.sessionToken}` },
            });
            mark(ida.id);
            const before = securityLogLines().length;

            const res = await signInAs(providerId, profileOf(ida));

            expect(res.headers.get('location')).toBe(LOGIN_PAGE);
            expect(await hasSession(extractSessionToken(res.headers))).toBe(true);
            expect(providersOf(ida.id)).toEqual([providerId]);
            expect(twoFactorState(ida.id)).toEqual({ enabled: false, secrets: 0 });
            expect(await hasSession(ida.sessionToken)).toBe(false);
            expect(await signsIn(ida.email, PASSWORD)).toBe(false);
            expect((await verifyProtocolAuth(ida.email, appPassword.key, 'mail')).id).toBe(ida.id);
            expect(removals(before, ida.id)).toHaveLength(1);
            expect(sent).not.toHaveBeenCalled();
        });
    });

    test('a later SSO sign-in and a start leave the sessions alone and log nothing more', async () => {
        const eva = await passwordMember('Eva');
        mark(eva.id);
        const profile = profileOf(eva);
        const token = extractSessionToken((await signInAs(providerId, profile)).headers);
        const before = securityLogLines().length;
        await signInAs(providerId, profile);
        removePasswordsOfSsoMembers();
        expect(await hasSession(token)).toBe(true);
        expect(removals(before, eva.id)).toEqual([]);
    });

    test('a first SSO sign-in that makes the account removes nothing and says nothing', async () => {
        const email = `${crypto.randomUUID()}@${domain}`;
        const before = securityLogLines().length;
        await signInAs(providerId, { sub: crypto.randomUUID(), email, name: 'New' });
        const created = present(await getUserByEmail(email), 'the new member');
        expect(providersOf(created.id)).toEqual([providerId]);
        expect(removals(before, created.id)).toEqual([]);
    });

    test('a refused SSO sign-in deletes nothing', async () => {
        const kim = await passwordMember('Kim');
        expect(refusal(await signInAs(providerId, profileOf(kim)))).toBe('account not linked');
        expect(providersOf(kim.id)).toEqual([CREDENTIAL_PROVIDER_ID]);
        expect(twoFactorState(kim.id)).toEqual({ enabled: true, secrets: 1 });
        expect(await hasSession(kim.sessionToken)).toBe(true);
    });

    test('when a step fails nothing goes and nothing is linked, and the next sign-in does it all', async () => {
        const jan = await passwordMember('Jan');
        mark(jan.id);
        const profile = profileOf(jan);
        const before = securityLogLines().length;
        await withFailingSessions(async () => {
            expect(refusal(await signInAs(providerId, profile))).toBe('unable to link account');
        });
        expect(providersOf(jan.id)).toEqual([CREDENTIAL_PROVIDER_ID]);
        expect(twoFactorState(jan.id)).toEqual({ enabled: true, secrets: 1 });
        expect(await hasSession(jan.sessionToken)).toBe(true);
        expect(removals(before, jan.id)).toEqual([]);

        expect((await signInAs(providerId, profile)).headers.get('location')).toBe(LOGIN_PAGE);
        expect(providersOf(jan.id)).toEqual([providerId]);
        expect(await hasSession(jan.sessionToken)).toBe(false);
    });

    // The promotion lands after the callback's own check, just before the login is saved.
    test('someone made an admin while their SSO sign-in is running keeps their password', async () => {
        const lea = await passwordMember('Lea');
        mark(lea.id);
        setOrgRole(lea.id, 'admin');
        const { internalAdapter } = await auth.$context;
        await internalAdapter.linkAccount({ providerId, accountId: crypto.randomUUID(), userId: lea.id });
        expect(providersOf(lea.id)).toEqual([CREDENTIAL_PROVIDER_ID, providerId]);
        expect(twoFactorState(lea.id)).toEqual({ enabled: true, secrets: 1 });
        expect(await hasSession(lea.sessionToken)).toBe(true);
    });

    test('the start removes it from every member with an SSO login, deactivated too, and from nobody else', async () => {
        const [ada, nia, admin, owner, plain, outsider] = await Promise.all(
            ['Ada', 'Nia', 'Admin', 'Owner', 'Plain', 'Outsider'].map(passwordMember),
        );
        for (const person of [ada, nia, admin, owner, outsider]) addSsoLogin(person.id);
        setDeactivatedAt(nia.id, new Date());
        setOrgRole(admin.id, 'admin');
        setOrgRole(owner.id, 'owner');
        getAuthDrizzleDb().delete(member).where(eq(member.userId, outsider.id)).run();
        const before = securityLogLines().length;

        removePasswordsOfSsoMembers();

        for (const person of [ada, nia, outsider]) {
            expect(providersOf(person.id)).toEqual([providerId]);
            expect(twoFactorState(person.id)).toEqual({ enabled: false, secrets: 0 });
            expect(await hasSession(person.sessionToken)).toBe(false);
            expect(removals(before, person.id)).toHaveLength(1);
        }
        for (const person of [admin, owner, plain]) {
            expect(providersOf(person.id)).toContain(CREDENTIAL_PROVIDER_ID);
            expect(twoFactorState(person.id)).toEqual({ enabled: true, secrets: 1 });
            expect(await hasSession(person.sessionToken)).toBe(true);
            expect(removals(before, person.id)).toEqual([]);
        }
        const row = getAuthDrizzleDb().select().from(userSchema).where(eq(userSchema.id, nia.id)).get();
        expect(row?.deactivatedAt).toBeInstanceOf(Date);
    });

    test('the start leaves a password whose provider signs nobody in, since it is the only way in', async () => {
        const unproven = crypto.randomUUID();
        await registerProvider(ctx.alice.user.sessionToken, unproven, `stub-${crypto.randomUUID()}.com`);
        for (const provider of [unproven, 'a-deleted-provider']) {
            const person = await passwordMember('Rob');
            addSsoLogin(person.id, provider);
            removePasswordsOfSsoMembers();
            expect(providersOf(person.id)).toEqual([CREDENTIAL_PROVIDER_ID, provider]);
            expect(await hasSession(person.sessionToken)).toBe(true);
        }
    });

    test('a password an admin sets later stays until SSO is allowed again', async () => {
        const uwe = await passwordMember('Uwe');
        mark(uwe.id);
        await signInAs(providerId, profileOf(uwe));
        const reset = await sendJson(ctx.alice.user.sessionToken, 'PUT', `/settings/user/${uwe.id}/password`, {
            password: 'new-password-1',
        });
        expect(reset.status).toBe(200);
        removePasswordsOfSsoMembers();
        expect(await signsIn(uwe.email, 'new-password-1')).toBe(true);

        mark(uwe.id);
        await signInAs(providerId, profileOf(uwe));
        expect(await signsIn(uwe.email, 'new-password-1')).toBe(false);
    });
});

// Starts the real API twice, several seconds a start, so it runs on CI and locally only on request.
describe.skipIf(!runSlow)('the first start after an update', () => {
    afterAll(killSpawnedApis);

    test('removes the password of a member with an SSO login before it listens, and keeps the owner their own', async () => {
        const run = join(TEST_DATA_DIR, 'sso-password-start');
        const root = join(run, 'data');
        const start = () => startApi(root, join(run, 'backups'), 'sso-password-start');
        const first = await start();
        await completeSetup(first);
        await stopApi(first, 'SIGTERM');

        const db = new Database(join(root, 'server', 'users3.db'));
        const benId = 'ben'.padEnd(32, 'B');
        const providers = (userId: string) =>
            db
                .query<{ provider_id: string }, [string]>(
                    'SELECT provider_id FROM account WHERE user_id = ? ORDER BY provider_id',
                )
                .all(userId)
                .map((row) => row.provider_id);
        const addLogin = (userId: string, provider: string, password: string | null) =>
            db.run(
                `INSERT INTO account (id, account_id, provider_id, user_id, password, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, 0, 0)`,
                [crypto.randomUUID(), userId, provider, userId, password],
            );
        try {
            const owner = db.query<{ id: string }, [string]>('SELECT id FROM user WHERE email = ?').get(ADMIN_EMAIL);
            const ownerId = present(owner, 'the owner').id;
            db.run(
                `INSERT INTO user (id, name, email, email_verified, created_at, updated_at)
                 VALUES (?, 'Ben', 'ben@test.eigen.is', 1, 0, 0)`,
                [benId],
            );
            db.run(
                `INSERT INTO sso_provider (id, issuer, provider_id, domain, domain_verified)
                 VALUES ('login', 'https://login.test.eigen.is', 'login', 'test.eigen.is', 1)`,
            );
            addLogin(benId, CREDENTIAL_PROVIDER_ID, 'a-hash');
            addLogin(benId, 'login', null);
            addLogin(ownerId, 'login', null);

            const second = await start();
            expect(providers(benId)).toEqual(['login']);
            expect(providers(ownerId)).toEqual([CREDENTIAL_PROVIDER_ID, 'login']);
            expect((await signIn(second)).id).toBe(ownerId);
            await stopApi(second, 'SIGTERM');
        } finally {
            db.close();
        }
    });
});
