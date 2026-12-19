import { describe, expect, spyOn, test } from 'bun:test';
import { MAX_STORED_LENGTH } from '@workspace/formula/text';
import { exceedsChartSpecBytes, newChartSpecParts, sampleChartSpec } from '@workspace/lib/charts';
import { decodeBook, encodeBook } from '@workspace/lib/sheets/book-codec';
import { MAX_SHEETS } from '@workspace/lib/sheets/limits';
import type { Batch, InputOp, Op, Placed, SheetFields, SheetOp } from '@workspace/lib/sheets/ops';
import { opReferences } from '@workspace/lib/sheets/ops';
import { readBatch } from '@workspace/lib/sheets/ops-validate';
import type { RefusalKey } from '@workspace/lib/sheets/refusal';
import { Refusal } from '@workspace/lib/sheets/refusal';
import type { ListedCell, ListedSheet } from '@workspace/lib/test/sheet-runs';
import { addedSheets, bookFrom, listedBook, sheetAdd, withSheets } from '@workspace/lib/test/sheet-runs';
import { applyOps } from '../../../engine/book/apply-ops';
import { Workbook } from '../../../engine/book/workbook';
import { inputOp } from '../../book';
import { listRule, sourceRule } from '../../state/factories/validations';
import type { Book } from './book-fixtures';
import { canonical, engineTabs, TAB_PLACE } from './book-fixtures';
import { bytes } from './bytes';
import { expectReads, modelAfter, modelOf } from './model';
import { chartData, chartOf, formulaRule, ref } from './records-fixtures';

const PARTS = newChartSpecParts(sampleChartSpec({ type: 'column', orientation: 'vertical' }));
const LINK = { type: 'webpage', address: 'https://eigen.is' } as const;
// An id as long as an id may be, so a formula bound to it grows.
const LONG_ID = 'c'.repeat(60);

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

function bookOf(...sheets: ListedSheet[]): Book {
    return bookFrom({ g: 1, now: 45_000.5, seed: 7, computed: false, sheets });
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

function names(book: Workbook): string[] {
    return listedBook(book.content()).sheets.map((sheet) => sheet.fields.name);
}

// A sheet that holds something of every part: cells of every kind, a spill mark, looks said the long way round, line
// keys in pieces and a record of every type, under ids tagged with its own, as ids are unique in the whole book.
function fullSheet(id: string, fields: Partial<SheetFields> = {}): ListedSheet {
    const own = (name: string) => `${name}.${id}`;
    return sheetOf(id, fields, {
        cells: [
            [0, 0, { v: 2 }],
            [1, 0, { v: 'text', link: LINK }],
            [2, 0, { v: true }],
            [3, 0, { v: '#N/A', e: 1 }],
            [4, 0, { f: '=R1C1*3', v: 6 }],
            [5, 0, { f: "='[b.xlsx]S'!R1C1", v: 4 }],
            [
                6,
                0,
                {
                    s: [
                        { v: 'bold ', bl: 1 },
                        { v: 'red', fc: '#ff0000' },
                    ],
                },
            ],
            [7, 0, { v: 'quoted', qp: 1 }],
            [8, 0, { link: LINK }],
            [9, 0, { v: 5, spill: 1 }],
            [0, 1, { f: '=[a]!R1C1+1' }],
        ],
        looks: [{ bl: 1 }, { it: 1, fc: '#ff0000' }, { fc: '#ff0000', it: 1 }],
        bands: [0, 2, 0, 1, 3, 1, 1, 2, 0, 2, 4, 3, 2, 1, 0, 1],
        rows: [
            [[1, 2], { size: 30 }],
            [[3, 3], { size: 30 }],
        ],
        columns: [[[0, 0], { hidden: 1 }]],
        records: {
            merge: { [own('m')]: { rect: [20, 0, 21, 1] } },
            filter: { [own('f')]: { rect: [30, 0, 40, 3] } },
            filterColumn: { [own('k')]: { filter: own('f'), column: 1, rows: [[31, 32]] } },
            comment: { [own('c1')]: { row: 0, column: 0 }, [own('c2')]: { row: 1, column: 0 } },
            conditionalFormat: { [own('r')]: formulaRule([[0, 0, 9, 0]], '=RC>1') },
            validation: {
                [own('v')]: {
                    ranges: [[0, 2, 3, 2]],
                    order: 'a1',
                    rule: listRule(['a', 'b']),
                },
            },
            image: { [own('i')]: { index: 'a0', x: 1, y: 2, width: 30, height: 40, mediaName: 'picture.png' } },
            chart: { [own('g')]: { index: 'a1', x: 0, y: 0, width: 1, height: 1, ...PARTS } },
        },
    });
}

function addOf(content: ListedSheet): SheetOp {
    return sheetAdd([content]);
}

// LAW 2 on one batch: the inverse passes the validators and restores the bytes, and its inverse gives the bytes after.
function expectLaw2(content: Book, ops: Op[]): Op[] {
    const book = new Workbook(content);
    const before = bytes(book);
    const inverse = applyOps(book, ops);
    const after = bytes(book);
    expect(after).not.toBe(before);
    const batch: Batch = { g: 1, now: content.now, seed: content.seed, ops: inverse };
    const text = JSON.stringify(batch);
    expect(readBatch(text)).toEqual(JSON.parse(text));
    const again = applyOps(book, inverse);
    expect(bytes(book)).toBe(before);
    applyOps(book, again);
    expect(bytes(book)).toBe(after);
    return inverse;
}

// The book after the ops as the model applies them, which a real book must read as.
function expectModel(content: Book, book: Workbook, ops: Op[]): void {
    const model = modelAfter(modelOf(content), { now: content.now, seed: content.seed, ops });
    if (typeof model === 'string') throw new Error(`refused: ${model}`);
    expectReads(book, model);
}

describe('engine/book/apply-sheet — an add', () => {
    test('a sheet lands as a load of it does, in its place among the tabs, and its inverse is its delete', () => {
        const tab: ListedSheet['cells'] = [[0, 0, { f: TAB_PLACE }]];
        const base = bookOf(sheetOf('a', {}, { cells: tab }), sheetOf('z', { order: 'a2' }, { cells: tab }));
        const full = fullSheet('b', { order: 'a1', name: 'Added' });
        const added: ListedSheet = { ...full, cells: [...full.cells, [0, 2, { f: TAB_PLACE }]] };
        const book = new Workbook(base);
        expect(applyOps(book, [addOf(added)])).toEqual([{ kind: 'sheet', delete: ['b'] }]);
        const loaded = new Workbook(withSheets(base, added));
        expect(bytes(book)).toBe(bytes(loaded));
        expect(engineTabs(book)).toEqual(['a', 'b', 'z']);
        expectModel(base, book, [addOf(added)]);
        // The bands are the canonical ones, and the spill mark is dropped.
        const [, read] = listedBook(book.content()).sheets;
        const { spill: _, ...spilled } = added.cells[9][2];
        expect(read.cells[9]).toEqual([9, 0, spilled]);
        const shown = listedBook(canonical(bookOf(added))).sheets[0];
        expect({ looks: read.looks, bands: read.bands }).toEqual({ looks: shown.looks, bands: shown.bands });
    });

    test('a sheet whose id the book holds is skipped alone', () => {
        const book = new Workbook(bookOf(sheetOf('a'), sheetOf('b', { order: 'a1' })));
        const before = bytes(book);
        expect(applyOps(book, [addOf(fullSheet('b', { name: 'Other' }))])).toEqual([]);
        expect(bytes(book)).toBe(before);
    });

    test('an add that holds a record under an id the book holds for its type is refused before anything is written', () => {
        const base = bookOf(sheetOf('a'), fullSheet('b', { order: 'a1' }));
        const book = new Workbook(base);
        const before = bytes(book);
        const twin = (records: ListedSheet['records']) => addOf(sheetOf('n', { order: 'a2' }, { records }));
        expect(refusalOf(() => applyOps(book, [twin({ comment: { 'c2.b': { row: 5, column: 5 } } })]))).toBe(
            'id-in-use',
        );
        expect(refusalOf(() => applyOps(book, [twin({ chart: fullSheet('b').records.chart })]))).toBe('id-in-use');
        expect(bytes(book)).toBe(before);
        expect([...book.sheets.keys()]).toEqual(['a', 'b']);
        const model = modelAfter(modelOf(base), {
            now: 1,
            seed: 1,
            ops: [twin({ chart: fullSheet('b').records.chart })],
        });
        expect(model).toBe('id-in-use');
        // An id is its type's own, so a merge may take a comment's id.
        expectLaw2(base, [twin({ merge: { 'c2.b': { rect: [5, 5, 6, 6] } } })]);
        // A delete takes the sheet's ids out of the book, so the add that undoes it lands, in its batch or after.
        const listed = listedBook(book.content()).sheets[1];
        expectLaw2(base, [
            { kind: 'sheet', delete: ['b'] },
            addOf({ ...listed, fields: { ...listed.fields, name: 'B' } }),
        ]);
        const inverse = applyOps(book, [{ kind: 'sheet', delete: ['b'] }]);
        applyOps(book, inverse);
        expect(bytes(book)).toBe(before);
    });

    test('a name in use, in any case, takes the first free suffix, from (2), cut to fit 31 characters', () => {
        const long = 'x'.repeat(31);
        const book = new Workbook(bookOf(sheetOf('a', { name: 'Data' }), sheetOf('l', { name: long, order: 'a1' })));
        applyOps(book, [
            addOf(sheetOf('b', { name: 'DATA', order: 'a2' })),
            addOf(sheetOf('c', { name: 'data', order: 'a3' })),
            addOf(sheetOf('d', { name: long.toUpperCase(), order: 'a4' })),
            addOf(sheetOf('e', { name: long, order: 'a5' })),
            addOf(sheetOf('f', { name: 'Free', order: 'a6' })),
        ]);
        expect(names(book)).toEqual([
            'Data',
            long,
            'DATA (2)',
            'data (3)',
            `${'X'.repeat(27)} (2)`,
            `${'x'.repeat(27)} (3)`,
            'Free',
        ]);
        expect(decodeBook(encodeBook(book.content()))).not.toBeNull();
        // A cut name whose suffix is free of the cut name's sheets takes the first suffix free.
        const near = new Workbook(bookOf(sheetOf('a', { name: 'N (2)' }), sheetOf('b', { name: 'N', order: 'a1' })));
        applyOps(near, [addOf(sheetOf('c', { name: 'n', order: 'a2' }))]);
        expect(names(near)).toEqual(['N (2)', 'N', 'n (3)']);
    });

    test('an add binds the formulas typed with its name, and its inverse is the delete first, then their text', () => {
        const typed = "='Later'!R1C1+1";
        const base = bookOf(sheetOf('a', {}, { cells: [[0, 0, { f: typed, link: LINK }]] }));
        const added = sheetOf('b', { name: 'later', order: 'a1' }, { cells: [[0, 0, { v: 41 }]] });
        const book = new Workbook(base);
        const inverse = applyOps(book, [addOf(added)]);
        expect(book.engine.formulaOf('a', 0, 0)).toBe('=[b]!R1C1+1');
        bytes(book);
        expect(book.engine.valueOf('a', 0, 0)).toBe(42);
        const lost: InputOp = inputOp('a', { cells: [[0, 0, { f: typed, link: LINK }]] });
        expect(inverse).toEqual([{ kind: 'sheet', delete: ['b'] }, lost]);
        expectModel(base, book, [addOf(added)]);
        expectLaw2(base, [addOf(added)]);
    });

    test('an add the engine refuses, as a formula it binds would be too long, writes nothing and weighs nothing', () => {
        const long = `="${'a'.repeat(MAX_STORED_LENGTH - 62)}"&'N'!R1C1`;
        const base = bookOf(sheetOf('a', {}, { cells: [[0, 0, { f: long }]] }));
        const book = new Workbook(base);
        const before = bytes(book);
        const weight = book.weight();
        const refused = fullSheet(LONG_ID, { name: 'N', order: 'a1' });
        expect(refusalOf(() => applyOps(book, [addOf(refused)]))).toBe('key-too-long');
        expect(bytes(book)).toBe(before);
        // The sheet's parts were built to be weighed: its looks stay in the table until a sweep, its weight does not.
        expect(book.weight()).toEqual(weight);
        expect([...book.sheets.keys()]).toEqual(['a']);
        expectReads(book, modelOf(base));
    });
    test('the sheets of one add enter as a load takes them: a formula this build lacks keeps its value', () => {
        const lacking = sheetOf('t', { order: 'a1' }, { cells: [[0, 0, { f: '=GETPIVOTDATA("x",[u]!R1C1)', v: 5 }]] });
        const read = sheetOf('u', { order: 'a2' }, { cells: [[0, 0, { v: 2 }]] });
        const base = bookOf(sheetOf('s'));
        const book = new Workbook(base);
        applyOps(book, [sheetAdd([lacking, read])]);
        const loaded = new Workbook(withSheets(base, lacking, read));
        expect(bytes(book)).toBe(bytes(loaded));
        expect(book.engine.valueOf('t', 0, 0)).toBe(5);
    });

    test('the sheets of one add are weighed together before the engine takes any', () => {
        // Five values on row 900,001 take 4.5 million slots: each sheet alone stays within twice the limit, both do not.
        const cells: ListedSheet['cells'] = [0, 1, 2, 3, 4].map((column) => [900_000, column, { v: 1 }]);
        const book = new Workbook(bookOf(sheetOf('a')));
        const before = bytes(book);
        const taken = spyOn(book.engine, 'addSheets');
        const heavy = (id: string, order: string) => sheetOf(id, { order }, { cells });
        expect(refusalOf(() => applyOps(book, [sheetAdd([heavy('b', 'a1'), heavy('c', 'a2')])]))).toBe(
            'too-many-cells',
        );
        expect(taken).not.toHaveBeenCalled();
        expect(bytes(book)).toBe(before);
    });

    test('a later sheet of one add the engine refuses takes back the ones before it, and the text they bound', () => {
        const typed = "='Later'!R1C1+1";
        const long = `="${'a'.repeat(MAX_STORED_LENGTH - 62)}"&'N'!R1C1`;
        const base = bookOf(
            sheetOf(
                'a',
                {},
                {
                    cells: [
                        [0, 0, { f: typed }],
                        [0, 1, { f: long }],
                    ],
                },
            ),
        );
        const book = new Workbook(base);
        const before = bytes(book);
        const bound = sheetOf('b', { name: 'Later', order: 'a1' }, { cells: [[0, 0, { v: 41 }]] });
        const refused = sheetOf(LONG_ID, { name: 'N', order: 'a2' });
        expect(refusalOf(() => applyOps(book, [sheetAdd([bound, refused])]))).toBe('key-too-long');
        expect(bytes(book)).toBe(before);
        expect([...book.sheets.keys()]).toEqual(['a']);
    });
});

describe('engine/book/apply-sheet — a copy', () => {
    const copy = (fields: Partial<Extract<SheetOp, { copy: unknown }>> = {}): SheetOp => ({
        kind: 'sheet',
        copy: 's1',
        id: 'k',
        order: 'a5',
        ...fields,
    });
    const chart = chartOf({
        categories: ref('s1', [0, 3], [0, 0]),
        series: [{ id: 'a', name: '', values: ref('s2', [0, 3], [1, 1]) }],
    });
    const source = sheetOf(
        's1',
        { name: 'Data', color: '#ff0000' },
        {
            cells: [
                [0, 0, { v: 1 }],
                [1, 0, { f: '=R[-1]C+1', v: 2 }],
                [0, 1, { v: 'x', link: LINK }],
            ],
            looks: [{ bl: 1 }],
            bands: [0, 2, 0, 1, 5, 0],
            rows: [[[3, 3], { size: 40, custom: 1 }]],
            records: {
                merge: { m: { rect: [6, 0, 6, 2] } },
                filter: { f: { rect: [0, 0, 5, 1] } },
                filterColumn: { fc: { filter: 'f', column: 0, rows: [[2, 2]] } },
                comment: { card: { row: 0, column: 0 } },
                chart: { ch: chart },
            },
        },
    );

    test('every reader builds the copy from its own book: cells, looks, lines and fields, under a free name and its order', () => {
        const book = new Workbook(bookOf(source, sheetOf('s2', { order: 'a9' })));
        applyOps(book, [copy()]);
        const [, copied] = listedBook(book.content()).sheets;
        const [original] = listedBook(book.content()).sheets;
        expect(copied.id).toBe('k');
        expect(copied.fields).toEqual({ ...original.fields, name: 'Data (2)', order: 'a5' });
        expect([copied.cells, copied.looks, copied.bands, copied.rows]).toEqual([
            original.cells,
            original.looks,
            original.bands,
            original.rows,
        ]);
    });

    test('is named as Excel names a copy: the count in the name goes up, never onto a second one', () => {
        const names = (...sheets: [id: string, name: string][]) => {
            const book = new Workbook(
                bookOf(...sheets.map(([id, name], at) => sheetOf(id, { name, order: `a${at}` }))),
            );
            applyOps(book, [copy()]);
            return listedBook(book.content()).sheets.find(({ id }) => id === 'k')?.fields.name;
        };
        expect(names(['s1', 'Data (2)'])).toBe('Data (3)');
        expect(names(['s1', 'Data'], ['s2', 'Data (2)'])).toBe('Data (3)');
        expect(names(['s1', 'Data (2)'], ['s2', 'Data (3)'])).toBe('Data (4)');
        expect(names(['s1', 'Data(2)'])).toBe('Data(2) (2)');
    });

    test('its records take ids minted from the copy, its filter columns the new filter, its chart the copy; comments stay', () => {
        const book = new Workbook(bookOf(source, sheetOf('s2', { order: 'a9' })));
        applyOps(book, [copy()]);
        const { records } = listedBook(book.content()).sheets[1];
        expect(Object.keys(records).sort()).toEqual(['chart', 'filter', 'filterColumn', 'merge']);
        expect(records.merge).toEqual({ 'k.0': { rect: [6, 0, 6, 2] } });
        expect(records.filter).toEqual({ 'k.1': { rect: [0, 0, 5, 1] } });
        expect(records.filterColumn).toEqual({ 'k.2': { filter: 'k.1', column: 0, rows: [[2, 2]] } });
        const data = chartData(records.chart?.['k.3']);
        expect(data?.categories?.sheetId).toBe('k');
        expect(data?.series[0].values?.sheetId).toBe('s2');
        // The sheet copied keeps its own.
        expect(Object.keys(listedBook(book.content()).sheets[0].records.comment ?? {})).toEqual(['card']);
    });

    test('its inverse deletes the copy, and the copy, its undo and its redo return the bytes', () => {
        const book = new Workbook(bookOf(source, sheetOf('s2', { order: 'a9' })));
        const before = bytes(book);
        const inverse = applyOps(book, [copy()]);
        expect(inverse).toEqual([{ kind: 'sheet', delete: ['k'] }]);
        const after = bytes(book);
        const again = applyOps(book, inverse);
        expect(bytes(book)).toBe(before);
        applyOps(book, again);
        expect(bytes(book)).toBe(after);
    });

    test('a copy of a sheet the book does not hold, or to an id it holds, is skipped alone', () => {
        const book = new Workbook(bookOf(source, sheetOf('s2', { order: 'a9' })));
        expect(applyOps(book, [copy({ copy: 'gone' })])).toEqual([]);
        expect(applyOps(book, [copy({ id: 's2' })])).toEqual([]);
        expect(listedBook(book.content()).sheets.map(({ id }) => id)).toEqual(['s1', 's2']);
    });

    test('a copy of a sheet added in the same batch is built from it, and the sheets are counted with it', () => {
        const book = new Workbook(bookOf(source));
        applyOps(book, [sheetAdd([sheetOf('n', { order: 'b0' }, { cells: [[0, 0, { v: 7 }]] })]), copy({ copy: 'n' })]);
        expect(listedBook(book.content()).sheets.map(({ id, cells }) => [id, cells])).toEqual([
            ['s1', source.cells.map(([r, c, cell]) => [r, c, cell])],
            ['k', [[0, 0, { v: 7 }]]],
            ['n', [[0, 0, { v: 7 }]]],
        ]);
    });

    test("its formulas and rules that name the sheet copied read the copy; another sheet's keep the source", () => {
        const named = sheetOf(
            's1',
            { name: 'January' },
            {
                cells: [
                    [0, 0, { v: 1 }],
                    [1, 0, { f: '=[s1]!R1C1*10', v: 10 }],
                    [2, 0, { f: '=[s1]!R1C1*10', v: 10 }],
                    [3, 0, { f: '=[s2]!R1C1+R1C1', v: 2 }],
                ],
                records: {
                    conditionalFormat: { r: formulaRule([[0, 0, 3, 0]], '=[s1]!RC>0') },
                    validation: {
                        own: { ranges: [[0, 2, 3, 2]], order: 'a0', rule: sourceRule('s1', [0, 0, 3, 0]) },
                        theirs: { ranges: [[0, 3, 3, 3]], order: 'a1', rule: sourceRule('s2', [0, 0, 3, 0]) },
                    },
                },
            },
        );
        const other = sheetOf('s2', { order: 'a9' }, { cells: [[0, 0, { f: '=[s1]!R1C1+1', v: 2 }]] });
        const book = new Workbook(bookOf(named, other));
        applyOps(book, [copy()]);
        applyOps(book, [inputOp('k', { cells: [[0, 0, { v: 5 }]] })]);
        book.engine.recalc();
        const [source, copied, kept] = listedBook(book.content()).sheets;
        expect(copied.cells.map(([, , { f }]) => f)).toEqual([
            undefined,
            '=[k]!R1C1*10',
            '=[k]!R1C1*10',
            '=[s2]!R1C1+R1C1',
        ]);
        expect(copied.cells[1][2].v).toBe(50);
        expect(source.cells[1][2]).toEqual({ f: '=[s1]!R1C1*10', v: 10 });
        expect(kept.cells[0][2].f).toBe('=[s1]!R1C1+1');
        expect(Object.values(copied.records.conditionalFormat ?? {})).toEqual([
            formulaRule([[0, 0, 3, 0]], '=[k]!RC>0'),
        ]);
        expect(source.records.conditionalFormat).toEqual({ r: formulaRule([[0, 0, 3, 0]], '=[s1]!RC>0') });
        expect(Object.values(copied.records.validation ?? {}).map(({ rule }) => rule)).toEqual([
            sourceRule('k', [0, 0, 3, 0]),
            sourceRule('s2', [0, 0, 3, 0]),
        ]);
        expect(source.records.validation?.own.rule).toEqual(sourceRule('s1', [0, 0, 3, 0]));
    });

    test('a formula the longer id would take past the stored bound refuses the copy whole', () => {
        const long = `="${'a'.repeat(MAX_STORED_LENGTH - 20)}"&[s1]!RC`;
        const book = new Workbook(bookOf(sheetOf('s1', {}, { cells: [[0, 0, { f: long, v: 'a' }]] })));
        const before = bytes(book);
        expect(refusalOf(() => applyOps(book, [copy({ id: 'x'.repeat(40) })]))).toBe('key-too-long');
        expect(bytes(book)).toBe(before);
    });

    test('a chart the longer id would take past the spec bound refuses the copy whole', () => {
        const reading = chartOf({ categories: ref('s1', [0, 3], [0, 0]), series: [] });
        // The title padded with spaces as far as the bound allows: a longer id in the ref passes it.
        const padded = (n: number) => ({ ...reading, specTitle: `${reading.specTitle.slice(0, -1)}${' '.repeat(n)}}` });
        let n = 0;
        for (let step = 2 ** 16; step >= 1; step /= 2) if (!exceedsChartSpecBytes(padded(n + step))) n += step;
        const book = new Workbook(bookOf(sheetOf('s1', {}, { records: { chart: { ch: padded(n) } } })));
        const before = bytes(book);
        expect(refusalOf(() => applyOps(book, [copy({ id: 'x'.repeat(40) })]))).toBe('key-too-long');
        expect(bytes(book)).toBe(before);
        applyOps(book, [copy()]);
        expect(book.sheets.has('k')).toBe(true);
    });

    test('a copy is a few bytes whatever the sheet holds, and passes the door', () => {
        const op = copy();
        expect(JSON.stringify(op).length).toBeLessThan(80);
        expect(readBatch(JSON.stringify({ g: 0, now: 45_000, seed: 1, ops: [op] }))).not.toBeNull();
        expect(opReferences(op)).toEqual({ media: [], comments: [] });
    });
});

describe('engine/book/apply-sheet — a delete', () => {
    test('a sheet the book does not hold is skipped alone', () => {
        const book = new Workbook(bookOf(sheetOf('a')));
        const before = bytes(book);
        expect(applyOps(book, [{ kind: 'sheet', delete: ['gone'] }])).toEqual([]);
        expect(bytes(book)).toBe(before);
    });

    test('deleting the last shown sheet is refused, hidden sheets counted, and deleting a hidden one is not', () => {
        const alone = new Workbook(bookOf(sheetOf('a')));
        expect(refusalOf(() => applyOps(alone, [{ kind: 'sheet', delete: ['a'] }]))).toBe('last-sheet');
        const content = bookOf(sheetOf('a'), sheetOf('b', { hide: 1, order: 'a1' }), sheetOf('c', { order: 'a2' }));
        const book = new Workbook(content);
        const before = bytes(book);
        expect(
            refusalOf(() =>
                applyOps(book, [
                    { kind: 'sheet', delete: ['c'] },
                    { kind: 'sheet', delete: ['a'] },
                ]),
            ),
        ).toBe('last-sheet');
        expect(bytes(book)).toBe(before);
        applyOps(book, [
            { kind: 'sheet', delete: ['b'] },
            { kind: 'sheet', delete: ['c'] },
        ]);
        expect([...book.sheets.keys()]).toEqual(['a']);
        expect(() => book.engine.valueOf('b', 0, 0)).toThrow('No sheet b');
    });

    test('its inverse is the add of the sheet whole, as the book lists it, images and comments named', () => {
        const content = bookOf(sheetOf('a'), fullSheet('b', { order: 'a1', hide: 1, color: '#123456' }));
        const book = new Workbook(content);
        bytes(book);
        const listed = listedBook(book.content()).sheets[1];
        const inverse = applyOps(book, [{ kind: 'sheet', delete: ['b'] }]);
        expect(inverse).toEqual([sheetAdd([listed])]);
        expect([...book.sheets.keys()]).toEqual(['a']);
        expect(opReferences(inverse[0])).toEqual({ media: ['picture.png'], comments: ['c1.b', 'c2.b'] });
        expectLaw2(content, [{ kind: 'sheet', delete: ['b'] }]);
    });

    test('the inverse of a delete lists each formula text of all its sheets once, so a filled tab undoes small', () => {
        const filled = (id: string, order: string) =>
            sheetOf(
                id,
                { order },
                {
                    cells: Array.from({ length: 1000 }, (_, row): Placed<ListedCell> => [row, 0, { f: '=R1C2*2' }]),
                },
            );
        const tail = sheetOf(
            'c',
            { order: 'a2' },
            {
                cells: [
                    [0, 0, { f: '=1+1' }],
                    [1, 0, { f: '=R1C2*2' }],
                ],
            },
        );
        const content = bookOf(sheetOf('a'), filled('b', 'a1'), tail);
        const inverse = expectLaw2(content, [{ kind: 'sheet', delete: ['b', 'c'] }]);
        const [add] = inverse;
        if (!('add' in add)) throw new Error('the inverse adds the sheets');
        expect(add.texts).toEqual(['=R1C2*2', '=1+1']);
        const [b, c] = addedSheets(add);
        expect(b.cells.every(([, , cell]) => cell.f === '=R1C2*2')).toBe(true);
        expect(c.cells.map(([, , cell]) => cell.f)).toEqual(['=1+1', '=R1C2*2']);
        // The text stands once, not once per cell.
        expect(JSON.stringify(inverse).split('=R1C2*2').length - 1).toBe(1);
    });

    test('an add writes each cell its formula by the index into the op texts', () => {
        const content = bookOf(sheetOf('a', {}, { cells: [[0, 1, { v: 5 }]] }));
        const op: SheetOp = {
            kind: 'sheet',
            texts: ['=[b]!R1C1+1', '=[a]!R1C2*2'],
            add: [{ ...sheetOf('b', { order: 'a1' }), cells: [[0, 0, [1], [0], 'x']] }],
        };
        const book = new Workbook(content);
        applyOps(book, [op]);
        expect(listedBook(book.content()).sheets[1].cells).toEqual([
            [0, 0, { f: '=[a]!R1C2*2' }],
            [1, 0, { f: '=[b]!R1C1+1' }],
            [2, 0, { v: 'x' }],
        ]);
        expectLaw2(content, [op]);
    });

    test('a formula that reads the deleted sheet reads #REF!, and the undo brings its value back', () => {
        const reader = sheetOf('a', {}, { cells: [[0, 0, { f: '=[b]!R1C1*2' }]] });
        const content = bookOf(reader, sheetOf('b', { name: 'Data', order: 'a1' }, { cells: [[0, 0, { v: 21 }]] }));
        const book = new Workbook(content);
        bytes(book);
        expect(book.engine.valueOf('a', 0, 0)).toBe(42);
        const inverse = applyOps(book, [{ kind: 'sheet', delete: ['b'] }]);
        bytes(book);
        expect(book.engine.valueOf('a', 0, 0)).toMatchObject({ text: '#REF!' });
        expect(book.engine.formulaOf('a', 0, 0)).toBe('=[b]!R1C1*2');
        applyOps(book, inverse);
        bytes(book);
        expect(book.engine.valueOf('a', 0, 0)).toBe(42);
        expectLaw2(content, [{ kind: 'sheet', delete: ['b'] }]);
    });

    test('the undo of a delete brings the sheet back under its own name, which an add in its batch took', () => {
        const content = bookOf(sheetOf('a'), fullSheet('b', { name: 'Data', order: 'a1' }));
        const ops: Op[] = [
            { kind: 'sheet', delete: ['b'] },
            addOf(sheetOf('c', { name: 'DATA', order: 'a2' }, { cells: [[0, 0, { v: 1 }]] })),
        ];
        const book = new Workbook(content);
        const inverse = applyOps(book, ops);
        expect(names(book)).toEqual(['a', 'DATA']);
        applyOps(book, inverse);
        expect(names(book)).toEqual(['a', 'Data']);
        expectLaw2(content, ops);
    });
});

describe('engine/book/apply-sheet — LAW 2 within one batch', () => {
    test('an add then its delete, and a delete then the add of the same sheet', () => {
        const content = bookOf(
            sheetOf('a', {}, { cells: [[0, 0, { f: "='New'!R1C1" }]] }),
            fullSheet('b', { order: 'a1' }),
        );
        const added = fullSheet('n', { name: 'New', order: 'a2' });
        // The delete leaves the formula the add bound reading the id, and the inverse writes back its typed text.
        expectLaw2(content, [addOf(added), { kind: 'sheet', delete: ['n'] }]);

        const listed = listedBook(new Workbook(content).content()).sheets[1];
        const back = { ...listed, fields: { ...listed.fields, name: 'Back', order: 'a3' } };
        expectLaw2(content, [{ kind: 'sheet', delete: ['b'] }, addOf(back)]);
        expectLaw2(content, [
            addOf(added),
            { kind: 'sheet', delete: ['b'] },
            { kind: 'record', sheet: 'n', type: 'sheet', id: 'n', set: { name: 'Renamed' } },
        ]);
    });
});

describe('engine/book/apply-sheet — the look table', () => {
    test('a delete’s looks leave the table at the sweep, and a sweep moves no byte', () => {
        const content = bookOf(sheetOf('a'), fullSheet('b', { order: 'a1' }));
        const book = new Workbook(content);
        for (let i = 0; i < 100; i += 1) book.looks.intern({ fs: 100 + i });
        applyOps(book, [{ kind: 'sheet', delete: ['b'] }]);
        expect(book.looks.size).toBe(1);
        const added = fullSheet('n', { order: 'a2' });
        const loaded = new Workbook(bookOf(sheetOf('a'), added));
        applyOps(book, [addOf(added)]);
        expect(book.looks.size).toBe(3);
        expect(bytes(book)).toBe(bytes(loaded));
    });
});

describe('engine/book/apply-sheet — the content read', () => {
    test('every part of a sheet rides in the add its delete gives back', () => {
        const content = bookOf(sheetOf('a'), fullSheet('b', { order: 'a1' }));
        const book = new Workbook(content);
        const [inverse] = applyOps(book, [{ kind: 'sheet', delete: ['b'] }]);
        if (inverse.kind !== 'sheet' || !('add' in inverse)) throw new Error('no add');
        const [add] = addedSheets(inverse);
        expect(add.cells).toHaveLength(11);
        expect(add.looks).toHaveLength(2);
        expect(add.bands.length).toBeGreaterThan(0);
        expect(add.rows).toEqual([[[1, 3], { size: 30 }]]);
        expect(add.columns).toEqual([[[0, 0], { hidden: 1 }]]);
        expect(add.cells.filter(([, , cell]) => cell.link || cell.qp || cell.s)).toHaveLength(4);
        expect(Object.keys(add.records).sort()).toEqual([
            'chart',
            'comment',
            'conditionalFormat',
            'filter',
            'filterColumn',
            'image',
            'merge',
            'validation',
        ]);
        expect(add.records.chart?.['g.b']).toEqual({ index: 'a1', x: 0, y: 0, width: 1, height: 1, ...PARTS });
    });
});

describe('engine/book/apply-sheet — the limit on sheets', () => {
    const add = (id: string): SheetOp => sheetAdd([sheetOf(id)]);
    // A book of as many sheets as a book may hold.
    const full = () => new Workbook(bookOf(...Array.from({ length: MAX_SHEETS }, (_, at) => sheetOf(`x${at}`))));

    test('a batch that would hold a sheet too many after any op is refused before one sheet is built', () => {
        const book = new Workbook(bookOf(sheetOf('a')));
        const before = bytes(book);
        const built = spyOn(book, 'addSheets');
        const typed: Op = inputOp('a', { cells: [[0, 0, { v: 1 }]] });
        const ops = [typed, ...Array.from({ length: MAX_SHEETS }, (_, at) => add(`s${at}`))];
        expect(refusalOf(() => applyOps(book, ops))).toBe('too-many-sheets');
        expect(built).toHaveBeenCalledTimes(0);
        expect(bytes(book)).toBe(before);
        // One add fewer fills the book to the limit and lands.
        applyOps(book, ops.slice(0, -1));
        expect(book.sheets.size).toBe(MAX_SHEETS);
    });

    test('the limit holds after every op, so an add on a full book is refused though a delete follows it', () => {
        const book = full();
        expect(refusalOf(() => applyOps(book, [add('c'), { kind: 'sheet', delete: ['x0'] }]))).toBe('too-many-sheets');
        expect(book.sheets.has('x0')).toBe(true);
        // The delete first makes room, and the undo of that batch lands too, as it walks the same counts back.
        const inverse = applyOps(book, [{ kind: 'sheet', delete: ['x0'] }, add('c')]);
        expect(book.sheets.has('c')).toBe(true);
        applyOps(book, inverse);
        expect([book.sheets.has('c'), book.sheets.has('x0'), book.sheets.size]).toEqual([false, true, MAX_SHEETS]);
    });

    test('a copy counts as the sheet it adds, before it is built, and a copy of a sheet that is gone for nothing', () => {
        const book = full();
        const built = spyOn(book, 'addSheets');
        const copy = (from: string): SheetOp => ({ kind: 'sheet', copy: from, id: 'k', order: 'a1' });
        expect(refusalOf(() => applyOps(book, [copy('x0')]))).toBe('too-many-sheets');
        expect(built).toHaveBeenCalledTimes(0);
        expect(applyOps(book, [copy('gone')])).toEqual([]);
        applyOps(book, [{ kind: 'sheet', delete: ['x1'] }, copy('x0')]);
        expect([book.sheets.has('k'), book.sheets.size]).toEqual([true, MAX_SHEETS]);
    });

    test('an add of a sheet the book holds and a delete of one it does not count for nothing', () => {
        const book = full();
        const before = bytes(book);
        expect(applyOps(book, [add('x1'), add('x2'), { kind: 'sheet', delete: ['gone'] }, add('x3')])).toEqual([]);
        expect(bytes(book)).toBe(before);
    });
});
