import { describe, expect, spyOn, test } from 'bun:test';
import { batchLog, readBatches, readEntry, readSheetsSnapshotJson, writeBookSnapshot } from '@workspace/lib/sheets';
import { decodeBook, encodeBook } from '@workspace/lib/sheets/book-codec';
import { MAX_BATCH_JSON } from '@workspace/lib/sheets/limits';
import type { Batch, CellRun, Op } from '@workspace/lib/sheets/ops';
import type { RefusalKey } from '@workspace/lib/sheets/refusal';
import { costRatio } from '@workspace/lib/test/cost-ratio';
import { listedBook } from '@workspace/lib/test/sheet-runs';
import type { Workbook } from '@workspace/sheet/engine';
import { loadBook } from '@workspace/sheet/engine';
import * as Y from 'yjs';
import { inputOp, workbookOf } from '../../../../../packages/sheet/src/test/book';
import { batchOf, randomAnyOp, randomBookContent } from '../../../../../packages/sheet/src/test/engine/book/batches';
import type { Book, Random } from '../../../../../packages/sheet/src/test/engine/book/book-fixtures';
import { below, randomOf } from '../../../../../packages/sheet/src/test/engine/book/book-fixtures';
import { modelAfter, modelOf } from '../../../../../packages/sheet/src/test/engine/book/model';
import { compactBook, readBook, replaceBook } from '../../lib/document/sheets';
import { TRANSFORM_LIMITS } from '../../lib/document/transform/runner';
import { runSlow } from '../test-env';

// Each seed folds its log at every length and reloads the rest, two engine loads per entry, about 30 ms a seed. So
// the seeds run in blocks of 10 that fit the 5 s default on a loaded machine: a run by hand takes seeds 1 to 60, CI
// and EIGEN_SLOW_TESTS all 300. The gate runs it with FOLD_LAW_SEEDS=2000.
const ALL_SEEDS = Number(process.env['FOLD_LAW_SEEDS'] ?? 300);
const everyBlock = runSlow || Boolean(process.env['FOLD_LAW_SEEDS']);
const seedBlocks = (size: number, upTo: number): [number, number][] =>
    Array.from({ length: Math.ceil(upTo / size) }, (_, i) => [i * size + 1, Math.min((i + 1) * size, upTo)]);
const FOLD_BLOCKS = seedBlocks(10, everyBlock ? ALL_SEEDS : 60);
// The draws are counted over 60 seeds, as a block of 10 may by chance draw few of a kind.
const DRAW_BLOCKS = seedBlocks(60, everyBlock ? ALL_SEEDS : 60);

// The time a fold's job is killed at, as the runner gives it to the child.
const jobDeadline = () => Date.now() + TRANSFORM_LIMITS.compact.deadlineMs;

const typed = (row: number, column: number, v: number | string, sheet = 'S'): Op =>
    inputOp(sheet, { cells: [[row, column, typeof v === 'string' && v.startsWith('=') ? { f: v } : { v }]] });
const batch = (now: number, ...ops: Op[]): Batch => ({ g: 1, now, seed: now, ops });
const entry = (now: number, ...ops: Op[]): string => JSON.stringify(batch(now, ...ops));
// The book refuses the delete of its last sheet, and with it the whole batch.
const REFUSED = entry(45_009, typed(9, 9, 'lost'), { kind: 'sheet', delete: ['S'] });
// A snapshot as a book writes it: A1 holds 1.
const START = encodeBook({ ...workbookOf({ id: 'S', cells: { A1: 1 } }).content(), g: 1, now: 45_000 });
// Five values on row 900,001 hold more slots than the limit, as each column then holds every row above.
const PAST_SLOTS = encodeBook({
    ...workbookOf({ id: 'S' }).content(),
    sheets: [
        {
            ...workbookOf({ id: 'S' }).content().sheets[0],
            cells: [0, 1, 2, 3, 4].map((column): CellRun => [column, 900_000, 1]),
        },
    ],
});
// Two sheets a formula reads by one name, as a peer may write the snapshot.
const ONE_NAME = encodeBook({
    ...workbookOf({ id: 'S' }).content(),
    sheets: ['Data', 'DATA'].map((name, at) => ({
        ...workbookOf({ id: 'S' }).content().sheets[0],
        id: `s${at}`,
        fields: { name, order: `a${at}` },
    })),
});

// Stored texts no book loads from, with the key the load answers.
const UNLOADABLE: readonly (readonly [name: string, text: string, key: RefusalKey])[] = [
    ['a snapshot of the format before', '{"version":2,"computed":true,"sheets":[]}', 'unreadable'],
    ['a snapshot that is no JSON', '{"f":"eigensheets/3",', 'unreadable'],
    ['an empty snapshot', '', 'unreadable'],
    ['a book over a limit', PAST_SLOTS, 'too-many-cells'],
    ['a book with two sheets of one name', ONE_NAME, 'unreadable'],
];

// What "the same bytes" means: the snapshot text of a book once every formula is computed.
function bytes(book: Workbook): string {
    book.engine.recalc();
    return encodeBook(book.content());
}

// The book a state loads to, as every reader loads it, or a throw that names the key it was refused with.
function loaded(snapshot: string | undefined, entries: readonly unknown[]): Workbook {
    const book = loadBook(snapshot, entries.map(readEntry));
    if (typeof book === 'string') throw new Error(`refused: ${book}`);
    return book;
}

function folded(snapshot: string | undefined, entries: readonly unknown[], deadlineAt = jobDeadline()) {
    const fold = compactBook(snapshot, entries, deadlineAt);
    if (typeof fold === 'string') throw new Error(`refused: ${fold}`);
    return fold;
}

function docOf(snapshot: string | undefined, entries: readonly unknown[]): Y.Doc {
    const doc = new Y.Doc();
    if (snapshot !== undefined) writeBookSnapshot(doc, snapshot, undefined, null);
    batchLog(doc).push([...entries]);
    return doc;
}

// The first sheet's stored cells as [row, column, value].
function cells(text: string): [number, number, unknown][] {
    const book = decodeBook(text);
    if (!book) throw new Error('no book');
    return listedBook(book).sheets[0].cells.map(([row, column, cell]) => [row, column, cell.v]);
}

// Until the returned restore, the clock stands still and jumps `by` at its `at`-th reading. A fold reads it once at
// its start and once after each entry it lands, so a jump of half a run ends the landing after `at - 1` entries.
function clockJumpsAt(at: number, by: number): () => void {
    let readings = 0;
    const clock = spyOn(performance, 'now').mockImplementation(() => {
        readings += 1;
        return readings >= at ? by : 0;
    });
    return () => clock.mockRestore();
}

// A batch of valid ops over the bound on a batch's text, and entries that are no batch at all.
const OVER_BUDGET = JSON.stringify(
    batch(45_001, ...Array.from({ length: Math.ceil(MAX_BATCH_JSON / 30_000) }, () => typed(0, 0, 'x'.repeat(30_000)))),
);
const FORGED: readonly unknown[] = [
    '',
    'not JSON',
    '{"g":1,"now":45001,"seed":1}',
    '[]',
    '{"g":1,"now":45001,"seed":1,"ops":[{"kind":"x"}]}',
    42,
    null,
    [],
    { g: 1, now: 45_001, seed: 1, ops: [] },
];

// A random log over `content` as its entries: batches drawn against the model of the book as each leaves it, the
// refused ones too, and among them forged entries, one over the bound and batches of another generation.
function randomLog(random: Random, content: Book): { entries: unknown[]; refused: number; landed: number } {
    let model = modelOf(content);
    const entries: unknown[] = [];
    let refused = 0;
    let landed = 0;
    for (let i = 3 + below(random, 10); i > 0; i -= 1) {
        const draw = random();
        if (draw < 0.1) entries.push(FORGED[below(random, FORGED.length)]);
        else if (draw < 0.11) entries.push(OVER_BUDGET);
        else {
            const drawn = batchOf(random, model, randomAnyOp);
            if (draw < 0.18) drawn.g += 1;
            entries.push(JSON.stringify(drawn));
            const after = drawn.g === model.g ? modelAfter(model, drawn) : model;
            if (typeof after === 'string') refused += 1;
            else if (after !== model) {
                model = after;
                landed += 1;
            }
        }
    }
    return { entries, refused, landed };
}

// A seed's book as its snapshot and a random log over it, with the draw left for the folds in steps.
function seeded(seed: number) {
    const random = randomOf(seed);
    const content = randomBookContent(random);
    return { random, snapshot: encodeBook(content), ...randomLog(random, content) };
}

describe('readBook', () => {
    test('a document with no snapshot and no log reads as the blank book, computed', () => {
        const book = readBook(new Y.Doc());
        if (typeof book === 'string') throw new Error(book);
        expect(book.content()).toMatchObject({ g: 0, computed: true, sheets: [{ id: 'sheet-1', cells: [] }] });
    });

    test('lands the log on the snapshot in log order and computes what it wrote', () => {
        const doc = docOf(START, [entry(45_001, typed(1, 0, '=R1C1*2')), entry(45_002, typed(0, 0, 21))]);
        const book = readBook(doc);
        if (typeof book === 'string') throw new Error(book);
        expect(book.engine.settled()).toBe(true);
        expect(cells(encodeBook(book.content()))).toEqual([
            [0, 0, 21],
            [1, 0, 42],
        ]);
        expect(book.content()).toMatchObject({ now: 45_002, computed: true });
    });

    test('skips an entry that is no batch, a batch the book refuses and one of another generation', () => {
        const stale = JSON.stringify({ ...batch(45_005, typed(5, 0, 'stale')), g: 2 });
        const doc = docOf(START, [42, REFUSED, 'not JSON', stale, entry(45_003, typed(2, 0, 7)), OVER_BUDGET]);
        const book = readBook(doc);
        if (typeof book === 'string') throw new Error(book);
        expect(cells(encodeBook(book.content()))).toEqual([
            [0, 0, 1],
            [2, 0, 7],
        ]);
    });

    test.each(UNLOADABLE)('answers the key of why no book loads from %s, and throws nothing', (_name, text, key) => {
        expect(readBook(docOf(text, []))).toBe(key);
        expect(readBook(docOf(text, [entry(45_001, typed(0, 0, 2))]))).toBe(key);
    });

    test('a recalc past the time a read has leaves the book unsettled, with the values it had', () => {
        // More formulas than one pass computes, so the read looks at the clock with formulas left.
        const fill: Op = inputOp('S', { runs: [[[0, 1, 149_999, 1], { f: '=RC[-1]+1' }]] });
        const doc = docOf(START, [entry(45_001, fill)]);
        // The first reading is the read's own start, and the second comes after the first pass.
        const restore = clockJumpsAt(2, 60_000);
        const book = readBook(doc);
        restore();
        if (typeof book === 'string') throw new Error(book);
        expect(book.engine.settled()).toBe(false);
        expect(book.content().computed).toBe(false);
        // With time, the same read settles.
        const whole = readBook(doc);
        if (typeof whole === 'string') throw new Error(whole);
        expect(whole.engine.settled()).toBe(true);
        expect(whole.engine.valueOf('S', 0, 1)).toBe(2);
    });

    // A log read whole before the load would parse every batch before the snapshot.
    test('reads an entry when the load asks for it, so the batches of a long log are never all held parsed', () => {
        const doc = docOf(START, [entry(45_001, typed(1, 0, 2)), entry(45_002, typed(2, 0, 3))]);
        const parsed: string[] = [];
        const parse = JSON.parse;
        const spy = spyOn(JSON, 'parse').mockImplementation((text: string) => {
            parsed.push(text.includes('"ops"') ? 'batch' : 'snapshot');
            return parse(text);
        });
        readBook(doc);
        spy.mockRestore();
        expect(parsed).toEqual(['snapshot', 'batch', 'batch']);
    });
});

describe('compactBook', () => {
    test('folds the whole log into a computed snapshot when its run has the time', () => {
        const entries = [entry(45_001, typed(1, 0, '=R1C1*2')), REFUSED, 42, entry(45_002, typed(0, 0, 21))];
        const fold = folded(START, entries);
        expect(fold.folded).toBe(4);
        expect(cells(fold.snapshot)).toEqual([
            [0, 0, 21],
            [1, 0, 42],
        ]);
        expect(decodeBook(fold.snapshot)).toMatchObject({ g: 1, now: 45_002, seed: 45_002, computed: true });
    });

    test('folds a sort and a copy of a tab as every reader lands them: the copy built from the book, the rows moved', () => {
        const sorted = entry(45_001, typed(1, 0, 3), {
            kind: 'reorder',
            sheet: 'S',
            rect: [0, 0, 1, 0],
            rows: true,
            order: [1, 0],
        });
        const copied = entry(45_002, { kind: 'sheet', copy: 'S', id: 'K', order: 'a1' });
        const fold = folded(START, [sorted, copied]);
        const book = decodeBook(fold.snapshot);
        // Column A from row 1: 3 then 1, on the sheet and on its copy.
        expect(book?.sheets.map(({ id, fields, cells }) => [id, fields.name, cells])).toEqual([
            ['S', 'Sheet1', [[0, 0, 3, 1]]],
            ['K', 'Sheet1 (2)', [[0, 0, 3, 1]]],
        ]);
        expect(fold.snapshot).toBe(bytes(loaded(START, [sorted, copied])));
    });

    test('a document with no snapshot folds from the blank book every reader starts from', () => {
        const first = JSON.stringify({ g: 0, now: 45_001, seed: 3, ops: [typed(0, 0, 5, 'sheet-1')] });
        const fold = folded(undefined, [first]);
        expect(cells(fold.snapshot)).toEqual([[0, 0, 5]]);
        expect(decodeBook(fold.snapshot)).toMatchObject({ g: 0, now: 45_001 });
    });

    test('lands entries for the first half of its run only, and what it stores with the rest is the whole log', () => {
        const entries = [1, 2, 3, 4, 5, 6].map((n) => entry(45_000 + n, typed(n, 0, n), typed(0, 0, `=R${n + 1}C1`)));
        const whole = bytes(loaded(START, entries));
        for (let k = 1; k <= entries.length; k += 1) {
            // Half a run later at the reading after the k-th entry landed.
            const restore = clockJumpsAt(k + 1, TRANSFORM_LIMITS.compact.deadlineMs / 2);
            const fold = folded(START, entries);
            restore();
            expect(fold.folded).toBe(k);
            expect(decodeBook(fold.snapshot)?.computed).toBe(true);
            expect(bytes(loaded(fold.snapshot, entries.slice(fold.folded)))).toBe(whole);
        }
    });

    test('always folds the first entry, so a swap has an entry to check the log by', () => {
        const entries = [entry(45_001, typed(1, 0, 2)), entry(45_002, typed(2, 0, 3))];
        // The run's whole time is gone before the fold starts.
        expect(folded(START, entries, Date.now() - 60_000).folded).toBe(1);
        expect(folded(START, entries, Date.now()).folded).toBe(1);
    });

    test('a recalc the run has no time to finish is stored as not computed, and still reads as the whole log', () => {
        const fill: Op = inputOp('S', { runs: [[[0, 1, 149_999, 1], { f: '=RC[-1]+1' }]] });
        const entries = [entry(45_001, fill), entry(45_002, typed(0, 0, 10))];
        const whole = bytes(loaded(START, entries));
        // The whole run passes at the reading after the first entry: the landing ends, and the recalc gets one pass.
        const restore = clockJumpsAt(2, TRANSFORM_LIMITS.compact.deadlineMs);
        const fold = folded(START, entries);
        restore();
        expect(fold.folded).toBe(1);
        expect(decodeBook(fold.snapshot)?.computed).toBe(false);
        expect(bytes(loaded(fold.snapshot, entries.slice(1)))).toBe(whole);
    });

    // The run's clock stands still, so only the margin the fold keeps before its deadline can end it.
    test('keeps a margin before its deadline: a run with four seconds left lands one entry and computes nothing', () => {
        const fill: Op = inputOp('S', { runs: [[[0, 1, 149_999, 1], { f: '=RC[-1]+1' }]] });
        const entries = [entry(45_001, fill), entry(45_002, typed(0, 0, 10))];
        const restore = clockJumpsAt(Number.POSITIVE_INFINITY, 0);
        const fold = folded(START, entries, Date.now() + 4_000);
        restore();
        expect(fold.folded).toBe(1);
        expect(decodeBook(fold.snapshot)?.computed).toBe(false);
    });

    test('a recalc stops inside one long formula at its first look past the deadline, stored as not computed', async () => {
        const cells: Record<string, number> = {};
        for (let row = 1; row <= 100_000; row += 1) {
            cells[`A${row}`] = row % 97;
            cells[`C${row}`] = row % 13;
            if (row <= 1_000) cells[`B${row}`] = row % 89;
        }
        const snapshot = encodeBook({ ...workbookOf({ id: 'S', cells }).content(), g: 1, now: 45_000 });
        // The whole run passes at the recalc's first look at the clock, the third reading. The one formula alone
        // takes seconds, so a fold that finished it would cost far more than one that holds a plain formula.
        const fold = (formula: string) => {
            const restore = clockJumpsAt(3, TRANSFORM_LIMITS.compact.deadlineMs);
            const fold = folded(snapshot, [entry(45_001, typed(0, 4, formula))]);
            restore();
            return fold;
        };
        const slow = '=SUM(SUMIF(R1C1:R100000C1,">"&R1C2:R1000C2,R1C3:R100000C3))';
        expect(decodeBook(fold(slow).snapshot)?.computed).toBe(false);
        expect(decodeBook(fold('=R1C1').snapshot)?.computed).toBe(true);
        expect(await costRatio({ run: () => fold(slow) }, { run: () => fold('=R1C1') })).toBeLessThan(1.5);
    });

    test.each(UNLOADABLE)('answers the key of why no book loads from %s, with nothing to write', (_name, text, key) => {
        expect(compactBook(text, [entry(45_001, typed(0, 0, 2))], jobDeadline())).toBe(key);
    });

    test('an entry over the bound on a batch is never parsed, and is folded away as no batch', () => {
        const parse = spyOn(JSON, 'parse');
        const fold = folded(START, [OVER_BUDGET, entry(45_001, typed(1, 0, 2))]);
        const longest = Math.max(...parse.mock.calls.map(([text]) => String(text).length));
        parse.mockRestore();
        expect(longest).toBeLessThan(1_000);
        expect(fold.folded).toBe(2);
        expect(cells(fold.snapshot)).toEqual([
            [0, 0, 1],
            [1, 0, 2],
        ]);
    });
});

describe('the fold law', () => {
    test.each(FOLD_BLOCKS)('seeds %i to %i fold as the whole log', (first, last) => {
        for (let seed = first; seed <= last; seed += 1) {
            const { random, snapshot, entries } = seeded(seed);
            const whole = bytes(loaded(snapshot, entries));
            for (let k = 1; k <= entries.length; k += 1) {
                const fold = folded(snapshot, entries.slice(0, k));
                expect(fold.folded, `seed ${seed}`).toBe(k);
                expect(bytes(loaded(fold.snapshot, entries.slice(k))), `seed ${seed} folded at ${k}`).toBe(whole);
            }
            // Fold upon fold, as close after close: each folds what the one before left.
            let stored = snapshot;
            for (let from = 0; from < entries.length; ) {
                const step = 1 + below(random, 3);
                stored = folded(stored, entries.slice(from, from + step)).snapshot;
                from += step;
            }
            expect(bytes(loaded(stored, [])), `seed ${seed} folded in steps`).toBe(whole);
        }
    });

    // So the law above is never vacuous: its seeds draw refused, forged and landed batches, and logs long enough.
    test.each(DRAW_BLOCKS)('seeds %i to %i draw every kind of entry', (first, last) => {
        const drew = { refused: 0, forged: 0, landed: 0, folds: 0 };
        for (let seed = first; seed <= last; seed += 1) {
            const { entries, refused, landed } = seeded(seed);
            drew.refused += refused;
            drew.landed += landed;
            drew.forged += entries.filter((item) => readEntry(item) === null).length;
            drew.folds += entries.length;
        }
        const seeds = last - first + 1;
        expect(drew.refused).toBeGreaterThan(seeds / 10);
        expect(drew.forged).toBeGreaterThan(seeds / 2);
        expect(drew.landed).toBeGreaterThan(seeds * 3);
        expect(drew.folds).toBeGreaterThan(seeds * 6);
    });

    test('a fold of a state no book loads from writes nothing, whatever the log', () => {
        for (let seed = 1; seed <= 40; seed += 1) {
            const random = randomOf(seed);
            const content = randomBookContent(random);
            const { entries } = randomLog(random, content);
            expect(compactBook(PAST_SLOTS, entries, jobDeadline())).toBe('too-many-cells');
            expect(compactBook(encodeBook(content).slice(0, -1), entries, jobDeadline())).toBe('unreadable');
        }
    });
});

// Each batch inserts a row at the top and writes its own name there, so column A lists every batch that landed once: a
// batch lost is a name missing, and a batch landed twice a name twice.
const named = (name: string): string =>
    entry(45_001, { kind: 'lines', sheet: 'S', rows: true, insert: true, spans: [[0, 0]] }, typed(0, 0, name));

// The names column A holds, top down, of the book the doc's snapshot and log load to.
function names(doc: Y.Doc): unknown[] {
    const book = loaded(readSheetsSnapshotJson(doc), batchLog(doc).toArray());
    const held: unknown[] = [];
    book.engine.cells('S', (_row, _column, value) => held.push(value));
    return held;
}

describe('a fold racing a peer', () => {
    // The server's doc and a tab's, in sync, each under the client id given: Yjs orders two entries written at one
    // place by them.
    function pair(serverId: number, tabId: number, entries: string[]): { server: Y.Doc; tab: Y.Doc } {
        const server = new Y.Doc();
        server.clientID = serverId;
        const tab = new Y.Doc();
        tab.clientID = tabId;
        writeBookSnapshot(server, encodeBook({ ...workbookOf({ id: 'S' }).content(), g: 1 }), undefined, null);
        batchLog(server).push(entries);
        Y.applyUpdate(tab, Y.encodeStateAsUpdate(server));
        return { server, tab };
    }

    const sync = (from: Y.Doc, to: Y.Doc) => Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)));

    for (const [serverId, tabId] of [
        [1, 2],
        [2, 1],
    ]) {
        const ids = `server ${serverId}, tab ${tabId}`;

        test(`an entry the tab appends during the fold stays in the log, once (${ids})`, () => {
            for (const arrives of ['before the swap', 'after the swap']) {
                for (let k = 1; k <= 3; k += 1) {
                    const { server, tab } = pair(serverId, tabId, ['a', 'b', 'c'].map(named));
                    const [base, read] = [readSheetsSnapshotJson(server), batchLog(server).toArray()];
                    const fold = folded(base, read.slice(0, k));
                    batchLog(tab).push([named('late')]);
                    if (arrives === 'before the swap') sync(tab, server);
                    expect(writeBookSnapshot(server, fold.snapshot, base, read.slice(0, fold.folded))).toBe(true);
                    sync(tab, server);
                    sync(server, tab);
                    expect(names(server), `${arrives}, folded ${k}`).toEqual(['late', 'c', 'b', 'a']);
                    expect(names(tab)).toEqual(names(server));
                    expect(batchLog(server).length).toBe(3 - k + 1);
                }
            }
        });

        test(`an entry an offline tab wrote among the folded ones stops the swap, and the next fold holds it once (${ids})`, () => {
            for (let at = 0; at <= 2; at += 1) {
                const { server, tab } = pair(serverId, tabId, ['a', 'b', 'c'].map(named));
                const [base, read] = [readSheetsSnapshotJson(server), batchLog(server).toArray()];
                const fold = folded(base, read);
                batchLog(tab).insert(at, [named('offline')]);
                sync(tab, server);
                expect(writeBookSnapshot(server, fold.snapshot, base, read.slice(0, fold.folded))).toBe(false);
                expect(readSheetsSnapshotJson(server)).toBe(base);
                expect(batchLog(server).length).toBe(4);

                const order = names(server);
                const again = batchLog(server).toArray();
                const next = folded(base, again);
                expect(writeBookSnapshot(server, next.snapshot, base, again.slice(0, next.folded))).toBe(true);
                expect(batchLog(server).length).toBe(0);
                expect(names(server)).toEqual(order);
                expect([...order].sort()).toEqual(['a', 'b', 'c', 'offline']);
            }
        });

        test(`an entry written among the folded ones that arrives after the swap lands once, on every reader alike (${ids})`, () => {
            for (let at = 0; at <= 2; at += 1) {
                const { server, tab } = pair(serverId, tabId, ['a', 'b', 'c'].map(named));
                const [base, read] = [readSheetsSnapshotJson(server), batchLog(server).toArray()];
                const fold = folded(base, read);
                batchLog(tab).insert(at, [named('offline')]);
                expect(writeBookSnapshot(server, fold.snapshot, base, read.slice(0, fold.folded))).toBe(true);
                sync(tab, server);
                sync(server, tab);
                // The folded entries are in the snapshot, so the late one lands after them, for the tab too.
                expect(names(server)).toEqual(['offline', 'c', 'b', 'a']);
                expect(names(tab)).toEqual(names(server));
                expect(readBatches(server).length).toBe(1);
            }
        });

        test(`two folds of one log, as two servers would run, never land a batch twice (${ids})`, () => {
            const { server, tab } = pair(serverId, tabId, ['a', 'b', 'c'].map(named));
            const [base, read] = [readSheetsSnapshotJson(server), batchLog(server).toArray()];
            const first = folded(base, read.slice(0, 2));
            const second = folded(readSheetsSnapshotJson(tab), read);
            expect(writeBookSnapshot(server, first.snapshot, base, read.slice(0, 2))).toBe(true);
            // The second fold read the same state, which the document no longer holds.
            expect(writeBookSnapshot(server, second.snapshot, base, read)).toBe(false);
            expect(names(server)).toEqual(['c', 'b', 'a']);
        });
    }
});

describe('replaceBook', () => {
    const g = (text: string | undefined, generation: number) => {
        const book = decodeBook(text ?? '');
        if (!book) throw new Error('no book');
        return encodeBook({ ...book, g: generation });
    };
    const replaced = (...args: Parameters<typeof replaceBook>) => {
        const book = replaceBook(...args);
        if (typeof book === 'string') throw new Error(`refused: ${book}`);
        return book.snapshot;
    };

    test("is the other state's book with its whole log landed and computed, one generation past the replaced", () => {
        const entries = [entry(45_001, typed(1, 0, '=R1C1*2')), REFUSED, 42, entry(45_002, typed(0, 0, 21))];
        const text = replaced(g(START, 4), START, entries, jobDeadline());
        expect(cells(text)).toEqual([
            [0, 0, 21],
            [1, 0, 42],
        ]);
        expect(decodeBook(text)).toMatchObject({ g: 5, now: 45_002, computed: true });
    });

    test('lands the whole log however little time the run has', () => {
        const entries = [1, 2, 3].map((n) => entry(45_000 + n, typed(n, 0, n)));
        expect(cells(replaced(START, START, entries, Date.now() - 60_000))).toHaveLength(4);
    });

    test('computes until its deadline, less the margin, and stores a recalc it cut as not computed', () => {
        const fill: Op = inputOp('S', { runs: [[[0, 1, 149_999, 1], { f: '=RC[-1]+1' }]] });
        const entries = [entry(45_001, fill), entry(45_002, typed(0, 0, 10))];
        // The clock stands still: a run with four seconds left is past its margin, and one with a whole job is not.
        const restore = clockJumpsAt(Number.POSITIVE_INFINITY, 0);
        const cut = replaced(START, START, entries, Date.now() + 4_000);
        const whole = replaced(START, START, entries, jobDeadline());
        restore();
        expect(decodeBook(cut)?.computed).toBe(false);
        expect(decodeBook(whole)?.computed).toBe(true);
        expect(bytes(loaded(cut, []))).toBe(bytes(loaded(whole, [])));
    });

    test.each([
        ['past the replaced generation when that is the later', 7, 2, 8],
        ['past its own generation when that is the later', 2, 7, 8],
        ['past both when they are one', 3, 3, 4],
    ])('takes a generation %s', (_name, current, version, next) => {
        expect(decodeBook(replaced(g(START, current), g(START, version), [], jobDeadline()))?.g).toBe(next);
    });

    test('takes the generation past its own over a document with no snapshot or one no book loads from', () => {
        expect(decodeBook(replaced(undefined, g(START, 3), [], jobDeadline()))?.g).toBe(4);
        expect(decodeBook(replaced('not a book', g(START, 3), [], jobDeadline()))?.g).toBe(4);
        // The blank book of a version from before the first snapshot is generation 0.
        expect(decodeBook(replaced(g(START, 3), undefined, [], jobDeadline()))).toMatchObject({ g: 4, computed: true });
    });

    test('a batch written on the replaced state or on the version lands nowhere after it', () => {
        const text = replaced(g(START, 4), START, [], jobDeadline());
        const late = [
            entry(45_005, typed(5, 0, 'on the version')),
            g2(entry(45_006, typed(6, 0, 'on the replaced')), 4),
        ];
        expect(bytes(loaded(text, late))).toBe(bytes(loaded(text, [])));
    });

    // Two restores that read one state build books of one generation: the review's repro, through the one door.
    test('of two replacements built on one state, only the first writes, and a batch made on it stays on it', () => {
        const doc = docOf(g(START, 2), []);
        const base = readSheetsSnapshotJson(doc);
        const first = replaced(base, START, [entry(45_001, typed(0, 0, 'A'))], jobDeadline());
        const second = replaced(base, START, [entry(45_001, typed(0, 0, 'B'))], jobDeadline());
        expect(decodeBook(first)?.g).toBe(decodeBook(second)?.g);
        expect(writeBookSnapshot(doc, first, base, null)).toBe(true);
        const onFirst = g2(entry(45_002, typed(5, 0, 'made on A')), 3);
        batchLog(doc).push([onFirst]);
        expect(bytes(loaded(first, [onFirst]))).not.toBe(bytes(loaded(first, [])));
        expect(writeBookSnapshot(doc, second, base, null)).toBe(false);
        expect(bytes(loaded(readSheetsSnapshotJson(doc), batchLog(doc).toArray()))).toBe(
            bytes(loaded(first, [onFirst])),
        );
    });

    test.each(UNLOADABLE)('answers the key of why no book loads from %s', (_name, text, key) => {
        expect(replaceBook(START, text, [], jobDeadline())).toBe(key);
    });
});

// A batch's text under another generation.
function g2(text: string, generation: number): string {
    return JSON.stringify({ ...JSON.parse(text), g: generation });
}
