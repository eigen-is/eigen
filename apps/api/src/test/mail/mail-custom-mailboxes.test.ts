// The folders an IMAP client makes, nests, renames or deletes on disk beside the standard six, as the mailbox
// list and the folder routes see them. A standard folder is kept in step by a file watcher, any other one by
// the reconcile a listing or an opening starts, so these tests write Maildir files directly and wait on a route.

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
    MAILBOX_ARCHIVE,
    MAILBOX_INBOX,
    MAILBOX_JUNK,
    MAILBOX_TRASH,
    STANDARD_MAILBOXES,
} from '@workspace/lib/constants/mailboxes';
import type { EmailSummary, MaildirMailbox } from '@workspace/lib/types/mail';
import type { Notification } from '@workspace/lib/types/notification';
import { SSEventType } from '@workspace/lib/types/sse';
import { evictHome, getHome } from '../../lib/home/get-home';
import {
    boxDir,
    fileUntilIndexed,
    mailboxRows,
    maildirOf,
    makeEml,
    moveMessages,
    seedMaildirFile,
    seedMaildirFolder,
    setMessageFlags,
} from '../mail-test-helpers';
import {
    app,
    assertJson,
    authedRequest,
    collectSSE,
    createTestUser,
    ensureServer,
    eventually,
    findOrFail,
    freshUser,
} from '../setup';

// createTestUser hits the auth DB directly, so the setup wizard must have run first.
beforeAll(async () => {
    await ensureServer();
});

function listMailboxes(token: string, userId: string): Promise<MaildirMailbox[]> {
    return authedRequest(token, `/mail/${userId}/mailboxes`).then((res) => assertJson<MaildirMailbox[]>(res));
}

// A listing never indexes: it kicks a background reconcile of a folder without a watcher, so such a folder
// reports its counts only once that has landed.
function mailboxWhenCounting(token: string, userId: string, path: string, total: number): Promise<MaildirMailbox> {
    return eventually(
        async () => {
            const box = findOrFail(await listMailboxes(token, userId), (mailbox) => mailbox.path === path);
            return box.total >= total ? box : undefined;
        },
        `mailbox '${path}' to count ${total} messages`,
        10_000,
    );
}

// The rows of a folder once they hold the message with this id: opening a folder that has rows answers from the
// index and reconciles in the background.
function rowsOnceListing(token: string, userId: string, mailbox: string, id: string): Promise<EmailSummary[]> {
    return eventually(async () => {
        const rows = await mailboxRows(await authedRequest(token, `/mail/${userId}/mailbox/${mailbox}`));
        return rows.some((row) => row.id === id) ? rows : undefined;
    }, `${mailbox} to list ${id}`);
}

function deliver(email: string, raw: string): Promise<Response> {
    return app.handle(
        new Request(`http://localhost/mail/deliver/${email}`, {
            method: 'POST',
            headers: { 'Content-Type': 'message/rfc822' },
            body: raw,
        }),
    );
}

async function mailNotificationCount(token: string, userId: string): Promise<number> {
    const rows = await assertJson<Notification[]>(await authedRequest(token, `/notifications/${userId}`));
    return rows.filter((row) => row.tag === 'mail:new').length;
}

describe('Mailboxes outside the standard six', () => {
    const made: string[] = [];

    // A user whose Maildir holds the folders an IMAP client made: one with a message, a nested one, one with a
    // space, and two names Eigen refuses (an empty hierarchy segment, a control character), which Dovecot may hold.
    async function customBoxUser() {
        const email = `custombox-${crypto.randomUUID()}@test.eigen.is`;
        const user = await createTestUser(email, 'testpassword123', 'Custom Box Test');
        made.push(user.id);
        // Initialize the home: creates the Maildir tree before anything is seeded into it.
        expect((await authedRequest(user.sessionToken, `/home/${user.id}/size`)).status).toBe(200);

        seedMaildirFolder(user.id, 'Projects');
        const projectsId = `${Date.now()}.projects`;
        seedMaildirFile(user.id, 'Projects', projectsId, makeEml('From an IMAP client', { to: email }), {
            dir: 'new',
        });
        seedMaildirFolder(user.id, 'Clients.Acme');
        seedMaildirFolder(user.id, 'My Stuff');
        seedMaildirFolder(user.id, 'bad..name');
        seedMaildirFolder(user.id, 'ctrl\u0001name');
        return { userId: user.id, token: user.sessionToken, email, projectsId };
    }

    // The data root is the whole suite's, and a backup refuses a path with a control character: left
    // behind, this home fails every server backup a later file verifies.
    afterAll(() => {
        for (const userId of made) rmSync(boxDir(userId, 'ctrl\u0001name'), { recursive: true, force: true });
    });

    test('a folder an IMAP client created is listed at once, and indexed in the background', async () => {
        const { userId, token } = await customBoxUser();
        const first = await listMailboxes(token, userId);
        expect(findOrFail(first, (box) => box.path === 'Projects').total).toBe(0);

        const projects = await mailboxWhenCounting(token, userId, 'Projects', 1);
        expect(projects.total).toBe(1);
        expect(projects.unread).toBe(1);
        expect(projects.flags).toEqual(['\\HasNoChildren']);
    });

    test('a first index is discovery, so an old folder announces no new mail', async () => {
        const { userId, token } = await customBoxUser();
        await mailboxWhenCounting(token, userId, 'Projects', 1);
        expect(await mailNotificationCount(token, userId)).toBe(0);
    });

    test('the standard six are listed once each, first and in their canonical order', async () => {
        const { userId, token } = await customBoxUser();
        const boxes = await listMailboxes(token, userId);
        expect(boxes.slice(0, STANDARD_MAILBOXES.length).map((box) => box.path)).toEqual([...STANDARD_MAILBOXES]);
        const custom = boxes.slice(STANDARD_MAILBOXES.length).map((box) => box.path);
        expect(custom).toEqual(['Clients.Acme', 'My Stuff', 'Projects']);
    });

    test('a folder name Eigen refuses is skipped without failing the listing', async () => {
        const { userId, token } = await customBoxUser();
        const boxes = await listMailboxes(token, userId);
        expect(boxes.some((box) => box.path.includes('..'))).toBe(false);
        expect(boxes.some((box) => box.path.includes('\u0001'))).toBe(false);
    });

    test('a nested folder is listed under its dotted path and lists its messages', async () => {
        const { userId, token } = await customBoxUser();
        const boxes = await listMailboxes(token, userId);
        expect(findOrFail(boxes, (box) => box.path === 'Clients.Acme').flags).toEqual(['\\HasNoChildren']);

        const messages = await mailboxRows(await authedRequest(token, `/mail/${userId}/mailbox/Clients.Acme`));
        expect(messages).toEqual([]);
    });

    test('opening a custom folder lists the message the IMAP client left there', async () => {
        const { userId, token, projectsId } = await customBoxUser();
        const messages = await mailboxRows(await authedRequest(token, `/mail/${userId}/mailbox/Projects`));
        expect(messages.map((m) => m.id)).toEqual([projectsId]);
        expect(messages[0].subject).toBe('From an IMAP client');
        expect(messages[0].isRead).toBe(false);
    });

    test('a nested folder addressed with / is the one dotted folder everywhere', async () => {
        const { userId, token, email } = await customBoxUser();
        const raw = makeEml('Filed under a slash', { to: email });
        expect((await deliver(email, raw)).status).toBe(200);

        const inbox = await mailboxRows(await authedRequest(token, `/mail/${userId}/mailbox/inbox`));
        const moved = findOrFail(inbox, (message) => message.subject === 'Filed under a slash');

        const res = await moveMessages(token, userId, [moved.id], 'Clients/Acme');
        expect(res.status).toBe(200);

        // Before anything opens the folder — a listing never syncs, so it reports the row exactly as the
        // move wrote it: under the one dotted name, not a second spelling nothing enumerates.
        const boxes = await listMailboxes(token, userId);
        expect(boxes.filter((box) => box.path.startsWith('Clients')).map((box) => box.path)).toEqual(['Clients.Acme']);
        expect(findOrFail(boxes, (box) => box.path === 'Clients.Acme').total).toBe(1);

        const dotted = await mailboxRows(await authedRequest(token, `/mail/${userId}/mailbox/Clients.Acme`));
        expect(dotted.map((message) => message.id)).toEqual([moved.id]);
        expect(dotted[0].mailbox).toBe('Clients.Acme');
    });

    test('a folder name with a space is addressed percent-encoded in the URL', async () => {
        const { userId, token } = await customBoxUser();
        const res = await authedRequest(token, `/mail/${userId}/mailbox/My%20Stuff`);
        expect(res.status).toBe(200);
    });

    test('a name that case-folds onto a standard mailbox addresses that one, not a second folder', async () => {
        const { userId, token } = await customBoxUser();
        const res = await authedRequest(token, `/mail/${userId}/mailbox/${MAILBOX_ARCHIVE.toLowerCase()}`);
        expect(res.status).toBe(200);

        const boxes = await listMailboxes(token, userId);
        expect(boxes.filter((box) => box.path.toLowerCase() === MAILBOX_ARCHIVE.toLowerCase())).toHaveLength(1);
    });
});

// Eigen nests no folders itself, but Dovecot does: `.Clients` beside `.Clients.Acme` makes Clients a parent.
describe('A folder with a folder nested under it', () => {
    let userId: string;
    let token: string;

    beforeAll(async () => {
        const user = await freshUser('Nested Test');
        userId = user.id;
        token = user.sessionToken;
        expect((await authedRequest(token, `/home/${userId}/size`)).status).toBe(200);

        seedMaildirFolder(userId, 'Clients');
        seedMaildirFolder(userId, 'Clients.Acme');
        // Shares the prefix without the delimiter, so it is a sibling, not a child.
        seedMaildirFolder(userId, 'ClientsOld');
    });

    test('the parent is listed with children, the child and the sibling without', async () => {
        const boxes = await listMailboxes(token, userId);
        expect(findOrFail(boxes, (box) => box.path === 'Clients').flags).toEqual(['\\HasChildren']);
        expect(findOrFail(boxes, (box) => box.path === 'Clients.Acme').flags).toEqual(['\\HasNoChildren']);
        expect(findOrFail(boxes, (box) => box.path === 'ClientsOld').flags).toEqual(['\\HasNoChildren']);
        expect(findOrFail(boxes, (box) => box.path === MAILBOX_ARCHIVE).flags).toEqual([
            '\\HasNoChildren',
            '\\Archive',
        ]);
    });
});

// Dovecot writes a name holding `&` or anything outside printable ASCII in modified UTF-7, and leaves the
// rest of printable ASCII alone: all of these are folder names Eigen must list, open and move into.
describe('A folder name outside the ASCII letters and digits', () => {
    const NAMES = ['&AMQ-rger', 'R&-D', "O'Brien", 'C++'];
    let userId: string;
    let token: string;
    let email: string;

    const openBox = (name: string) =>
        authedRequest(token, `/mail/${userId}/mailbox/${encodeURIComponent(name)}`).then((res) => mailboxRows(res));

    beforeAll(async () => {
        email = `oddname-${crypto.randomUUID()}@test.eigen.is`;
        const user = await createTestUser(email, 'testpassword123', 'Odd Name Test');
        userId = user.id;
        token = user.sessionToken;
        expect((await authedRequest(token, `/home/${userId}/size`)).status).toBe(200);

        for (const name of NAMES) {
            seedMaildirFolder(userId, name);
            seedMaildirFile(
                userId,
                name,
                `${Date.now()}.${NAMES.indexOf(name)}.odd`,
                makeEml(`Filed under ${name}`, { to: email }),
                { dir: 'new' },
            );
        }
    });

    test('every such folder is listed, opens, and counts what it holds', async () => {
        const boxes = await listMailboxes(token, userId);
        expect(boxes.map((box) => box.path)).toEqual(expect.arrayContaining(NAMES));

        for (const name of NAMES) {
            const box = await mailboxWhenCounting(token, userId, name, 1);
            expect(box.unread).toBe(1);
            expect((await openBox(name)).map((message) => message.subject)).toEqual([`Filed under ${name}`]);
        }
    });

    // A folder of its own, so the count of every folder in NAMES stays what the seed filed.
    test('a message moves into such a folder and is listed there', async () => {
        seedMaildirFolder(userId, "D'Arcy");
        const raw = makeEml('Moved by hand', { to: email });
        expect((await deliver(email, raw)).status).toBe(200);

        const inbox = await mailboxRows(await authedRequest(token, `/mail/${userId}/mailbox/inbox`));
        const moved = findOrFail(inbox, (message) => message.subject === 'Moved by hand');

        const res = await moveMessages(token, userId, [moved.id], "D'Arcy");
        expect(res.status).toBe(200);
        expect((await openBox("D'Arcy")).map((message) => message.id)).toEqual([moved.id]);
    });
});

// Anything that would break a path or the Maildir++ hierarchy, refused at every entry that builds a
// directory from a name — never mapped onto a safe one, which would make two names one folder.
describe('A folder name that cannot address a directory', () => {
    const REFUSED = ['..', '.hidden', 'a/../b', 'ctrl\u0001name', 'bad..name', ' leading', 'trailing '];
    let userId: string;
    let token: string;
    let messageId: string;

    beforeAll(async () => {
        const email = `badname-${crypto.randomUUID()}@test.eigen.is`;
        const user = await createTestUser(email, 'testpassword123', 'Bad Name Test');
        userId = user.id;
        token = user.sessionToken;
        expect((await authedRequest(token, `/home/${userId}/size`)).status).toBe(200);

        const raw = makeEml('Stays where it is', { to: email });
        await deliver(email, raw);
        const inbox = await mailboxRows(await authedRequest(token, `/mail/${userId}/mailbox/inbox`));
        messageId = findOrFail(inbox, (message) => message.subject === 'Stays where it is').id;
    });

    test('opening one is refused', async () => {
        // `..` never reaches the route: the URL it spells normalizes away the segment, so the router 404s.
        for (const mailbox of REFUSED.filter((name) => name !== '..')) {
            const res = await authedRequest(
                token,
                `/mail/${userId}/mailbox/${encodeURIComponent(mailbox).replaceAll('.', '%2E')}`,
            );
            expect([mailbox, res.status]).toEqual([mailbox, 400]);
        }
    });

    test('moving a message into one is refused and leaves the message where it was', async () => {
        for (const targetMailbox of REFUSED) {
            const res = await moveMessages(token, userId, [messageId], targetMailbox);
            expect([targetMailbox, res.status]).toEqual([targetMailbox, 400]);
        }

        const inbox = await mailboxRows(await authedRequest(token, `/mail/${userId}/mailbox/inbox`));
        expect(inbox.map((message) => message.id)).toContain(messageId);
    });
});

describe('A .INBOX folder is the Maildir root, not a mailbox of its own', () => {
    let userId: string;
    let token: string;
    let email: string;

    beforeAll(async () => {
        email = `inboxalias-${crypto.randomUUID()}@test.eigen.is`;
        const user = await createTestUser(email, 'testpassword123', 'Inbox Alias Test');
        userId = user.id;
        token = user.sessionToken;
        expect((await authedRequest(token, `/home/${userId}/size`)).status).toBe(200);

        const eml = makeEml('Delivered to the real inbox', { to: email });
        const delivered = await deliver(email, eml);
        expect(delivered.status).toBe(200);

        // Dovecot never makes this folder, but a restore or a stray client can leave one behind.
        mkdirSync(join(maildirOf(userId), '.INBOX', 'cur'), { recursive: true });
    });

    test('listing twice leaves the inbox holding its message and lists no second INBOX', async () => {
        const first = await listMailboxes(token, userId);
        expect(first.filter((box) => box.path === MAILBOX_INBOX)).toHaveLength(1);

        const second = await listMailboxes(token, userId);
        expect(second.filter((box) => box.path === MAILBOX_INBOX)).toHaveLength(1);

        const inbox = await mailboxRows(await authedRequest(token, `/mail/${userId}/mailbox/inbox`));
        expect(inbox.map((message) => message.subject)).toContain('Delivered to the real inbox');
    });
});

describe('A folder outside the standard six stays fresh without a watcher', () => {
    // A user whose Filed folder the background reconcile has read once, so a file seeded after this lands after it.
    async function filedUser() {
        const email = `nowatcher-${crypto.randomUUID()}@test.eigen.is`;
        const user = await createTestUser(email, 'testpassword123', 'No Watcher Test');
        // The first listing attaches the standard folders' watchers, so the test's listings don't.
        await listMailboxes(user.sessionToken, user.id);

        seedMaildirFolder(user.id, 'Filed');
        const firstId = `${Date.now()}.first`;
        seedMaildirFile(user.id, 'Filed', firstId, makeEml('Filed before the first listing', { to: email }), {
            dir: 'new',
        });
        const filed = await mailboxWhenCounting(user.sessionToken, user.id, 'Filed', 1);
        return { userId: user.id, token: user.sessionToken, email, firstId, filed };
    }

    function fileByClient(userId: string, email: string, subject: string): string {
        const id = `${crypto.randomUUID()}.filed`;
        seedMaildirFile(userId, 'Filed', id, makeEml(subject, { to: email }), { dir: 'new' });
        return id;
    }

    test('listings inside the interval kick no second reconcile', async () => {
        const { userId, token, email, firstId, filed } = await filedUser();
        const filedTotal = async () =>
            findOrFail(await listMailboxes(token, userId), (box) => box.path === 'Filed').total;
        // A listing counts the message only once the reconcile it kicked has read the folder, so the file below
        // lands after that read.
        expect(filed.total).toBe(1);

        fileByClient(userId, email, 'Filed by an IMAP client');

        // No watcher on this folder, and its reconcile is due again only after a minute: the listing reports the
        // index as it stands and rescans nothing. A flag change queues behind any reconcile a listing kicked, so the
        // count read after it is the one that reconcile would have left.
        expect(await filedTotal()).toBe(1);
        expect((await setMessageFlags(token, userId, [firstId], { read: true })).status).toBe(200);
        expect(await filedTotal()).toBe(1);
    });

    test('opening the folder reconciles it regardless, and a file an IMAP client filed announces no new mail', async () => {
        const { userId, token, email } = await filedUser();
        const filedId = fileByClient(userId, email, 'Filed by an IMAP client');
        expect((await rowsOnceListing(token, userId, 'Filed', filedId)).map((message) => message.id)).toContain(
            filedId,
        );
        expect(await mailNotificationCount(token, userId)).toBe(0);
    });

    test('a folder opened again picks up what was filed while it was closed', async () => {
        const { userId, token, email } = await filedUser();
        const filedId = fileByClient(userId, email, 'Filed by an IMAP client');
        await rowsOnceListing(token, userId, 'Filed', filedId);

        const openedId = fileByClient(userId, email, 'Filed while the folder was closed');
        const ids = (await rowsOnceListing(token, userId, 'Filed', openedId)).map((message) => message.id);
        expect(ids).toContain(filedId);
        expect(ids).toContain(openedId);
    });
});

describe('A folder an IMAP client deletes or renames', () => {
    let userId: string;
    let token: string;

    const found = async () => (await getHome(userId)).mail.search({ q: 'Zanzibarquote', limit: 10 });

    async function seedIndexed(...mailboxes: string[]): Promise<void> {
        for (const mailbox of mailboxes) {
            seedMaildirFolder(userId, mailbox);
            seedMaildirFile(userId, mailbox, crypto.randomUUID(), makeEml(`Zanzibarquote in ${mailbox}`));
        }
        // A listing skips a watched folder such as Archive, whose watch event may come late or not at all on macOS;
        // opening a folder with no rows waits for a sync that reads it.
        for (const mailbox of mailboxes) {
            expect((await authedRequest(token, `/mail/${userId}/mailbox/${encodeURIComponent(mailbox)}`)).status).toBe(
                200,
            );
        }
        // A new home has synced no folder yet, so its first listing syncs them all.
        await evictHome(userId);
    }

    beforeEach(async () => {
        const email = `gonebox-${crypto.randomUUID()}@test.eigen.is`;
        const user = await createTestUser(email, 'testpassword123', 'Gone Box Test');
        userId = user.id;
        token = user.sessionToken;
        await listMailboxes(token, userId);
    });

    test('a deleted one leaves search and the mail size at the next listing, and no other folder does', async () => {
        // One nested under a deleted name, and one whose cur/ can't be read, which is not a folder that is gone.
        await seedIndexed(MAILBOX_ARCHIVE, 'Old Project', 'Old Project.Kept', 'Unreadable');
        const before = await (await getHome(userId)).mail.size();
        rmSync(boxDir(userId, MAILBOX_ARCHIVE), { recursive: true });
        rmSync(boxDir(userId, 'Old Project'), { recursive: true });
        rmSync(join(boxDir(userId, 'Unreadable'), 'cur'), { recursive: true });
        writeFileSync(join(boxDir(userId, 'Unreadable'), 'cur'), '');

        await listMailboxes(token, userId);

        // Deleted folders sync last, so the others have had theirs once both are gone.
        const left = await eventually(async () => {
            const mailboxes = (await found()).map((message) => message.mailbox);
            return mailboxes.some((mailbox) => [MAILBOX_ARCHIVE, 'Old Project'].includes(mailbox))
                ? undefined
                : mailboxes;
        }, "the deleted folders' rows dropped");
        expect(left.sort()).toEqual(['Old Project.Kept', 'Unreadable']);
        expect(await (await getHome(userId)).mail.size()).toBeLessThan(before);
    });

    test('a renamed one takes its rows along, as a move and not as a delete', async () => {
        await seedIndexed('Before');
        const sse = await collectSSE(userId);
        try {
            const before = await (await getHome(userId)).mail.size();
            renameSync(boxDir(userId, 'Before'), boxDir(userId, 'Renamed'));

            await listMailboxes(token, userId);

            await sse.next((event) => event.type === SSEventType.MAIL_MOVED && event.email.mailbox === 'Renamed');
            expect((await found()).map((message) => message.mailbox)).toEqual(['Renamed']);
            expect(sse.events.some((event) => event.type === SSEventType.MAIL_DELETED)).toBe(false);
            expect(await (await getHome(userId)).mail.size()).toBe(before);
        } finally {
            sse.stop();
        }
    });
});

describe('A standard folder an IMAP client removes gets its watcher back', () => {
    let userId: string;
    let token: string;

    beforeAll(async () => {
        const user = await freshUser('Rewatch Test');
        userId = user.id;
        token = user.sessionToken;
        // The first listing attaches the standard folders' watchers.
        await listMailboxes(token, userId);
    });

    async function counted(mailbox: string): Promise<boolean> {
        return findOrFail(await listMailboxes(token, userId), (box) => box.path === mailbox).total > 0;
    }

    test('a folder deleted and recreated is watched again once listed', async () => {
        // Proves the listing's re-attach only on Linux: on macOS the removal mostly fires no event, so the old watcher
        // survives and indexes the recreated folder itself.
        // Opened while every folder still has its watcher, so opening it attaches none.
        const sse = await collectSSE(userId);
        try {
            rmSync(boxDir(userId, MAILBOX_JUNK), { recursive: true });
            // A sleep, not a fence: the gap between an IMAP client's DELETE and CREATE is what lets the old watcher die
            // first, and on macOS the removal mostly fires no event to await. Without the listing's re-attach it fails.
            await Bun.sleep(100);
            seedMaildirFolder(userId, MAILBOX_JUNK);
            await listMailboxes(token, userId);

            await fileUntilIndexed(sse, userId, MAILBOX_JUNK);
            expect(await counted(MAILBOX_JUNK)).toBe(true);
        } finally {
            sse.stop();
        }
    });

    test('a folder recreated before the watcher notices is watched again without a listing', async () => {
        const sse = await collectSSE(userId);
        rmSync(boxDir(userId, MAILBOX_TRASH), { recursive: true });
        seedMaildirFolder(userId, MAILBOX_TRASH);
        try {
            // Opening waits out the syncs the removal itself kicked, so only a live watcher can index what follows.
            expect((await authedRequest(token, `/mail/${userId}/mailbox/${MAILBOX_TRASH}`)).status).toBe(200);
            await fileUntilIndexed(sse, userId, MAILBOX_TRASH);
        } finally {
            sse.stop();
        }
    });

    test('a folder missing when the home loads is watched once it exists and is listed', async () => {
        await evictHome(userId);
        rmSync(boxDir(userId, MAILBOX_ARCHIVE), { recursive: true });
        expect((await authedRequest(token, `/home/${userId}/size`)).status).toBe(200);

        seedMaildirFolder(userId, MAILBOX_ARCHIVE);
        await listMailboxes(token, userId);
        // Opened after the listing, so only the listing can have given the folder its watcher.
        const sse = await collectSSE(userId);
        try {
            await fileUntilIndexed(sse, userId, MAILBOX_ARCHIVE);
            expect(await counted(MAILBOX_ARCHIVE)).toBe(true);
        } finally {
            sse.stop();
        }
    });

    test("a folder's new/ missing when the watchers start is watched once it exists", async () => {
        await evictHome(userId);
        const home = await getHome(userId);
        rmSync(join(boxDir(userId, MAILBOX_INBOX), 'new'), { recursive: true });
        await home.mail.watchFolders();
        mkdirSync(join(boxDir(userId, MAILBOX_INBOX), 'new'));
        await home.mail.watchFolders();

        // Only a watcher on new/, or the sync its attach runs, can index what lands there.
        const sse = await collectSSE(userId);
        try {
            await fileUntilIndexed(sse, userId, MAILBOX_INBOX);
            const heard = sse.events.flatMap((event) =>
                event.type === SSEventType.MAIL_RECEIVED && event.email.mailbox === MAILBOX_INBOX
                    ? [event.email.id]
                    : [],
            );
            const listed = await mailboxRows(await authedRequest(token, `/mail/${userId}/mailbox/inbox`));
            expect(listed.map((message) => message.id)).toEqual(expect.arrayContaining(heard));
        } finally {
            sse.stop();
        }
    });
});
