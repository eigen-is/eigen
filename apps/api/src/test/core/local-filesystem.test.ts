import { afterAll, beforeAll, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { isGone, LocalFilesystem, unlessGone } from '../../lib/core';
import { errnoOf } from '../../lib/storage';
import { rejectionOf } from '../rejection-test-helpers';
import { TEST_DATA_DIR } from '../test-env';
import { testUnlessRoot, whileUnreadable } from '../unreadable-test-helpers';

// Durability can only be proven by killing the machine, so what these pin is the protocol that buys it: the
// directory holding a name is fsynced after the operation that changed it, and a file system that refuses a
// directory fsync (NFS, CIFS, some FUSE mounts) never fails an operation that already happened.

const TEST_DIR = join(TEST_DATA_DIR, 'local-filesystem');
let counter = 0;
const nextStore = () => new LocalFilesystem(join(TEST_DIR, `store-${counter++}`));
const SWEEP_AGE_MS = 60_000;
// A file's age is its change time, which no test can set, so the clock moves instead.
const sweepLater = async (store: LocalFilesystem, dir: string) => {
    setSystemTime(new Date(Date.now() + 2 * SWEEP_AGE_MS));
    try {
        await store.sweepAtomicTemps(dir, SWEEP_AGE_MS);
    } finally {
        setSystemTime();
    }
};

beforeAll(() => mkdirSync(TEST_DIR, { recursive: true }));
afterAll(() => {
    try {
        rmSync(TEST_DIR, { recursive: true, force: true });
    } catch {}
});

// Records the directories an operation fsyncs, by the path the caller named them with.
const recordSyncs = async (store: LocalFilesystem, fn: () => Promise<void>): Promise<string[]> => {
    const synced: string[] = [];
    const spy = spyOn(store, 'syncDir').mockImplementation(async (dirPath: string) => {
        synced.push(dirPath);
    });
    try {
        await fn();
    } finally {
        spy.mockRestore();
    }
    return synced;
};

// The prototype every FileHandle shares, so a spy on it catches the fsync of a directory nothing else names.
async function syncProto(): Promise<{ sync: () => Promise<void> }> {
    const probe = await open(TEST_DIR, 'r');
    const proto: { sync: () => Promise<void> } = Object.getPrototypeOf(probe);
    await probe.close();
    return proto;
}

describe('unlessGone', () => {
    test('a missing file is null, while an empty file is its empty text', async () => {
        const store = nextStore();
        await store.write('empty.txt', '');

        expect(await unlessGone(store.file('missing.txt').text())).toBeNull();
        expect(await unlessGone(store.file('empty.txt').text())).toBe('');
    });

    test('any other file system error is thrown', async () => {
        const store = nextStore();
        await store.write('file.txt', 'x');

        const throughFile = await rejectionOf(unlessGone(store.stat('file.txt/child.txt')));

        expect(throughFile.message).toContain('ENOTDIR');
    });
});

describe('writeAtomic', () => {
    test('a failed write sweeps its own temp file and rethrows the original error', async () => {
        const store = nextStore();
        const base = join(TEST_DIR, `store-${counter - 1}`, 'cards');
        const proto = await syncProto();
        const spy = spyOn(proto, 'sync').mockImplementation(async () => {
            throw new Error('fsync failed');
        });

        try {
            expect((await rejectionOf(store.writeAtomic('cards/doomed.vcf', 'doomed'))).message).toContain(
                'fsync failed',
            );
        } finally {
            spy.mockRestore();
        }

        // Only a process death leaves debris for sweepAtomicTemps: a write that fails on its own tidies up.
        expect(readdirSync(base)).toEqual([]);
    });
});

describe('writeDurable', () => {
    test('a given modified time is on the file before the fsync, so the fsync makes it durable too', async () => {
        const store = nextStore();
        const filePath = join(TEST_DIR, `store-${counter - 1}`, 'mail', 'backdated.eml');
        const modifiedAt = new Date('2024-02-02T08:00:00Z');
        const proto = await syncProto();
        const mtimesAtSync: number[] = [];
        const realSync = proto.sync;
        const spy = spyOn(proto, 'sync').mockImplementation(async function (this: unknown) {
            mtimesAtSync.push(statSync(filePath).mtimeMs);
            return realSync.call(this);
        });
        try {
            await store.writeDurable('mail/backdated.eml', 'bytes', modifiedAt);
        } finally {
            spy.mockRestore();
        }

        expect(mtimesAtSync).toEqual([modifiedAt.getTime()]);
    });
});

describe('sweepAtomicTemps', () => {
    test('removes only the dot-prefixed .tmp- leftovers writeAtomic stages', async () => {
        const store = nextStore();
        const base = join(TEST_DIR, `store-${counter - 1}`, 'cards');
        await store.mkdir('cards');
        writeFileSync(join(base, 'real.vcf'), 'x');
        writeFileSync(join(base, '.real.vcf.tmp-abc'), 'x');
        // A stray file is not temp debris — it survives and is warn-skipped by the domain's listing instead of
        // being silently deleted. A hand-placed dotfile without the `.tmp-` infix is not debris either.
        writeFileSync(join(base, 'stray.txt'), 'x');
        writeFileSync(join(base, '.backup.vcf'), 'x');

        await sweepLater(store, 'cards');

        expect(readdirSync(base).sort()).toEqual(['.backup.vcf', 'real.vcf', 'stray.txt']);
    });

    test('an old file with .tmp- in its name but no leading dot is not a staged write and survives', async () => {
        const store = nextStore();
        const base = join(TEST_DIR, `store-${counter - 1}`, 'cards');
        await store.mkdir('cards');
        writeFileSync(join(base, 'notes.vcf.tmp-abc'), 'x');

        await sweepLater(store, 'cards');

        expect(readdirSync(base)).toEqual(['notes.vcf.tmp-abc']);
    });

    test('a directory holding nothing but temp debris survives its own sweep', async () => {
        const store = nextStore();
        const base = join(TEST_DIR, `store-${counter - 1}`, 'cards');
        await store.mkdir('cards');
        writeFileSync(join(base, '.x.vcf.tmp-abc'), 'x');

        await sweepLater(store, 'cards');

        // Emptying the directory must not take it with it: the very same init enumerates it next.
        expect(existsSync(base)).toBe(true);
        expect(readdirSync(base)).toEqual([]);
    });

    test('the sweep reclaims exactly the name writeAtomic stages', async () => {
        const store = nextStore();
        const base = join(TEST_DIR, `store-${counter - 1}`, 'meta');
        await store.mkdir('meta');
        // What a crash between the staged write and its rename leaves: the rename fails and the tidy-up
        // unlink never runs.
        const renameSpy = spyOn(store, 'renameDurable').mockImplementation(async () => {
            throw new Error('EIO: rename');
        });
        const unlinkSpy = spyOn(fsPromises, 'unlink').mockImplementation(async () => {});
        try {
            expect((await rejectionOf(store.writeAtomic('meta/draft.json', '{}'))).message).toContain('EIO');
        } finally {
            renameSpy.mockRestore();
            unlinkSpy.mockRestore();
        }
        expect(readdirSync(base)).toHaveLength(1);

        await sweepLater(store, 'meta');

        expect(readdirSync(base)).toEqual([]);
    });

    test('a temp younger than the age is a write in flight and survives the sweep', async () => {
        const store = nextStore();
        const base = join(TEST_DIR, `store-${counter - 1}`, 'meta');
        await store.mkdir('meta');
        writeFileSync(join(base, '.draft.json.tmp-abc'), '{}');

        await store.sweepAtomicTemps('meta', SWEEP_AGE_MS);

        expect(readdirSync(base)).toEqual(['.draft.json.tmp-abc']);
    });

    test('a young temp with an old modified time is still a write in flight', async () => {
        const store = nextStore();
        const base = join(TEST_DIR, `store-${counter - 1}`, 'meta');
        await store.mkdir('meta');
        writeFileSync(join(base, '.draft.json.tmp-abc'), '{}');
        const past = new Date(Date.now() - 2 * SWEEP_AGE_MS);
        utimesSync(join(base, '.draft.json.tmp-abc'), past, past);

        await store.sweepAtomicTemps('meta', SWEEP_AGE_MS);

        expect(readdirSync(base)).toEqual(['.draft.json.tmp-abc']);
    });
});

describe('size and exists', () => {
    test('a path no file can be at has no size and does not exist', async () => {
        const store = nextStore();
        await store.write('cards/a.vcf', 'four');

        expect(await store.size('cards/a.vcf')).toBe(4);
        for (const none of ['cards/ghost.vcf', 'ghosts/a.vcf', 'cards/a.vcf/below.vcf', `${'x'.repeat(300)}.vcf`]) {
            expect(await store.size(none)).toBeNull();
            expect(await store.exists(none)).toBe(false);
            expect(isGone(store.absolutePath(none))).toBe(true);
        }
        expect(await store.size('cards')).toBeNull();
        expect(await store.exists('cards')).toBe(false);
    });

    testUnlessRoot('a file the disk refuses to look at is an error, not a missing file', async () => {
        const store = nextStore();
        await store.write('cards/a.vcf', 'four');

        await whileUnreadable(store.absolutePath('cards/a.vcf'), 'folder', async () => {
            expect(errnoOf(await rejectionOf(store.size('cards/a.vcf')))).toBe('EACCES');
            expect(errnoOf(await rejectionOf(store.exists('cards/a.vcf')))).toBe('EACCES');
            expect(isGone(store.absolutePath('cards/a.vcf'))).toBe(false);
        });
    });
});

describe('unlinkDurable', () => {
    test('removes the file and fsyncs the directory that held its name', async () => {
        const store = nextStore();
        await store.write('cards/a.vcf', 'x');

        const synced = await recordSyncs(store, () => store.unlinkDurable('cards/a.vcf'));

        expect(await store.exists('cards/a.vcf')).toBe(false);
        expect(synced).toEqual(['cards']);
    });

    test('a file that is already gone is not an error', async () => {
        const store = nextStore();
        await store.mkdir('cards');

        const synced = await recordSyncs(store, () => store.unlinkDurable('cards/ghost.vcf'));

        expect(synced).toEqual(['cards']);
    });

    test('a non-ENOENT unlink failure stays fatal', async () => {
        const store = nextStore();
        await store.mkdir('cards/dir.vcf');

        // A directory in a file's place: the unlink itself fails, and that failure is the caller's to see.
        expect(await rejectionOf(store.unlinkDurable('cards/dir.vcf'))).toBeInstanceOf(Error);
        expect(existsSync(join(TEST_DIR, `store-${counter - 1}`, 'cards/dir.vcf'))).toBe(true);
    });

    test('a directory fsync the file system refuses does not fail the unlink', async () => {
        const store = nextStore();
        await store.write('cards/refused.vcf', 'x');
        const proto = await syncProto();
        const spy = spyOn(proto, 'sync').mockImplementation(async () => {
            throw new Error('EINVAL: fsync of a directory');
        });

        try {
            await store.unlinkDurable('cards/refused.vcf');
        } finally {
            spy.mockRestore();
        }

        expect(await store.exists('cards/refused.vcf')).toBe(false);
    });
});

describe('rename', () => {
    // A mail folder an IMAP client deleted would come back without its new/, tmp/ and marker.
    test('a rename into a folder that is gone fails, and makes no folder', async () => {
        const store = nextStore();
        await store.write('cur/msg', 'x');

        expect((await rejectionOf(store.rename('cur/msg', 'gone/cur/msg'))).message).toContain('ENOENT');

        expect(await store.dirExists('gone')).toBe(false);
        expect(await store.exists('cur/msg')).toBe(true);
    });
});

describe('renameDurable', () => {
    test('publishing a staged file fsyncs only the directory that gained the name', async () => {
        const store = nextStore();
        await store.write('tmp/msg', 'x');
        await store.mkdir('new');

        const synced = await recordSyncs(store, () => store.renameDurable('tmp/msg', 'new/msg'));

        // Nothing indexes a staging name, so a second directory fsync would cost every delivery for nothing.
        expect(synced).toEqual(['new']);
        expect(await store.exists('new/msg')).toBe(true);
    });

    test('a rename within one directory fsyncs it once', async () => {
        const store = nextStore();
        await store.write('cur/msg', 'x');

        const synced = await recordSyncs(store, () => store.renameDurable('cur/msg', 'cur/msg:2,S'));

        expect(synced).toEqual(['cur']);
    });
});
