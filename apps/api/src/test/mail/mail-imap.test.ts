import { beforeAll, describe, expect, test } from 'bun:test';
import {
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    renameSync,
    rmSync,
    unlinkSync,
    writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { MAILBOX_DRAFTS, MAILBOX_INBOX, MAILBOX_SENT, STANDARD_MAILBOXES } from '@workspace/lib/constants/mailboxes';
import type { EmailSummary, MaildirMailbox } from '@workspace/lib/types/mail';
import { evictHome, getHome } from '../../lib/home';
import {
    buildMaildirFilename,
    createUniqueMessageId,
    emailFlagsOf,
    filenameWithFlags,
    getMailIDfromFileName,
    parseFlagsFromFilename,
} from '../../lib/mail/mailutils';
import {
    boxDir,
    fileNameOf,
    mailboxRows,
    maildirOf,
    makeEml,
    moveMessages,
    seedMaildirFile,
    setMessageFlags,
} from '../mail-test-helpers';
import type { TestContext } from '../setup';
import { assertJson, authedRequest, createTestUser, getTestContext } from '../setup';
import { eventually, findOrFail } from '../wait-test-helpers';

const curDir = (userId: string, mailbox: string) => join(boxDir(userId, mailbox), 'cur');
const newDir = (userId: string, mailbox: string) => join(boxDir(userId, mailbox), 'new');
const testEml = (subject: string, from?: string) => makeEml(subject, { from, to: 'alice@test.eigen.is' });

// EML with a raw ISO-8859-1 'é' (0xE9) body byte — invalid UTF-8, so a TextDecoder/`.text()`
// round-trip would replace it with U+FFFD (0xEF 0xBF 0xBD) and inflate the byte count.
function makeRawNonUtf8Eml(subject: string, to: string, marker: string): Buffer {
    const headers = [
        'From: sender@example.com',
        `To: ${to}`,
        `Subject: ${subject}`,
        `Date: ${new Date().toUTCString()}`,
        `Message-ID: <${marker}@test>`,
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=iso-8859-1',
        'Content-Transfer-Encoding: 8bit',
    ].join('\r\n');
    return Buffer.concat([
        Buffer.from(`${headers}\r\n\r\n`, 'ascii'),
        Buffer.from([0x43, 0x61, 0x66, 0xe9]), // "Caf" + ISO-8859-1 é
        Buffer.from('\r\n', 'ascii'),
    ]);
}

describe('Maildir Utility Functions', () => {
    test('createUniqueMessageId produces Maildir-compatible format', () => {
        const id = createUniqueMessageId();
        expect(id).toMatch(/^\d+\.M\d+P\d+Q\d+\./);
        expect(id).not.toContain('.eml');

        const id2 = createUniqueMessageId();
        expect(id).not.toBe(id2);
    });

    test('getMailIDfromFileName strips flags and size hint', () => {
        expect(getMailIDfromFileName('1709234567.M412345P9876.host,S=4523:2,RS')).toBe('1709234567.M412345P9876.host');
        expect(getMailIDfromFileName('1709234567.M412345P9876.host:2,S')).toBe('1709234567.M412345P9876.host');
        expect(getMailIDfromFileName('1709234567.M412345P9876.host')).toBe('1709234567.M412345P9876.host');
        expect(getMailIDfromFileName('abc,S=100:2,DS')).toBe('abc');
        expect(getMailIDfromFileName('abc,M=stamp,S=100:2,DS')).toBe('abc');
    });

    test('parseFlagsFromFilename extracts all standard flags', () => {
        const flags = parseFlagsFromFilename('msg:2,DFPRST');
        expect(flags.seen).toBe(true);
        expect(flags.replied).toBe(true);
        expect(flags.flagged).toBe(true);
        expect(flags.draft).toBe(true);
        expect(flags.trashed).toBe(true);
        expect(flags.forwarded).toBe(true);
    });

    test('parseFlagsFromFilename returns false for absent flags', () => {
        const flags = parseFlagsFromFilename('msg:2,');
        expect(flags.seen).toBe(false);
        expect(flags.replied).toBe(false);
        expect(flags.flagged).toBe(false);
    });

    test('parseFlagsFromFilename handles no colon', () => {
        const flags = parseFlagsFromFilename('msgwithoutflags');
        expect(flags.seen).toBe(false);
    });

    test('buildMaildirFilename produces sorted flags', () => {
        const filename = buildMaildirFilename('unique123', { seen: true, draft: true, flagged: true }, 500);
        expect(filename).toBe('unique123,S=500:2,DFS');
    });

    test('buildMaildirFilename with no flags', () => {
        const filename = buildMaildirFilename('unique123', {}, 100);
        expect(filename).toBe('unique123,S=100:2,');
    });

    test('filenameWithFlags preserves Dovecot keyword flags', () => {
        // lowercase 'ab' are Dovecot custom keywords
        expect(filenameWithFlags('msg:2,Sab', { replied: true })).toBe('msg:2,RSab');
    });

    test('filenameWithFlags removes standard flag', () => {
        expect(filenameWithFlags('msg:2,RS', { seen: false })).toBe('msg:2,R');
    });

    test('emailFlagsOf reads the flags a filename carries', () => {
        expect(emailFlagsOf('msg,S=100:2,DFS')).toEqual({
            isRead: true,
            isFlagged: true,
            isDraft: true,
            isReplied: false,
        });
    });
});

describe('IMAP/Dovecot Maildir Compatibility', () => {
    let ctx: TestContext;
    let charlieId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        charlieId = ctx.charlie.user.id;
        // Builds Charlie's Maildir before tests write files. Nobody lists his mailboxes or opens a tab for him, so no
        // folder of his has a watcher, whose event macOS can drop under load.
        await authedRequest(ctx.charlie.user.sessionToken, `/mail/${charlieId}/mailbox/inbox`);
    });

    // A listing of a folder without a watcher starts the sync that picks up a file Dovecot changed, and the next
    // listing shows it.
    function pollList(box: string, predicate: (rows: EmailSummary[]) => boolean): Promise<EmailSummary[]> {
        return eventually(
            async () => {
                const rows = await mailboxRows(
                    await authedRequest(ctx.charlie.user.sessionToken, `/mail/${charlieId}/mailbox/${box}`),
                );
                return predicate(rows) ? rows : undefined;
            },
            `the ${box} listing`,
            10_000,
        );
    }

    // -- Mailbox structure --

    // Bob's, since a mailbox list gives every standard folder its watcher.
    test('standard mailboxes use canonical case', async () => {
        const res = await authedRequest(ctx.bob.user.sessionToken, `/mail/${ctx.bob.user.id}/mailboxes`);
        const data = await assertJson<MaildirMailbox[]>(res);

        const names = data.map((m) => m.path);
        expect(names).toContain('INBOX');
        expect(names).toContain('Sent');
        expect(names).toContain('Drafts');
        expect(names).toContain('Trash');
        expect(names).toContain('Junk');
        expect(names).toContain('Archive');
        expect(names).not.toContain('Spam');
    });

    test('mailbox directories use dot-prefix with canonical case', () => {
        const maildir = maildirOf(charlieId);
        const entries = readdirSync(maildir);
        expect(entries).toContain('.Sent');
        expect(entries).toContain('.Drafts');
        expect(entries).toContain('.Trash');
        expect(entries).toContain('.Junk');
        expect(entries).toContain('.Archive');
        expect(entries).not.toContain('.sent');
        expect(entries).not.toContain('.spam');
    });

    test('maildirfolder marker exists in subfolders', () => {
        const maildir = maildirOf(charlieId);
        for (const folder of ['Sent', 'Drafts', 'Trash', 'Junk', 'Archive']) {
            const marker = join(maildir, `.${folder}`, 'maildirfolder');
            expect(() => readFileSync(marker)).not.toThrow();
        }
    });

    // Dovecot subscribes a client to the standard folders itself, so Eigen writes the file only for a folder it makes,
    // renames or deletes, and a standard folder made again at the open leaves what the client chose.
    test('the standard folders made again at an open leave the subscriptions file alone', async () => {
        const subscriptions = join(maildirOf(charlieId), 'subscriptions');
        expect(existsSync(subscriptions)).toBe(false);
        writeFileSync(subscriptions, 'V\t2\n\nProjects\n');
        rmSync(boxDir(charlieId, MAILBOX_SENT), { recursive: true });
        await evictHome(charlieId);
        await getHome(charlieId);
        expect(readFileSync(subscriptions, 'utf-8')).toBe('V\t2\n\nProjects\n');
    });

    // -- Filename format --

    test('delivered messages use Maildir filename format', async () => {
        const eml = testEml('Filename Format Test');
        // Deliver via public endpoint
        const res = await ctx.app.handle(
            new Request(`http://localhost/mail/deliver/${ctx.charlie.user.email}`, {
                method: 'POST',
                headers: { 'Content-Type': 'message/rfc822' },
                body: new TextEncoder().encode(eml).buffer,
            }),
        );
        expect(res.status).toBe(200);

        // Check files in cur/
        const files = readdirSync(curDir(charlieId, MAILBOX_INBOX));
        const newFile = findOrFail(files, (f) => !f.endsWith('.eml') && f.includes(':2,'));
        expect(newFile).toMatch(/^\d+\.M\d+P\d+Q\d+\..+,S=\d+:2,/);
    });

    // -- Draft delivery --

    test('drafts are delivered to cur/ with D and S flags', async () => {
        const res = await authedRequest(ctx.charlie.user.sessionToken, `/mail/${charlieId}/message/draft`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mail: { subject: 'Draft Flag Test', text: 'draft body' } }),
        });
        const data = await assertJson<EmailSummary>(res);

        expect(data.isDraft).toBe(true);
        expect(data.isRead).toBe(true);
        expect(fileNameOf(charlieId, MAILBOX_DRAFTS, data.id)).toMatch(/:2,DS$/);
    });

    // -- Flag operations --

    test('marking a message unread renames its file without the S flag', async () => {
        const draftRes = await authedRequest(ctx.charlie.user.sessionToken, `/mail/${charlieId}/message/draft`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mail: { subject: 'Read Flag Test', text: 'body' } }),
        });
        const draft = await assertJson<EmailSummary>(draftRes);

        // Mark as unread (remove S flag)
        await setMessageFlags(ctx.charlie.user.sessionToken, charlieId, [draft.id], { read: false });

        // Verify file on disk
        const files = readdirSync(curDir(charlieId, 'Drafts'));
        const file = findOrFail(files, (f) => f.startsWith(draft.id));
        const flags = parseFlagsFromFilename(file);
        expect(flags.seen).toBe(false);
        expect(flags.draft).toBe(true);
    });

    test('flagging a message renames its file with the F flag', async () => {
        const draftRes = await authedRequest(ctx.charlie.user.sessionToken, `/mail/${charlieId}/message/draft`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mail: { subject: 'Flagged Test', text: 'body' } }),
        });
        const draft = await assertJson<EmailSummary>(draftRes);

        // Set flagged
        const res = await setMessageFlags(ctx.charlie.user.sessionToken, charlieId, [draft.id], { flagged: true });
        expect(res.status).toBe(200);

        // Verify file on disk has F flag
        const files = readdirSync(curDir(charlieId, 'Drafts'));
        const file = findOrFail(files, (f) => f.startsWith(draft.id));
        const flags = parseFlagsFromFilename(file);
        expect(flags.flagged).toBe(true);

        // Verify via API
        const getRes = await authedRequest(ctx.charlie.user.sessionToken, `/mail/${charlieId}/message/${draft.id}`);
        const msg = await assertJson<EmailSummary>(getRes);
        expect(msg.isFlagged).toBe(true);
    });

    // -- Simulated Dovecot: external file changes --

    test('sync detects new message placed in cur/ by Dovecot', async () => {
        const eml = testEml('Dovecot Delivered', 'dovecot@example.com');
        const uniqueId = `9999999.M0P1Q0.dovecot-test-${Date.now()}`;
        const size = Buffer.byteLength(eml, 'utf-8');
        const filename = `${uniqueId},S=${size}:2,S`;

        // Simulate Dovecot placing a file directly in cur/
        writeFileSync(join(curDir(charlieId, MAILBOX_INBOX), filename), eml);

        // Background sync reconciles it eventually — poll until it shows up.
        const messages = await pollList('inbox', (rows) => rows.some((m) => m.id === uniqueId));

        const found = findOrFail(messages, (m) => m.id === uniqueId);
        expect(found.subject).toBe('Dovecot Delivered');
        expect(found.fromShort).toContain('dovecot@example.com');
        expect(found.isRead).toBe(true);
    });

    test('sync detects new message placed in new/ (standalone mode)', async () => {
        const eml = testEml('Standalone New');
        const uniqueId = `9999998.M0P1Q1.standalone-test-${Date.now()}`;
        const size = Buffer.byteLength(eml, 'utf-8');
        const filename = `${uniqueId},S=${size}`;

        // Place in new/ (no :2, suffix — raw delivery)
        writeFileSync(join(newDir(charlieId, MAILBOX_INBOX), filename), eml);

        // Background sync reconciles it eventually — poll until it shows up.
        const messages = await pollList('inbox', (rows) => rows.some((m) => m.id === uniqueId));

        const found = findOrFail(messages, (m) => m.id === uniqueId);
        expect(found.subject).toBe('Standalone New');
        expect(found.isRead).toBe(false);
    });

    test('sync detects flag changes made by Dovecot', async () => {
        // Create a draft via API (has :2,DS flags)
        const draftRes = await authedRequest(ctx.charlie.user.sessionToken, `/mail/${charlieId}/message/draft`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mail: { subject: 'Flag Change Test', text: 'body' } }),
        });
        const draft = await assertJson<EmailSummary>(draftRes);

        // Find the file on disk
        const draftsDir = curDir(charlieId, 'Drafts');
        const files = readdirSync(draftsDir);
        const originalFile = findOrFail(files, (f) => f.startsWith(draft.id));

        // Simulate Dovecot renaming the file to add R (Replied) and F (Flagged) flags
        const uniqueWithSize = originalFile.split(':')[0];
        const newFilename = `${uniqueWithSize}:2,DFRS`;
        renameSync(join(draftsDir, originalFile), join(draftsDir, newFilename));

        // Poll until the background sync picks up the renamed flags, THEN read the message — this
        // waits out the transient 500 window where the DB still points at the pre-rename filename.
        await pollList('Drafts', (rows) => rows.some((m) => m.id === draft.id && m.isFlagged && m.isReplied));

        // Verify flags updated in DB
        const getRes = await authedRequest(ctx.charlie.user.sessionToken, `/mail/${charlieId}/message/${draft.id}`);
        const msg = await assertJson<EmailSummary>(getRes);
        expect(msg.isReplied).toBe(true);
        expect(msg.isFlagged).toBe(true);
        expect(msg.isRead).toBe(true);
        expect(msg.isDraft).toBe(true);
    });

    test('sync detects message deleted by Dovecot (expunge)', async () => {
        const draftRes = await authedRequest(ctx.charlie.user.sessionToken, `/mail/${charlieId}/message/draft`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mail: { subject: 'Will Be Expunged', text: 'bye' } }),
        });
        const draft = await assertJson<EmailSummary>(draftRes);

        // Verify it exists
        const beforeRes = await authedRequest(ctx.charlie.user.sessionToken, `/mail/${charlieId}/message/${draft.id}`);
        expect(beforeRes.status).toBe(200);

        // Simulate Dovecot expunging (deleting the file)
        const draftsDir = curDir(charlieId, 'Drafts');
        const files = readdirSync(draftsDir);
        const draftFile = findOrFail(files, (f) => f.startsWith(draft.id));
        unlinkSync(join(draftsDir, draftFile));

        // Poll until the background sync removes the stale DB row — only then is the message GET
        // a clean 404, not the transient 500 mid-reconcile.
        await pollList('Drafts', (rows) => !rows.some((m) => m.id === draft.id));

        // Message should be gone
        const afterRes = await authedRequest(ctx.charlie.user.sessionToken, `/mail/${charlieId}/message/${draft.id}`);
        expect(afterRes.status).toBe(404);
    });

    test('sync detects message moved between mailboxes by Dovecot', async () => {
        // Deliver a message to inbox
        const eml = testEml('Dovecot Move Test');
        const uniqueId = `9999997.M0P1Q2.move-test-${Date.now()}`;
        const size = Buffer.byteLength(eml, 'utf-8');
        const filename = `${uniqueId},S=${size}:2,S`;

        writeFileSync(join(curDir(charlieId, MAILBOX_INBOX), filename), eml);

        // Poll inbox until the background sync indexes it, so it's in DB before we read it.
        await pollList('inbox', (rows) => rows.some((m) => m.id === uniqueId));

        // Verify it's there
        const getRes = await authedRequest(ctx.charlie.user.sessionToken, `/mail/${charlieId}/message/${uniqueId}`);
        expect(getRes.status).toBe(200);

        // Simulate Dovecot IMAP MOVE: delete from inbox cur/, place in Archive cur/
        unlinkSync(join(curDir(charlieId, MAILBOX_INBOX), filename));
        writeFileSync(join(curDir(charlieId, 'Archive'), filename), eml);

        // Poll both mailboxes until the move is reconciled: gone from inbox, present in Archive.
        await pollList('inbox', (rows) => !rows.some((m) => m.id === uniqueId));
        const archiveMessages = await pollList('Archive', (rows) => rows.some((m) => m.id === uniqueId));

        // Present in archive
        const inArchive = findOrFail(archiveMessages, (m) => m.id === uniqueId);
        expect(inArchive.mailbox).toBe('Archive');
    });

    test('sync preserves Dovecot custom keyword flags (lowercase)', async () => {
        const eml = testEml('Keyword Flags Test');
        const uniqueId = `9999996.M0P1Q3.keyword-test-${Date.now()}`;
        const size = Buffer.byteLength(eml, 'utf-8');
        // Dovecot adds lowercase keyword flags 'ab' alongside standard flags
        const filename = `${uniqueId},S=${size}:2,Sab`;

        writeFileSync(join(curDir(charlieId, MAILBOX_INBOX), filename), eml);

        // Poll until the background sync indexes it.
        const messages = await pollList('inbox', (rows) => rows.some((m) => m.id === uniqueId));

        // Message is seen (S flag), but Eigen preserves the 'ab' keyword flags
        const found = findOrFail(messages, (m) => m.id === uniqueId);
        expect(found.isRead).toBe(true);

        // Now toggle read off via API — should produce :2,ab (preserving keywords)
        await setMessageFlags(ctx.charlie.user.sessionToken, charlieId, [uniqueId], { read: false });

        const files = readdirSync(curDir(charlieId, MAILBOX_INBOX));
        const renamedFile = findOrFail(files, (f) => f.startsWith(uniqueId));
        // Should have keyword flags but no S
        expect(renamedFile).toMatch(/:2,ab$/);
    });

    // -- Case-insensitive mailbox lookup --

    test('mailboxGet normalizes lowercase mailbox names', async () => {
        // API receives "sent" from frontend URL but should map to "Sent"
        const id = `${Date.now()}.lowercase`;
        seedMaildirFile(charlieId, MAILBOX_SENT, id, testEml('Filed in Sent'));
        const rows = await pollList('sent', (listed) => listed.some((message) => message.id === id));
        expect(findOrFail(rows, (message) => message.id === id).mailbox).toBe(MAILBOX_SENT);
    });

    test('mailboxGet normalizes inbox variants', async () => {
        const rows = await mailboxRows(
            await authedRequest(ctx.charlie.user.sessionToken, `/mail/${charlieId}/mailbox/INBOX`),
        );
        expect(rows.length).toBeGreaterThan(0);
        expect(new Set(rows.map((message) => message.mailbox))).toEqual(new Set([MAILBOX_INBOX]));
    });

    // -- Move preserves flags --

    test('message move preserves flags in filename', async () => {
        // Create a draft and flag it
        const draftRes = await authedRequest(ctx.charlie.user.sessionToken, `/mail/${charlieId}/message/draft`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mail: { subject: 'Move Flags', text: 'body' } }),
        });
        const draft = await assertJson<EmailSummary>(draftRes);

        await setMessageFlags(ctx.charlie.user.sessionToken, charlieId, [draft.id], { flagged: true });

        // Move to Archive
        await moveMessages(ctx.charlie.user.sessionToken, charlieId, [draft.id], 'Archive');

        // Check file in Archive cur/
        const files = readdirSync(curDir(charlieId, 'Archive'));
        const movedFile = findOrFail(files, (f) => f.startsWith(draft.id));
        const flags = parseFlagsFromFilename(movedFile);
        expect(flags.flagged).toBe(true);
        expect(flags.draft).toBe(true);
        expect(flags.seen).toBe(true);
    });

    // -- Atomic delivery --

    test('a delivery goes through tmp into cur', async () => {
        const eml = testEml('Atomic Delivery');
        const res = await ctx.app.handle(
            new Request(`http://localhost/mail/deliver/${ctx.charlie.user.email}`, {
                method: 'POST',
                headers: { 'Content-Type': 'message/rfc822' },
                body: new TextEncoder().encode(eml).buffer,
            }),
        );
        expect(res.status).toBe(200);

        // Eigen knows a delivery's flags, so it skips new/ as a draft save does
        const newFiles = readdirSync(newDir(charlieId, MAILBOX_INBOX));
        const curFiles = readdirSync(curDir(charlieId, MAILBOX_INBOX));
        const tmpDir = join(maildirOf(charlieId), 'tmp');
        const tmpFiles = readdirSync(tmpDir);

        expect(tmpFiles.filter((f) => !f.startsWith('.')).length).toBe(0);
        expect(newFiles.filter((f) => f.includes('Atomic')).length).toBe(0);
        // cur should have the file
        expect(curFiles.some((f) => f.includes(':2,'))).toBe(true);
    });

    test('inbound non-UTF-8 mail is written to disk byte-for-byte', async () => {
        const marker = `latin1-${crypto.randomUUID()}`;
        const rawEml = makeRawNonUtf8Eml('Latin-1 body', ctx.charlie.user.email, marker);

        const res = await ctx.app.handle(
            new Request(`http://localhost/mail/deliver/${ctx.charlie.user.email}`, {
                method: 'POST',
                headers: { 'Content-Type': 'message/rfc822' },
                body: new Uint8Array(rawEml),
            }),
        );
        expect(res.status).toBe(200);

        const dir = curDir(charlieId, MAILBOX_INBOX);
        const deliveredFile = findOrFail(readdirSync(dir), (f) => readFileSync(join(dir, f)).includes(marker));
        const onDisk = readFileSync(join(dir, deliveredFile));

        // Byte-identical to what arrived — a UTF-8 round-trip would replace 0xE9 with U+FFFD.
        expect(Buffer.compare(onDisk, rawEml)).toBe(0);
        expect(onDisk.includes(0xe9)).toBe(true);

        // Size hint reflects the real byte count, not a mangled string length.
        const size = Number(deliveredFile.match(/,S=(\d+)/)?.[1]);
        expect(size).toBe(rawEml.byteLength);
    });
});

// Dovecot makes a folder only once a mail app uses it, and a mail app can delete one, so an open makes what is missing.
describe('A home opens on a Maildir a mail app made or changed', () => {
    const SUBDIRS = ['cur', 'new', 'tmp'];
    const missingIn = (ownerId: string) =>
        STANDARD_MAILBOXES.flatMap((mailbox) => SUBDIRS.map((subdir) => join(boxDir(ownerId, mailbox), subdir))).filter(
            (dir) => !existsSync(dir),
        );
    const freshUser = (name: string) =>
        createTestUser(`${name}-${crypto.randomUUID().slice(0, 8)}@test.eigen.is`, 'testpassword123', name);

    beforeAll(async () => {
        await getTestContext();
    });

    test('a mail app that came first leaves no folder missing, and a sent mail lands in Sent', async () => {
        const user = await freshUser('imap-first');
        // As Dovecot leaves them: a root with only its index, and a folder without its cur/.
        mkdirSync(join(maildirOf(user.id), '.Archive'), { recursive: true });
        writeFileSync(join(maildirOf(user.id), 'dovecot.list.index.log'), '');

        const boxes = await assertJson<MaildirMailbox[]>(
            await authedRequest(user.sessionToken, `/mail/${user.id}/mailboxes`),
        );
        expect(boxes.map((box) => box.path)).toEqual([...STANDARD_MAILBOXES]);
        expect(missingIn(user.id)).toEqual([]);

        const sent = await authedRequest(user.sessionToken, `/mail/${user.id}/message/send`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                mail: {
                    subject: 'First from the web',
                    text: 'Hi.',
                    to: { value: [{ address: user.email, name: '' }], text: user.email },
                },
            }),
        });
        expect(sent.status).toBe(200);
        const subjectsIn = async (mailbox: string) =>
            (await mailboxRows(await authedRequest(user.sessionToken, `/mail/${user.id}/mailbox/${mailbox}`))).map(
                (row) => row.subject,
            );
        expect(await subjectsIn(MAILBOX_SENT)).toEqual(['First from the web']);
        expect(await subjectsIn(MAILBOX_DRAFTS)).toEqual([]);
    });

    test('a standard folder a mail app deleted is back at the next open, and no second welcome mail', async () => {
        const user = await freshUser('imap-deleted');
        const inboxFiles = () => readdirSync(join(maildirOf(user.id), 'cur'));
        await getHome(user.id);
        const before = inboxFiles();
        expect(before.length).toBe(1);

        await evictHome(user.id);
        rmSync(boxDir(user.id, MAILBOX_SENT), { recursive: true });
        await getHome(user.id);
        expect(missingIn(user.id)).toEqual([]);
        expect(inboxFiles()).toEqual(before);
    });
});
