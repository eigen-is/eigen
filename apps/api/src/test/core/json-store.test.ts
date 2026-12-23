import { describe, expect, spyOn, test } from 'bun:test';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JsonStore, LocalFilesystem } from '../../lib/core';
import { rejectionOf } from '../rejection-test-helpers';
import { TEST_DATA_DIR } from '../test-env';
import { whileUnreadable } from '../unreadable-test-helpers';

const TEST_DIR = join(TEST_DATA_DIR, 'json-store');

type TestConfig = {
    name: string;
    count: number;
    nested: {
        enabled: boolean;
        tags: string[];
        deep: {
            value: number;
        };
    };
};

const defaults: TestConfig = {
    name: 'default',
    count: 0,
    nested: {
        enabled: true,
        tags: [],
        deep: {
            value: 42,
        },
    },
};

// A folder of the test's own, so a rerun in the same process starts with no file.
function storeDir(name: string): string {
    const dir = join(TEST_DIR, `${name}-${crypto.randomUUID()}`);
    mkdirSync(dir, { recursive: true });
    return dir;
}

function createStore(name: string) {
    const dir = storeDir(name);
    const fs = new LocalFilesystem(dir);
    return { dir, fs, store: new JsonStore<TestConfig>(fs, 'config.json', defaults) };
}

describe('JsonStore', () => {
    test('returns defaults before load when file does not exist', () => {
        const { store } = createStore('no-file');
        expect(store.get()).toEqual(defaults);
    });

    test('load returns defaults when file does not exist', async () => {
        const { store } = createStore('load-missing');
        await store.load();
        expect(store.get()).toEqual(defaults);
    });

    test('set writes and persists data', async () => {
        const { dir, store } = createStore('set-basic');
        await store.load();
        await store.set({ name: 'updated' });
        expect(store.get().name).toBe('updated');
        expect(store.get().count).toBe(0);

        // Verify persisted to disk
        const raw = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf-8'));
        expect(raw.name).toBe('updated');
        expect(raw.count).toBe(0);
    });

    test('set deep-merges nested objects', async () => {
        const { store } = createStore('deep-merge');
        await store.load();

        await store.set({ nested: { enabled: false } });
        const result = store.get();
        expect(result.nested.enabled).toBe(false);
        expect(result.nested.deep.value).toBe(42);
        expect(result.nested.tags).toEqual([]);
    });

    test('set replaces arrays (no merge)', async () => {
        const { store } = createStore('array-replace');
        await store.load();

        await store.set({ nested: { tags: ['a', 'b'] } });
        expect(store.get().nested.tags).toEqual(['a', 'b']);

        await store.set({ nested: { tags: ['c'] } });
        expect(store.get().nested.tags).toEqual(['c']);
    });

    test('load reads existing file and merges with defaults', async () => {
        const dir = storeDir('load-existing');
        writeFileSync(join(dir, 'config.json'), JSON.stringify({ name: 'from-disk', extra: 'ignored' }));

        const fs = new LocalFilesystem(dir);
        const store = new JsonStore<TestConfig>(fs, 'config.json', defaults);
        await store.load();

        expect(store.get().name).toBe('from-disk');
        expect(store.get().count).toBe(0);
        expect(store.get().nested.deep.value).toBe(42);
    });

    test('load fails closed on a corrupt existing file instead of resetting to defaults', async () => {
        const dir = storeDir('corrupt');
        writeFileSync(join(dir, 'config.json'), '{invalid json!!!');

        const fs = new LocalFilesystem(dir);
        const store = new JsonStore<TestConfig>(fs, 'config.json', defaults);

        // A corrupt/half-written existing file is unrecoverable in place, not a fresh install: it
        // must reject rather than silently reset to defaults (which the next set() would persist).
        expect(await rejectionOf(store.load())).toBeInstanceOf(SyntaxError);
        expect(readFileSync(join(dir, 'config.json'), 'utf-8')).toBe('{invalid json!!!');
    });

    test.skipIf(process.getuid?.() === 0)(
        'load rejects a file it cannot read, and the file stays as it was',
        async () => {
            const { dir, store } = createStore('unreadable');
            const file = join(dir, 'config.json');
            const saved = JSON.stringify({ name: 'saved' });
            writeFileSync(file, saved);

            await whileUnreadable(file, 'folder', async () => {
                expect((await rejectionOf(store.load())).message).toContain('EACCES');
            });

            expect(readFileSync(file, 'utf-8')).toBe(saved);
            await store.load();
            expect(store.get().name).toBe('saved');
        },
    );

    test('atomic write: no temp file left after save', async () => {
        const { dir, store } = createStore('atomic');
        await store.load();
        await store.set({ name: 'atomic-test' });

        expect(readdirSync(dir)).toEqual(['config.json']);
    });

    test('sets made at the same time all land, in memory and on disk', async () => {
        const { dir, store } = createStore('concurrent');
        await store.load();

        const results = await Promise.allSettled([
            store.set({ name: 'both' }),
            store.set({ count: 5 }),
            store.set({ nested: { enabled: false } }),
            store.set({ nested: { deep: { value: 7 } } }),
        ]);
        await store.set({ nested: { tags: ['last'] } });

        expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled', 'fulfilled']);
        const expected = { name: 'both', count: 5, nested: { enabled: false, tags: ['last'], deep: { value: 7 } } };
        expect(store.get()).toEqual(expected);
        expect(JSON.parse(readFileSync(join(dir, 'config.json'), 'utf-8'))).toEqual(expected);
    });

    test('a failed set leaves memory as it was, and the next set still lands', async () => {
        const { store, fs } = createStore('failed-set');
        await store.load();
        await store.set({ name: 'kept' });
        const writeAtomic = spyOn(fs, 'writeAtomic').mockRejectedValueOnce(new Error('disk full'));
        try {
            expect((await rejectionOf(store.set({ count: 1 }))).message).toContain('disk full');
            expect(store.get().count).toBe(0);
            await store.set({ count: 2 });
            expect(store.get()).toMatchObject({ name: 'kept', count: 2 });
        } finally {
            writeAtomic.mockRestore();
        }
    });

    test('a refused set writes nothing, and settled waits for the sets before it', async () => {
        const dir = storeDir('refused');
        let late = false;
        const store = new JsonStore<TestConfig>(new LocalFilesystem(dir), 'config.json', defaults, () => {
            if (late) throw new Error('too late');
        });

        const first = store.set({ name: 'first' });
        late = true;
        expect((await rejectionOf(store.set({ name: 'late' }))).message).toContain('too late');
        await store.settled();

        expect(JSON.parse(readFileSync(join(dir, 'config.json'), 'utf-8')).name).toBe('first');
        expect(await first).toMatchObject({ name: 'first' });
    });

    test('second instance reads what first instance wrote', async () => {
        const dir = storeDir('two-instances');
        const fs = new LocalFilesystem(dir);

        const store1 = new JsonStore<TestConfig>(fs, 'config.json', defaults);
        await store1.load();
        await store1.set({ name: 'written-by-1', nested: { deep: { value: 7 } } });

        const store2 = new JsonStore<TestConfig>(fs, 'config.json', defaults);
        await store2.load();
        expect(store2.get().name).toBe('written-by-1');
        expect(store2.get().nested.deep.value).toBe(7);
        expect(store2.get().nested.enabled).toBe(true);
    });
});
