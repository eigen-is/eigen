import { beforeAll, beforeEach, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import { teamOwnerId } from '@workspace/lib/types/owner';
import type { TeamAddress } from '@workspace/lib/types/settings';
import { eq } from 'drizzle-orm';
import { apikey, mailAddress, teamMember, user as userSchema } from '../../../auth-schema';
import { APP_PASSWORD_LENGTH, auth, getAuthDrizzleDb } from '../../lib/auth/auth';
import { clearProtocolAuthFailures } from '../../lib/auth/protocol-rate-limit';
import { getPublicConfig } from '../../lib/config/server-config';
import { clearHomeDeleting, clearHomeRestoring, markHomeDeleting, markHomeRestoring } from '../../lib/home/get-home';
import { basicAuth } from '../dav-test-helpers';
import { restoreEnvAfterEach } from '../env-test-helpers';
import { securityLogLines, securityLogLinesSince } from '../security-log-test-helpers';
import type { TestContext, TestUser } from '../setup';
import {
    addMember,
    app,
    assertJson,
    authedRequest,
    call,
    createTeam,
    createTestGuest,
    createTestUser,
    getTestContext,
    newDomain,
} from '../setup';
import { setDeactivatedAt } from '../sso-test-helpers';

const PASSWORD = 'testpassword123';

describe('Signing a mail app in to a team mailbox', () => {
    let ctx: TestContext;
    let teamId: string;
    let address: string;
    let member: TestUser;
    let appPassword: string;

    const freshAddress = (name: string) => `${name}-${crypto.randomUUID().slice(0, 8)}@test.eigen.is`;
    const person = (name: string) => createTestUser(freshAddress(name), PASSWORD, name);

    async function teammate(name: string): Promise<TestUser> {
        const joined = await person(name);
        await addMember(ctx, teamId, joined.id);
        return joined;
    }

    async function appPasswordOf(user: TestUser): Promise<{ id: string; key: string }> {
        return auth.api.createApiKey({
            body: { name: 'phone' },
            headers: { cookie: `better-auth.session_token=${user.sessionToken}` },
        });
    }

    async function setAddress(wanted: TeamAddress): Promise<void> {
        await assertJson(await call(ctx.alice.user, 'PUT', `/team/${teamOwnerId(teamId)}/address`, wanted));
    }

    function verify(email: string, password: string, ip?: string): Promise<Response> {
        return app.handle(
            new Request('http://localhost/internal/auth/verify', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email, password, ip }),
            }),
        );
    }

    const statusOf = async (password: string, login = address) => (await verify(login, password)).status;

    // An IP's count of failures lasts as long as the process, so a test that fills one makes its own.
    function freshIp(): string {
        return `2001:db8::${crypto.randomUUID().slice(0, 4)}:${crypto.randomUUID().slice(0, 4)}`;
    }

    // A flood is about the counts, not the hash each refusal spends, which takes seconds over tens of guesses.
    async function withoutHashing(run: () => Promise<void>): Promise<void> {
        const hash = spyOn((await auth.$context).password, 'hash').mockResolvedValue('not-a-hash');
        try {
            await run();
        } finally {
            hash.mockRestore();
        }
    }

    restoreEnvAfterEach(['MAIL_ENABLED', 'MAIL_DOMAIN']);

    beforeAll(async () => {
        ctx = await getTestContext();
        const { orgId } = getPublicConfig();
        await call(ctx.alice.user, 'POST', '/auth/organization/set-active', { organizationId: orgId });
        teamId = await createTeam(ctx, orgId, 'Mailbox Team');
        address = freshAddress('support');
        await setAddress({ address, mailbox: true, internalOnly: false });
        member = await teammate('mia');
        appPassword = (await appPasswordOf(member)).key;
    });

    // Every test guesses at the same team, whose count only ages out.
    beforeEach(() => clearProtocolAuthFailures(teamOwnerId(teamId)));

    test("a member's app password opens it, and the answer names the team's folder", async () => {
        const res = await verify(address, appPassword);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ email: address, home: `team/${teamId}` });
    });

    test('the answer names the stored address, however the login was typed', async () => {
        const body = await (await verify(address.toUpperCase(), appPassword)).json();
        expect(body.email).toBe(address);
    });

    test("a person's own login answers with the folder of their home", async () => {
        for (const password of [PASSWORD, appPassword]) {
            const res = await verify(member.email, password);
            expect(res.status).toBe(200);
            expect(await res.json()).toEqual({ email: member.email, home: `home/${member.id}` });
        }
    });

    test('no account password opens it, and none is tried', async () => {
        const { password } = await auth.$context;
        const tried = spyOn(password, 'verify');
        try {
            expect(await statusOf(PASSWORD)).toBe(401);
            expect(tried).not.toHaveBeenCalled();
        } finally {
            tried.mockRestore();
        }
    });

    test('a refusal spends one password hash, as any other refused login does', async () => {
        const { password } = await auth.$context;
        const spent = spyOn(password, 'hash');
        try {
            expect(await statusOf('x'.repeat(APP_PASSWORD_LENGTH))).toBe(401);
            expect(spent).toHaveBeenCalledTimes(1);
        } finally {
            spent.mockRestore();
        }
    });

    test('a member with 2FA signs in with their app password', async () => {
        const tess = await teammate('tess');
        const { key } = await appPasswordOf(tess);
        getAuthDrizzleDb().update(userSchema).set({ twoFactorEnabled: true }).where(eq(userSchema.id, tess.id)).run();
        expect(await statusOf(key)).toBe(200);
    });

    test('a deleted, an off and an expired app password are refused', async () => {
        const rob = await teammate('rob');
        const deleted = await appPasswordOf(rob);
        const off = await appPasswordOf(rob);
        const expired = await appPasswordOf(rob);
        for (const { key } of [deleted, off, expired]) expect(await statusOf(key)).toBe(200);

        await assertJson(await call(rob, 'POST', '/auth/api-key/delete', { keyId: deleted.id }));
        await assertJson(await call(rob, 'POST', '/auth/api-key/update', { keyId: off.id, enabled: false }));
        getAuthDrizzleDb()
            .update(apikey)
            .set({ expiresAt: new Date(0) })
            .where(eq(apikey.id, expired.id))
            .run();
        for (const { key } of [deleted, off, expired]) expect(await statusOf(key)).toBe(401);
    });

    test('a person outside the team is refused, an org admin too', async () => {
        const { key: strangers } = await appPasswordOf(await person('stranger'));
        expect(await statusOf(strangers)).toBe(401);
        const { key: admins } = await appPasswordOf(ctx.alice.user);
        getAuthDrizzleDb().delete(teamMember).where(eq(teamMember.teamId, teamId)).run();
        expect(await statusOf(admins)).toBe(401);
        await addMember(ctx, teamId, member.id);
        expect(await statusOf(admins)).toBe(401);
        expect(await statusOf(appPassword)).toBe(200);
    });

    test('a guest is refused, even one with a member row', async () => {
        const guest = await createTestGuest('Team Guest');
        const { key } = await appPasswordOf(guest);
        expect(await statusOf(key)).toBe(401);
        getAuthDrizzleDb().insert(teamMember).values({ id: crypto.randomUUID(), teamId, userId: guest.id }).run();
        expect(await statusOf(key)).toBe(401);
    });

    test('a deactivated member is refused, and let in again once reactivated', async () => {
        const dee = await teammate('dee');
        const { key } = await appPasswordOf(dee);
        expect(await statusOf(key)).toBe(200);
        setDeactivatedAt(dee.id, new Date());
        expect(await statusOf(key)).toBe(401);
        setDeactivatedAt(dee.id, null);
        expect(await statusOf(key)).toBe(200);
    });

    test('a former member is refused', async () => {
        const fay = await teammate('fay');
        const { key } = await appPasswordOf(fay);
        expect(await statusOf(key)).toBe(200);
        await assertJson(
            await call(ctx.alice.user, 'POST', '/auth/organization/remove-team-member', { teamId, userId: fay.id }),
        );
        expect(await statusOf(key)).toBe(401);
        expect(await statusOf(key, fay.email)).toBe(200);
    });

    test('a team on copies, and an address the team gave up, are unknown logins', async () => {
        const before = securityLogLines().length;
        const ip = freshIp();
        await setAddress({ address, mailbox: false, internalOnly: false });
        expect((await verify(address, appPassword, ip)).status).toBe(401);
        const moved = freshAddress('moved');
        await setAddress({ address: moved, mailbox: true, internalOnly: false });
        expect((await verify(address, appPassword, ip)).status).toBe(401);
        expect(securityLogLinesSince(before, { ip }).map((line) => line['reason'])).toEqual([
            'no-account',
            'no-account',
        ]);
        expect(await statusOf(appPassword, moved)).toBe(200);
        await setAddress({ address, mailbox: true, internalOnly: false });
    });

    test("an alias of the team is no login, and guesses at it don't count against the team", async () => {
        const extra = freshAddress('press');
        const db = getAuthDrizzleDb();
        db.insert(mailAddress).values({ address: extra, teamId, alias: true }).run();
        try {
            const ip = '198.51.100.66';
            const before = securityLogLines().length;
            expect((await verify(extra, appPassword, ip)).status).toBe(401);
            expect((await verify(extra.toUpperCase(), PASSWORD, ip)).status).toBe(401);
            expect(securityLogLinesSince(before, { ip }).map((line) => line['reason'])).toEqual([
                'no-account',
                'no-account',
            ]);
            for (let i = 0; i < 10; i++) await statusOf('wrongpassword', extra);
            expect(await statusOf('wrongpassword', extra)).toBe(429);
            expect(await statusOf('wrongpassword')).toBe(401);
            expect(await statusOf(appPassword)).toBe(200);
        } finally {
            db.delete(mailAddress).where(eq(mailAddress.address, extra)).run();
            clearProtocolAuthFailures(extra);
        }
    });

    test('the team login is refused over DAV', async () => {
        const propfind = (email: string) =>
            app.handle(
                new Request('http://localhost/dav/', {
                    method: 'PROPFIND',
                    headers: { Authorization: basicAuth(email, appPassword), Depth: '0' },
                }),
            );
        expect((await propfind(address)).status).toBe(401);
        expect((await propfind(member.email)).status).toBe(207);
    });

    test("a former member's stale phone fills the team's count, and locks out neither the team nor the office", async () => {
        await withoutHashing(async () => {
            const office = freshIp();
            const stale = 'x'.repeat(APP_PASSWORD_LENGTH);
            const answers: number[] = [];
            // A colleague signs in between its retries, from the same office.
            for (let i = 0; i < 60; i++) {
                answers.push((await verify(address, stale, office)).status);
                if (i % 6 === 5) expect((await verify(address, appPassword, office)).status).toBe(200);
            }
            expect(answers).toEqual([...Array(10).fill(401), ...Array(50).fill(429)]);

            expect((await verify(member.email, PASSWORD, office)).status).toBe(200);
            // Full for a guess from anywhere, and still open to a valid app password.
            expect((await verify(address, 'wrongpassword', freshIp())).status).toBe(429);
        });
    });

    test('every spelling of the address shares one count of failures', async () => {
        const spellings = [address, address.toUpperCase(), `${address}.`, ` ${address}`, `${address} `];
        const guesses = [...spellings, ...spellings].map((login) => statusOf('wrongpassword', login));
        expect(await Promise.all(guesses)).toEqual(Array(10).fill(401));
        for (const login of spellings) expect(await statusOf('wrongpassword', login)).toBe(429);
    });

    test('a guess at a team from a full IP is refused, and a valid app password from there is not', async () => {
        const ip = freshIp();
        await withoutHashing(async () => {
            const guesses = Array.from({ length: 50 }, (_, i) =>
                verify(`spray-${i}-${crypto.randomUUID()}@test.eigen.is`, 'wrongpassword', ip),
            );
            expect((await Promise.all(guesses)).map((res) => res.status)).toEqual(Array(50).fill(401));
            expect((await verify(address, 'wrongpassword', ip)).status).toBe(429);
            expect((await verify(address, appPassword, ip)).status).toBe(200);
        });
    });

    test("a refusal is logged on the team's name and a success is not", async () => {
        const ip = freshIp();
        const before = securityLogLines().length;
        const at = new Date();
        setSystemTime(at);
        try {
            expect((await verify(address, 'wrongpassword', ip)).status).toBe(401);
            expect((await verify(address, 'x'.repeat(APP_PASSWORD_LENGTH), ip)).status).toBe(401);
            expect((await verify(address, appPassword, ip)).status).toBe(200);
        } finally {
            setSystemTime();
        }
        const line = {
            at: at.toISOString(),
            kind: 'sign-in',
            via: 'mail',
            outcome: 'failed',
            who: teamOwnerId(teamId),
            ip,
        };
        expect(securityLogLinesSince(before, { ip })).toEqual([
            { ...line, reason: 'wrong-password' },
            { ...line, reason: 'wrong-app-password' },
        ]);
    });

    test('while this server hosts no mail the team is an unknown login, and a person has no mailbox', async () => {
        process.env['MAIL_ENABLED'] = '0';
        expect(await statusOf(appPassword)).toBe(401);
        expect(await statusOf(appPassword, member.email)).toBe(403);
        expect(await statusOf('wrongpassword', member.email)).toBe(401);
    });

    test("a mail domain that moved on leaves the team's address an unknown login", async () => {
        process.env['MAIL_DOMAIN'] = newDomain();
        expect(await statusOf(appPassword)).toBe(401);
        expect(await statusOf(appPassword, member.email)).toBe(403);
    });

    test("it answers 503 while the team's home is restored and 404 while it is deleted", async () => {
        const ownerId = teamOwnerId(teamId);
        markHomeRestoring(ownerId);
        expect(await statusOf(appPassword)).toBe(503);
        expect(await statusOf('wrongpassword')).toBe(401);
        clearHomeRestoring(ownerId);
        markHomeDeleting(ownerId);
        expect(await statusOf(appPassword)).toBe(404);
        clearHomeDeleting(ownerId);
        expect(await statusOf(appPassword)).toBe(200);
    });

    test('once the team is deleted its address is an unknown login', async () => {
        const { orgId } = getPublicConfig();
        const doomed = await createTeam(ctx, orgId, 'Doomed Mailbox');
        const login = freshAddress('doomed');
        await addMember(ctx, doomed, member.id);
        await assertJson(
            await call(ctx.alice.user, 'PUT', `/team/${teamOwnerId(doomed)}/address`, {
                address: login,
                mailbox: true,
                internalOnly: false,
            }),
        );
        expect(await statusOf(appPassword, login)).toBe(200);
        const removed = await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/remove-team', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ teamId: doomed, organizationId: orgId }),
        });
        expect(removed.status).toBe(200);
        expect(await statusOf(appPassword, login)).toBe(401);
    });
});
