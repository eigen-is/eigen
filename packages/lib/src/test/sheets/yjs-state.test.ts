import { describe, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { MAX_BATCH_JSON } from '../../sheets/limits';
import type { Batch } from '../../sheets/ops';
import type { Op } from '../../sheets/types';
import {
    appendBatch,
    batchLog,
    readBatches,
    readEntry,
    readSheetsLog,
    readSheetsSnapshotJson,
    sheetsLogStartsWith,
    sheetsOpLog,
    writeBookSnapshot,
} from '../../sheets/yjs-state';

const typed = (v: string): Op[] => [{ op: 'replace', id: 's1', path: ['data', 0, 0], value: { v, m: v } }];

function docWith(...entries: unknown[]) {
    const doc = new Y.Doc();
    sheetsOpLog(doc).push(entries);
    return doc;
}

// A peer can store anything as an entry. One that is no batch of well-formed ops reads as an empty batch on every
// reader, so the batches after it keep their places in the log.
test.each([
    ['a number', 42],
    ['text', 'abc'],
    ['a null op', [null]],
    ['a BigInt', [1n]],
    ['an op of no known kind', [{ op: 'move', id: 's1', path: ['data'] }]],
    ['an op with no path', [{ op: 'replace', id: 's1' }]],
    ['a sheet id that is no text', [{ op: 'replace', id: 7, path: ['color'], value: 'red' }]],
    ['a path key that is no text or number', [{ op: 'add', id: 's1', path: ['config', ['__proto__']], value: {} }]],
    ['a BigInt inside a value', [{ op: 'replace', id: 's1', path: ['data', 0, 0], value: { ct: { s: [{ v: 1n }] } } }]],
    ['one bad op among good ones', [...typed('good'), null]],
])('a log entry that holds %s reads as an empty batch', (_name, forged) => {
    const doc = docWith(typed('before'), forged, typed('after'));
    expect(readSheetsLog(doc)).toEqual([typed('before'), [], typed('after')]);
    expect(readSheetsLog(doc, 2)).toEqual([typed('after')]);
});

test('a batch of well-formed ops reads as the entry itself, so the log still starts with it', () => {
    const structural: Op[] = [
        { op: 'insertRowCol', id: 's1', path: [], value: { type: 'row', index: 0, count: 1, direction: 'lefttop' } },
        { op: 'addSheet', path: [], value: { id: 's2', name: 'Two', celldata: [{ r: 0, c: 0, v: null }] } },
        { op: 'remove', id: 's1', path: ['images', 'a'] },
    ];
    const doc = docWith(typed('one'), 42, structural);
    const entries = sheetsOpLog(doc).toArray();
    expect<unknown>(readSheetsLog(doc)[0]).toBe(entries[0]);
    expect<unknown>(readSheetsLog(doc)[2]).toBe(entries[2]);
    expect(sheetsLogStartsWith(doc, entries)).toBe(true);
    expect(sheetsLogStartsWith(doc, [entries[0], entries[2]])).toBe(false);
});

test('a value nested past any call stack is walked without a throw', () => {
    let deep: unknown = 1n;
    for (let i = 0; i < 200_000; i += 1) deep = [deep];
    const entry = [{ op: 'replace', id: 's1', path: ['data', 0, 0], value: deep }];
    expect(readSheetsLog(docWith(entry))).toEqual([[]]);
});

// A batch that types `v` into A1 of sheet `s`.
const batch = (v: number, g = 0): Batch => ({
    g,
    now: 45_000 + v,
    seed: v,
    ops: [{ kind: 'input', sheet: 's', cells: [[0, 0, { v }]] }],
});

function logOf(...batches: Batch[]): Y.Doc {
    const doc = new Y.Doc();
    for (const each of batches) appendBatch(doc, each);
    return doc;
}

// Hands each doc what the other holds, as two tabs that come back online do.
function sync(a: Y.Doc, b: Y.Doc): void {
    const toB = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b));
    const toA = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a));
    Y.applyUpdate(b, toB);
    Y.applyUpdate(a, toA);
}

describe('the batch log', () => {
    test('holds each batch as its JSON text under the key `batches`, in the order appended', () => {
        const doc = logOf(batch(1), batch(2), batch(3));
        expect(doc.getArray('batches').toArray()).toEqual([batch(1), batch(2), batch(3)].map((b) => JSON.stringify(b)));
        expect(batchLog(doc).length).toBe(3);
        expect(readBatches(doc)).toEqual([batch(1), batch(2), batch(3)]);
    });

    test('reads from an index on, each batch at its place', () => {
        const doc = logOf(batch(1), batch(2), batch(3));
        expect(readBatches(doc, 1)).toEqual([batch(2), batch(3)]);
        expect(readBatches(doc, 3)).toEqual([]);
    });

    test('never reads the old `ops` key', () => {
        const doc = logOf(batch(1));
        doc.getArray('ops').push([
            JSON.stringify(batch(9)),
            [{ op: 'replace', id: 's', path: ['color'], value: 'red' }],
        ]);
        expect(readBatches(doc)).toEqual([batch(1)]);
    });

    // Texts a cell may hold, each valid, together past the batch budget, and the same batch one cell short of it.
    const filled = (cells: number): string =>
        JSON.stringify({
            ...batch(1),
            ops: [
                {
                    kind: 'input',
                    sheet: 's',
                    cells: Array.from({ length: cells }, (_, row) => [row, 0, { v: 'x'.repeat(30_000) }]),
                },
            ],
        });
    const overBudget = filled(Math.ceil(MAX_BATCH_JSON / 30_000));
    const withinBudget = filled(Math.ceil(MAX_BATCH_JSON / 30_000) - 2);

    test('reads a batch just within the budget', () => {
        expect(withinBudget.length).toBeLessThanOrEqual(MAX_BATCH_JSON);
        expect(withinBudget.length).toBeGreaterThan(MAX_BATCH_JSON - 90_000);
        const doc = new Y.Doc();
        batchLog(doc).push([withinBudget]);
        expect(readBatches(doc)[0]?.ops).toHaveLength(1);
    });

    test.each([
        ['a number', 42],
        ['null', null],
        ['a batch as an object, not its text', batch(5)],
        ['a list of ops', batch(5).ops],
        ['text that is no JSON', '{"g":0,'],
        ['an empty text', ''],
        ['a batch with a key too many', JSON.stringify({ ...batch(5), extra: 1 })],
        [
            'a batch with one op of no known kind',
            JSON.stringify({ ...batch(5), ops: [...batch(5).ops, { kind: 'x' }] }),
        ],
        ['a batch with no clock', JSON.stringify({ g: 0, seed: 1, ops: batch(5).ops })],
        ['a batch over the budget', overBudget],
        [
            'a text nested past any call stack',
            `{"g":0,"now":1,"seed":0,"ops":${'['.repeat(200_000)}${']'.repeat(200_000)}}`,
        ],
    ])('an entry that holds %s reads as null at its place', (_name, forged) => {
        const doc = logOf(batch(1));
        batchLog(doc).push([forged]);
        appendBatch(doc, batch(2));
        expect(readBatches(doc)).toEqual([batch(1), null, batch(2)]);
        expect(readBatches(doc, 2)).toEqual([batch(2)]);
    });

    test('reads a batch as fresh data, never the entry of another read', () => {
        const doc = logOf(batch(1));
        const [first] = readBatches(doc);
        first?.ops.pop();
        expect(readBatches(doc)).toEqual([batch(1)]);
    });

    test('two docs that append at once read the same batches in the same order once they sync', () => {
        const a = logOf(batch(1));
        const b = new Y.Doc();
        sync(a, b);
        appendBatch(a, batch(2));
        appendBatch(a, batch(3));
        appendBatch(b, batch(4));
        batchLog(b).push([42]);
        appendBatch(b, batch(5));
        expect(readBatches(a)).not.toEqual(readBatches(b));
        sync(a, b);
        const read = readBatches(a);
        expect(readBatches(b)).toEqual(read);
        expect(read).toHaveLength(6);
        expect(read[0]).toEqual(batch(1));
        // Each doc's own appends keep their order among the other's.
        const seeds = read.map((each) => each?.seed ?? null);
        expect(seeds.indexOf(2)).toBeLessThan(seeds.indexOf(3));
        expect(seeds.indexOf(4)).toBeLessThan(seeds.indexOf(null));
        expect(seeds.indexOf(null)).toBeLessThan(seeds.indexOf(5));
    });

    test('a third doc that joins later from one update reads the same log', () => {
        const a = logOf(batch(1));
        const b = new Y.Doc();
        sync(a, b);
        appendBatch(a, batch(2));
        appendBatch(b, batch(3));
        sync(a, b);
        const late = new Y.Doc();
        Y.applyUpdate(late, Y.encodeStateAsUpdate(b));
        expect(readBatches(late)).toEqual(readBatches(a));
    });
});

describe('the book snapshot', () => {
    test('is the text under `state.snapshot`, and none before the first write', () => {
        const doc = logOf(batch(1));
        expect(readSheetsSnapshotJson(doc)).toBeUndefined();
        expect(writeBookSnapshot(doc, 'book text', undefined, [])).toBe(true);
        expect(doc.getMap('state').get('snapshot')).toBe('book text');
        expect(readSheetsSnapshotJson(doc)).toBe('book text');
        expect(readBatches(doc)).toEqual([batch(1)]);
    });

    test('a fold drops the entries it folded and keeps the ones appended since', () => {
        const doc = logOf(batch(1), batch(2));
        const folded = batchLog(doc).toArray();
        batchLog(doc).push([42]);
        appendBatch(doc, batch(3));
        expect(folded.map(readEntry)).toEqual([batch(1), batch(2)]);
        expect(writeBookSnapshot(doc, 'folded two', undefined, folded)).toBe(true);
        expect(batchLog(doc).toArray()).toEqual([42, JSON.stringify(batch(3))]);
        expect(readSheetsSnapshotJson(doc)).toBe('folded two');
    });

    test('a fold compares the entries by their text, so an equal copy of them is folded alike', () => {
        const doc = logOf(batch(1), batch(2));
        const copies = [batch(1), batch(2)].map((each) => JSON.stringify(each));
        expect(writeBookSnapshot(doc, 'folded', undefined, copies)).toBe(true);
        expect(readBatches(doc)).toEqual([]);
    });

    // The server folds what it read while a peer's batch lands inside it, as Yjs orders concurrent appends by client.
    test.each([
        [1, 2],
        [2, 1],
    ])('a fold whose log changed under it writes nothing, so no batch is lost (clients %i and %i)', (first, second) => {
        const server = logOf(batch(0));
        server.clientID = 100;
        const [a, b] = [new Y.Doc(), new Y.Doc()];
        a.clientID = first;
        b.clientID = second;
        sync(server, a);
        sync(server, b);
        appendBatch(a, batch(1));
        appendBatch(b, batch(2));
        sync(server, b);
        const folded = batchLog(server).toArray();
        sync(server, a);
        const at = readBatches(server).map((each) => each?.seed);
        const wrote = writeBookSnapshot(server, 'folded 0 and 2', undefined, folded);
        expect(wrote).toBe(at.join() === '0,2,1');
        const left = readBatches(server).map((each) => each?.seed);
        expect(left).toEqual(wrote ? [1] : at);
        expect(readSheetsSnapshotJson(server)).toBe(wrote ? 'folded 0 and 2' : undefined);
    });

    test('a fold whose middle entry differs from the log writes nothing', () => {
        const doc = logOf(batch(1), batch(2), batch(3));
        const [first, , last] = batchLog(doc).toArray();
        expect(writeBookSnapshot(doc, 'folded', undefined, [first, JSON.stringify(batch(4)), last])).toBe(false);
        expect(readBatches(doc)).toEqual([batch(1), batch(2), batch(3)]);
        expect(readSheetsSnapshotJson(doc)).toBeUndefined();
    });

    test('a fold of more entries than the log holds writes nothing', () => {
        const doc = logOf(batch(1));
        const folded = batchLog(doc).toArray();
        writeBookSnapshot(doc, 'replaced', undefined, null);
        expect(writeBookSnapshot(doc, 'folded', 'replaced', folded)).toBe(false);
        expect(readSheetsSnapshotJson(doc)).toBe('replaced');
    });

    // An import that sets the snapshot and leaves the log, or a replacement whose new log a tab filled with the same
    // texts: the log still starts with what the fold read, but the state under it is another.
    test('a fold whose snapshot was replaced since it read writes nothing, though the log starts as it read', () => {
        const doc = logOf(batch(1), batch(2));
        writeBookSnapshot(doc, 'read', undefined, []);
        const folded = batchLog(doc).toArray();
        doc.getMap('state').set('snapshot', 'imported');
        expect(writeBookSnapshot(doc, 'folded', 'read', folded)).toBe(false);
        expect(readSheetsSnapshotJson(doc)).toBe('imported');
        expect(readBatches(doc)).toEqual([batch(1), batch(2)]);
    });

    test('a fold of a document with no snapshot writes nothing once one was written', () => {
        const doc = logOf(batch(1));
        const folded = batchLog(doc).toArray();
        doc.getMap('state').set('snapshot', 'written');
        expect(writeBookSnapshot(doc, 'folded', undefined, folded)).toBe(false);
        expect(readSheetsSnapshotJson(doc)).toBe('written');
    });

    test('the snapshot it read compares by its text, so an equal copy of it writes', () => {
        const doc = logOf(batch(1));
        writeBookSnapshot(doc, ['re', 'ad'].join(''), undefined, []);
        expect(writeBookSnapshot(doc, 'folded', `${'r'}ead`, batchLog(doc).toArray())).toBe(true);
        expect(readSheetsSnapshotJson(doc)).toBe('folded');
    });

    // Two restores of one generation encode books of one length, such as A1 holding A or B.
    test('a snapshot of the same length as the one read but another text answers false', () => {
        const doc = logOf(batch(1));
        writeBookSnapshot(doc, 'book A', undefined, null);
        expect(writeBookSnapshot(doc, 'replaced', 'book B', null)).toBe(false);
        expect(writeBookSnapshot(doc, 'folded', 'book B', [])).toBe(false);
        expect(readSheetsSnapshotJson(doc)).toBe('book A');
    });

    test('a replacement passes null and empties the log', () => {
        const doc = logOf(batch(1), batch(2), batch(3));
        expect(writeBookSnapshot(doc, 'replaced', undefined, null)).toBe(true);
        expect(readBatches(doc)).toEqual([]);
    });

    // Two restores read the same state, and the second would write over the first with the same generation.
    test('a replacement over a snapshot other than the one it read writes nothing and keeps the log', () => {
        const doc = logOf(batch(1));
        expect(writeBookSnapshot(doc, 'first', undefined, null)).toBe(true);
        appendBatch(doc, batch(2));
        expect(writeBookSnapshot(doc, 'second', undefined, null)).toBe(false);
        expect(readSheetsSnapshotJson(doc)).toBe('first');
        expect(readBatches(doc)).toEqual([batch(2)]);
    });

    test('the snapshot and the shorter log reach a peer as one change', () => {
        const doc = logOf(batch(1), batch(2));
        const peer = new Y.Doc();
        sync(doc, peer);
        const seen: [string | undefined, number][] = [];
        peer.on('afterTransaction', () => seen.push([readSheetsSnapshotJson(peer), batchLog(peer).length]));
        let updates = 0;
        doc.on('update', (update: Uint8Array) => {
            updates += 1;
            Y.applyUpdate(peer, update);
        });
        expect(writeBookSnapshot(doc, 'folded', undefined, batchLog(doc).slice(0, 1))).toBe(true);
        expect(updates).toBe(1);
        // The peer never sees the new snapshot beside the whole log, or the old one beside the shorter log.
        expect(seen.length).toBeGreaterThan(0);
        for (const state of seen) expect(state).toEqual(['folded', 1]);
    });

    test('a write that answers false changes nothing a peer sees', () => {
        const doc = logOf(batch(1));
        let updates = 0;
        doc.on('update', () => updates++);
        expect(writeBookSnapshot(doc, 'folded', 'never read', batchLog(doc).toArray())).toBe(false);
        expect(writeBookSnapshot(doc, 'replaced', 'never read', null)).toBe(false);
        expect(updates).toBe(0);
    });

    test('leaves the old `ops` key as it is', () => {
        const doc = logOf(batch(1));
        doc.getArray('ops').push([[], []]);
        writeBookSnapshot(doc, 'replaced', undefined, null);
        expect(doc.getArray('ops').length).toBe(2);
    });
});
