import { describe, expect, spyOn, test } from 'bun:test';
import { MAX_SHEETS } from '@workspace/lib/sheets/limits';
import type { Op, SheetContent, SheetFields } from '@workspace/lib/sheets/ops';
import { readBatch } from '@workspace/lib/sheets/ops-validate';
import { Refusal } from '@workspace/lib/sheets/refusal';
import { applyOps } from '../../../engine/book/apply-ops';
import { Workbook } from '../../../engine/book/workbook';
import type { Book } from './book-fixtures';
import { bytes } from './bytes';
import { expectReads, modelAfter, modelOf } from './model';

function sheetOf(id: string, fields: Partial<SheetFields> = {}, part: Partial<SheetContent> = {}): SheetContent {
    return {
        id,
        fields: { name: id, order: 'a0', ...fields },
        cells: [],
        looks: [],
        bands: [],
        rows: [],
        columns: [],
        records: {},
        ...part,
    };
}

function bookOf(...sheets: SheetContent[]): Book {
    return { g: 1, now: 45_000.5, seed: 7, computed: false, sheets };
}

// The sheets of a list op as so many ops, in list order.
function oneByOne(op: Op): Op[] {
    if (op.kind !== 'sheet') return [op];
    return 'add' in op
        ? op.add.map((sheet): Op => ({ kind: 'sheet', add: [sheet] }))
        : op.delete.map((id): Op => ({ kind: 'sheet', delete: [id] }));
}

// Lands the op and holds it to the model, which applies the sheets one by one, and to a book that lands them as so
// many ops. Its inverse passes the door and restores the bytes, and the inverse of that the bytes after the op.
function landed(content: Book, op: Op): Op[] {
    const book = new Workbook(content);
    const before = bytes(book);
    const expected = modelAfter(modelOf(content), { now: content.now, seed: content.seed, ops: [op] });
    if (typeof expected === 'string') throw new Error(`the model refuses: ${expected}`);
    const inverse = applyOps(book, [op]);
    expectReads(book, expected);
    const after = bytes(book);
    const stepped = new Workbook(content);
    applyOps(stepped, oneByOne(op));
    expect(bytes(stepped)).toBe(after);
    const text = JSON.stringify({ g: content.g, now: content.now, seed: content.seed, ops: inverse });
    expect(readBatch(text)).toEqual(JSON.parse(text));
    const again = applyOps(book, inverse);
    expect(bytes(book)).toBe(before);
    applyOps(book, again);
    expect(bytes(book)).toBe(after);
    return inverse;
}

function refusalOf(run: () => unknown): string | undefined {
    try {
        run();
    } catch (error) {
        if (error instanceof Refusal) return error.key;
        throw error;
    }
    return undefined;
}

// A book whose first sheet reads two sheets that are not there yet by their names, one formula naming both.
const WAITING = () =>
    bookOf(
        sheetOf(
            'a',
            {},
            {
                cells: [
                    [0, 0, { f: "='North'!R1C1+1" }],
                    [1, 0, { f: "='North'!R1C1+'South'!R1C1" }],
                    [2, 0, { f: "=SUM('South'!R1C1:R2C1)" }],
                ],
            },
        ),
    );
const north = sheetOf('n', { name: 'North', order: 'a1' }, { cells: [[0, 0, { v: 10 }]] });
const south = sheetOf('s', { name: 'South', order: 'a2' }, { cells: [[0, 0, { v: 5 }]] });

describe('engine/book/apply-sheet — sheets added as one op', () => {
    test('they land in list order, bind the formulas typed with their names, and one delete of both undoes them', () => {
        const op: Op = { kind: 'sheet', add: [north, south] };
        const inverse = landed(WAITING(), op);
        expect(inverse[0]).toEqual({ kind: 'sheet', delete: ['n', 's'] });
        expect(inverse.filter((back) => back.kind === 'sheet')).toHaveLength(1);
        const book = new Workbook(WAITING());
        applyOps(book, [op]);
        book.engine.recalc(Number.POSITIVE_INFINITY);
        expect(book.engine.formulaOf('a', 1, 0)).toBe('=[n]!R1C1+[s]!R1C1');
        expect(book.engine.valueOf('a', 1, 0)).toBe(15);
        // Undone, every formula reads as it was typed: the one that named both sheets too.
        applyOps(book, inverse);
        expect(book.engine.formulaOf('a', 1, 0)).toBe("='North'!R1C1+'South'!R1C1");
        expect(book.engine.formulaOf('a', 0, 0)).toBe("='North'!R1C1+1");
    });

    test('two sheets of one name: the first of the list has it, the second takes the suffix', () => {
        const twin = sheetOf('t', { name: 'north', order: 'a3' });
        const book = new Workbook(WAITING());
        applyOps(book, [{ kind: 'sheet', add: [north, twin] }]);
        expect([book.records.fields('n').name, book.records.fields('t').name]).toEqual(['North', 'north (2)']);
        const other = new Workbook(WAITING());
        applyOps(other, [{ kind: 'sheet', add: [twin, north] }]);
        expect([other.records.fields('t').name, other.records.fields('n').name]).toEqual(['north', 'North (2)']);
        landed(WAITING(), { kind: 'sheet', add: [north, twin] });
    });

    test('a sheet the book already holds is skipped alone, and the inverse deletes only what was added', () => {
        const content = bookOf(...WAITING().sheets, north);
        expect(landed(content, { kind: 'sheet', add: [north, south] })[0]).toEqual({ kind: 'sheet', delete: ['s'] });
        const book = new Workbook(content);
        const before = bytes(book);
        expect(applyOps(book, [{ kind: 'sheet', add: [north] }])).toEqual([]);
        expect(bytes(book)).toBe(before);
    });

    test('a list that would leave a sheet too many is refused before one sheet of it is built', () => {
        const book = new Workbook(WAITING());
        const before = bytes(book);
        const built = spyOn(book, 'addSheet');
        const add = Array.from({ length: MAX_SHEETS }, (_, at) => sheetOf(`x${at}`));
        let key = '';
        try {
            applyOps(book, [{ kind: 'sheet', add }]);
        } catch (error) {
            if (!(error instanceof Refusal)) throw error;
            key = error.key;
        }
        expect(key).toBe('too-many-sheets');
        expect(built).toHaveBeenCalledTimes(0);
        expect(bytes(book)).toBe(before);
        // One sheet fewer fills the book to the limit and lands.
        applyOps(book, [{ kind: 'sheet', add: add.slice(1) }]);
        expect(book.sheets.size).toBe(MAX_SHEETS);
    });

    test('a list is refused whole when one sheet is: the sheets before it are taken back with what they bound', () => {
        const merge = { m: { rect: [0, 0, 1, 1] as const } };
        const first = sheetOf('n', { name: 'North', order: 'a1' }, { cells: [[0, 0, { v: 10 }]], records: { merge } });
        // The second sheet brings a record id the first one holds.
        const second = sheetOf('s', { name: 'South', order: 'a2' }, { records: { merge } });
        const book = new Workbook(WAITING());
        const before = bytes(book);
        expect(refusalOf(() => applyOps(book, [{ kind: 'sheet', add: [first, second] }]))).toBe('id-in-use');
        expect(bytes(book)).toBe(before);
        expect(book.engine.formulaOf('a', 0, 0)).toBe("='North'!R1C1+1");
        expect(book.sheets.has('n')).toBe(false);
        // In a batch, the ops before it are taken back as well.
        const typed: Op = { kind: 'input', sheet: 'a', cells: [[5, 5, { v: 1 }]] };
        expect(refusalOf(() => applyOps(book, [typed, { kind: 'sheet', add: [first, second] }]))).toBe('id-in-use');
        expect(bytes(book)).toBe(before);
        // And the model, which adds them one by one, refuses the same way.
        expect(
            modelAfter(modelOf(WAITING()), { now: 1, seed: 1, ops: [{ kind: 'sheet', add: [first, second] }] }),
        ).toBe('id-in-use');
    });
});

describe('engine/book/apply-sheet — sheets deleted as one op', () => {
    const three = () =>
        bookOf(
            sheetOf('a', {}, { cells: [[0, 0, { f: '=[b]!R1C1+[c]!R1C1' }]] }),
            sheetOf(
                'b',
                { order: 'a1' },
                { cells: [[0, 0, { v: 1 }]], records: { merge: { m: { rect: [0, 0, 1, 1] } } } },
            ),
            sheetOf('c', { order: 'a2' }, { cells: [[0, 0, { v: 2 }]] }),
            sheetOf('h', { order: 'a3', hide: 1 }),
        );

    test('one op takes them, and one add of them all, in list order, brings them back', () => {
        const inverse = landed(three(), { kind: 'sheet', delete: ['c', 'b'] });
        expect(inverse).toHaveLength(1);
        const [back] = inverse;
        if (back.kind !== 'sheet' || !('add' in back)) throw new Error('no add');
        expect(back.add.map(({ id }) => id)).toEqual(['c', 'b']);
    });

    test('a sheet a peer deleted first is skipped alone', () => {
        const inverse = landed(three(), { kind: 'sheet', delete: ['gone', 'b'] });
        const [back] = inverse;
        if (back.kind !== 'sheet' || !('add' in back)) throw new Error('no add');
        expect(back.add.map(({ id }) => id)).toEqual(['b']);
        const book = new Workbook(three());
        expect(applyOps(book, [{ kind: 'sheet', delete: ['gone', 'nope'] }])).toEqual([]);
    });

    test('a list that leaves no shown sheet is refused whole, as its last delete would be alone', () => {
        const book = new Workbook(three());
        const before = bytes(book);
        expect(refusalOf(() => applyOps(book, [{ kind: 'sheet', delete: ['a', 'b', 'c'] }]))).toBe('last-sheet');
        expect(bytes(book)).toBe(before);
        expect(
            refusalOf(() => applyOps(new Workbook(three()), oneByOne({ kind: 'sheet', delete: ['a', 'b', 'c'] }))),
        ).toBe('last-sheet');
        landed(three(), { kind: 'sheet', delete: ['a', 'b', 'h'] });
    });
});
