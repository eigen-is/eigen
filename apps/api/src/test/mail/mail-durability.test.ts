import { beforeAll, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import {
    copyFileSync,
    existsSync,
    fstatSync,
    readdirSync,
    readFileSync,
    statSync,
    utimesSync,
    writeFileSync,
} from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import * as fsPromises from 'node:fs/promises';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { MAILBOX_DRAFTS, MAILBOX_INBOX, MAILBOX_TRASH } from '@workspace/lib/constants/mailboxes';
import type { Home } from '../../lib/home';
import { getHome } from '../../lib/home';
import { MaildirStore, readMailTotalSize } from '../../lib/mail/maildir-store';
import { boxDir, maildirOf, makeEml, seedMaildirFolder } from '../mail-test-helpers';
import { rejectionOf } from '../rejection-test-helpers';
import { ensureServer, freshUser } from '../setup';
import { TEST_DATA_DIR } from '../test-env';
import { testUnlessRoot, whileUnreadable } from '../unreadable-test-helpers';
import { eventually, present } from '../wait-test-helpers';

// Durability can only be proven by killing the machine, so what these tests pin is the protocol that buys
// it: the bytes are fsynced before the rename that publishes them, and every directory whose entries the
// index depends on is fsynced after. Each maildir write path is driven through the mail domain while
// FileHandle.sync and fs.promises.rename are spied, and every synced fd is identified by its inode.

let counter = 0;

beforeAll(async () => {
    await ensureServer();
});

// A user per test: a fault test leaves files in new/ or tmp/ that another test's listing or directory read sees.
async function mailUser() {
    const user = await freshUser('Durability');
    // The welcome mail is filed straight into cur/ with its row, so new/ is empty below.
    const home = await getHome(user.id);
    const box = (mailbox: string) => boxDir(user.id, mailbox);
    const inbox = (dir: string) => join(box(MAILBOX_INBOX), dir);
    const saveDraft = (subject: string, text: string, id?: string) =>
        home.mail.messageHandleDraft({
            id,
            subject,
            to: { value: [{ address: 'bob@test.eigen.is', name: 'Bob' }], text: 'bob@test.eigen.is' },
            text,
            html: `<p>${text}</p>`,
        });
    const draftFiles = (id: string) =>
        readdirSync(join(box(MAILBOX_DRAFTS), 'cur')).filter((name) => name.startsWith(`${id},`));
    return { userId: user.id, home, box, inbox, saveDraft, draftFiles };
}

const eml = (subject: string) => Buffer.from(makeEml(subject, { to: 'durability@test.eigen.is' }), 'utf-8');

async function syncProto(): Promise<{ sync: () => Promise<void> }> {
    const probe = await open(TEST_DATA_DIR, 'r');
    const proto: { sync: () => Promise<void> } = Object.getPrototypeOf(probe);
    await probe.close();
    return proto;
}

// Labels every sync, rename and unlink the operation performs: a directory by the name the caller gave its
// path, anything else by kind. Inodes identify the directories because a file descriptor carries no path,
// and they are resolved after the fact so a directory the operation itself creates can be labeled too.
async function record(dirs: Record<string, string>, fn: () => Promise<void>): Promise<string[]> {
    const handleProto = await syncProto();

    const events: (string | number)[] = [];
    const realSync = handleProto.sync;
    const syncSpy = spyOn(handleProto, 'sync').mockImplementation(async function (this: FileHandle) {
        const stat = fstatSync(this.fd);
        events.push(stat.isDirectory() ? stat.ino : 'file');
        return realSync.call(this);
    });
    const realRename = fsPromises.rename;
    const renameSpy = spyOn(fsPromises, 'rename').mockImplementation(async (from, to) => {
        events.push('rename');
        return realRename(from, to);
    });
    const realUnlink = fsPromises.unlink;
    const unlinkSpy = spyOn(fsPromises, 'unlink').mockImplementation(async (target) => {
        events.push('unlink');
        return realUnlink(target);
    });

    try {
        await fn();
    } finally {
        syncSpy.mockRestore();
        renameSpy.mockRestore();
        unlinkSpy.mockRestore();
    }

    const byIno = new Map<number, string>();
    for (const [label, dir] of Object.entries(dirs)) byIno.set(statSync(dir).ino, label);
    return events.map((event) => (typeof event === 'string' ? event : (byIno.get(event) ?? 'other dir')));
}

describe('Maildir write durability', () => {
    test('a delivery fsyncs the message before the rename into cur/', async () => {
        const { home, inbox } = await mailUser();
        const dirs = { tmp: inbox('tmp'), new: inbox('new'), cur: inbox('cur') };

        const events = await record(dirs, async () => {
            await home.mail.mailboxDeliver(eml('Durable delivery'));
        });

        // Publishing out of tmp/ does not fsync the staging directory: nothing indexes a name there, and a
        // resurrected one is swept.
        expect(events).toEqual(['file', 'rename', 'cur']);
        expect(readdirSync(dirs.tmp)).toEqual([]);
    });

    test('a draft save fsyncs the EML before the rename into Drafts cur/', async () => {
        const { home, box } = await mailUser();
        const dirs = {
            tmp: join(box(MAILBOX_DRAFTS), 'tmp'),
            cur: join(box(MAILBOX_DRAFTS), 'cur'),
        };

        const events = await record(dirs, async () => {
            await home.mail.messageHandleDraft({
                subject: 'Durable draft',
                to: { value: [{ address: 'bob@test.eigen.is', name: 'Bob' }], text: 'bob@test.eigen.is' },
                text: 'draft body',
                html: '<p>draft body</p>',
            });
        });

        expect(events).toEqual(['file', 'rename', 'cur']);
        expect(readdirSync(dirs.tmp)).toEqual([]);
    });

    test('a re-save lands the new file and its fsyncs before the old file goes', async () => {
        const { home, box, saveDraft, draftFiles } = await mailUser();
        const draft = await saveDraft('Ordered save', 'first');
        const cur = join(box(MAILBOX_DRAFTS), 'cur');

        const events = await record({ cur, tmp: join(box(MAILBOX_DRAFTS), 'tmp') }, async () => {
            await saveDraft('Ordered save', 'final', draft.id);
        });

        expect(events).toEqual(['file', 'rename', 'cur', 'unlink', 'cur']);
        expect(draftFiles(draft.id).length).toBe(1);
        expect(await home.mail.size()).toBe(await readMailTotalSize(home.fs));
    });

    // Dovecot keys a UID on the name before the `:`. A save that kept it would serve new bytes under an old UID.
    test('two saves of the same size land under two names, with one file on disk', async () => {
        const { home, saveDraft, draftFiles } = await mailUser();
        const draft = await saveDraft('Same size', 'aaaa');
        const [first] = draftFiles(draft.id);
        const saved = await saveDraft('Same size', 'bbbb', draft.id);

        expect(saved.size).toBe(draft.size);
        const files = draftFiles(draft.id);
        expect(files).toHaveLength(1);
        expect(files[0].split(':')[0]).not.toBe(first.split(':')[0]);
        expect(files[0]).toContain(`,S=${saved.size}:2,`);
        expect(present(await home.mail.messageGet(draft.id), 'the draft').text).toContain('bbbb');
        expect(await home.mail.size()).toBe(await readMailTotalSize(home.fs));
    });

    test('a flag change keeps the name a save gave, and the id stays', async () => {
        const { home, saveDraft, draftFiles } = await mailUser();
        const saved = await saveDraft('Flagged', 'words');
        const [named] = draftFiles(saved.id);
        await home.mail.messagesSetFlags([saved.id], { flagged: true });

        const [file] = draftFiles(saved.id);
        expect(file.split(':')[0]).toBe(named.split(':')[0]);
        expect(file.endsWith(':2,DFS')).toBe(true);
        await home.mail.mailboxGet(MAILBOX_DRAFTS);
        expect(Buffer.from(await home.mail.messageGetFile(saved.id)).toString()).toContain('words');
    });

    test('a save that throws on a missing staged part leaves the draft whole', async () => {
        const { home, saveDraft, draftFiles } = await mailUser();
        const draft = await saveDraft('Whole draft', 'the words that must stay');
        const files = draftFiles(draft.id);
        const before = await home.mail.size();

        const error = await rejectionOf(
            home.mail.messageHandleDraft(
                { id: draft.id, subject: 'Lost', text: 'replacement', html: '<p>replacement</p>' },
                { tempAttachmentIds: ['never-staged'] },
            ),
        );
        expect(error.message).toContain("Temp attachment 'never-staged' not found");

        const read = present(await home.mail.messageGet(draft.id), 'the draft');
        expect(read.subject).toBe('Whole draft');
        expect(read.text).toContain('the words that must stay');
        expect(draftFiles(draft.id)).toEqual(files);
        expect(await home.mail.size()).toBe(before);
    });

    // A crash inside a save leaves two files with one id. The older must go: a stray that wins a later sync shadows
    // every save after it, and left behind a send it would pull the message's row back out of Sent.
    describe('after a crash left two files with one draft id', () => {
        const OLD_MTIME = new Date(Date.now() - 60 * 60 * 1000);

        test('a sync keeps the file the row names when it is the newer', async () => {
            const { home, box, saveDraft, draftFiles } = await mailUser();
            const draft = await saveDraft('Crash after the row', 'the new words');
            const cur = join(box(MAILBOX_DRAFTS), 'cur');
            const [file] = draftFiles(draft.id);
            const raw = readFileSync(join(cur, file), 'utf8').replace('the new words', 'the old words 12345');
            const stray = `${draft.id},S=${raw.length}:2,DS`;
            writeFileSync(join(cur, stray), raw);
            utimesSync(join(cur, stray), OLD_MTIME, OLD_MTIME);

            await eventually(async () => {
                await home.mail.mailboxGet(MAILBOX_DRAFTS);
                return draftFiles(draft.id).length === 1;
            }, 'the stray removed');

            expect(draftFiles(draft.id)).toEqual([file]);
            expect(present(await home.mail.messageGet(draft.id), 'the draft').text).toContain('the new words');
            expect(await home.mail.size()).toBe(await readMailTotalSize(home.fs));
        });

        test('a sync moves the row to the new file when the crash came before the row', async () => {
            const { home, box, saveDraft, draftFiles } = await mailUser();
            const draft = await saveDraft('Crash before the row', 'the old words');
            const cur = join(box(MAILBOX_DRAFTS), 'cur');
            const oldPath = join(cur, draftFiles(draft.id)[0]);
            const raw = readFileSync(oldPath, 'utf8').replace('the old words', 'the newest words here');
            const landed = `${draft.id},S=${raw.length}:2,DS`;
            writeFileSync(join(cur, landed), raw);
            utimesSync(oldPath, OLD_MTIME, OLD_MTIME);

            await eventually(async () => {
                await home.mail.mailboxGet(MAILBOX_DRAFTS);
                if (existsSync(oldPath)) return undefined;
                const read = await home.mail.messageGetFile(draft.id).catch(() => undefined);
                return (read && Buffer.from(read).toString().includes('the newest words here')) || undefined;
            }, 'the row on the new file');

            expect(draftFiles(draft.id)).toEqual([landed]);
            expect(await home.mail.size()).toBe(await readMailTotalSize(home.fs));
        });

        testUnlessRoot('a sync that cannot read the age of a draft deletes neither file', async () => {
            const { home, box, saveDraft, draftFiles } = await mailUser();
            const draft = await saveDraft('Unreadable newer file', 'the new words');
            const cur = join(box(MAILBOX_DRAFTS), 'cur');
            const [file] = draftFiles(draft.id);
            const raw = readFileSync(join(cur, file), 'utf8').replace('the new words', 'the old words 12345');
            const stray = `${draft.id},S=${raw.length}:2,DS`;

            // The index has a row of the folder, so no list waits for the sync, and only the log says it failed.
            const logged = spyOn(console, 'error');
            try {
                await whileUnreadable(join(cur, file), 'folder', async () => {
                    writeFileSync(join(cur, stray), raw);
                    utimesSync(join(cur, stray), OLD_MTIME, OLD_MTIME);
                    await eventually(async () => {
                        await home.mail.mailboxGet(MAILBOX_DRAFTS);
                        const failed = logged.mock.calls.some(
                            ([what, error]) =>
                                String(what).endsWith('mailbox sync failed') && String(error).includes('EACCES'),
                        );
                        return failed || draftFiles(draft.id).length === 1;
                    }, 'a sync of both files');
                    expect(draftFiles(draft.id).toSorted()).toEqual([file, stray].toSorted());
                });
            } finally {
                logged.mockRestore();
            }

            await eventually(async () => {
                await home.mail.mailboxGet(MAILBOX_DRAFTS);
                return draftFiles(draft.id).length === 1;
            }, 'the stray removed');
            expect(draftFiles(draft.id)).toEqual([file]);
            expect(present(await home.mail.messageGet(draft.id), 'the draft').text).toContain('the new words');
        });

        test('a draft deleted after the crash does not come back', async () => {
            const { home, box, saveDraft, draftFiles } = await mailUser();
            const draft = await saveDraft('Deleted after the crash', 'the words');
            const cur = join(box(MAILBOX_DRAFTS), 'cur');
            const copy = `${draft.id},S=1:2,DS`;
            copyFileSync(join(cur, draftFiles(draft.id)[0]), join(cur, copy));
            utimesSync(join(cur, copy), OLD_MTIME, OLD_MTIME);

            await eventually(async () => {
                await home.mail.mailboxGet(MAILBOX_DRAFTS);
                return draftFiles(draft.id).length === 1;
            }, 'one file left');
            await home.mail.messagesDelete([draft.id]);
            await home.mail.mailboxGet(MAILBOX_DRAFTS);

            expect(draftFiles(draft.id)).toEqual([]);
            expect(home.mail.messageGetSummary(draft.id)).toBeUndefined();
        });
    });

    test('a flag change fsyncs the one directory its rename lands in', async () => {
        const { home, inbox } = await mailUser();
        const messageId = await home.mail.mailboxDeliver(eml('Durable flag'));
        const dirs = { cur: inbox('cur') };

        const events = await record(dirs, async () => {
            await home.mail.messagesSetFlags([messageId], { read: true });
        });

        expect(events).toEqual(['rename', 'cur']);
    });

    test('a move fsyncs the target directory and then the one it left', async () => {
        const { home, box, inbox } = await mailUser();
        const messageId = await home.mail.mailboxDeliver(eml('Durable move'));
        const dirs = { inbox: inbox('cur'), trash: join(box(MAILBOX_TRASH), 'cur') };

        const events = await record(dirs, async () => {
            await home.mail.messagesMove([messageId], MAILBOX_TRASH);
        });

        expect(events).toEqual(['rename', 'trash', 'inbox']);
    });

    test('a bulk move renames every message first, then fsyncs the target and the folder they left once', async () => {
        const { home, box, inbox } = await mailUser();
        const ids: string[] = [];
        for (const subject of ['Bulk 1', 'Bulk 2', 'Bulk 3']) ids.push(await home.mail.mailboxDeliver(eml(subject)));
        const dirs = { inbox: inbox('cur'), trash: join(box(MAILBOX_TRASH), 'cur') };

        const events = await record(dirs, async () => {
            await home.mail.messagesMove(ids, MAILBOX_TRASH);
        });

        expect(events).toEqual(['rename', 'rename', 'rename', 'trash', 'inbox']);
    });

    test('a delete fsyncs the directory after the unlink it made durable', async () => {
        const { home, inbox } = await mailUser();
        const messageId = await home.mail.mailboxDeliver(eml('Durable delete'));
        const dirs = { cur: inbox('cur') };

        const events = await record(dirs, async () => {
            await home.mail.messagesDelete([messageId]);
        });

        expect(events).toEqual(['unlink', 'cur']);
    });

    test('a folder rename fsyncs the Maildir after its folder and subfolder moved', async () => {
        const { userId, home } = await mailUser();
        for (const folder of ['Projects', 'Projects.Eigen']) seedMaildirFolder(userId, folder);

        const events = await record({ maildir: maildirOf(userId) }, async () => {
            await home.mail.mailboxRename('Projects', 'Work');
        });

        // The unlink is the lock of Dovecot's subscriptions file.
        expect(events).toEqual(['rename', 'rename', 'maildir', 'unlink']);
    });

    // Trash holds the message before the folder it left loses it, and the held folder is in its place before the
    // Maildir loses it: a crash in between shows it twice and never loses it.
    test('a folder delete fsyncs Trash, the folder it drained, and then both sides of the folder that goes', async () => {
        const { userId, home, box } = await mailUser();
        seedMaildirFolder(userId, 'Projects');
        const id = await home.mail.mailboxDeliver(eml('In a folder'));
        await home.mail.messagesMove([id], 'Projects');
        const held = join(maildirOf(userId), '..', 'deleted-folders');
        const dirs = { trash: join(box(MAILBOX_TRASH), 'cur'), maildir: maildirOf(userId), held };

        const events = await record(dirs, async () => {
            await home.mail.mailboxDelete('Projects');
        });

        // The other directory is the drained cur/, which is gone by now, and the unlink the lock of the subscriptions.
        expect(events).toEqual(['rename', 'trash', 'other dir', 'rename', 'held', 'maildir', 'unlink']);
    });

    test('new/ to cur/ fsyncs cur/ once for the whole batch', async () => {
        // A cold sync of a large new/ would otherwise pay one directory fsync per message for the one
        // directory every rename lands in.
        const { userId, home, box } = await mailUser();
        seedMaildirFolder(userId, 'Batched');
        const dirs = { new: join(box('Batched'), 'new'), cur: join(box('Batched'), 'cur') };
        for (const subject of ['One', 'Two', 'Three']) {
            const body = eml(subject);
            writeFileSync(join(dirs.new, `${Date.now()}.M${counter++}P1Q1.host,S=${body.byteLength}`), body);
        }

        const events = await record(dirs, async () => {
            await home.mail.mailboxGet('Batched');
        });

        expect(events).toEqual(['rename', 'rename', 'rename', 'cur']);
        expect(readdirSync(dirs.new)).toEqual([]);
        expect(readdirSync(dirs.cur)).toHaveLength(3);
    });

    test('a delivery survives a directory fsync the file system refuses', async () => {
        // The message is already in cur/ when a directory fsync fails, so failing the delivery would make
        // the sending MTA retry a message that landed — every retry a duplicate.
        const { home } = await mailUser();
        const handleProto = await syncProto();
        const realSync = handleProto.sync;
        const spy = spyOn(handleProto, 'sync').mockImplementation(async function (this: FileHandle) {
            if (fstatSync(this.fd).isDirectory()) throw new Error('EINVAL: fsync of a directory');
            return realSync.call(this);
        });

        let messageId: string;
        try {
            messageId = await home.mail.mailboxDeliver(eml('Refused directory fsync'));
        } finally {
            spy.mockRestore();
        }

        expect(present(home.mail.messageGetSummary(messageId), 'the delivered row').subject).toBe(
            'Refused directory fsync',
        );
    });

    test('a failed file fsync fails the delivery and stages nothing', async () => {
        const { home, inbox } = await mailUser();
        const handleProto = await syncProto();
        const realSync = handleProto.sync;
        const spy = spyOn(handleProto, 'sync').mockImplementation(async function (this: FileHandle) {
            if (!fstatSync(this.fd).isDirectory()) throw new Error('EIO: fsync of the staged message');
            return realSync.call(this);
        });

        try {
            expect((await rejectionOf(home.mail.mailboxDeliver(eml('Doomed delivery')))).message).toContain('EIO');
        } finally {
            spy.mockRestore();
        }

        expect(readdirSync(inbox('tmp'))).toEqual([]);
        expect(readdirSync(inbox('new'))).toEqual([]);
    });

    test('a new/ rename that fails without an errno fails the sync instead of vanishing', async () => {
        const { userId, home, box } = await mailUser();
        // A folder with no rows yet, so its first open waits for the sync.
        seedMaildirFolder(userId, 'Refused');
        const body = eml('Code-less rename');
        writeFileSync(join(box('Refused'), 'new', `${Date.now()}.M${counter++}P1Q1.host,S=${body.byteLength}`), body);
        const realRename = fsPromises.rename;
        const spy = spyOn(fsPromises, 'rename').mockImplementation(async (from, to) => {
            if (String(from).includes('/new/')) throw new Error('rename refused');
            return realRename(from, to);
        });

        try {
            const error = await rejectionOf(home.mail.mailboxGet('Refused'));
            expect(error.message).toContain('rename refused');
        } finally {
            spy.mockRestore();
        }
    });

    // The sweep a home load starts, run on demand over the same Maildir.
    const sweeper = (home: Home) => {
        const store = new MaildirStore(home);
        return () => store.cleanupStaleTemps();
    };

    // An import stamps its staged file with the day the message arrived, so the file's own time says nothing
    // about how long ago it was written.
    test('an import of an old message lands when the tmp/ sweep runs between its write and its rename', async () => {
        const { home } = await mailUser();
        const sweep = sweeper(home);
        const realRename = fsPromises.rename;
        let sweeps = 0;
        const spy = spyOn(fsPromises, 'rename').mockImplementation(async (from, to) => {
            if (String(from).includes('/Maildir/tmp/')) {
                await sweep();
                sweeps++;
            }
            return realRename(from, to);
        });

        try {
            const old = makeEml('Imported from last spring', { date: new Date('2026-04-20T10:00:00Z') });
            const { id } = await home.mail.messageImport(Buffer.from(old, 'utf-8'));
            expect(sweeps).toBe(1);
            expect((await home.mail.mailboxGet(MAILBOX_INBOX)).emails.some((m) => m.id === id)).toBe(true);
        } finally {
            spy.mockRestore();
        }
    });

    test('a tmp/ file a crash left behind is swept after 36 hours', async () => {
        const { home, inbox } = await mailUser();
        const sweep = sweeper(home);
        const left = join(inbox('tmp'), 'left.M1P1Q1.host,S=4');
        writeFileSync(left, 'body');

        await sweep();
        expect(existsSync(left)).toBe(true);

        setSystemTime(new Date(Date.now() + 37 * 60 * 60 * 1000));
        try {
            await sweep();
        } finally {
            setSystemTime();
        }
        expect(existsSync(left)).toBe(false);
    });
});
