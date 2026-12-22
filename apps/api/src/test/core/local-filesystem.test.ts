import { afterAll, beforeAll, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { LocalFilesystem } from '../../lib/core';
import { rejectionOf } from '../rejection-test-helpers';
import { TEST_DATA_DIR } from '../test-env';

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

// Only a missing name may read as "not there": a caller that hears it makes a new folder or drops what it knew.
describe('a folder that cannot be read', () => {
    const locked = async (fn: (store: LocalFilesystem) => Promise<void>) => {
        const store = nextStore();
        await store.write('closed/inner/a.txt', 'abc');
        await store.write('open.txt', 'abcde');
        const closed = store.absolutePath('closed');
        chmodSync(closed, 0o000);
        try {
            await fn(store);
        } finally {
            chmodSync(closed, 0o755);
        }
    };
    const denied = { code: 'EACCES' };

    test.skipIf(process.getuid?.() === 0)('is an error to every question about it, never a no', async () => {
        await locked(async (store) => {
            expect(await rejectionOf(store.exists('closed/inner/a.txt'))).toMatchObject(denied);
            expect(await rejectionOf(store.size('closed/inner/a.txt'))).toMatchObject(denied);
            expect(await rejectionOf(store.dirExists('closed/inner'))).toMatchObject(denied);
            expect(await rejectionOf(store.list('closed'))).toMatchObject(denied);
        });
    });

    test.skipIf(process.getuid?.() === 0)('is left out of a size, which still counts the rest', async () => {
        await locked(async (store) => expect(await store.dirSize('.')).toBe(5));
    });

    test('a name that is gone, or of the other kind, is still a plain no', async () => {
        const store = nextStore();
        await store.write('dir/a.txt', 'abc');
        expect([await store.exists('gone'), await store.exists('dir')]).toEqual([false, false]);
        expect([await store.size('gone'), await store.size('dir'), await store.size('dir/a.txt')]).toEqual([
            null,
            null,
            3,
        ]);
        expect([await store.dirExists('gone'), await store.dirExists('dir/a.txt')]).toEqual([false, false]);
        expect([await store.list('gone'), await store.list('dir')]).toEqual([[], ['a.txt']]);
        expect(await store.dirSize('gone')).toBe(0);
    });

    test('a path that can hold nothing is a plain no: a name too long for the disk, or one below a file', async () => {
        const store = nextStore();
        await store.write('a.txt', 'abc');
        for (const nothing of ['x'.repeat(300), 'a.txt/below']) {
            expect([await store.exists(nothing), await store.dirExists(nothing)]).toEqual([false, false]);
            expect([await store.size(nothing), await store.list(nothing)]).toEqual([null, []]);
        }
        expect(await store.list('a.txt')).toEqual([]);
    });
});
