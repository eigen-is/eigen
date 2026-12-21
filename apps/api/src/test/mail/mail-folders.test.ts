// The parts of a folder rename and delete that no route reaches: a long delete lets deliveries in between its chunks,
// a rename that fails halfway still writes the rows of the folders it moved, and the upkeep finishes a delete a crash
// cut off.
import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { join } from 'node:path';
import { MAILBOX_INBOX, MAILBOX_TRASH } from '@workspace/lib/constants/mailboxes';
import { LocalFilesystem } from '../../lib/core';
import { getHome } from '../../lib/home/get-home';
import type { MailStoreEvents } from '../../lib/mail/mail-store';
import { MaildirStore } from '../../lib/mail/maildir-store';
import { getMailIDfromFileName } from '../../lib/mail/mailutils';
import { boxDir, maildirOf, mailRootOf, makeEml, seedMaildirFile, seedMaildirFolder } from '../mail-test-helpers';
import { rejectionOf } from '../rejection-test-helpers';
import { ensureServer, freshUser } from '../setup';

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

    test('a crash left beside the Maildir is finished by the upkeep, its mail in Trash', async () => {
        const { userId, store, trashIds } = await mailStore();
        seedMaildirFolder(userId, 'Old');
        seedMaildirFile(userId, 'Old', 'indexed.1', makeEml('Indexed before the crash'));
        await store.listMessages('Old', { limit: 10 });
        const held = join(mailRootOf(userId), 'deleted-folders', crypto.randomUUID());
        mkdirSync(join(mailRootOf(userId), 'deleted-folders'), { recursive: true });
        renameSync(boxDir(userId, 'Old'), held);
        writeFileSync(join(held, 'new', 'unread.1'), makeEml('Arrived as it went'));
        writeFileSync(join(held, 'tmp', 'staged.1'), 'half');
        writeFileSync(join(held, 'dovecot-uidlist'), '3 V1 N2\n');

        await store.drainHeldFolders();

        expect(trashIds().toSorted()).toEqual(['indexed.1', 'unread.1']);
        expect(store.getSummary('indexed.1')?.mailbox).toBe(MAILBOX_TRASH);
        expect(existsSync(held)).toBe(false);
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
