// A bulk move, delete or flag change acts on every message it names in one request: the lists and the folder counts
// show all of them changed, an id already gone is skipped, a message whose file can't be changed is answered as a
// failure while the rest still change, and every message still gets its own event, which other tabs read. A file an
// IMAP client renamed before a sync saw it still changes. A select-all of a thousand rows used to send a request per
// message, and the rate limit answered the rest, the session check included, with a 429.
import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { existsSync, readdirSync, renameSync, rmSync } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { join } from 'node:path';
import { MAX_BULK_MESSAGE_IDS } from '@workspace/lib/constants/mail';
import { MAILBOX_ARCHIVE, MAILBOX_INBOX, MAILBOX_TRASH } from '@workspace/lib/constants/mailboxes';
import type { BulkResult } from '@workspace/lib/types/bulk';
import type { EmailSummary, MaildirMailbox } from '@workspace/lib/types/mail';
import { SSEventType } from '@workspace/lib/types/sse';
import { getHome } from '../../lib/home';
import { MailDB } from '../../lib/mail/maildb';
import {
    boxDir,
    deleteMessages,
    makeEml,
    moveMessages,
    seedMaildirFile,
    seedMaildirFolder,
    setMessageFlags,
} from '../mail-test-helpers';
import type { TestUser } from '../setup';
import { app, assertJson, authedRequest, collectSSE, createTestUser, ensureServer } from '../setup';

let user: TestUser;

beforeAll(async () => {
    await ensureServer();
    user = await createTestUser(`bulk-${Date.now()}@test.eigen.is`, 'testpassword123', 'Bulk Mail');
});

async function deliver(subject: string, to = user): Promise<string> {
    const eml = ['From: sender@external.com', `To: ${to.email}`, `Subject: ${subject}`, '', subject].join('\r\n');
    const res = await app.handle(
        new Request(`http://localhost/mail/deliver/${to.email}`, {
            method: 'POST',
            headers: { 'Content-Type': 'message/rfc822' },
            body: new TextEncoder().encode(eml).buffer as ArrayBuffer,
        }),
    );
    expect(res.status).toBe(200);
    return res.text();
}

async function deliverMany(prefix: string, count: number): Promise<string[]> {
    const ids: string[] = [];
    for (let i = 0; i < count; i++) ids.push(await deliver(`${prefix} ${i}`));
    return ids;
}

// A folder outside the standard six, so no watcher syncs it while a test changes its files.
async function seededFolder(name: string, count: number): Promise<{ box: string; ids: string[] }> {
    // Loaded first: a home whose Maildir already exists makes none of the standard folders.
    const mail = (await getHome(user.id)).mail;
    const box = `${name}-${Date.now()}`;
    seedMaildirFolder(user.id, box);
    for (let i = 0; i < count; i++) seedMaildirFile(user.id, box, `${Date.now()}.${name}${i}`, makeEml(`${name} ${i}`));
    const rows = await mail.mailboxGet(box, { limit: 500 });
    return { box, ids: rows.map((row) => row.id) };
}

// Runs a move that calls `beforeWrite` before each of its index writes, numbered from 1.
async function moveWatchingWrites(
    ids: string[],
    target: string,
    beforeWrite: (write: number) => void,
): Promise<Response> {
    const updateFiles = MailDB.prototype.updateFiles;
    let writes = 0;
    const spy = spyOn(MailDB.prototype, 'updateFiles').mockImplementation(function (this: MailDB, files) {
        beforeWrite(++writes);
        updateFiles.call(this, files);
    });
    try {
        return await moveMessages(user.sessionToken, user.id, ids, target);
    } finally {
        spy.mockRestore();
    }
}

async function idsIn(mailbox: string): Promise<string[]> {
    const res = await authedRequest(user.sessionToken, `/mail/${user.id}/mailbox/${mailbox}?limit=500`);
    return (await assertJson<EmailSummary[]>(res)).map((m) => m.id);
}

async function counts(mailbox: string): Promise<{ total: number; unread: number }> {
    const boxes = await assertJson<MaildirMailbox[]>(
        await authedRequest(user.sessionToken, `/mail/${user.id}/mailboxes`),
    );
    const box = boxes.find((b) => b.path === mailbox);
    if (!box) throw new Error(`no ${mailbox}`);
    return { total: box.total, unread: box.unread };
}

describe('A bulk move', () => {
    test('moves every message it names, and the lists and counts show all of them', async () => {
        const ids = await deliverMany('Archive me', 30);
        const inboxBefore = await counts(MAILBOX_INBOX);
        const archiveBefore = await counts(MAILBOX_ARCHIVE);

        const res = await moveMessages(user.sessionToken, user.id, ids, MAILBOX_ARCHIVE);

        expect(await assertJson<BulkResult>(res)).toEqual({ failed: [] });
        const inbox = await idsIn(MAILBOX_INBOX);
        expect(ids.filter((id) => inbox.includes(id))).toEqual([]);
        const archive = await idsIn(MAILBOX_ARCHIVE);
        expect(ids.filter((id) => !archive.includes(id))).toEqual([]);
        expect(await counts(MAILBOX_INBOX)).toEqual({
            total: inboxBefore.total - 30,
            unread: inboxBefore.unread - 30,
        });
        expect(await counts(MAILBOX_ARCHIVE)).toEqual({
            total: archiveBefore.total + 30,
            unread: archiveBefore.unread + 30,
        });
    });

    test('skips an id already gone and one already in the target', async () => {
        const [moving, staying] = await deliverMany('Partly moved', 2);
        expect((await moveMessages(user.sessionToken, user.id, [staying], MAILBOX_ARCHIVE)).status).toBe(200);

        const res = await moveMessages(
            user.sessionToken,
            user.id,
            [moving, 'no-such-message', staying],
            MAILBOX_ARCHIVE,
        );

        expect(await assertJson<BulkResult>(res)).toEqual({ failed: [] });
        expect(await idsIn(MAILBOX_ARCHIVE)).toEqual(expect.arrayContaining([moving, staying]));
    });

    test('answers a message whose file cannot be moved as a failure, and moves the rest', async () => {
        const [stuck, ...rest] = await deliverMany('Stuck', 3);
        const realRename = fsPromises.rename;
        const renameSpy = spyOn(fsPromises, 'rename').mockImplementation(async (from, to) => {
            if (String(from).includes(stuck)) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
            return realRename(from, to);
        });
        let res: Response;
        try {
            res = await moveMessages(user.sessionToken, user.id, [stuck, ...rest], MAILBOX_ARCHIVE);
        } finally {
            renameSpy.mockRestore();
        }

        const { failed } = await assertJson<BulkResult>(res);
        expect(failed.map((f) => f.id)).toEqual([stuck]);
        expect(failed[0].message).not.toContain('/');
        expect(await idsIn(MAILBOX_INBOX)).toContain(stuck);
        expect(await idsIn(MAILBOX_ARCHIVE)).toEqual(expect.arrayContaining(rest));
    });

    test('sends each moved message its own event, as a single move did', async () => {
        const ids = await deliverMany('Evented', 3);
        const tab = await collectSSE(user.id);
        try {
            expect((await moveMessages(user.sessionToken, user.id, ids, MAILBOX_ARCHIVE)).status).toBe(200);
            const moved = tab.events.flatMap((event) =>
                event.type === SSEventType.MAIL_MOVED && ids.includes(event.mail.messageId) ? [event.mail] : [],
            );
            expect(moved.map((mail) => mail.messageId).toSorted()).toEqual(ids.toSorted());
            for (const mail of moved) {
                expect(mail.mailbox).toBe(MAILBOX_INBOX);
                expect('email' in mail && mail.email.mailbox).toBe(MAILBOX_ARCHIVE);
            }
        } finally {
            tab.stop();
        }
    });

    test('naming no message, more than the cap, or a name longer than a file name is refused', async () => {
        const tooMany = Array.from({ length: MAX_BULK_MESSAGE_IDS + 1 }, (_, i) => `id-${i}`);
        expect((await moveMessages(user.sessionToken, user.id, [], MAILBOX_ARCHIVE)).status).toBe(422);
        expect((await moveMessages(user.sessionToken, user.id, tooMany, MAILBOX_ARCHIVE)).status).toBe(422);
        expect((await moveMessages(user.sessionToken, user.id, ['x'.repeat(256)], MAILBOX_ARCHIVE)).status).toBe(422);
        expect((await moveMessages(user.sessionToken, user.id, ['id-0'], 'x'.repeat(256))).status).toBe(422);
    });
});

describe('A bulk delete', () => {
    test('deletes every message it names for good, skips one already gone, and the counts follow', async () => {
        const ids = await deliverMany('Delete me', 5);
        expect((await moveMessages(user.sessionToken, user.id, ids, MAILBOX_TRASH)).status).toBe(200);
        const trashBefore = await counts(MAILBOX_TRASH);

        const res = await deleteMessages(user.sessionToken, user.id, [...ids, 'no-such-message']);

        expect(await assertJson<BulkResult>(res)).toEqual({ failed: [] });
        const trash = await idsIn(MAILBOX_TRASH);
        expect(ids.filter((id) => trash.includes(id))).toEqual([]);
        expect((await counts(MAILBOX_TRASH)).total).toBe(trashBefore.total - 5);
        expect(await assertJson<BulkResult>(await deleteMessages(user.sessionToken, user.id, ids))).toEqual({
            failed: [],
        });
    });
});

describe('A bulk flag change', () => {
    test('marks every message read, and the unread count follows', async () => {
        const ids = await deliverMany('Read me', 4);
        expect((await setMessageFlags(user.sessionToken, user.id, [ids[0]], { read: true })).status).toBe(200);
        const before = await counts(MAILBOX_INBOX);

        const res = await setMessageFlags(user.sessionToken, user.id, [...ids, 'no-such-message'], { read: true });

        expect(await assertJson<BulkResult>(res)).toEqual({ failed: [] });
        expect((await counts(MAILBOX_INBOX)).unread).toBe(before.unread - 3);
    });

    test('sends one flags event for each message it changed', async () => {
        const ids = await deliverMany('Flag evented', 2);
        const tab = await collectSSE(user.id);
        try {
            expect((await setMessageFlags(user.sessionToken, user.id, ids, { read: true })).status).toBe(200);
            const changed = tab.events.flatMap((event) =>
                event.type === SSEventType.MAIL_FLAGS_CHANGED && ids.includes(event.mail.messageId) ? [event.mail] : [],
            );
            expect(changed.map((mail) => mail.messageId).toSorted()).toEqual(ids.toSorted());
        } finally {
            tab.stop();
        }
    });

    test('flags every message and leaves its read state alone', async () => {
        const ids = await deliverMany('Flag me', 3);

        expect((await setMessageFlags(user.sessionToken, user.id, ids, { flagged: true })).status).toBe(200);

        const res = await authedRequest(user.sessionToken, `/mail/${user.id}/mailbox/${MAILBOX_INBOX}?limit=500`);
        const rows = (await assertJson<EmailSummary[]>(res)).filter((m) => ids.includes(m.id));
        expect(rows.map((m) => [m.isFlagged, m.isRead])).toEqual(ids.map(() => [true, false]));
    });
});

// An IMAP client that sets a flag renames the file, such as `…:2,` to `…:2,S`, and the index learns it only at the
// next sync. No tab is open for this user, so no watcher syncs between the rename and the request.
describe('A file an IMAP client renamed before a sync saw it', () => {
    test('still takes a flag change and a move', async () => {
        const reader = await createTestUser(`bulk-renamed-${Date.now()}@test.eigen.is`, 'testpassword123', 'Renamed');
        const id = await deliver('Read in a mail app', reader);
        const inbox = join(boxDir(reader.id, MAILBOX_INBOX), 'cur');
        const archive = join(boxDir(reader.id, MAILBOX_ARCHIVE), 'cur');
        const named = (dir: string) => readdirSync(dir).filter((f) => f.startsWith(id));
        const base = named(inbox)[0].split(':')[0];
        const renameTo = (flags: string) => renameSync(join(inbox, named(inbox)[0]), join(inbox, `${base}:2,${flags}`));

        renameTo('S');
        const flagged = await setMessageFlags(reader.sessionToken, reader.id, [id], { flagged: true });
        expect(await assertJson<BulkResult>(flagged)).toEqual({ failed: [] });
        expect(named(inbox)).toEqual([`${base}:2,FS`]);

        renameTo('FRS');
        const moved = await moveMessages(reader.sessionToken, reader.id, [id], MAILBOX_ARCHIVE);
        expect(await assertJson<BulkResult>(moved)).toEqual({ failed: [] });
        expect(named(inbox)).toEqual([]);
        expect(named(archive)).toEqual([`${base}:2,FRS`]);
    });

    test('takes a flag change it already has, and its row, event and count follow', async () => {
        const mail = (await getHome(user.id)).mail;
        const box = `Read-elsewhere-${Date.now()}`;
        seedMaildirFolder(user.id, box);
        const file = seedMaildirFile(user.id, box, `${Date.now()}.unread`, makeEml('Read in a mail app'), {
            flags: '',
        });
        const [{ id }] = await mail.mailboxGet(box);
        renameSync(file, `${file}S`);
        const tab = await collectSSE(user.id);
        let res: Response;
        try {
            res = await setMessageFlags(user.sessionToken, user.id, [id], { read: true });
        } finally {
            tab.stop();
        }

        expect(await assertJson<BulkResult>(res)).toEqual({ failed: [] });
        const changed = tab.events.filter(
            (event) => event.type === SSEventType.MAIL_FLAGS_CHANGED && event.mail.messageId === id,
        );
        expect(changed.length).toBe(1);
        expect(mail.messageGetSummary(id)?.isRead).toBe(true);
        expect((await counts(box)).unread).toBe(0);
    });

    test('is still deleted, and no sync brings it back', async () => {
        const reader = await createTestUser(`bulk-unlinked-${Date.now()}@test.eigen.is`, 'testpassword123', 'Unlinked');
        await deliver('Keeps the inbox indexed', reader);
        const id = await deliver('Read, then deleted', reader);
        const inbox = join(boxDir(reader.id, MAILBOX_INBOX), 'cur');
        const named = () => readdirSync(inbox).filter((f) => f.startsWith(id));
        renameSync(join(inbox, named()[0]), join(inbox, `${named()[0].split(':')[0]}:2,S`));

        const deleted = await deleteMessages(reader.sessionToken, reader.id, [id]);

        expect(await assertJson<BulkResult>(deleted)).toEqual({ failed: [] });
        expect(named()).toEqual([]);
        const res = await authedRequest(reader.sessionToken, `/mail/${reader.id}/mailbox/${MAILBOX_INBOX}`);
        expect((await assertJson<EmailSummary[]>(res)).map((m) => m.id)).not.toContain(id);
    });
});

describe('A batch whose index write fails partway', () => {
    test('still counts the chunks it finished, and answers the rest as failed', async () => {
        const { ids } = await seededFolder('Half-written', 300);
        const target = `Half-target-${Date.now()}`;
        seedMaildirFolder(user.id, target);
        const tab = await collectSSE(user.id);
        let res: Response;
        try {
            res = await moveWatchingWrites(ids, target, (write) => {
                if (write === 2) throw new Error('SQLITE_IOERR');
            });
        } finally {
            tab.stop();
        }

        const { failed } = await assertJson<BulkResult>(res);
        const moved = tab.events.flatMap((event) =>
            event.type === SSEventType.MAIL_MOVED && ids.includes(event.mail.messageId) ? [event.mail.messageId] : [],
        );
        expect(moved.length).toBe(250);
        expect(failed.length).toBe(50);
        expect([...moved, ...failed.map((f) => f.id)].toSorted()).toEqual(ids.toSorted());
        expect(failed.filter((f) => f.message.includes('/'))).toEqual([]);
        expect(moved.filter((id) => !ids.includes(id))).toEqual([]);
        const inTarget = await idsIn(target);
        expect(moved.filter((id) => !inTarget.includes(id))).toEqual([]);
    });
});

// As an IMAP client leaves a folder it deleted: the index still names its messages.
describe('A message whose folder is gone', () => {
    test('is deleted, and a move or a flag change skips it and drops its row', async () => {
        const { box, ids } = await seededFolder('Gone', 3);
        rmSync(boxDir(user.id, box), { recursive: true });
        const [deleted, moved, flagged] = ids;

        const answers = [
            await deleteMessages(user.sessionToken, user.id, [deleted]),
            await moveMessages(user.sessionToken, user.id, [moved], MAILBOX_ARCHIVE),
            await setMessageFlags(user.sessionToken, user.id, [flagged], { flagged: true }),
        ];

        for (const res of answers) expect(await assertJson<BulkResult>(res)).toEqual({ failed: [] });
        const mail = (await getHome(user.id)).mail;
        expect(ids.map((id) => mail.messageGetSummary(id))).toEqual([undefined, undefined, undefined]);
        expect(existsSync(boxDir(user.id, box))).toBe(false);
    });

    test('a move into a folder deleted between chunks fails the rest, and the folder stays gone', async () => {
        const { box, ids } = await seededFolder('Before-gone', 300);
        const target = `Deleted-target-${Date.now()}`;
        seedMaildirFolder(user.id, target);

        const res = await moveWatchingWrites(ids, target, (write) => {
            if (write === 1) rmSync(boxDir(user.id, target), { recursive: true });
        });

        const { failed } = await assertJson<BulkResult>(res);
        expect(failed.length).toBe(50);
        expect(existsSync(boxDir(user.id, target))).toBe(false);
        const mail = (await getHome(user.id)).mail;
        expect(failed.map((f) => mail.messageGetSummary(f.id)?.mailbox)).toEqual(failed.map(() => box));
    });
});
