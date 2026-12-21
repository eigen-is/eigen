// Dovecot's subscriptions file as Eigen edits it: the format and the dotlock read from Dovecot 2.3.19 in our image,
// so a mail app's subscribed-only view shows the folders Eigen makes, renames and deletes.
import { describe, expect, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LocalFilesystem } from '../../lib/core';
import { renameSubscriptions, subscribeMailbox, unsubscribeMailbox } from '../../lib/mail/subscriptions';
import { TEST_DATA_DIR } from '../test-env';

const ROOT = 'Maildir';

// A mail root of its own per test, with the Maildir in it as the store has it.
function mailRoot() {
    const dir = join(TEST_DATA_DIR, `subscriptions-${crypto.randomUUID()}`);
    mkdirSync(join(dir, ROOT), { recursive: true });
    const file = join(dir, ROOT, 'subscriptions');
    const lock = join(dir, ROOT, 'subscriptions.lock');
    const read = () => readFileSync(file, 'utf-8');
    return { storage: new LocalFilesystem(dir), file, lock, read };
}

describe("Dovecot's subscriptions file", () => {
    test("a missing file is made with Dovecot's header", async () => {
        const { storage, read } = mailRoot();
        await subscribeMailbox(storage, ROOT, '&AMQ-rger');
        expect(read()).toBe('V\t2\n\n&AMQ-rger\n');
    });

    test('a folder subscribed twice is listed once', async () => {
        const { storage, file, read } = mailRoot();
        writeFileSync(file, 'V\t2\n\nProjects\n');
        await subscribeMailbox(storage, ROOT, 'Projects');
        await subscribeMailbox(storage, ROOT, 'Work');
        expect(read()).toBe('V\t2\n\nProjects\nWork\n');
    });

    test('a nested name is written with a tab between its parts, as Dovecot writes it', async () => {
        const { storage, read } = mailRoot();
        await subscribeMailbox(storage, ROOT, 'Projects.Acme');
        expect(read()).toBe('V\t2\n\nProjects\tAcme\n');
    });

    test('a rename takes the folder and its subfolders along, and nothing that only starts alike', async () => {
        const { storage, file, read } = mailRoot();
        writeFileSync(file, 'V\t2\n\nProjects\nProjects\tAcme\nprojects\nProjectsOld\nINBOX\n');
        await renameSubscriptions(storage, ROOT, 'Projects', 'Work');
        expect(read()).toBe('V\t2\n\nWork\nWork\tAcme\nprojects\nProjectsOld\nINBOX\n');
    });

    test('a nested folder renames under its parent', async () => {
        const { storage, file, read } = mailRoot();
        writeFileSync(file, 'V\t2\n\nProjects\nProjects\tAcme\nProjects\tAcme\tQ1\n');
        await renameSubscriptions(storage, ROOT, 'Projects.Acme', 'Projects.Clients');
        expect(read()).toBe('V\t2\n\nProjects\nProjects\tClients\nProjects\tClients\tQ1\n');
    });

    test('an unsubscribe removes the folder and its subfolders, and nothing that only starts alike', async () => {
        const { storage, file, read } = mailRoot();
        writeFileSync(file, 'V\t2\n\nProjects\nProjects\tAcme\nprojects\nProjectsOld\n');
        await unsubscribeMailbox(storage, ROOT, 'Projects');
        expect(read()).toBe('V\t2\n\nprojects\nProjectsOld\n');
    });

    test('an edit that changes nothing makes no file', async () => {
        const { storage, file, lock } = mailRoot();
        await unsubscribeMailbox(storage, ROOT, 'Projects');
        await renameSubscriptions(storage, ROOT, 'Projects', 'Work');
        expect(existsSync(file)).toBe(false);
        expect(existsSync(lock)).toBe(false);
    });

    test('the new contents replace the file by a rename, never a write into it', async () => {
        const { storage, file, read } = mailRoot();
        writeFileSync(file, 'V\t2\n\nProjects\n');
        const before = statSync(file).ino;
        await subscribeMailbox(storage, ROOT, 'Work');
        expect(read()).toBe('V\t2\n\nProjects\nWork\n');
        expect(statSync(file).ino).not.toBe(before);
    });

    test('an edit waits while Dovecot holds the lock, and lands once Dovecot lets go', async () => {
        const { storage, file, lock, read } = mailRoot();
        writeFileSync(file, 'V\t2\n\nProjects\n');
        writeFileSync(lock, 'V\t2\n\nProjects\nDovecot\n');
        // The fence: the edit found the lock taken and waits for it.
        const waiting = Promise.withResolvers<void>();
        const realSleep = Bun.sleep;
        const sleep = spyOn(Bun, 'sleep').mockImplementation((ms) => {
            waiting.resolve();
            return realSleep(ms);
        });
        try {
            const edit = subscribeMailbox(storage, ROOT, 'Work');
            await waiting.promise;
            expect(read()).toBe('V\t2\n\nProjects\n');

            rmSync(lock);
            await edit;
        } finally {
            sleep.mockRestore();
        }
        expect(read()).toBe('V\t2\n\nProjects\nWork\n');
        expect(existsSync(lock)).toBe(false);
    });

    test('a lock older than Dovecot breaks one is broken', async () => {
        const { storage, file, lock, read } = mailRoot();
        writeFileSync(file, 'V\t2\n\nProjects\n');
        writeFileSync(lock, '');
        const stale = new Date(Date.now() - 31_000);
        utimesSync(lock, stale, stale);
        await subscribeMailbox(storage, ROOT, 'Work');
        expect(read()).toBe('V\t2\n\nProjects\nWork\n');
        expect(existsSync(lock)).toBe(false);
    });
});
