import { beforeAll, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { MAILBOX_INBOX } from '@workspace/lib/constants/mailboxes';
import type { SearchResponse } from '@workspace/lib/types/search';
import { PATHS } from '../../lib/config/paths';
import { updateServerConfig } from '../../lib/config/server-config';
import { getHome } from '../../lib/home';
import { evictHome } from '../../lib/home/get-home';
import { readMailTotalSize } from '../../lib/mail/maildir-store';
import { restoreEnvAfterEach } from '../env-test-helpers';
import { makeEml } from '../mail-test-helpers';
import type { TestUser } from '../setup';
import { app, assertJson, authedRequest, createTestUser, getTestContext } from '../setup';

// MAIL_ENABLED=0 hides Mail in every app; the API answers no mail route either, and a home builds no Maildir.
describe('Mail turned off on the server', () => {
    restoreEnvAfterEach(['MAIL_ENABLED']);

    beforeAll(async () => {
        await getTestContext();
    });

    test('every mail route refuses, and a home booted meanwhile has no Maildir and no mail hits', async () => {
        process.env['MAIL_ENABLED'] = '0';
        const user = await createTestUser(
            `mail-off-${crypto.randomUUID()}@test.eigen.is`,
            'testpassword123',
            'Mail Off',
        );

        for (const route of ['mailboxes', 'mailbox/inbox', 'message/some-id']) {
            const res = await authedRequest(user.sessionToken, `/mail/${user.id}/${route}`);
            expect(res.status).toBe(403);
            expect(await res.text()).toBe('Mail is turned off on this server');
        }
        const deliver = await app.handle(
            new Request(`http://localhost/mail/deliver/${user.email}`, {
                method: 'POST',
                body: new TextEncoder().encode('Subject: hi\r\n\r\nbody').buffer,
            }),
        );
        expect(deliver.status).toBe(403);

        const search = await assertJson<SearchResponse>(
            await authedRequest(user.sessionToken, `/search/${user.id}?q=hello&sources=mail`),
        );
        expect(search.mail).toEqual([]);

        const home = await getHome(user.id);
        expect(fs.existsSync(path.join(home.homeDir, PATHS.MAIL.ROOT, PATHS.MAIL.MAILDIR))).toBe(false);
    });

    // A loaded home and the admin's cold read of an unloaded one report the same storage.
    test('mail kept from before still counts toward storage', async () => {
        const user = await createTestUser(
            `mail-kept-${crypto.randomUUID()}@test.eigen.is`,
            'testpassword123',
            'Mail Kept',
        );
        const before = await getHome(user.id);
        await before.mail.mailboxDeliver(Buffer.from(makeEml('Kept while mail is off', { to: user.email })));
        await before.mail.mailboxGet(MAILBOX_INBOX);
        await evictHome(user.id);

        process.env['MAIL_ENABLED'] = '0';
        const home = await getHome(user.id);
        const cold = await readMailTotalSize(home.fs);
        expect(cold).toBeGreaterThan(0);
        expect(await home.mail.size()).toBe(cold);
    });
});

// A member on a sign-in provider's domain has no mailbox here, so Mail is off for them alone.
describe('A member whose address this server does not host', () => {
    let jan: TestUser;

    beforeAll(async () => {
        await getTestContext();
        const domain = `sso-${crypto.randomUUID()}.com`;
        await updateServerConfig({ memberDomains: { [domain]: true } });
        jan = await createTestUser(`jan@${domain}`, 'testpassword123', 'Jan Elsewhere');
    });

    test('every mail route refuses, and the home has no Maildir and no mail hits', async () => {
        for (const route of ['mailboxes', 'mailbox/inbox', 'message/some-id']) {
            const res = await authedRequest(jan.sessionToken, `/mail/${jan.id}/${route}`);
            expect(res.status).toBe(403);
        }
        const send = await authedRequest(jan.sessionToken, `/mail/${jan.id}/message/send`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mail: { subject: 'As myself', text: 'hi' } }),
        });
        expect(send.status).toBe(403);

        const search = await assertJson<SearchResponse>(
            await authedRequest(jan.sessionToken, `/search/${jan.id}?q=hello&sources=mail`),
        );
        expect(search.mail).toEqual([]);

        const home = await getHome(jan.id);
        expect(fs.existsSync(path.join(home.homeDir, PATHS.MAIL.ROOT, PATHS.MAIL.MAILDIR))).toBe(false);
    });

    // Postfix accepts only the mail domain, so this is another program's mistake: a 404 bounces it for good.
    test('a delivery to them is refused as an unknown recipient and builds no Maildir', async () => {
        const res = await app.handle(
            new Request(`http://localhost/mail/deliver/${jan.email}`, {
                method: 'POST',
                body: new TextEncoder().encode(makeEml('Not here', { to: jan.email })).buffer,
            }),
        );
        expect(res.status).toBe(404);
        const home = await getHome(jan.id);
        expect(fs.existsSync(path.join(home.homeDir, PATHS.MAIL.ROOT, PATHS.MAIL.MAILDIR))).toBe(false);
    });
});
