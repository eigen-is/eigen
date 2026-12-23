import { Database } from 'bun:sqlite';
import { beforeAll, describe, expect, test } from 'bun:test';
import { utimesSync } from 'node:fs';
import type { SearchResponse } from '@workspace/lib/types/search';
import { getHome } from '../../lib/home';
import { deleteMessages, makeEml, moveMessages, seedMaildirFile, seedMaildirFolder } from '../mail-test-helpers';
import type { TestContext } from '../setup';
import {
    app,
    assertJson,
    authedRequest,
    createTestGuest,
    driveGet,
    drivePost,
    drivePut,
    driveTrash,
    driveUpload,
    firstMountId,
    getTestContext,
} from '../setup';
import { findOrFail, present } from '../wait-test-helpers';

// The deliver route answers once the message is indexed, so a search right after it finds the message.
async function deliver(headers: string[]): Promise<void> {
    const eml = [...headers, '', 'body text'].join('\r\n');
    const res = await app.handle(
        new Request('http://localhost/mail/deliver/alice@test.eigen.is', {
            method: 'POST',
            headers: { 'Content-Type': 'message/rfc822' },
            body: new TextEncoder().encode(eml).buffer,
        }),
    );
    expect(res.status).toBe(200);
}

const deliverMail = (subject: string) =>
    deliver(['From: sender@example.com', 'To: alice@test.eigen.is', `Subject: ${subject}`]);

describe('mail.db FTS5 schema', () => {
    let ctx: TestContext;
    beforeAll(async () => {
        ctx = await getTestContext();
    });

    test('emails_fts virtual table exists and is populated after a mail delivery', async () => {
        await deliverMail('FTS schema probe');
        const home = await getHome(ctx.alice.user.id);

        const raw = new Database(`${home.homeDir}/eigen.mail/mail.db`, { readonly: true });
        try {
            const tbl = raw
                .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type='table' AND name='emails_fts'")
                .get();
            expect(tbl).toEqual({ name: 'emails_fts' });

            const counts = present(
                raw
                    .query<{ emails: number; fts: number }, []>(
                        'SELECT (SELECT COUNT(*) FROM emails) AS emails, (SELECT COUNT(*) FROM emails_fts) AS fts',
                    )
                    .get(),
                'the row counts',
            );
            expect(counts.emails).toBeGreaterThan(0);
            expect(counts.fts).toBe(counts.emails);
        } finally {
            raw.close();
        }
    });
});

describe('Mail search (Maildir)', () => {
    let ctx: TestContext;
    let home: Awaited<ReturnType<typeof getHome>>;

    beforeAll(async () => {
        ctx = await getTestContext();
        home = await getHome(ctx.alice.user.id);
    });

    const subjectsFor = (opts: Parameters<typeof home.mail.search>[0]) => home.mail.search(opts).map((h) => h.subject);

    test('a delivered email is found by Maildir.search', async () => {
        await deliverMail('Zorptastic quarterly figures');
        expect(subjectsFor({ q: 'zorptastic', limit: 20 })).toContain('Zorptastic quarterly figures');
    });

    test('search matches the sender address', async () => {
        await deliver([
            'From: "Some Sender" <distinctive.sender@example.com>',
            'To: alice@test.eigen.is',
            'Subject: plain subject one',
        ]);
        expect(subjectsFor({ q: 'distinctive.sender@example.com', limit: 20 })).toContain('plain subject one');
    });

    test('a lone from: filter with an empty query finds mail from that sender', async () => {
        await deliver([
            'From: "Anna Filteronly" <anna.filteronly@example.com>',
            'To: alice@test.eigen.is',
            'Subject: Squibbly filter-only sender test',
        ]);

        expect(subjectsFor({ q: '', from: 'anna.filteronly@example.com', limit: 20 })).toContain(
            'Squibbly filter-only sender test',
        );
        expect(home.mail.search({ q: '', from: 'nobody.filteronly@example.com', limit: 20 })).toEqual([]);
    });

    test('deleting an email removes it from search', async () => {
        await deliverMail('Glompy deletion candidate');
        const hit = findOrFail(
            home.mail.search({ q: 'glompy', limit: 20 }),
            (h) => h.subject === 'Glompy deletion candidate',
        );

        expect((await deleteMessages(ctx.alice.user.sessionToken, ctx.alice.user.id, [hit.id])).status).toBe(200);

        expect(home.mail.search({ q: 'glompy', limit: 20 })).toEqual([]);
    });

    test('search finds an email by its To recipient (display name and address)', async () => {
        await deliver([
            'From: sender@example.com',
            'To: "Bob Recipient" <bob.recipient@example.com>',
            'Subject: floopendish recipient test',
        ]);
        expect(subjectsFor({ q: 'bob.recipient@example.com', limit: 20 })).toContain('floopendish recipient test');
    });

    test('moving an email to Trash hides it from default search but not when Trash is requested', async () => {
        await deliverMail('Frobulated trash test');
        const hit = findOrFail(
            home.mail.search({ q: 'frobulated', limit: 20 }),
            (h) => h.subject === 'Frobulated trash test',
        );

        expect((await moveMessages(ctx.alice.user.sessionToken, ctx.alice.user.id, [hit.id], 'Trash')).status).toBe(
            200,
        );

        expect(home.mail.search({ q: 'frobulated', limit: 20 })).toEqual([]);
        expect(home.mail.search({ q: 'frobulated', limit: 20, mailbox: 'Trash' }).some((h) => h.id === hit.id)).toBe(
            true,
        );
    });

    test('search finds an email by a CC recipient address', async () => {
        await deliver([
            'From: sender@example.com',
            'To: alice@test.eigen.is',
            'Cc: "Carol Ccperson" <distinctive.carol@example.com>',
            'Subject: Zorbiplex cc recipient test',
        ]);
        expect(subjectsFor({ q: 'distinctive.carol@example.com', limit: 20 })).toContain('Zorbiplex cc recipient test');
    });

    test('from filter respects default mailbox exclusion (Trash stays hidden)', async () => {
        await deliverMail('fromexclude unique subject');
        const hit = findOrFail(
            home.mail.search({ q: 'fromexclude', limit: 20 }),
            (h) => h.subject === 'fromexclude unique subject',
        );

        expect((await moveMessages(ctx.alice.user.sessionToken, ctx.alice.user.id, [hit.id], 'Trash')).status).toBe(
            200,
        );

        expect(home.mail.search({ q: 'fromexclude', limit: 20, from: 'sender@example.com' })).toEqual([]);
        expect(
            home.mail
                .search({ q: 'fromexclude', limit: 20, from: 'sender@example.com', mailbox: 'Trash' })
                .some((h) => h.id === hit.id),
        ).toBe(true);
    });

    test('search with from filter returns only mails from that sender', async () => {
        await deliverMail('fromfilter alpha subject');
        await deliver(['From: other@example.com', 'To: alice@test.eigen.is', 'Subject: fromfilter beta subject']);

        const filtered = home.mail.search({ q: 'fromfilter', limit: 20, from: 'sender@example.com' });
        expect(new Set(filtered.map((h) => h.fromAddress))).toEqual(new Set(['sender@example.com']));
        expect(new Set(filtered.map((h) => h.subject))).toEqual(new Set(['fromfilter alpha subject']));
    });

    test('search with to filter returns mails sent to that recipient', async () => {
        await deliver([
            'From: sender@example.com',
            'To: "Dee Specific" <dee.specific@example.com>',
            'Subject: tofilter dee subject',
        ]);
        expect(subjectsFor({ q: 'tofilter', limit: 20, to: 'dee.specific@example.com' })).toContain(
            'tofilter dee subject',
        );
    });

    test('from filter to a non-existent sender returns no hits', async () => {
        await deliverMail('noresult unique subject');
        expect(subjectsFor({ q: 'noresult', limit: 20 })).toContain('noresult unique subject');
        expect(home.mail.search({ q: 'noresult', limit: 20, from: 'nobody@nowhere.example' })).toEqual([]);
    });

    test('search by CC recipient address via the to filter', async () => {
        await deliver([
            'From: sender@example.com',
            'To: alice@test.eigen.is',
            'Cc: "Ed Distinctive" <ed.distinctive@example.com>',
            'Subject: ccfilter unique subject',
        ]);
        expect(subjectsFor({ q: 'ccfilter', limit: 20, to: 'ed.distinctive@example.com' })).toContain(
            'ccfilter unique subject',
        );
    });
});

describe('Search endpoint', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    const search = async (query: string): Promise<SearchResponse> =>
        assertJson<SearchResponse>(
            await authedRequest(ctx.alice.user.sessionToken, `/search/${ctx.alice.user.id}?${query}`),
        );

    test('GET /search returns a delivered email', async () => {
        await deliverMail('Flibbertigibbet endpoint test');
        const data = await search('q=flibbertigibbet');
        expect(data.mail.map((h) => h.subject)).toContain('Flibbertigibbet endpoint test');
    });

    test('sources=mail searches mail; sources=calendar returns an empty mail array', async () => {
        await deliverMail('Snorkblat sources test');
        expect((await search('q=snorkblat&sources=mail')).mail.map((h) => h.subject)).toContain(
            'Snorkblat sources test',
        );
        expect((await search('q=snorkblat&sources=calendar')).mail).toEqual([]);
    });

    test("searching another user's ownerId is rejected with 403", async () => {
        const res = await authedRequest(ctx.bob.user.sessionToken, `/search/${ctx.alice.user.id}?q=anything`);
        expect(res.status).toBe(403);
    });

    test('a guest is refused on its own search with 403', async () => {
        const guest = await createTestGuest('Search Guest');
        const res = await authedRequest(guest.sessionToken, `/search/${guest.id}?q=anything`);
        expect(res.status).toBe(403);
    });

    test('a missing query is rejected with a validation error', async () => {
        const res = await authedRequest(ctx.alice.user.sessionToken, `/search/${ctx.alice.user.id}`);
        expect(res.status).toBe(422);
    });

    test('a punctuation-only query does not error', async () => {
        expect((await search(`q=${encodeURIComponent('!@#$%')}`)).mail).toEqual([]);
    });

    test('mailbox param scopes search to that mailbox only', async () => {
        await deliverMail('Splorbified inbox mail');
        expect((await search('q=splorbified&mailbox=Sent')).mail).toEqual([]);
        expect((await search('q=splorbified')).mail.map((h) => h.subject)).toContain('Splorbified inbox mail');
    });

    test('a query longer than 256 characters is rejected with a validation error', async () => {
        const longQ = 'a'.repeat(257);
        const res = await authedRequest(ctx.alice.user.sessionToken, `/search/${ctx.alice.user.id}?q=${longQ}`);
        expect(res.status).toBe(422);
    });

    test('mailbox=Inbox and mailbox=inbox both scope search to the inbox bucket', async () => {
        await deliverMail('Quorbifax inbox normalise test');

        const upper = await search('q=quorbifax&mailbox=Inbox');
        expect(upper.mail.map((h) => h.subject)).toContain('Quorbifax inbox normalise test');

        const lower = await search('q=quorbifax&mailbox=inbox');
        const hit = findOrFail(lower.mail, (h) => h.subject === 'Quorbifax inbox normalise test');
        // The inbox has one name on the wire, the one IMAP gives it.
        expect(hit.mailbox).toBe('INBOX');
    });

    test('mailbox=trash (any case) reaches the Trash bucket', async () => {
        await deliverMail('Crinkmore trash case test');
        const home = await getHome(ctx.alice.user.id);
        const hit = findOrFail(
            home.mail.search({ q: 'crinkmore', limit: 20 }),
            (h) => h.subject === 'Crinkmore trash case test',
        );

        expect((await moveMessages(ctx.alice.user.sessionToken, ctx.alice.user.id, [hit.id], 'Trash')).status).toBe(
            200,
        );

        for (const mailbox of ['Trash', 'trash']) {
            const data = await search(`q=crinkmore&mailbox=${mailbox}`);
            expect(data.mail.some((h) => h.id === hit.id)).toBe(true);
        }
    });

    test('?from= forwards a sender filter to mail search', async () => {
        await deliverMail('endpointfrom unique subject');
        await deliver(['From: other@example.com', 'To: alice@test.eigen.is', 'Subject: endpointfrom another subject']);

        const data = await search(`q=endpointfrom&from=${encodeURIComponent('sender@example.com')}`);
        expect(new Set(data.mail.map((h) => h.subject))).toEqual(new Set(['endpointfrom unique subject']));
    });

    test('?to= forwards a recipient filter to mail search', async () => {
        await deliver([
            'From: sender@example.com',
            'To: "Fred Tofilter" <fred.tofilter@example.com>',
            'Subject: endpointto fred subject',
        ]);
        await deliver(['From: sender@example.com', 'To: alice@test.eigen.is', 'Subject: endpointto other subject']);

        const data = await search(`q=endpointto&to=${encodeURIComponent('fred.tofilter@example.com')}`);
        expect(new Set(data.mail.map((h) => h.subject))).toEqual(new Set(['endpointto fred subject']));
    });

    test('?from= with sources=calendar still returns an empty mail array (mail filters ignored when mail is excluded)', async () => {
        await deliverMail('endpointexcluded unique subject');
        const data = await search(
            `q=endpointexcluded&from=${encodeURIComponent('sender@example.com')}&sources=calendar`,
        );
        expect(data.mail).toEqual([]);
    });

    test('?from= longer than 256 characters is rejected with a validation error', async () => {
        const longFrom = 'a'.repeat(257);
        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/search/${ctx.alice.user.id}?q=anything&from=${encodeURIComponent(longFrom)}`,
        );
        expect(res.status).toBe(422);
    });
});

describe('Mail search by date and attachment', () => {
    let ctx: TestContext;
    const BOX = 'Dated';
    const DEC_1 = Date.UTC(2020, 11, 1) / 1000;
    const JAN_1 = Date.UTC(2021, 0, 1) / 1000;

    // Received on the seconds around both ends of December, each with a Date header that says otherwise.
    beforeAll(async () => {
        ctx = await getTestContext();
        const { id: ownerId, sessionToken } = ctx.alice.user;
        // Boots the home first: a Maildir that already exists gets no standard folders.
        expect((await authedRequest(sessionToken, `/home/${ownerId}/size`)).status).toBe(200);
        seedMaildirFolder(ownerId, BOX);
        const seed = (subject: string, receivedAt: number, eml = makeEml(subject)) =>
            utimesSync(seedMaildirFile(ownerId, BOX, `dated.${receivedAt}`, eml), receivedAt, receivedAt);
        seed('November report', DEC_1 - 1);
        seed('First of December', DEC_1);
        seed(
            'December report',
            JAN_1 - 1,
            makeEml('December report')
                .replace('text/plain; charset=utf-8', 'multipart/mixed; boundary="b"')
                .replace(
                    'Body of December report',
                    '--b\r\nContent-Type: text/plain\r\n\r\nSee the file\r\n--b\r\nContent-Type: application/pdf\r\nContent-Disposition: attachment; filename="report.pdf"\r\n\r\nPDF\r\n--b--',
                ),
        );
        seed('New year', JAN_1);
        for (const hidden of ['Trash', 'Junk']) {
            const file = seedMaildirFile(ownerId, hidden, `dated.${hidden}`, makeEml(`December in ${hidden}`));
            utimesSync(file, DEC_1, DEC_1);
        }
        // Opening a folder indexes what was dropped into it.
        for (const box of [BOX, 'Trash', 'Junk']) {
            const { emails } = await assertJson<{ emails: unknown[] }>(
                await authedRequest(sessionToken, `/mail/${ownerId}/mailbox/${box}`),
            );
            expect(emails.length).toBeGreaterThan(0);
        }
    });

    test.each([
        [
            'after= takes mail from that second on, newest first',
            `q=&after=${DEC_1}&before=${JAN_1}`,
            ['December report', 'First of December'],
        ],
        ['before= leaves out that second', `q=&before=${DEC_1}`, ['November report']],
        ['a word narrows the range', `q=report&after=${DEC_1}`, ['December report']],
        ['hasAttachment= finds the message with a file', 'q=&hasAttachment=true', ['December report']],
        ['every filter must match', `q=&hasAttachment=true&before=${DEC_1}`, []],
    ])('%s', async (_, query, subjects) => {
        const { user } = ctx.alice;
        const { mail } = await assertJson<SearchResponse>(
            await authedRequest(user.sessionToken, `/search/${user.id}?sources=mail&mailbox=${BOX}&${query}`),
        );
        expect(mail.map((h) => h.subject)).toEqual(subjects);
    });

    test('a word keeps the newest hits when more match than fit', async () => {
        const { user } = ctx.alice;
        const box = 'Newest';
        seedMaildirFolder(user.id, box);
        const seed = (subject: string, receivedAt: number) =>
            utimesSync(seedMaildirFile(user.id, box, `newest.${receivedAt}`, makeEml(subject)), receivedAt, receivedAt);
        seed('Invoice invoice invoice', JAN_1 + 1);
        seed('A long subject that names the invoice once', JAN_1 + 2);
        seed('Another long subject that names the invoice once', JAN_1 + 3);
        expect((await authedRequest(user.sessionToken, `/mail/${user.id}/mailbox/${box}`)).status).toBe(200);
        const { mail } = await assertJson<SearchResponse>(
            await authedRequest(user.sessionToken, `/search/${user.id}?sources=mail&mailbox=${box}&q=invoice&limit=2`),
        );
        expect(mail.map((h) => h.subject)).toEqual([
            'Another long subject that names the invoice once',
            'A long subject that names the invoice once',
        ]);
    });

    test('a date alone searches every folder but Trash and Spam', async () => {
        const { user } = ctx.alice;
        const { mail } = await assertJson<SearchResponse>(
            await authedRequest(user.sessionToken, `/search/${user.id}?sources=mail&q=&after=${DEC_1}&before=${JAN_1}`),
        );
        expect(mail.map((h) => h.subject)).toEqual(['December report', 'First of December']);
    });

    test('a folder with a comma in its name is searched', async () => {
        const { id: ownerId, sessionToken } = ctx.alice.user;
        const box = encodeURIComponent('Bills, 2020');
        seedMaildirFolder(ownerId, 'Bills, 2020');
        seedMaildirFile(ownerId, 'Bills, 2020', 'bill.1', makeEml('Water bill'));
        expect((await authedRequest(sessionToken, `/mail/${ownerId}/mailbox/${box}`)).status).toBe(200);
        const { mail } = await assertJson<SearchResponse>(
            await authedRequest(sessionToken, `/search/${ownerId}?sources=mail&q=water&mailbox=${box}`),
        );
        expect(mail.map((h) => h.subject)).toEqual(['Water bill']);
    });

    test('a date that is no number is refused', async () => {
        const { user } = ctx.alice;
        const res = await authedRequest(user.sessionToken, `/search/${user.id}?q=&after=2020-12-01`);
        expect(res.status).toBe(422);
    });
});

describe('Drive search', () => {
    let ctx: TestContext;
    let mountId: string;
    let rootId: string;
    let home: Awaited<ReturnType<typeof getHome>>;

    beforeAll(async () => {
        ctx = await getTestContext();
        mountId = await firstMountId(ctx.alice.user.sessionToken, ctx.alice.user.id);
        const root = await driveGet(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root');
        rootId = root.id;
        home = await getHome(ctx.alice.user.id);
    });

    // A run-unique suffix, so a rerun of the file meets no sibling of the same name.
    const unique = (name: string) => `${name} ${crypto.randomUUID().slice(0, 8)}`;

    async function createFolder(folderName: string): Promise<string> {
        const folder = await drivePost<{ id: string }>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${rootId}`,
            { folderName: unique(folderName) },
        );
        return folder.id;
    }

    test('paths_fts virtual table stays in sync with paths', async () => {
        await createFolder('ftsschemaprobe folder');

        const raw = new Database(`${home.homeDir}/mounts/${mountId}/metadata.db`, { readonly: true });
        try {
            const tbl = raw
                .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type='table' AND name='paths_fts'")
                .get();
            expect(tbl).toEqual({ name: 'paths_fts' });

            const counts = present(
                raw
                    .query<{ total: number; indexed: number }, []>(
                        'SELECT (SELECT COUNT(*) FROM paths) AS total, (SELECT COUNT(*) FROM paths_fts) AS indexed',
                    )
                    .get(),
                'the row counts',
            );
            expect(counts.total).toBeGreaterThan(0);
            expect(counts.indexed).toBe(counts.total);
        } finally {
            raw.close();
        }
    });

    test('a created folder is found by Drive.search', async () => {
        const id = await createFolder('zorptastic search folder');
        expect(home.drive.search({ q: 'zorptastic', limit: 20 }).some((h) => h.path.id === id)).toBe(true);
    });

    test('an uploaded file is found by Drive.search', async () => {
        const file = new File([new Uint8Array([1, 2, 3])], 'glompy-report.txt', { type: 'text/plain' });
        const uploaded = await driveUpload(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, rootId, file);
        expect(home.drive.search({ q: 'glompy', limit: 20 }).some((h) => h.path.id === uploaded.id)).toBe(true);
    });

    test('renaming a folder removes the old name and indexes the new one', async () => {
        const id = await createFolder('frobnicate before');
        expect(home.drive.search({ q: 'frobnicate', limit: 20 }).some((h) => h.path.id === id)).toBe(true);

        await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${id}/rename`, {
            newName: unique('snorkblat after'),
        });

        expect(home.drive.search({ q: 'frobnicate', limit: 20 })).toEqual([]);
        expect(home.drive.search({ q: 'snorkblat', limit: 20 }).some((h) => h.path.id === id)).toBe(true);
    });

    test('trashing a folder removes it from search', async () => {
        const id = await createFolder('crinklepuff trash candidate');
        expect(home.drive.search({ q: 'crinklepuff', limit: 20 }).some((h) => h.path.id === id)).toBe(true);

        await driveTrash(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, [id]);

        expect(home.drive.search({ q: 'crinklepuff', limit: 20 })).toEqual([]);
    });

    test('the root folder is not returned as a result', async () => {
        const root = present(await home.drive.getRootFolder(mountId), 'the root folder');
        expect(home.drive.search({ q: root.name, limit: 20 }).some((h) => h.path.id === root.id)).toBe(false);
    });

    test('a punctuation-only query returns no results', () => {
        expect(home.drive.search({ q: '!@#$%', limit: 20 })).toEqual([]);
    });

    test('files inside an eigendoc container are excluded from search', async () => {
        const container = await home.drive.create(mountId, rootId, unique('zonkblat container'), 'doc', home.user);
        const mount = findOrFail(home.drive.getMounts(), (m) => m.id === mountId);
        await mount.touchFile(container.id, 'zonkblat-internal.dat', 'application/octet-stream');

        // The container itself is searchable by its own name…
        expect(home.drive.search({ q: 'zonkblat container', limit: 20 }).some((h) => h.path.id === container.id)).toBe(
            true,
        );

        // …but its internal file row is hidden — search by the internal's unique name
        // returns nothing, even though the row exists in the paths table.
        expect(home.drive.search({ q: 'zonkblat-internal', limit: 20 })).toEqual([]);
    });

    test('GET /search returns a created folder under file', async () => {
        const id = await createFolder('flibbertigibbet endpoint folder');
        const res = await authedRequest(ctx.alice.user.sessionToken, `/search/${ctx.alice.user.id}?q=flibbertigibbet`);
        const data = await assertJson<SearchResponse>(res);
        expect(data.file.some((h) => h.id === id)).toBe(true);
    });

    test('sources=file searches drive; sources=mail returns an empty file array', async () => {
        const id = await createFolder('splorbified sources folder');

        const fileRes = await authedRequest(
            ctx.alice.user.sessionToken,
            `/search/${ctx.alice.user.id}?q=splorbified&sources=file`,
        );
        const fileData = await assertJson<SearchResponse>(fileRes);
        expect(fileData.file.some((h) => h.id === id)).toBe(true);

        const mailRes = await authedRequest(
            ctx.alice.user.sessionToken,
            `/search/${ctx.alice.user.id}?q=splorbified&sources=mail`,
        );
        const mailData = await assertJson<SearchResponse>(mailRes);
        expect(mailData.file).toEqual([]);
    });

    // FTS5 reads a bare AND, OR, NOT or NEAR as an operator, so a query made of them fails unless each word is quoted.
    test('a query of FTS operator words finds mail and files holding them', async () => {
        await deliverMail('Zorblax plans and notes');
        const id = await createFolder('zorblax plans and notes');

        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/search/${ctx.alice.user.id}?q=AND%20NOT%20zorblax`,
        );
        const data = await assertJson<SearchResponse>(res);
        expect(data.mail.map((h) => h.subject)).toContain('Zorblax plans and notes');
        expect(data.file.map((h) => h.id)).toContain(id);
    });

    test('default (no sources) returns both mail and file arrays', async () => {
        await deliverMail('Wibblequix default sources mail');
        const id = await createFolder('wibblequix default sources folder');

        const res = await authedRequest(ctx.alice.user.sessionToken, `/search/${ctx.alice.user.id}?q=wibblequix`);
        const data = await assertJson<SearchResponse>(res);
        expect(data.mail.map((h) => h.subject)).toContain('Wibblequix default sources mail');
        expect(data.file.some((h) => h.id === id)).toBe(true);
    });
});
