import { describe, expect, spyOn, test } from 'bun:test';
import { MAX_STORED_LENGTH } from '@workspace/formula/text';
import { compareRules } from '@workspace/lib/sheets';
import type { Op, RecordOp, Records, SheetFields } from '@workspace/lib/sheets/ops';
import type { RefusalKey } from '@workspace/lib/sheets/refusal';
import { Refusal } from '@workspace/lib/sheets/refusal';
import type { ListedSheet } from '@workspace/lib/test/sheet-runs';
import { bookFrom, sheetAdd } from '@workspace/lib/test/sheet-runs';
import { applyOps } from '../../../engine/book/apply-ops';
import { Workbook } from '../../../engine/book/workbook';
import { below, engineTabs, randomOf, TAB_PLACE } from './book-fixtures';
import { bytes } from './bytes';

function sheetOf(id: string, fields: Partial<SheetFields> = {}, part: Partial<ListedSheet> = {}): ListedSheet {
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

function bookOf(...sheets: ListedSheet[]): Workbook {
    return new Workbook(bookFrom({ g: 1, now: 45_000.5, seed: 7, computed: false, sheets }));
}

function refusalOf(run: () => unknown): RefusalKey | undefined {
    try {
        run();
    } catch (error) {
        if (error instanceof Refusal) return error.key;
        throw error;
    }
    return undefined;
}

function fields(id: string, set: RecordOp & { type: 'sheet' } extends { set: infer S } ? S : never): RecordOp {
    return { kind: 'record', sheet: id, type: 'sheet', id, set };
}

function tabs(book: Workbook): string[] {
    return book.content().sheets.map((sheet) => sheet.id);
}

describe('engine/book/apply-record — a sheet’s fields', () => {
    test('content() lists the sheets in tab order after an op changes a sheet’s order', () => {
        const cells: ListedSheet['cells'] = [[0, 0, { f: TAB_PLACE }]];
        const book = bookOf(
            sheetOf('a', { order: 'a0' }, { cells }),
            sheetOf('b', { order: 'a1' }, { cells }),
            sheetOf('c', { order: 'a2' }, { cells }),
        );
        expect(tabs(book)).toEqual(['a', 'b', 'c']);
        const inverse = applyOps(book, [fields('a', { order: 'a3' })]);
        expect(tabs(book)).toEqual(['b', 'c', 'a']);
        expect(engineTabs(book)).toEqual(['b', 'c', 'a']);
        applyOps(book, [fields('c', { order: 'a0' })]);
        expect(tabs(book)).toEqual(['c', 'b', 'a']);
        expect(engineTabs(book)).toEqual(['c', 'b', 'a']);
        // Two sheets of one order stand by id.
        applyOps(book, [fields('a', { order: 'a1' })]);
        expect(tabs(book)).toEqual(['c', 'a', 'b']);
        expect(engineTabs(book)).toEqual(['c', 'a', 'b']);
        applyOps(book, [fields('c', { order: 'a1' })]);
        expect(tabs(book)).toEqual(['a', 'b', 'c']);
        expect(engineTabs(book)).toEqual(['a', 'b', 'c']);
        expect(inverse).toEqual([fields('a', { order: 'a0' })]);
    });

    test('hiding the last shown sheet is refused, and hiding any other sheet is not', () => {
        const book = bookOf(sheetOf('a'), sheetOf('b', { hide: 1 }), sheetOf('c'));
        expect(applyOps(book, [fields('c', { hide: 1 })])).toEqual([fields('c', { hide: null })]);
        expect(refusalOf(() => applyOps(book, [fields('a', { hide: 1 })]))).toBe('last-sheet');
        expect(book.records.fields('a').hide).toBeUndefined();
        // A sheet that is hidden already is hidden again.
        expect(applyOps(book, [fields('b', { hide: 1 })])).toEqual([]);
        expect(applyOps(book, [fields('b', { hide: null })])).toEqual([fields('b', { hide: 1 })]);
        expect(applyOps(book, [fields('a', { hide: 1 })])).toEqual([fields('a', { hide: null })]);
        expect(refusalOf(() => applyOps(book, [fields('b', { hide: 1, color: '#ff0000' })]))).toBe('last-sheet');
        expect(book.records.fields('b').color).toBeUndefined();
    });

    test('a sheet is hidden while any other is shown, wherever that one stands among the tabs', () => {
        for (const shown of ['a', 'c', 'e']) {
            const ids = ['a', 'b', 'c', 'd', 'e'];
            const book = bookOf(...ids.map((id) => sheetOf(id, id === shown || id === 'b' ? {} : { hide: 1 })));
            expect(applyOps(book, [fields('b', { hide: 1 })])).toEqual([fields('b', { hide: null })]);
            expect(refusalOf(() => applyOps(book, [fields(shown, { hide: 1 })]))).toBe('last-sheet');
        }
    });

    test('a sheet that is hidden is not the last shown sheet: hiding it again is no refusal', () => {
        const book = bookOf(sheetOf('a', { hide: 1 }), sheetOf('b', { hide: 1 }));
        expect(applyOps(book, [fields('a', { hide: 1, color: '#ff0000' })])).toEqual([fields('a', { color: null })]);
    });

    test('a rename to a name another sheet has, in any case, is skipped alone with its other fields', () => {
        const book = bookOf(sheetOf('a', { name: 'Data' }), sheetOf('b', { name: 'Totals', order: 'a1' }));
        const before = bytes(book);
        expect(
            applyOps(book, [fields('b', { name: 'data', color: '#ff0000' }), fields('a', { color: '#00ff00' })]),
        ).toEqual([fields('a', { color: null })]);
        expect(book.records.fields('b')).toEqual({ name: 'Totals', order: 'a1' });
        applyOps(book, [fields('a', { color: null })]);
        expect(bytes(book)).toBe(before);
    });

    test('a sheet takes its own name in another case, and a name no other sheet has', () => {
        const book = bookOf(sheetOf('a', { name: 'Data' }), sheetOf('b', { name: 'Totals', order: 'a1' }));
        expect(applyOps(book, [fields('a', { name: 'DATA' })])).toEqual([fields('a', { name: 'Data' })]);
        expect(applyOps(book, [fields('a', { name: 'DATA' })])).toEqual([]);
        expect(applyOps(book, [fields('b', { name: 'Data 2' })])).toEqual([fields('b', { name: 'Totals' })]);
        expect(book.records.fields('a').name).toBe('DATA');
    });

    test('the engine learns a sheet’s new name: a formula typed with it reads the sheet', () => {
        const cells: ListedSheet['cells'] = [[0, 0, { f: "='Later'!R1C1+1" }]];
        const book = bookOf(sheetOf('a', {}, { cells }), sheetOf('b', { order: 'a1' }, { cells: [[0, 0, { v: 5 }]] }));
        bytes(book);
        expect(book.engine.valueOf('a', 0, 0)).toMatchObject({ text: '#REF!' });
        applyOps(book, [fields('b', { name: 'Later' })]);
        bytes(book);
        expect(book.engine.formulaOf('a', 0, 0)).toBe('=[b]!R1C1+1');
        expect(book.engine.valueOf('a', 0, 0)).toBe(6);
        // The engine holds the name, so it is in use for the next rename.
        expect(applyOps(book, [fields('a', { name: 'later' })])).toEqual([]);
    });

    test('the inverse of a rename that bound a formula puts the formula’s old text back', () => {
        const cells: ListedSheet['cells'] = [[0, 0, { f: "='Later'!R1C1+1" }]];
        const book = bookOf(sheetOf('a', {}, { cells }), sheetOf('b', { order: 'a1' }));
        const before = bytes(book);
        applyOps(book, applyOps(book, [fields('b', { name: 'Later' })]));
        expect(bytes(book)).toBe(before);
    });

    test('a rename that would make a formula too long to store is refused before anything is written', () => {
        const id = 'b'.repeat(60);
        const cells: ListedSheet['cells'] = [
            [0, 0, { f: TAB_PLACE }],
            [1, 0, { f: `="${'a'.repeat(MAX_STORED_LENGTH - 62)}"&'N'!R1C1` }],
        ];
        const book = bookOf(
            sheetOf('a', {}, { cells }),
            sheetOf(id, { name: 'Second', order: 'a1' }, { cells: [[0, 0, { f: TAB_PLACE }]] }),
        );
        const before = bytes(book);
        expect(refusalOf(() => applyOps(book, [fields(id, { name: 'N', order: 'Zz', color: '#ff0000' })]))).toBe(
            'key-too-long',
        );
        expect(bytes(book)).toBe(before);
        expect(engineTabs(book)).toEqual(['a', id]);
    });

    test('an op on a sheet the book does not hold is skipped alone', () => {
        const book = bookOf(sheetOf('a'));
        const before = bytes(book);
        expect(applyOps(book, [fields('gone', { name: 'New' }), fields('a', { color: '#ff0000' })])).toEqual([
            fields('a', { color: null }),
        ]);
        applyOps(book, [
            { kind: 'record', sheet: 'gone', type: 'merge', id: 'm', set: { rect: [0, 0, 1, 1] }, whole: 1 },
        ]);
        applyOps(book, [fields('a', { color: null })]);
        expect(bytes(book)).toBe(before);
    });
});

describe('engine/book/apply-record — the records of a sheet', () => {
    const merge = (id: string, rect: [number, number, number, number], whole = true): RecordOp =>
        whole
            ? { kind: 'record', sheet: 'a', type: 'merge', id, set: { rect }, whole: 1 }
            : { kind: 'record', sheet: 'a', type: 'merge', id, set: { rect } };

    test('a merge over a live merge is refused, made or moved; a merge may take its own place', () => {
        const book = bookOf(
            sheetOf('a', {}, { records: { merge: { m: { rect: [0, 0, 1, 1] }, n: { rect: [5, 5, 6, 6] } } } }),
        );
        const before = bytes(book);
        expect(refusalOf(() => applyOps(book, [merge('x', [1, 1, 2, 2])]))).toBe('merge-overlap');
        expect(refusalOf(() => applyOps(book, [merge('n', [1, 1, 2, 2], false)]))).toBe('merge-overlap');
        expect(refusalOf(() => applyOps(book, [merge('n', [0, 0, 9, 9])]))).toBe('merge-overlap');
        expect(bytes(book)).toBe(before);
        expect(applyOps(book, [merge('m', [0, 0, 3, 3], false)])).toEqual([merge('m', [0, 0, 1, 1], false)]);
        expect(applyOps(book, [merge('x', [2, 4, 3, 5])])).toEqual([
            { kind: 'record', sheet: 'a', type: 'merge', id: 'x' },
        ]);
        expect(book.records.merge('a', 3, 3)).toEqual([0, 0, 3, 3]);
    });

    test('a make under an id another sheet holds for its type is refused; on its own sheet it replaces', () => {
        const records: ListedSheet['records'] = { comment: { x: { row: 1, column: 1 } } };
        const book = bookOf(sheetOf('a', {}, { records }), sheetOf('b', { order: 'a1' }));
        const before = bytes(book);
        const comment = (sheet: string): RecordOp => ({
            kind: 'record',
            sheet,
            type: 'comment',
            id: 'x',
            set: { row: 4, column: 4 },
            whole: 1,
        });
        expect(refusalOf(() => applyOps(book, [comment('b')]))).toBe('id-in-use');
        expect(bytes(book)).toBe(before);
        // A field set makes nothing, so a set on a sheet that has no such record is skipped alone.
        const set: RecordOp = { kind: 'record', sheet: 'b', type: 'comment', id: 'x', set: { row: 2 } };
        expect(applyOps(book, [set])).toEqual([]);
        expect(applyOps(book, [{ ...merge('x', [0, 0, 1, 1]), sheet: 'b' }])).toHaveLength(1);
        const back: RecordOp = { ...comment('a'), type: 'comment', set: { row: 1, column: 1 }, whole: 1 };
        expect(applyOps(book, [comment('a')])).toEqual([back]);
        // Once the record leaves its sheet, its id is free for another.
        applyOps(book, [{ kind: 'record', sheet: 'a', type: 'comment', id: 'x' }]);
        expect(applyOps(book, [comment('b')])).toEqual([{ kind: 'record', sheet: 'b', type: 'comment', id: 'x' }]);
    });

    test('a new filter takes the place of the live one, and the inverse brings it back before its columns', () => {
        const records: ListedSheet['records'] = {
            filter: { f: { rect: [0, 0, 9, 3] } },
            filterColumn: { k: { filter: 'f', column: 1, rows: [[2, 3]] } },
        };
        const book = bookOf(sheetOf('a', {}, { records }));
        const before = bytes(book);
        const inverse = applyOps(book, [
            { kind: 'record', sheet: 'a', type: 'filter', id: 'g', set: { rect: [1, 1, 5, 5] }, whole: 1 },
        ]);
        expect(book.content().sheets[0].records).toEqual({ filter: { g: { rect: [1, 1, 5, 5] } } });
        expect(inverse).toMatchObject([
            { type: 'filter', id: 'f' },
            { type: 'filterColumn', id: 'k' },
        ]);
        applyOps(book, inverse);
        expect(bytes(book)).toBe(before);
    });

    test('a filter column made over the one on its column, and its redo, return the bytes', () => {
        const records: ListedSheet['records'] = {
            filter: { f: { rect: [0, 0, 9, 3] } },
            filterColumn: { k: { filter: 'f', column: 1, rows: [[2, 3]] } },
        };
        const book = bookOf(sheetOf('a', {}, { records }));
        const before = bytes(book);
        const set = { filter: 'f', column: 1, rows: [[4, 4]] } satisfies Records['filterColumn'];
        const step = applyOps(book, [{ kind: 'record', sheet: 'a', type: 'filterColumn', id: 'j', set, whole: 1 }]);
        const after = bytes(book);
        expect(book.content().sheets[0].records.filterColumn).toEqual({ j: set });
        const redo = applyOps(book, step);
        expect(bytes(book)).toBe(before);
        applyOps(book, redo);
        expect(bytes(book)).toBe(after);
    });
});

describe('engine/book/apply-record — the tabs are put in order once the batch ends', () => {
    // Twelve sheets, each reading its place among the tabs.
    const TABBED: ListedSheet['cells'] = [[0, 0, { f: TAB_PLACE }]];
    const twelve = () =>
        Array.from({ length: 12 }, (_, at) => sheetOf(`s${at}`, { order: `a${at}` }, { cells: TABBED }));
    const sortedTabs = (book: Workbook) =>
        [...book.sheets.keys()].toSorted((a, b) =>
            compareRules(book.records.fields(a).order, a, book.records.fields(b).order, b),
        );

    test('many new places and adds in one batch land in tab order, the engine with them, a move per sheet at most', () => {
        const random = randomOf(17);
        for (let round = 0; round < 40; round += 1) {
            const book = bookOf(...twelve());
            const before = bytes(book);
            const ops: Op[] = [];
            const keys = Array.from({ length: 24 }, (_, at) => `a${at}`);
            for (let n = 0; n < 30; n += 1) {
                ops.push(fields(`s${below(random, 12)}`, { order: keys[below(random, keys.length)] }));
            }
            ops.push(
                sheetAdd([sheetOf('new', { name: 'New', order: keys[below(random, keys.length)] }, { cells: TABBED })]),
            );
            const moves = spyOn(book.engine, 'moveSheet');
            const inverse = applyOps(book, ops);
            const moved = new Set(ops.flatMap((op) => (op.kind === 'record' ? [op.sheet] : [])));
            expect(moves.mock.calls.length).toBeLessThanOrEqual(moved.size + 1);
            expect(tabs(book)).toEqual(sortedTabs(book));
            expect(engineTabs(book)).toEqual(sortedTabs(book));
            applyOps(book, inverse);
            expect(bytes(book)).toBe(before);
            expect(engineTabs(book)).toEqual(tabs(book));
        }
    });

    test('a new place that keeps a sheet where it stands moves nothing in the engine', () => {
        const book = bookOf(...twelve());
        const before = tabs(book);
        const moves = spyOn(book.engine, 'moveSheet');
        applyOps(book, [fields('s3', { order: 'a3V' }), fields('s0', { order: 'a0V' })]);
        expect(moves).not.toHaveBeenCalled();
        expect(tabs(book)).toEqual(before);
    });

    test('a refused batch leaves the tabs where they were, a delete and an add taken back included', () => {
        const book = bookOf(...twelve());
        const before = bytes(book);
        const refused = [
            fields('s0', { order: 'a9a' }),
            { kind: 'sheet', delete: ['s3'] },
            sheetAdd([sheetOf('new', { name: 'New', order: 'a1a' }, { cells: TABBED })]),
            fields('s5', { name: 'X' }),
            fields('s6', { name: 'x' }),
            { kind: 'sheet', delete: [...book.sheets.keys(), 'new'] },
        ] satisfies Op[];
        expect(refusalOf(() => applyOps(book, refused))).toBe('last-sheet');
        expect(bytes(book)).toBe(before);
        expect(engineTabs(book)).toEqual(tabs(book));
    });
});
