import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import { MAX_BATCH_JSON } from '@workspace/lib/sheets/limits';
import type { Batch, Op, Placed } from '@workspace/lib/sheets/ops';
import { readBatch } from '@workspace/lib/sheets/ops-validate';
import type { ListedCell } from '@workspace/lib/test/sheet-runs';
import { loadBook } from '../../../engine/book/load-book';
import { Workbook } from '../../../engine/book/workbook';
import { dropdownItems } from '../../../state/modules/data-validation';
import { inputOp } from '../../book';
import { DrawnCases, seedChunks } from '../../seeds';
import { bookContext } from '../../state/factories/book-context';
import { batchOf, randomAnyOp, randomBookContent } from './batches';
import type { Book, Random } from './book-fixtures';
import { below, randomOf } from './book-fixtures';
import { bytes, fold } from './bytes';
import { modelAfter, modelOf } from './model';
import { formulaRule } from './records-fixtures';
import { bookOf, sheetOf } from './room-fixtures';

const typed = (row: number, v: number | string, sheet = 'S'): Op =>
    inputOp(sheet, { cells: [[row, 0, typeof v === 'string' && v.startsWith('=') ? { f: v } : { v }]] });
const batch = (now: number, ...ops: Op[]): Batch => ({ g: 1, now, seed: now, ops });
// A merge over another merge, which the book refuses.
const merge = (id: string, row: number): Op => ({
    kind: 'record',
    sheet: 'S',
    type: 'merge',
    id,
    set: { rect: [row, 2, row + 1, 3] },
    whole: 1,
});
// A snapshot as a book writes it.
const START = encodeBook(new Workbook(bookOf(sheetOf('S', { cells: [[0, 0, { v: 1 }]] }))).content());
// Five values on row 900,001 hold more slots than the limit, as each column then holds every row above.
const PAST_SLOTS = [0, 1, 2, 3, 4].map((column): Placed<ListedCell> => [900_000, column, { v: 1 }]);

// The book the load gives, or a throw that names the key it answered with.
function loaded(snapshot: string | undefined, batches: readonly (Batch | null)[]): Workbook {
    const book = loadBook(snapshot, batches);
    if (typeof book === 'string') throw new Error(`refused: ${book}`);
    return book;
}

function column(book: Workbook, sheet = 'S'): unknown[] {
    const values: unknown[] = [];
    book.engine.cells(sheet, (row, _column, value) => {
        values[row] = value;
    });
    return values;
}

describe('the load', () => {
    test('with no snapshot gives the blank book every reader starts from: one sheet, nothing to compute', () => {
        const book = loaded(undefined, []);
        expect(book.content()).toEqual({
            g: 0,
            now: 0,
            seed: 0,
            computed: true,
            formulas: [],
            sheets: [
                {
                    id: 'sheet-1',
                    fields: { name: 'Sheet1', order: 'a0' },
                    cells: [],
                    looks: [],
                    bands: [0, 0],
                    rows: [],
                    columns: [],
                    records: {},
                },
            ],
        });
    });

    test('lands the first edits of a new document on the blank book', () => {
        const first: Batch = { g: 0, now: 45_001, seed: 3, ops: [typed(0, 5, 'sheet-1')] };
        expect(column(loaded(undefined, [first]), 'sheet-1')).toEqual([5]);
    });

    test('gives the snapshot as stored when the log is empty', () => {
        const book = loaded(START, []);
        expect(encodeBook(book.content())).toBe(START);
    });

    test('lands every batch in log order, and holds the clock of the last', () => {
        const book = loaded(START, [batch(45_001, typed(0, 2), typed(1, 3)), batch(45_002, typed(0, 4))]);
        expect(column(book)).toEqual([4, 3]);
        expect(book.content()).toMatchObject({ now: 45_002, seed: 45_002 });
    });

    test('skips a batch the book refuses, whole, and goes on with the batches after it', () => {
        const refused = batch(45_002, typed(1, 9), merge('m2', 0));
        const book = loaded(START, [
            batch(45_001, merge('m1', 0)),
            refused,
            batch(45_003, typed(2, 7)),
            { ...refused, now: 45_009 },
        ]);
        expect(column(book)).toEqual([1, undefined, 7]);
        expect([...book.records.records('S', 'merge').keys()]).toEqual(['m1']);
        // A refused batch never sets the clock, a later one or the last of the log included.
        expect(book.content()).toMatchObject({ now: 45_003, seed: 45_003 });
    });

    test('skips an entry that read as no batch, and leaves the clock as it was', () => {
        const book = loaded(START, [batch(45_001, typed(0, 2)), null, batch(45_002, typed(1, 3)), null]);
        expect(column(book)).toEqual([2, 3]);
        expect(book.content().now).toBe(45_002);
        expect(loaded(START, [null]).content().now).toBe(45_000);
    });

    test('skips a batch written for another generation of the document', () => {
        const older = { ...batch(45_001, typed(0, 8)), g: 0 };
        const newer = { ...batch(45_003, typed(1, 8)), g: 2 };
        const book = loaded(START, [older, batch(45_002, typed(2, 6)), newer]);
        expect(column(book)).toEqual([1, undefined, 6]);
        expect(book.content().now).toBe(45_002);
        expect(book.g).toBe(1);
    });

    test('hands the book back with its formulas still to compute, for its caller to run the engine', () => {
        const book = loaded(START, [batch(45_001, typed(1, '=R1C1+1'))]);
        expect(book.engine.settled()).toBe(false);
        expect(column(book)[1]).toBeNull();
        expect(bytes(book)).toContain('"=R1C1+1"');
        expect(column(book)[1]).toBe(2);
        // A computed snapshot with an empty log has nothing to compute.
        expect(loaded(START, []).engine.settled()).toBe(true);
    });

    test.each([
        ['text that is no JSON', '{"f":"eigensheets/3",'],
        ['an empty text', ''],
        ['JSON that is no book', '{"sheets":[]}'],
        ['a snapshot of the format before', '{"version":2,"computed":true,"sheets":[]}'],
        ['a book with a key too many', START.replace('{', '{"extra":1,')],
        ['a book with no sheet', encodeBook(bookOf())],
    ])('answers `unreadable` for %s, whatever the log holds', (_name, text) => {
        expect(loadBook(text, [])).toBe('unreadable');
        expect(loadBook(text, [batch(45_001, typed(0, 2))])).toBe('unreadable');
    });

    test('answers with the limit a snapshot is over, and throws nothing', () => {
        const text = encodeBook(bookOf(sheetOf('S', { cells: PAST_SLOTS })));
        expect(loadBook(text, [])).toBe('too-many-cells');
        expect(loadBook(text, [batch(45_001, typed(0, 2))])).toBe('too-many-cells');
        // One value fewer fits.
        expect(loadBook(encodeBook(bookOf(sheetOf('S', { cells: PAST_SLOTS.slice(1) }))), [])).toBeInstanceOf(Workbook);
    });

    test('lets a throw that is no refusal through, as the book is then not to be trusted', () => {
        const broken = { ...batch(45_001), ops: [{ kind: 'input', sheet: 'S', cells: [[0, 0, { v: 1 }]], runs: 5 }] };
        // @ts-expect-error a batch no validator passes: the load reads only batches from the door.
        expect(() => loadBook(START, [broken])).toThrow(TypeError);
    });

    test("opens a book v0.5.2 wrote, its list reading its source's cells on the other sheet", () => {
        const fixture = join(import.meta.dir, '../../../../../lib/src/test/fixtures/sheets/eigensheets-3.json');
        const ctx = bookContext(loaded(readFileSync(fixture, 'utf8'), []));
        const rule = ctx.book.sheet('s1')?.validation(0, 3)?.rule;
        expect(rule && [...dropdownItems(ctx, rule).options.keys()]).toEqual(['x', 'y', 'z']);
    });
});

// A batch of valid ops over the budget, as text, and texts that are no batch at all.
const OVER_BUDGET = JSON.stringify(
    batch(45_001, ...Array.from({ length: Math.ceil(MAX_BATCH_JSON / 30_000) }, () => typed(0, 'x'.repeat(30_000)))),
);
const FORGED = [
    '',
    'not JSON',
    '{"g":1,"now":45001,"seed":1}',
    '[]',
    '{"g":1,"now":45001,"seed":1,"ops":[{"kind":"x"}]}',
];

// A random log over `content` as the texts its entries hold: batches drawn against the model of the book as each
// leaves it, the refused ones too, and among them forged entries and batches of another generation. With it the
// batches a reader lands, in order.
function randomLog(random: Random, content: Book, drawn: DrawnCases): { texts: string[]; landed: Batch[] } {
    let model = modelOf(content);
    const texts: string[] = [];
    const landed: Batch[] = [];
    for (let i = 3 + below(random, 10); i > 0; i -= 1) {
        const draw = random();
        if (draw < 0.1) {
            texts.push(FORGED[below(random, FORGED.length)]);
            drawn.count('forged');
        } else if (draw < 0.11) {
            texts.push(OVER_BUDGET);
            drawn.count('over the budget');
        } else {
            const drew = batchOf(random, model, randomAnyOp);
            if (draw < 0.18) drew.g += 1;
            texts.push(JSON.stringify(drew));
            if (drew.g !== model.g) {
                drawn.count('of another generation');
                continue;
            }
            const after = modelAfter(model, drew);
            if (typeof after === 'string') {
                drawn.count(`refused ${after}`);
                continue;
            }
            model = after;
            landed.push(drew);
            for (const op of drew.ops) drawn.count(`${op.kind} landed`);
        }
    }
    return { texts, landed };
}

describe('the load law', () => {
    const drawn = new DrawnCases();

    test.each(seedChunks(150, 25))(
        'a fold at any point of a random log changes nothing, seeds %i to %i',
        (first, last) => {
            for (let seed = first; seed <= last; seed += 1) {
                const random = randomOf(seed);
                const content = randomBookContent(random);
                const snapshot = encodeBook(content);
                const { texts, landed } = randomLog(random, content, drawn);
                const batches = texts.map(readBatch);

                const whole = bytes(loaded(snapshot, batches));
                // The batches the model lands, landed by a plain loop: a refused, forged or stale entry left no trace.
                expect(whole, `seed ${seed}`).toBe(fold(snapshot, landed));

                const k = below(random, batches.length + 1);
                const head = loaded(snapshot, batches.slice(0, k));
                // The fold writes what the book holds: as the server does, computed, or as it stands.
                const computed = random() < 0.5;
                const folded = computed ? bytes(head) : encodeBook(head.content());
                drawn.count(computed ? 'folded computed' : 'folded as it stands');
                if (k > 0 && k < batches.length) drawn.count('folded inside the log');
                expect(bytes(loaded(folded, batches.slice(k))), `seed ${seed} folded at ${k}`).toBe(whole);
            }
        },
    );

    test('the seeds above drew every case', () => {
        const floors = {
            'folded as it stands': 36,
            'folded computed': 38,
            'folded inside the log': 47,
            forged: 59,
            'format landed': 136,
            'input landed': 213,
            'lines landed': 78,
            'move landed': 85,
            'of another generation': 36,
            'over the budget': 6,
            'record landed': 207,
            'refused grid-end': 16,
            'refused id-in-use': 6,
            'refused last-sheet': 7,
            'refused merge-cut': 12,
            'refused merge-overlap': 28,
            'reorder landed': 27,
            'sheet landed': 98,
        };
        expect(drawn.short(floors)).toEqual([]);
    });
});

describe('the law of a snapshot that is refused', () => {
    const drawn = new DrawnCases();
    const pastSlots = encodeBook(bookOf(sheetOf('s0', { cells: PAST_SLOTS })));

    test.each(seedChunks(20, 20))('it is refused with any log, and never throws, seeds %i to %i', (first, last) => {
        for (let seed = first; seed <= last; seed += 1) {
            const random = randomOf(seed);
            const { texts } = randomLog(random, randomBookContent(random), drawn);
            const batches = texts.map(readBatch);
            drawn.count(batches[0] ? 'a batch as the snapshot' : 'no batch as the snapshot');
            expect(loadBook(pastSlots, batches)).toBe('too-many-cells');
            expect(loadBook(texts[0], batches)).toBe('unreadable');
            expect(loadBook(encodeBook(randomBookContent(random)).slice(0, -1), batches)).toBe('unreadable');
        }
    });

    test('the seeds above drew every case', () => {
        const floors = {
            'a batch as the snapshot': 9,
            forged: 7,
            'format landed': 19,
            'input landed': 32,
            'lines landed': 12,
            'move landed': 11,
            'of another generation': 5,
            'record landed': 30,
            'refused grid-end': 2,
            'refused merge-overlap': 3,
            'reorder landed': 5,
            'sheet landed': 16,
        };
        expect(drawn.short(floors)).toEqual([]);
    });
});

describe('a formula past 8,192 stored characters', () => {
    // A stored key at the bound, or one character past it.
    const at = (length: 8192 | 8193) => `=${'1+'.repeat(4095)}1${length === 8193 ? '2' : ''}`;
    const snapshot = (f: string, rule?: string) =>
        encodeBook(
            new Workbook(
                bookOf(
                    sheetOf('S', {
                        cells: [[0, 0, { f }]],
                        records: rule ? { conditionalFormat: { r: formulaRule([[0, 0, 1, 1]], rule) } } : {},
                    }),
                ),
            ).content(),
        );

    test('loads at 8,192 in a cell and in a rule, and makes the snapshot unreadable at 8,193', () => {
        expect(at(8193)).toHaveLength(8193);
        expect(bytes(loaded(snapshot(at(8192), at(8192)), []))).toContain(at(8192));
        expect(loadBook(snapshot(at(8193)), [])).toBe('unreadable');
        expect(loadBook(snapshot('=1', at(8193)), [])).toBe('unreadable');
    });

    test('reads a logged batch at 8,192 and no batch at 8,193, which the load skips', () => {
        const text = (f: string) => JSON.stringify(batch(45_001, typed(1, f)));
        expect(readBatch(text(at(8192)))).not.toBeNull();
        expect(readBatch(text(at(8193)))).toBeNull();
        const book = loaded(START, [readBatch(text(at(8193))), batch(45_002, typed(2, 7))]);
        expect(column(book)).toEqual([1, undefined, 7]);
    });
});
