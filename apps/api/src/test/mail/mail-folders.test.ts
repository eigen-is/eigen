import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { join } from 'node:path';
import { MAILBOX_INBOX, MAILBOX_TRASH } from '@workspace/lib/constants/mailboxes';
import { LocalFilesystem } from '../../lib/core';
import { evictHome, getHome } from '../../lib/home/get-home';
import type { MailStoreEvents } from '../../lib/mail/mail-store';
import { MailDB } from '../../lib/mail/maildb';
import { MaildirStore } from '../../lib/mail/maildir-store';
import { getMailIDfromFileName } from '../../lib/mail/mailutils';
import { boxDir, maildirOf, mailRootOf, makeEml, seedMaildirFile, seedMaildirFolder } from '../mail-test-helpers';
import { rejectionOf, statusOf } from '../rejection-test-helpers';
import { ensureServer, freshUser } from '../setup';
import { eventually, present } from '../wait-test-helpers';

beforeAll(async () => {
    await ensureServer();
});

const NO_EVENTS: MailStoreEvents = { received: () => {}, flagsChanged: () => {}, moved: () => {}, deleted: () => {} };

// A store of the test's own over a fresh user's Maildir, so the test drives its lock and its upkeep by hand.
async function mailStore() {
    const user = await freshUser('Folder store');
    const store = new MaildirStore(await getHome(user.id));
    await store.init(NO_EVENTS);
    const trashIds = () => readdirSync(join(boxDir(user.id, MAILBOX_TRASH), 'cur')).map(getMailIDfromFileName);
    return { userId: user.id, store, trashIds };
}

// A folder a delete moved beside the Maildir and a crash left there, its rows already dropped.
function heldFolder(userId: string): string {
    const held = join(mailRootOf(userId), 'deleted-folders', crypto.randomUUID());
    seedMaildirFolder(userId, 'Old');
    mkdirSync(join(mailRootOf(userId), 'deleted-folders'), { recursive: true });
    renameSync(boxDir(userId, 'Old'), held);
    return held;
}

// The folders the index names, read through an index of its own, as the listing's sync reads them.
async function indexedFolders(userId: string): Promise<string[]> {
    const db = new MailDB(await getHome(userId));
    await db.init();
    try {
        return db.indexedMailboxes();
    } finally {
        await db.destruct();
    }
}

describe("A folder's delete", () => {
    test('lets a delivery in between its chunks, so a large folder never holds the mail that arrives', async () => {
        const { userId, store, trashIds } = await mailStore();
        seedMaildirFolder(userId, 'Big');
        // No parse is needed: the delete moves files, so these stay unindexed and cheap.
        for (let i = 0; i < 600; i++) writeFileSync(join(boxDir(userId, 'Big'), 'cur', `big.${i}:2,S`), 'x');
        const trashCur = join(boxDir(userId, MAILBOX_TRASH), 'cur');
        const inFirstChunk = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const realSyncDir = LocalFilesystem.prototype.syncDir;
        const syncDir = spyOn(LocalFilesystem.prototype, 'syncDir').mockImplementation(async function (
            this: LocalFilesystem,
            dir,
        ) {
            if (this.absolutePath(dir) === trashCur) {
                inFirstChunk.resolve();
                await release.promise;
            }
            return realSyncDir.call(this, dir);
        });
        try {
            const deleting = store.deleteMailbox('Big');
            await inFirstChunk.promise;
            const eml = Buffer.from(makeEml('Arrives meanwhile'));
            const delivered = store.append(MAILBOX_INBOX, eml, undefined, { arrival: true });
            release.resolve();
            await delivered;
            expect(readdirSync(join(boxDir(userId, 'Big'), 'cur')).length).toBeGreaterThan(0);
            await deleting;
        } finally {
            syncDir.mockRestore();
        }
        expect(trashIds()).toHaveLength(600);
        expect(existsSync(boxDir(userId, 'Big'))).toBe(false);
    });

    test('cut off by a crash finishes when the Home opens again, its mail in Trash', async () => {
        const { userId, trashIds } = await mailStore();
        await evictHome(userId);
        const held = heldFolder(userId);
        writeFileSync(join(held, 'cur', 'read.1:2,S'), makeEml('Read before the crash'));
        writeFileSync(join(held, 'new', 'unread.1'), makeEml('Arrived as it went'));
        writeFileSync(join(held, 'tmp', 'staged.1'), 'half');
        writeFileSync(join(held, 'dovecot-uidlist'), '3 V1 N2\n');

        await getHome(userId);
        await eventually(async () => !existsSync(held), 'the held folder to go');

        expect(trashIds().toSorted()).toEqual(['read.1', 'unread.1']);
    });

    test('that finds Trash gone as it moves the mail keeps the mail for the next upkeep', async () => {
        const { userId, store, trashIds } = await mailStore();
        const held = heldFolder(userId);
        writeFileSync(join(held, 'cur', 'kept.1:2,S'), makeEml('Kept'));
        const trashCur = join(boxDir(userId, MAILBOX_TRASH), 'cur');
        const realRename = fsPromises.rename;
        const rename = spyOn(fsPromises, 'rename').mockImplementation(async (from, to) => {
            if (String(to).startsWith(trashCur)) rmSync(boxDir(userId, MAILBOX_TRASH), { recursive: true });
            return realRename(from, to);
        });
        try {
            await store.drainHeldFolders();
        } finally {
            rename.mockRestore();
        }
        expect(readdirSync(join(held, 'cur'))).toEqual(['kept.1:2,S']);

        await store.drainHeldFolders();

        expect(trashIds()).toEqual(['kept.1']);
        expect(existsSync(held)).toBe(false);
    });

    test('whose held folder fails to go clears the others, and the next upkeep clears it', async () => {
        const { userId, store, trashIds } = await mailStore();
        for (const id of ['first.1', 'second.1']) writeFileSync(join(heldFolder(userId), 'cur', `${id}:2,S`), 'x');
        const realRm = fsPromises.rm;
        let failed = 0;
        const rm = spyOn(fsPromises, 'rm').mockImplementation(async (target, options) => {
            if (failed++ === 0) throw Object.assign(new Error('injected EIO'), { code: 'EIO' });
            return realRm(target, options);
        });
        try {
            await store.drainHeldFolders();
        } finally {
            rm.mockRestore();
        }
        const held = join(mailRootOf(userId), 'deleted-folders');
        expect(trashIds().toSorted()).toEqual(['first.1', 'second.1']);
        expect(readdirSync(held)).toHaveLength(1);

        await store.drainHeldFolders();

        expect(readdirSync(held)).toEqual([]);
    });

    test('of a file whose id another folder has keeps that message where it is', async () => {
        const { userId, store, trashIds } = await mailStore();
        seedMaildirFile(userId, MAILBOX_INBOX, 'twin.1', makeEml('In the Inbox'));
        await store.listMessages(MAILBOX_INBOX, { limit: 10 });
        writeFileSync(join(heldFolder(userId), 'cur', 'twin.1:2,S'), makeEml('In the deleted folder'));

        await store.drainHeldFolders();

        expect(store.getSummary('twin.1')?.mailbox).toBe(MAILBOX_INBOX);
        expect(trashIds()).toHaveLength(1);
        expect(trashIds()).not.toContain('twin.1');
    });

    // In new/, Trash's next sync would move its copy over the drained one.
    test.each(['cur', 'new'] as const)('of a file whose id Trash has in %s keeps both, each indexed', async (dir) => {
        const { userId, store } = await mailStore();
        seedMaildirFolder(userId, 'Projects');
        seedMaildirFile(userId, 'Projects', 'twin.1', makeEml('In the folder'), { flags: '' });
        await store.listMessages('Projects', { limit: 10 });
        seedMaildirFile(userId, MAILBOX_TRASH, 'twin.1', makeEml('Already in Trash'), { dir });

        await store.deleteMailbox('Projects');

        const inTrash = await store.listMessages(MAILBOX_TRASH, { limit: 10 });
        expect(inTrash.map(({ subject }) => subject).toSorted()).toEqual(['Already in Trash', 'In the folder']);
    });

    test('drops the row of a message whose file went missing, and its bytes from the size', async () => {
        const { userId, store } = await mailStore();
        seedMaildirFolder(userId, 'Old');
        const file = seedMaildirFile(userId, 'Old', 'lost.1', makeEml('Lost'));
        await store.listMessages('Old', { limit: 10 });
        const before = await store.size();
        const { size } = present(store.getSummary('lost.1'), 'the indexed row');
        unlinkSync(file);

        await store.deleteMailbox('Old');

        expect(store.getSummary('lost.1')).toBeUndefined();
        expect(await indexedFolders(userId)).not.toContain('Old');
        expect(await store.size()).toBe(before - size);
    });

    test('moves the rows and their bytes to Trash, so the size stays the same', async () => {
        const { userId, store } = await mailStore();
        seedMaildirFolder(userId, 'Old');
        for (const id of ['a.1', 'b.1']) seedMaildirFile(userId, 'Old', id, makeEml(`Message ${id}`));
        await store.listMessages('Old', { limit: 10 });
        const before = await store.size();

        await store.deleteMailbox('Old');

        expect(await store.size()).toBe(before);
        expect(store.getSummary('a.1')?.mailbox).toBe(MAILBOX_TRASH);
    });
});

describe("A folder's rename", () => {
    test('that fails halfway still moves the rows of the folders it renamed', async () => {
        const { userId, store } = await mailStore();
        seedMaildirFolder(userId, 'Projects');
        seedMaildirFolder(userId, 'Projects.Acme');
        seedMaildirFile(userId, 'Projects', 'top.1', makeEml('Top'));
        seedMaildirFile(userId, 'Projects.Acme', 'child.1', makeEml('Child'));
        await store.listMessages('Projects', { limit: 10 });
        await store.listMessages('Projects.Acme', { limit: 10 });

        const realRename = fsPromises.rename;
        const rename = spyOn(fsPromises, 'rename').mockImplementation(async (from, to) => {
            if (String(to).endsWith('.Work.Acme')) throw Object.assign(new Error('injected EIO'), { code: 'EIO' });
            return realRename(from, to);
        });
        try {
            expect((await rejectionOf(store.renameMailbox('Projects', 'Work'))).message).toBe('injected EIO');
        } finally {
            rename.mockRestore();
        }

        const folders = readdirSync(maildirOf(userId)).filter((name) => /^\.(Projects|Work)/.test(name));
        expect(folders.toSorted()).toEqual(['.Projects.Acme', '.Work']);
        expect(store.getSummary('top.1')?.mailbox).toBe('Work');
        expect(store.getSummary('child.1')?.mailbox).toBe('Projects.Acme');
    });
});

describe('A folder change on a Home that is closing', () => {
    test('is refused, and no folder is made, renamed or deleted', async () => {
        const { userId, store } = await mailStore();
        seedMaildirFolder(userId, 'Projects');
        seedMaildirFolder(userId, 'Empty');
        const message = seedMaildirFile(userId, 'Projects', 'stays.1', makeEml('Stays'));
        await evictHome(userId);

        expect(await statusOf(store.createMailbox('Work'))).toBe(503);
        expect(await statusOf(store.renameMailbox('Projects', 'Work'))).toBe(503);
        expect(await statusOf(store.deleteMailbox('Projects'))).toBe(503);
        // Without mail to move, only the step that takes the folder away can refuse.
        expect(await statusOf(store.deleteMailbox('Empty'))).toBe(503);

        expect(existsSync(message)).toBe(true);
        expect(existsSync(boxDir(userId, 'Empty'))).toBe(true);
        expect(existsSync(boxDir(userId, 'Work'))).toBe(false);
    });
});
