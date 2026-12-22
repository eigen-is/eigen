import { Database } from 'bun:sqlite';
import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { WatchListener } from 'node:fs';
import {
    mkdirSync,
    readdirSync,
    readFileSync,
    renameSync,
    rmSync,
    statSync,
    unlinkSync,
    utimesSync,
    writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { MAILBOX_ARCHIVE, MAILBOX_DRAFTS, MAILBOX_INBOX } from '@workspace/lib/constants/mailboxes';
import type { EmailSummary, MailboxPage } from '@workspace/lib/types/mail';
import type { Notification } from '@workspace/lib/types/notification';
import type { SearchResponse } from '@workspace/lib/types/search';
import type { SSEvent } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import { LocalFilesystem } from '../../lib/core';
import { getHome } from '../../lib/home';
import * as parser from '../../lib/mail/mail-parser';
import { MailDB } from '../../lib/mail/maildb';
import { getMailIDfromFileName } from '../../lib/mail/mailutils';
import {
    boxDir,
    changeUntilHeard,
    fileNameOf,
    fileUntilHeard,
    fileUntilIndexed,
    mailRootOf,
    makeEml,
    seedMaildirFile,
    seedMaildirFolder,
} from '../mail-test-helpers';
import type { SSECollector, TestUser } from '../setup';
import { app, assertJson, authedRequest, collectSSE, createTestUser, ensureServer, freshUser } from '../setup';
import { eventually, findOrFail, present } from '../wait-test-helpers';

// createTestUser hits the auth DB directly, so the setup wizard (which creates the auth schema and
// configures the org) must have run first. Under --parallel each file boots its own server; gate on it.
beforeAll(async () => {
    await ensureServer();
});

// Seeds a directory (not a file) shaped like a maildir entry — reading it throws EISDIR, a
// genuinely "unreadable .eml" fault distinct from ENOENT, exercising the per-message skip.
function seedUnreadableCurEntry(userId: string, mailbox: string, uniqueId: string): void {
    mkdirSync(join(boxDir(userId, mailbox), 'cur', `${uniqueId},S=10:2,S`));
}

async function listBox(token: string, ownerId: string, box: string, limit: number): Promise<EmailSummary[]> {
    return (await assertJson<MailboxPage>(await authedRequest(token, `/mail/${ownerId}/mailbox/${box}?limit=${limit}`)))
        .emails;
}

async function deliverEmail(to: string, subject: string, body: string): Promise<void> {
    const eml = makeEml(subject, { to, body });
    const res = await app.handle(
        new Request(`http://localhost/mail/deliver/${to}`, {
            method: 'POST',
            headers: { 'Content-Type': 'message/rfc822' },
            body: eml,
        }),
    );
    if (res.status !== 200) throw new Error(`Delivery failed: ${res.status}`);
}

// Empties the index the way a lost mail.db does: the next sync rebuilds it from every file on disk.
function clearIndex(userId: string): void {
    const db = new Database(join(mailRootOf(userId), 'mail.db'));
    try {
        db.run('DELETE FROM emails');
    } finally {
        db.close();
    }
}

// A list of a watched inbox answers from the index, so this waits until the index holds every one of subjects.
function inboxHolds(user: TestUser, subjects: readonly string[]): Promise<true> {
    return eventually(
        async () => {
            const listed = (await listBox(user.sessionToken, user.id, MAILBOX_INBOX, 50)).map(
                (message) => message.subject,
            );
            return subjects.every((subject) => listed.includes(subject));
        },
        `the inbox to list ${subjects.join(', ')}`,
    );
}

async function mailNewRows(user: TestUser): Promise<Notification[]> {
    const rows = await assertJson<Notification[]>(await authedRequest(user.sessionToken, `/notifications/${user.id}`));
    return rows.filter((row) => row.tag === 'mail:new');
}

async function dismissMailNotifications(user: TestUser): Promise<void> {
    for (const row of await mailNewRows(user)) {
        const res = await authedRequest(user.sessionToken, `/notifications/${user.id}/${row.id}`, { method: 'DELETE' });
        expect(res.status).toBe(200);
    }
}

// The subject each mail:new broadcast carries. Announcements coalesce onto one row, so the broadcast
// (the first of the window) and the row (the last one wins) together name both ends of the batch.
async function announcedWhile(user: TestUser, act: () => Promise<void>): Promise<string[]> {
    const sse = await collectSSE(user.id);
    // The tab's watchers attach first, so every sync they start queues ahead of the act's own on the store's lock.
    await (await getHome(user.id)).mail.watchFolders();
    await act();
    // The inbox's watcher hears a file filed now after every file the act wrote, so once the tab hears it indexed, every
    // announcement those files caused has been made.
    await fileUntilHeard(
        sse,
        user.id,
        MAILBOX_INBOX,
        (event, filedId) => event.type === SSEventType.MAIL_RECEIVED && event.email.id === filedId,
        { dir: 'cur', flags: 'S' },
    );
    sse.stop();
    return sse.events.flatMap((event) =>
        event.type === SSEventType.NOTIFICATION_CREATED && event.tag === 'mail:new' ? [event.body ?? ''] : [],
    );
}

async function initHome(user: TestUser): Promise<void> {
    expect((await authedRequest(user.sessionToken, `/home/${user.id}/size`)).status).toBe(200);
}

describe('Mail sync (Step 3: non-blocking sync + batched cold-index inserts)', () => {
    let userId: string;
    let token: string;

    beforeAll(async () => {
        const userEmail = `mailsync-${crypto.randomUUID()}@test.eigen.is`;
        const user = await createTestUser(userEmail, 'testpassword123', 'Mail Sync Test');
        userId = user.id;
        token = user.sessionToken;
        // Initialize the home — files the welcome mail and creates the Maildir tree.
        const sizeRes = await authedRequest(token, `/home/${userId}/size`);
        expect(sizeRes.status).toBe(200);
    });

    test('serve-stale: listMessages returns the current DB state without waiting for a pending background sync', async () => {
        const box = `Stale-${crypto.randomUUID()}`;
        seedMaildirFolder(userId, box);

        // First open (empty DB) — blocking path, gives us one known indexed row.
        seedMaildirFile(userId, box, `${Date.now()}.first`, makeEml('Seed', { body: 'seed body' }));
        const first = await listBox(token, userId, box, 500);
        expect(first.length).toBe(1);

        // Drop a sizeable batch of new files directly on disk — on a non-empty mailbox this
        // must NOT be awaited before the route responds.
        const BURST = 80;
        for (let i = 0; i < BURST; i++) {
            seedMaildirFile(userId, box, `${Date.now()}.burst${i}`, makeEml(`Burst ${i}`, { body: `body ${i}` }));
        }

        const stale = await listBox(token, userId, box, 500);

        // Served from the DB as-is: still just the one previously-indexed row, not the pending batch.
        // The count alone proves the sync wasn't awaited — had the route blocked on the batch, it would
        // return all BURST + 1. (No wall-clock assertion: under a saturated --parallel run a correct non-blocking
        // read can still be slow, and length is the property that actually matters.)
        expect(stale.length).toBe(1);

        // The background sync does eventually catch up; new rows arrive without further requests
        // blocking on them.
        const settled = await eventually(async () => {
            const rows = await listBox(token, userId, box, 500);
            return rows.length === BURST + 1 ? rows : undefined;
        }, 'the background sync to index the burst');
        const burst = Array.from({ length: BURST }, (_, i) => `Burst ${i}`);
        expect(settled.map((row) => row.subject).sort()).toEqual(['Seed', ...burst].sort());
    });

    test('cold-index correctness: batched insert produces the same counts/flags/FTS as the old per-row path', async () => {
        const box = `Cold-${crypto.randomUUID()}`;
        seedMaildirFolder(userId, box);

        const TOTAL = 260; // > NEW_CHUNK (250) — spans two chunks
        const NEEDLE = `coldindexneedle${crypto.randomUUID().replaceAll('-', '')}`;
        let flaggedId = '';
        let needleId = '';
        for (let i = 0; i < TOTAL; i++) {
            const id = `${Date.now()}.cold${i}`;
            const isFlagged = i === 3;
            const hasNeedle = i === 200;
            const body = hasNeedle ? `${'lorem ipsum '.repeat(5)}${NEEDLE} end` : `body ${i}`;
            seedMaildirFile(userId, box, id, makeEml(`Cold ${i}`, { body }), {
                flags: isFlagged ? 'F' : i % 2 === 0 ? 'S' : '',
            });
            if (isFlagged) flaggedId = id;
            if (hasNeedle) needleId = id;
        }

        // First access to this mailbox — empty DB, so this blocks on the full index (both chunks).
        const rows = await listBox(token, userId, box, TOTAL + 50);
        expect(rows.length).toBe(TOTAL);

        const flaggedRow = rows.find((r) => r.id === flaggedId);
        expect(flaggedRow?.isFlagged).toBe(true);
        const seenRow = rows.find((r) => r.subject === 'Cold 0');
        expect(seenRow?.isRead).toBe(true);
        const unseenRow = rows.find((r) => r.subject === 'Cold 1');
        expect(unseenRow?.isRead).toBe(false);

        const search = await assertJson<SearchResponse>(
            await authedRequest(token, `/search/${userId}?q=${NEEDLE}&sources=mail`),
        );
        expect(search.mail.some((h) => h.id === needleId)).toBe(true);
    });

    test("a bad .eml in a chunk does not drop the chunk's other inserts", async () => {
        const box = `Bad-${crypto.randomUUID()}`;
        seedMaildirFolder(userId, box);

        const goodIds: string[] = [];
        for (let i = 0; i < 5; i++) {
            const id = `${Date.now()}.good${i}`;
            seedMaildirFile(userId, box, id, makeEml(`Good ${i}`, { body: `body ${i}` }));
            goodIds.push(id);
        }
        // A directory shaped like a maildir entry: reading it throws EISDIR, not ENOENT — a
        // genuine parse fault that must be skipped without aborting the rest of the chunk.
        seedUnreadableCurEntry(userId, box, `${Date.now()}.bad`);

        const rows = await listBox(token, userId, box, 50);
        expect(rows.length).toBe(5);
        expect(new Set(rows.map((r) => r.id))).toEqual(new Set(goodIds));

        // Retrying the sync (another list call) is harmless — the bad entry is skipped again,
        // not indexed, and the good rows aren't duplicated or dropped.
        const again = await listBox(token, userId, box, 50);
        expect(again.length).toBe(5);
    });

    describe('notification coalescing', () => {
        let coalesceUserId: string;
        let coalesceEmail: string;
        let coalesceToken: string;

        beforeAll(async () => {
            coalesceEmail = `mailsync-coalesce-${crypto.randomUUID()}@test.eigen.is`;
            const user = await createTestUser(coalesceEmail, 'testpassword123', 'Mail Sync Coalesce Test');
            coalesceUserId = user.id;
            coalesceToken = user.sessionToken;
            const sizeRes = await authedRequest(coalesceToken, `/home/${coalesceUserId}/size`);
            expect(sizeRes.status).toBe(200);
        });

        test('a burst of new mail within the coalesce window upserts the mail:new row but broadcasts once', async () => {
            const sse = await collectSSE(coalesceUserId);

            for (let i = 0; i < 4; i++) {
                await deliverEmail(coalesceEmail, `Coalesce ${i}`, `body ${i}`);
            }

            sse.stop();

            const created = sse.events.filter((e) => e.type === SSEventType.NOTIFICATION_CREATED);
            expect(created.length).toBe(1);

            const rows = await assertJson<Notification[]>(
                await authedRequest(coalesceToken, `/notifications/${coalesceUserId}`),
            );
            expect(rows.filter((n) => n.tag === 'mail:new').map((n) => [n.title, n.body])).toEqual([
                ['New mail from sender@example.com', 'Coalesce 3'],
            ]);
        });
    });
});

describe('Only the delivered message is new', () => {
    test('a first index announces the delivery alone, not the welcome mail beside it', async () => {
        const userEmail = `mailcold-${crypto.randomUUID()}@test.eigen.is`;
        const user = await createTestUser(userEmail, 'testpassword123', 'Mail Cold Index Test');
        // Files the welcome mail with its row, announcing nothing.
        await initHome(user);

        const broadcast = await announcedWhile(user, () => deliverEmail(userEmail, 'The real arrival', 'body'));
        expect(broadcast).toEqual(['The real arrival']);
        expect((await mailNewRows(user)).map((row) => row.body)).toEqual(['The real arrival']);

        // Silent, not unindexed: the welcome mail is listed alongside the delivery.
        const inbox = await listBox(user.sessionToken, user.id, MAILBOX_INBOX, 50);
        expect(inbox.map((message) => message.subject)).toContain('The real arrival');
        expect(inbox.length).toBeGreaterThan(1);
    });

    test('a delivery after the index is lost re-announces nothing but itself', async () => {
        const userEmail = `mailreindex-${crypto.randomUUID()}@test.eigen.is`;
        const user = await createTestUser(userEmail, 'testpassword123', 'Mail Reindex Test');
        await initHome(user);

        await deliverEmail(userEmail, 'Old one', 'a');
        await deliverEmail(userEmail, 'Old two', 'b');
        expect((await listBox(user.sessionToken, user.id, MAILBOX_INBOX, 50)).length).toBeGreaterThanOrEqual(2);

        // A row still inside the coalesce window suppresses the next broadcast.
        await dismissMailNotifications(user);

        // Emptied before the tab opens, so the sync its watchers start on attach is the one that reindexes the inbox.
        clearIndex(user.id);
        const broadcast = await announcedWhile(user, async () => {
            await deliverEmail(userEmail, 'After the loss', 'c');
            await inboxHolds(user, ['Old one', 'Old two']);
        });
        expect(broadcast).toEqual(['After the loss']);
        expect((await mailNewRows(user)).map((row) => row.body)).toEqual(['After the loss']);

        const inbox = await listBox(user.sessionToken, user.id, MAILBOX_INBOX, 50);
        expect(inbox.map((message) => message.subject)).toContain('Old one');
        expect(inbox.map((message) => message.subject)).toContain('Old two');
    });

    test('a file another program puts in cur/ or new/ announces no new mail, and a delivery does', async () => {
        const userEmail = `mailcur-${crypto.randomUUID()}@test.eigen.is`;
        const user = await createTestUser(userEmail, 'testpassword123', 'Mail Cur Test');
        await initHome(user);
        await deliverEmail(userEmail, 'Indexes the inbox', 'a');
        await dismissMailNotifications(user);
        const mail = (await getHome(user.id)).mail;
        // Filed before the tab opens, so the sync its watchers start on attach indexes them, late events or not.
        seedMaildirFile(user.id, MAILBOX_INBOX, `${Date.now()}.cur`, makeEml('Filed into cur'), { flags: '' });
        seedMaildirFile(user.id, MAILBOX_INBOX, `${Date.now()}.new`, makeEml('Dropped into new'), { dir: 'new' });

        const broadcast = await announcedWhile(user, async () => {
            // An import is no arrival.
            await mail.messageImport(Buffer.from(makeEml('Imported')));
            await deliverEmail(userEmail, 'Delivered', 'b');
            await inboxHolds(user, ['Filed into cur', 'Dropped into new']);
        });

        expect(broadcast).toEqual(['Delivered']);
        expect((await mailNewRows(user)).map((row) => row.body)).toEqual(['Delivered']);
        const inbox = await listBox(user.sessionToken, user.id, MAILBOX_INBOX, 50);
        expect(inbox.map((message) => message.subject)).toEqual(
            expect.arrayContaining(['Filed into cur', 'Dropped into new', 'Imported']),
        );
    });

    // Dovecot files an unread message an IMAP client moves in the target's new/, under its name or a new one, and the
    // folder it left can sync first and drop its row, so the inbox finds a file it has no row for anywhere.
    test('an unread message an IMAP client moves into the inbox announces no new mail', async () => {
        const userEmail = `mailimapmove-${crypto.randomUUID()}@test.eigen.is`;
        const user = await createTestUser(userEmail, 'testpassword123', 'Mail IMAP Move');
        await initHome(user);
        await deliverEmail(userEmail, 'Indexes the inbox', 'a');
        await dismissMailNotifications(user);
        const mail = (await getHome(user.id)).mail;
        // Outside the standard six, so only the read below syncs it.
        const from = `Left-${crypto.randomUUID()}`;
        seedMaildirFolder(user.id, from);
        const sameName = seedMaildirFile(user.id, from, `${Date.now()}.same`, makeEml('Moved under its name'), {
            flags: '',
        });
        const newName = seedMaildirFile(user.id, from, `${Date.now()}.old`, makeEml('Moved under a new name'), {
            flags: '',
        });
        await mail.mailboxGet(from);

        const inboxNew = join(boxDir(user.id, MAILBOX_INBOX), 'new');
        renameSync(sameName, join(inboxNew, basename(sameName).split(':')[0]));
        renameSync(newName, join(inboxNew, basename(newName).split(':')[0].replace('.old', '.renamed')));
        await eventually(
            async () => (await mail.mailboxGet(from)).emails.length === 0,
            'the rows dropped from the folder the files left',
        );

        // The tab's watchers sync the inbox when they attach, and the import is no arrival.
        const moved = ['Moved under its name', 'Moved under a new name'];
        const broadcast = await announcedWhile(user, async () => {
            await mail.messageImport(Buffer.from(makeEml('Imported')));
            await eventually(async () => {
                const subjects = (await mail.mailboxGet(MAILBOX_INBOX)).emails.map((message) => message.subject);
                return moved.every((subject) => subjects.includes(subject));
            }, 'the moved files indexed in the inbox');
        });

        expect(broadcast).toEqual([]);
        expect(await mailNewRows(user)).toEqual([]);
    });

    test('a delivery an open of the inbox waits behind is listed and announced once', async () => {
        const userEmail = `mailwatcherfirst-${crypto.randomUUID()}@test.eigen.is`;
        const user = await createTestUser(userEmail, 'testpassword123', 'Mail Watcher First');
        await initHome(user);
        const mail = (await getHome(user.id)).mail;
        const renameDurable = LocalFilesystem.prototype.renameDurable.bind(new LocalFilesystem(mailRootOf(user.id)));
        let opened: Promise<MailboxPage> | undefined;
        clearIndex(user.id);
        // An open of the emptied inbox waits for a sync, which queues behind the delivery's file and row.
        const rename = spyOn(LocalFilesystem.prototype, 'renameDurable').mockImplementation((from, to) => {
            if (to.includes(`${join('Maildir', 'cur')}/`)) opened ??= mail.mailboxGet(MAILBOX_INBOX);
            return renameDurable(from, to);
        });
        try {
            await deliverEmail(userEmail, 'Indexed by another sync', 'a');
        } finally {
            rename.mockRestore();
        }

        const page = await present(opened, 'the open the delivery started');
        expect(page.emails.map((message) => message.subject)).toContain('Indexed by another sync');
        expect((await mailNewRows(user)).map((row) => row.body)).toEqual(['Indexed by another sync']);
    });

    // As Dovecot files an unread message an IMAP client moves: into the target's new/, under the same name. Both
    // folders sit outside the standard six, so no watcher syncs the folder the file left first.
    test('a file that moved to another folder before its row did is moved, not new', async () => {
        const user = await freshUser('Rehome');
        await initHome(user);
        const mail = (await getHome(user.id)).mail;
        const [from, to] = [`Left-${crypto.randomUUID()}`, `Reached-${crypto.randomUUID()}`];
        const id = `${Date.now()}.moved`;
        let filePath = '';
        for (const box of [from, to]) {
            seedMaildirFolder(user.id, box);
            seedMaildirFile(user.id, box, `${Date.now()}.${box}`, makeEml(`Already in ${box}`));
            if (box === from) filePath = seedMaildirFile(user.id, box, id, makeEml('Moved by hand'), { flags: '' });
            // A folder's first index waits for its sync.
            await mail.mailboxGet(box);
        }

        // An open of a folder with rows answers from the index and syncs behind it, so the act waits for the sync's
        // event.
        const sse = await collectSSE(user.id);
        const broadcast = await announcedWhile(user, async () => {
            renameSync(filePath, join(boxDir(user.id, to), 'new', basename(filePath).split(':')[0]));
            await mail.mailboxGet(to);
            await sse.next((event) => 'email' in event && event.email.id === id);
        });
        sse.stop();

        expect(broadcast).toEqual([]);
        expect(sse.events.filter((event) => 'email' in event && event.email.id === id)).toEqual([
            {
                type: SSEventType.MAIL_MOVED,
                ownerId: user.id,
                email: expect.objectContaining({ id, mailbox: to }),
            },
        ]);
        expect(mail.messageGetSummary(id)?.mailbox).toBe(to);
    });
});

// The received time is the file's mtime, which the index keeps to the second.
describe('Received time', () => {
    let user: TestUser;

    beforeAll(async () => {
        user = await freshUser('Mail Received');
        await initHome(user);
    });

    const fileAt = (box: string, id: string, eml: string, receivedAt: Date): void => {
        const filePath = seedMaildirFile(user.id, box, id, eml);
        utimesSync(filePath, receivedAt, receivedAt);
    };

    test('a message lists by when its file arrived, not by its Date header', async () => {
        const box = `Received-${crypto.randomUUID()}`;
        seedMaildirFolder(user.id, box);
        const stampedLongAgo = makeEml('Stamped long ago', { date: new Date('2020-01-01T00:00:00Z') });
        fileAt(box, `${Date.now()}.late`, stampedLongAgo, new Date('2026-11-20T10:00:00Z'));
        const stampedOnTime = makeEml('Stamped on time', { date: new Date('2026-11-19T00:00:00Z') });
        fileAt(box, `${Date.now()}.prompt`, stampedOnTime, new Date('2026-11-19T00:00:05Z'));

        const { emails: rows } = await (await getHome(user.id)).mail.mailboxGet(box);
        expect(rows.map((row) => row.subject)).toEqual(['Stamped long ago', 'Stamped on time']);
        expect(rows[0].receivedAt).toEqual(new Date('2026-11-20T10:00:00Z'));
        expect(rows[0].date).toEqual(new Date('2020-01-01T00:00:00Z'));
    });

    // What the v7 migration leaves on every row it finds.
    const clearReceivedAt = (id: string): void => {
        const db = new Database(join(mailRootOf(user.id), 'mail.db'));
        try {
            db.run('UPDATE emails SET receivedAt = 0 WHERE id = ?', [id]);
        } finally {
            db.close();
        }
    };

    test('a row from before received times existed gets its file time on the next open', async () => {
        const box = `Legacy-${crypto.randomUUID()}`;
        seedMaildirFolder(user.id, box);
        const id = `${Date.now()}.legacy`;
        fileAt(box, id, makeEml('Indexed by an older build'), new Date('2025-06-01T12:00:00Z'));
        const home = await getHome(user.id);
        expect((await home.mail.mailboxGet(box)).emails.length).toBe(1);

        clearReceivedAt(id);
        expect(home.mail.messageGetSummary(id)?.receivedAt.getTime()).toBe(0);

        const { emails: rows } = await home.mail.mailboxGet(box);
        expect(rows.map((row) => row.receivedAt)).toEqual([new Date('2025-06-01T12:00:00Z')]);
    });

    // 0 means "not read from the file yet", so a file stamped at the epoch must store as something else.
    test('a file stamped in the first second of 1970 still gets a received time', async () => {
        const box = `Epoch-${crypto.randomUUID()}`;
        seedMaildirFolder(user.id, box);
        const id = `${Date.now()}.epoch`;
        fileAt(box, id, makeEml('Stamped at the epoch'), new Date(0));
        const home = await getHome(user.id);
        expect((await home.mail.mailboxGet(box)).emails.map((row) => row.receivedAt)).toEqual([new Date(1000)]);

        clearReceivedAt(id);
        expect((await home.mail.mailboxGet(box)).emails.map((row) => row.receivedAt)).toEqual([new Date(1000)]);
    });

    test('a saved draft is received when its file was written', async () => {
        const home = await getHome(user.id);
        const draft = await home.mail.messageHandleDraft({ subject: 'Saved draft', text: 'draft body' });

        const row = findOrFail((await home.mail.mailboxGet(MAILBOX_DRAFTS)).emails, (r) => r.id === draft.id);
        const file = fileNameOf(user.id, MAILBOX_DRAFTS, row.id);
        const mtimeMs = statSync(join(boxDir(user.id, MAILBOX_DRAFTS), 'cur', file)).mtimeMs;
        expect(row.receivedAt.getTime()).toBe(Math.floor(mtimeMs / 1000) * 1000);
    });
});

describe('A sync that joins a running one', () => {
    test('settles only after a pass that read the folder after it joined', async () => {
        const userEmail = `mailjoin-${crypto.randomUUID()}@test.eigen.is`;
        const user = await createTestUser(userEmail, 'testpassword123', 'Mail Join Test');
        await initHome(user);
        // Outside the standard six, so no watcher syncs it. Two chunks: the first one's events fire while the pass still runs.
        seedMaildirFolder(user.id, 'Filed');
        for (let i = 0; i < 499; i++) {
            seedMaildirFile(user.id, 'Filed', `${Date.now()}.seed${i}`, makeEml(`Seed ${i}`));
        }

        const home = await getHome(user.id);
        const lateId = `${Date.now()}.late`;
        let joined: Promise<MailboxPage> | undefined;
        // Runs inside the first open's pass, after it read the folder: the file lands too late for it.
        const listener = (event: SSEvent): void => {
            if (joined || event.type !== SSEventType.MAIL_ACCOUNT_CHANGED) return;
            seedMaildirFile(user.id, 'Filed', lateId, makeEml('Filed during the sync'));
            joined = home.mail.mailboxGet('Filed');
        };
        home.subscribeSSE(listener);
        try {
            const opened = await listBox(user.sessionToken, user.id, 'Filed', 500);
            await present(joined, 'the open that joined the pass');
            expect(opened.map((message) => message.id)).toContain(lateId);
        } finally {
            home.unsubscribeSSE(listener);
        }
    });
});

// A sync of a folder of 100k messages holds the event loop, and so does rewriting thousands of index rows in one
// piece, so neither runs more often or longer than it must.
describe('The event loop during a large mailbox change', () => {
    let user: TestUser;

    beforeAll(async () => {
        user = await freshUser('Mail Loop');
        await initHome(user);
    });

    // A folder outside the standard six has no watcher, so only the reads here sync it.
    async function seededFolder(count: number): Promise<{ box: string; rows: EmailSummary[] }> {
        const box = `Loop-${crypto.randomUUID()}`;
        seedMaildirFolder(user.id, box);
        for (let i = 0; i < count; i++) seedMaildirFile(user.id, box, `${Date.now()}.loop${i}`, makeEml(`Loop ${i}`));
        return { box, rows: (await (await getHome(user.id)).mail.mailboxGet(box, { limit: 500 })).emails };
    }

    test('a page after the first starts no sync, since the first page started one', async () => {
        const { box, rows } = await seededFolder(3);
        const mail = (await getHome(user.id)).mail;
        const synced = spyOn(MailDB.prototype, 'listReconcileRows');
        try {
            const last = rows[0];
            await mail.mailboxGet(box, { limit: 1, beforeReceivedAt: last.receivedAt.getTime(), beforeId: last.id });
            // Queued on the store's lock behind any sync that page started, so it ends after that sync.
            await mail.messagesSetFlags([last.id], { read: false });
            expect(synced.mock.calls.filter(([mailbox]) => mailbox === box)).toEqual([]);

            await mail.mailboxGet(box, { limit: 1 });
            await mail.messagesSetFlags([last.id], { read: true });
            expect(synced.mock.calls.filter(([mailbox]) => mailbox === box)).toEqual([[box]]);
        } finally {
            synced.mockRestore();
        }
    });

    test('a change of hundreds of messages lets the event loop run between its index writes', async () => {
        const { rows } = await seededFolder(300);
        const mail = (await getHome(user.id)).mail;
        let turns = 0;
        let turning = true;
        const turn = () => {
            turns++;
            if (turning) setImmediate(turn);
        };
        setImmediate(turn);
        const writes: number[] = [];
        const updateFiles = MailDB.prototype.updateFiles;
        const spy = spyOn(MailDB.prototype, 'updateFiles').mockImplementation(function (this: MailDB, files) {
            writes.push(turns);
            updateFiles.call(this, files);
        });
        try {
            await mail.messagesSetFlags(
                rows.map((row) => row.id),
                { flagged: true },
            );
        } finally {
            turning = false;
            spy.mockRestore();
        }
        expect(writes.length).toBeGreaterThan(1);
        expect(writes[1]).toBeGreaterThan(writes[0]);
    });

    // A list reads the index while the batch yields, so at every yield the rows name the files on disk.
    test('a bulk move renames and indexes one chunk at a time', async () => {
        const { rows } = await seededFolder(300);
        const target = `Loop-target-${crypto.randomUUID()}`;
        seedMaildirFolder(user.id, target);
        const filesInTarget: number[] = [];
        const updateFiles = MailDB.prototype.updateFiles;
        const spy = spyOn(MailDB.prototype, 'updateFiles').mockImplementation(function (this: MailDB, files) {
            filesInTarget.push(readdirSync(join(boxDir(user.id, target), 'cur')).length);
            updateFiles.call(this, files);
        });
        try {
            await (await getHome(user.id)).mail.messagesMove(
                rows.map((row) => row.id),
                target,
            );
        } finally {
            spy.mockRestore();
        }
        expect(filesInTarget).toEqual([250, 300]);
    });

    test('a bulk delete unlinks and unindexes one chunk at a time', async () => {
        const { box, rows } = await seededFolder(300);
        const filesLeft: number[] = [];
        const deleteEmails = MailDB.prototype.deleteEmails;
        const spy = spyOn(MailDB.prototype, 'deleteEmails').mockImplementation(function (this: MailDB, ids) {
            if (ids.length > 0) filesLeft.push(readdirSync(join(boxDir(user.id, box), 'cur')).length);
            deleteEmails.call(this, ids);
        });
        try {
            await (await getHome(user.id)).mail.messagesDelete(rows.map((row) => row.id));
        } finally {
            spy.mockRestore();
        }
        expect(filesLeft).toEqual([50, 0]);
    });

    test('a sync that finds hundreds of files gone lets the event loop run between its index deletes', async () => {
        const { box, rows } = await seededFolder(300);
        const mail = (await getHome(user.id)).mail;
        const cur = join(boxDir(user.id, box), 'cur');
        for (const name of readdirSync(cur)) rmSync(join(cur, name));
        let turns = 0;
        let turning = true;
        const turn = () => {
            turns++;
            if (turning) setImmediate(turn);
        };
        setImmediate(turn);
        const deletes: number[] = [];
        const deleteEmails = MailDB.prototype.deleteEmails;
        const spy = spyOn(MailDB.prototype, 'deleteEmails').mockImplementation(function (this: MailDB, ids) {
            deletes.push(turns);
            deleteEmails.call(this, ids);
        });
        try {
            await mail.mailboxGet(box, { limit: 1 });
            // Queued on the store's lock behind the sync that list started, so it ends after that sync.
            await mail.messagesSetFlags([rows[0].id], { read: true });
        } finally {
            turning = false;
            spy.mockRestore();
        }
        expect(deletes.length).toBeGreaterThan(1);
        expect(deletes[1]).toBeGreaterThan(deletes[0]);
    });
});

// A watched folder syncs from its watcher, so its list starts no second pass over the whole folder.
describe('A list of a standard folder', () => {
    test('syncs the folder only while no watcher watches it', async () => {
        const user = await freshUser('Mail Watched');
        await initHome(user);
        const mail = (await getHome(user.id)).mail;
        // Outside the standard six, so changing its flag touches no watched folder.
        seedMaildirFolder(user.id, 'Filed');
        seedMaildirFile(user.id, 'Filed', `${Date.now()}.barrier`, makeEml('Barrier'));
        const [barrier] = (await mail.mailboxGet('Filed', { limit: 1 })).emails;
        seedMaildirFile(user.id, MAILBOX_ARCHIVE, `${Date.now()}.archived`, makeEml('Archived'));
        await mail.mailboxGet(MAILBOX_ARCHIVE, { limit: 1 });

        // The flag change queues on the store's lock behind any sync the list started, so it ends after that sync.
        const archiveSyncsOfList = async (): Promise<number> => {
            const synced = spyOn(MailDB.prototype, 'listReconcileRows');
            try {
                await mail.mailboxGet(MAILBOX_ARCHIVE, { limit: 1 });
                await mail.messagesSetFlags([barrier.id], { read: true });
                return synced.mock.calls.filter(([mailbox]) => mailbox === MAILBOX_ARCHIVE).length;
            } finally {
                synced.mockRestore();
            }
        };

        expect(await archiveSyncsOfList()).toBe(1);
        await mail.watchFolders();
        await mail.messagesSetFlags([barrier.id], { read: true });
        expect(await archiveSyncsOfList()).toBe(0);
    });
});

// A watcher sees Eigen's own writes too, and diffing a folder of 100k messages holds the event loop for most of a
// second, so a change the index already holds starts no pass over the folder.
describe('A watched folder diffs itself only for a change the index lacks', () => {
    // Watched before the tab opens, so the tab attaches nothing that could rebuild FSEvents mid-test. Indexing a file
    // filed into each box means every event its watcher had queued before is handled.
    async function watchedTab(user: TestUser, boxes: readonly string[]): Promise<SSECollector> {
        await (await getHome(user.id)).mail.watchFolders();
        const tab = await collectSSE(user.id);
        for (const box of boxes) await fileUntilIndexed(tab, user.id, box);
        return tab;
    }

    // The test hands the watcher each event itself: a real one comes late, twice or never on a busy Mac.
    test("Eigen's own delivery, flag change, move, delete and draft save start no pass", async () => {
        const user = await freshUser('Own');
        const listeners = new Map<string, WatchListener<string>>();
        const { watch } = LocalFilesystem.prototype;
        const watched = spyOn(LocalFilesystem.prototype, 'watch').mockImplementation(function (
            this: LocalFilesystem,
            dir: string,
            listener: WatchListener<string>,
        ) {
            listeners.set(dir, listener);
            return watch.call(this, dir, () => {});
        });
        const synced = spyOn(MailDB.prototype, 'listReconcileRows');
        const boxes = [MAILBOX_INBOX, MAILBOX_ARCHIVE, MAILBOX_DRAFTS];
        const passes = () => boxes.map((box) => synced.mock.calls.filter(([mailbox]) => mailbox === box).length);
        const filesOf = () =>
            new Set(
                boxes.flatMap((box) =>
                    ['cur', 'new'].flatMap((subdir) => {
                        const dir = join(boxDir(user.id, box), subdir);
                        return readdirSync(dir).map((name) => join(dir, name));
                    }),
                ),
            );
        try {
            await initHome(user);
            const mail = (await getHome(user.id)).mail;
            await mail.watchFolders();
            const tab = await collectSSE(user.id);
            const deliver = (subject: string) => mail.mailboxDeliver(Buffer.from(makeEml(subject)));
            const [flagged, moved, deleted, fence] = [
                await deliver('Flagged'),
                await deliver('Moved'),
                await deliver('Deleted'),
                await deliver('Fence'),
            ];

            // Names every file the change added or took away, then queues on the store's lock behind the checks.
            const change = async (make: () => unknown) => {
                const before = filesOf();
                await make();
                const changed = [...before.symmetricDifference(filesOf())];
                expect(changed.length).toBeGreaterThan(0);
                for (const file of changed) {
                    const [, listener] = findOrFail([...listeners], ([dir]) => dirname(file).endsWith(`/${dir}`));
                    listener('rename', basename(file));
                }
                await mail.messagesSetFlags([fence], { read: true });
            };
            await mail.messagesSetFlags([fence], { read: true });
            synced.mockClear();

            await change(() => deliver('Delivered while watched'));
            await change(() => mail.messagesSetFlags([flagged], { read: true }));
            await change(() => mail.messagesMove([moved], MAILBOX_ARCHIVE));
            await change(() => mail.messagesDelete([deleted]));
            const saved = { id: '' };
            await change(async () => {
                saved.id = (await mail.messageHandleDraft({ subject: 'Draft while watched', text: 'a' })).id;
            });
            await change(() => mail.messageHandleDraft({ id: saved.id, subject: 'Draft saved again', text: 'b' }));
            expect(passes()).toEqual([0, 0, 0]);

            // The same events for a file another program filed do start one.
            for (const box of boxes) {
                await change(() => seedMaildirFile(user.id, box, `${Date.now()}.filed`, makeEml('Filed')));
            }
            expect(passes()).toEqual([1, 1, 1]);
            tab.stop();
        } finally {
            synced.mockRestore();
            watched.mockRestore();
        }
    });

    test("another client's flag change and delete in cur/ reach the index", async () => {
        const user = await freshUser('Client');
        await initHome(user);
        const mail = (await getHome(user.id)).mail;
        const tab = await watchedTab(user, [MAILBOX_INBOX]);
        try {
            const id = await mail.mailboxDeliver(Buffer.from(makeEml('Changed by another client')));
            const file = join(boxDir(user.id, MAILBOX_INBOX), 'cur', fileNameOf(user.id, MAILBOX_INBOX, id));
            const flagged = `${file}F`;
            const eml = readFileSync(file);

            // Each round names the message's own file in cur/ again, and nothing else, so a dropped event costs a round.
            renameSync(file, flagged);
            await changeUntilHeard(
                tab,
                () => writeFileSync(flagged, eml),
                (event) =>
                    event.type === SSEventType.MAIL_FLAGS_CHANGED && event.email.id === id && event.email.isFlagged,
            );
            await changeUntilHeard(
                tab,
                () => {
                    writeFileSync(flagged, eml);
                    unlinkSync(flagged);
                },
                (event) => event.type === SSEventType.MAIL_DELETED && event.messageId === id,
            );
            expect(mail.messageGetSummary(id)).toBeUndefined();
        } finally {
            tab.stop();
        }
    });

    test('a changed file the check cannot stat is indexed by a pass over the folder', async () => {
        const user = await freshUser('Stat');
        await initHome(user);
        const tab = await watchedTab(user, [MAILBOX_INBOX]);
        // No file in new/ stats, so whichever filed file's event comes through meets the failing check.
        const stat = LocalFilesystem.prototype.stat;
        const denied = spyOn(LocalFilesystem.prototype, 'stat').mockImplementation(function (
            this: LocalFilesystem,
            filePath: string,
        ) {
            return basename(dirname(filePath)) === 'new'
                ? Promise.reject(new Error('EACCES: permission denied'))
                : stat.call(this, filePath);
        });
        try {
            await fileUntilIndexed(tab, user.id, MAILBOX_INBOX);
        } finally {
            denied.mockRestore();
            tab.stop();
        }
    });

    test('a delivery is parsed once, filed unread in cur/ with its row and announced', async () => {
        const user = await freshUser('Once');
        await initHome(user);
        const mail = (await getHome(user.id)).mail;
        const parsed = spyOn(parser, 'parseMail');
        let id: string;
        try {
            id = await mail.mailboxDeliver(Buffer.from(makeEml('Parsed once')));
            expect(parsed).toHaveBeenCalledTimes(1);
        } finally {
            parsed.mockRestore();
        }

        const inbox = boxDir(user.id, MAILBOX_INBOX);
        expect(readdirSync(join(inbox, 'new'))).toEqual([]);
        expect(readdirSync(join(inbox, 'cur')).filter((name) => name.startsWith(id))).toEqual([
            expect.stringMatching(/:2,$/),
        ]);
        expect(mail.messageGetSummary(id)).toMatchObject({ mailbox: MAILBOX_INBOX, isRead: false });
        expect((await mailNewRows(user)).map((row) => row.body)).toEqual(['Parsed once']);
    });

    test("a new home's welcome mail is indexed in cur/ and announces nothing", async () => {
        const user = await freshUser('Welcome');
        await initHome(user);
        const mail = (await getHome(user.id)).mail;
        const inbox = boxDir(user.id, MAILBOX_INBOX);

        // Read from the index alone: a list of an inbox without rows would index the file itself.
        const ids = readdirSync(join(inbox, 'cur')).map(getMailIDfromFileName);
        expect(ids.map((id) => mail.messageGetSummary(id)?.mailbox)).toEqual([MAILBOX_INBOX]);
        expect(readdirSync(join(inbox, 'new'))).toEqual([]);
        expect(await mailNewRows(user)).toEqual([]);
    });
});
