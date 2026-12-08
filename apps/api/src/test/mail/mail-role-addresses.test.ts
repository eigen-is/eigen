import { beforeAll, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PATHS } from '../../lib/config/paths';
import { updateServerConfig } from '../../lib/config/server-config';
import { getHome } from '../../lib/home';
import { getUserById } from '../../lib/user';
import { setMemberRole } from '../../lib/user/member';
import { mailboxRows } from '../mail-test-helpers';
import type { TestContext } from '../setup';
import { authedRequest, createTestUser, getTestContext } from '../setup';

let ctx: TestContext;

beforeAll(async () => {
    ctx = await getTestContext();
});

async function deliver(to: string, subject: string): Promise<Response> {
    const eml = [`From: reporter@external.com`, `To: ${to}`, `Subject: ${subject}`, '', 'Report body.'].join('\r\n');
    return authedRequest(ctx.alice.user.sessionToken, `/mail/deliver/${to}`, {
        method: 'POST',
        body: new TextEncoder().encode(eml).buffer,
    });
}

async function inboxSubjects(user: { id: string; sessionToken: string }): Promise<string[]> {
    const res = await authedRequest(user.sessionToken, `/mail/${user.id}/mailbox/inbox`);
    const list = await mailboxRows(res);
    return list.map((m) => m.subject);
}

describe('Mail role-address delivery', () => {
    for (const local of ['postmaster', 'abuse', 'noreply']) {
        test(`${local}@ delivers to the org admin, not to a non-admin user`, async () => {
            const subject = `Role ${local} ${crypto.randomUUID()}`;
            const res = await deliver(`${local}@test.eigen.is`, subject);
            expect(res.status).toBe(200);

            expect(await inboxSubjects(ctx.alice.user)).toContain(subject);
            expect(await inboxSubjects(ctx.bob.user)).not.toContain(subject);
        });
    }

    test('an upper-cased role local part still lands with the admin', async () => {
        const subject = `Role Postmaster ${crypto.randomUUID()}`;
        const res = await deliver('Postmaster@test.eigen.is', subject);
        expect(res.status).toBe(200);
        expect(await inboxSubjects(ctx.alice.user)).toContain(subject);
    });

    // An admin on a sign-in provider's domain has no mailbox here, so the report goes to the admins who do, once.
    test('skips an admin whose address this server does not host', async () => {
        const domain = `sso-${crypto.randomUUID()}.com`;
        await updateServerConfig({ memberDomains: { [domain]: true } });
        const jan = await createTestUser(`jan@${domain}`, 'testpassword123', 'Jan Elsewhere');
        const janUser = await getUserById(jan.id);
        if (!janUser) throw new Error('test user missing');
        // The auth database is the whole suite's: the role goes back to 'member' at the end.
        await setMemberRole(janUser, 'admin');
        try {
            const subject = `Role SSO admin ${crypto.randomUUID()}`;
            const res = await deliver('postmaster@test.eigen.is', subject);
            expect(res.status).toBe(200);
            expect((await inboxSubjects(ctx.alice.user)).filter((s) => s === subject)).toHaveLength(1);
            const home = await getHome(jan.id);
            expect(fs.existsSync(path.join(home.homeDir, PATHS.MAIL.ROOT, PATHS.MAIL.MAILDIR))).toBe(false);
        } finally {
            await setMemberRole(janUser, 'member');
        }
    });

    test('an unknown, non-role address still 404s', async () => {
        const res = await deliver('nobody@test.eigen.is', `Unknown ${crypto.randomUUID()}`);
        expect(res.status).toBe(404);
    });

    test("an existing user's own address still delivers to that user", async () => {
        const subject = `Direct ${crypto.randomUUID()}`;
        const res = await deliver(ctx.bob.user.email, subject);
        expect(res.status).toBe(200);
        expect(await inboxSubjects(ctx.bob.user)).toContain(subject);
    });
});
