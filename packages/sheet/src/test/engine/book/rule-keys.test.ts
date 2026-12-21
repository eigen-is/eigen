// A formula rule holds its formula as a stored key, as a cell does: a line edit, a move and a rename keep it reading
// the cells it read, and the book's ask compiles the key with no anchor, so a rule highlights where it did. A color
// scale's limits are such keys too, two or three to a rule, each read at A1.

import { describe, expect, test } from 'bun:test';
import { parseA1, sheetFinder, storedKey } from '@workspace/formula/text';
import type { DefaultRuleRecord, Op, Rect } from '@workspace/lib/sheets/ops';
import { applyOps } from '../../../engine/book/apply-ops';
import { engineBook } from '../../../engine/book/handle';
import type { Workbook } from '../../../engine/book/workbook';
import { evaluateConditionalFormat } from '../../../engine/conditional-format';
import { workbookOf } from '../../book';
import { bytes } from './bytes';
import { formulaRule, scaleRule } from './records-fixtures';

const NAMED = [
    { id: 's1', name: 'Sheet1' },
    { id: 's2', name: 'Sheet2' },
];

// A formula as typed at a cell of the book above, as its key.
function keyAt(typed: string, row: number, column: number): string {
    const tree = parseA1(typed, row, column, sheetFinder(NAMED));
    if ('reason' in tree) throw new Error(tree.reason);
    const key = storedKey(tree);
    if (typeof key !== 'string') throw new Error(key.reason);
    return key;
}

function ruleOf(book: Workbook, sheet = 's1'): DefaultRuleRecord {
    const rule = book.records.content(sheet).conditionalFormat?.r;
    if (rule?.type !== 'default') throw new Error('no rule');
    return rule;
}

// The A1 cells of the rule's first range where its key holds.
function lit(book: Workbook, sheet = 's1'): string[] {
    const rule = ruleOf(book, sheet);
    const ask = book.ask(sheet, String(rule.conditionValue[0]));
    const [top, left, bottom, right] = rule.ranges[0];
    const cells: string[] = [];
    for (let row = top; row <= bottom; row += 1) {
        for (let column = left; column <= right; column += 1) {
            if (ask(row, column) === true) cells.push(`${String.fromCharCode(65 + column)}${row + 1}`);
        }
    }
    return cells;
}

const A1_A3: Rect = [0, 0, 2, 0];

test('a row inserted above a rule moves its range, and the rule still lights the row it read', () => {
    const book = workbookOf({
        cells: { B1: 1, B2: 9, B3: 1 },
        records: { conditionalFormat: { r: formulaRule([A1_A3], keyAt('=$B1>5', 0, 0)) } },
    });
    expect(lit(book)).toEqual(['A2']);
    applyOps(book, [{ kind: 'lines', sheet: 's1', rows: true, insert: true, spans: [[0, 0]] }]);
    expect(ruleOf(book).ranges).toEqual([[1, 0, 3, 0]]);
    expect(lit(book)).toEqual(['A3']);
});

test('a row deleted inside the cells a rule reads keeps it on the rows it read', () => {
    const book = workbookOf({
        cells: { B1: 1, B2: 9, B3: 7, C1: 6 },
        records: { conditionalFormat: { r: formulaRule([A1_A3], keyAt('=$B1>$C$1', 0, 0)) } },
    });
    expect(lit(book)).toEqual(['A2', 'A3']);
    applyOps(book, [{ kind: 'lines', sheet: 's1', rows: true, insert: false, spans: [[1, 1]] }]);
    expect(ruleOf(book).ranges).toEqual([[0, 0, 1, 0]]);
    expect(lit(book)).toEqual(['A2']);
});

test('a block moved with its rule takes the formula along to the cells it read', () => {
    const book = workbookOf({
        cells: { B1: 1, B2: 9, B3: 1 },
        records: { conditionalFormat: { r: formulaRule([A1_A3], keyAt('=$B1>5', 0, 0)) } },
    });
    applyOps(book, [{ kind: 'move', sheet: 's1', from: [0, 0, 2, 1], toSheet: 's1', toRow: 4, toColumn: 3 }]);
    expect(ruleOf(book).ranges).toEqual([[4, 3, 6, 3]]);
    expect(lit(book)).toEqual(['D6']);
});

test('a rule that reads another sheet keeps reading it after that sheet is renamed', () => {
    const book = workbookOf(
        { records: { conditionalFormat: { r: formulaRule([A1_A3], keyAt('=Sheet2!A1>5', 0, 0)) } } },
        { cells: { A3: 8 } },
    );
    const key = ruleOf(book).conditionValue[0];
    expect(lit(book)).toEqual(['A3']);
    applyOps(book, [{ kind: 'record', sheet: 's2', type: 'sheet', id: 's2', set: { name: 'Data' } }]);
    expect(ruleOf(book).conditionValue[0]).toBe(key);
    expect(lit(book)).toEqual(['A3']);
});

test('a key that does not parse, one that is no formula, and a sheet that is gone hold on no cell', () => {
    const book = workbookOf({ cells: { A1: 9 } });
    expect(book.ask('s1', '=RC>5')(0, 0)).toBe(true);
    expect(book.ask('s1', '=RC>')(0, 0)).not.toBe(true);
    expect(book.ask('s1', '==A1>5')(0, 0)).not.toBe(true);
    expect(book.ask('gone', '=RC>5')(0, 0)).toBeNull();
});

describe("a color scale's limits that are formulas", () => {
    // A1:A3 between the limits in Sheet1!F2 and Sheet2!B4.
    const [LOW, HIGH] = ['=R2C6', '=[s2]!R4C2'];
    const RIGHT: Rect = [0, 0, 2, 0];
    const BLACK_TO_WHITE = ['#000000', 'rgb(128, 128, 128)', '#ffffff'];
    const scaled = () =>
        workbookOf(
            {
                cells: { A1: 10, A2: 15, A3: 20, F2: 10 },
                records: { conditionalFormat: { r: scaleRule([RIGHT], { number: LOW }, { number: HIGH }) } },
            },
            { cells: { B4: 20 } },
        );
    const limits = (book: Workbook, sheet = 's1') =>
        Object.values(book.records.content(sheet).conditionalFormat ?? {}).map(
            (rule) =>
                rule.type === 'colorGradation' &&
                rule.stops.map(({ at }) => typeof at === 'object' && 'number' in at && at.number),
        );
    // The scale's fills on a sheet, in cell order.
    const fills = (workbook: Workbook, sheet = 's1') => {
        workbook.engine.recalc();
        const book = engineBook(workbook);
        const read = book.sheet(sheet);
        if (!read) throw new Error(`no sheet ${sheet}`);
        const evaluate = (key: string, row: number, column: number) => book.ask(sheet, key)(row, column);
        return Object.values(evaluateConditionalFormat(read, { evaluate, within: [0, 0, 99, 99] })).map(({ bg }) => bg);
    };
    const lines = (sheet: string, rows: boolean, insert: boolean, at: number): Op => ({
        kind: 'lines',
        sheet,
        rows,
        insert,
        spans: [[at, at]],
    });

    test.each<[string, Op, string, string]>([
        ['a row inserted above the limit on its own sheet', lines('s1', true, true, 0), '=R3C6', HIGH],
        ['a column inserted before the limit on its own sheet', lines('s1', false, true, 5), '=R2C7', HIGH],
        ['a row inserted above the limit on another sheet', lines('s2', true, true, 0), LOW, '=[s2]!R5C2'],
        ['a column deleted before the limit on another sheet', lines('s2', false, false, 0), LOW, '=[s2]!R4C1'],
        [
            "the limit's cell moved to another sheet",
            { kind: 'move', sheet: 's1', from: [1, 5, 1, 5], toSheet: 's2', toRow: 8, toColumn: 0 },
            '=[s2]!R9C1',
            HIGH,
        ],
        ['a sheet renamed', { kind: 'record', sheet: 's2', type: 'sheet', id: 's2', set: { name: 'Data' } }, LOW, HIGH],
    ])('follow %s, and undo gives them back', (_name, op, low, high) => {
        const book = scaled();
        const before = bytes(book);
        expect(fills(book)).toEqual(BLACK_TO_WHITE);
        const inverse = applyOps(book, [op]);
        expect(limits(book)).toEqual([[low, high]]);
        expect(fills(book)).toEqual(BLACK_TO_WHITE);
        applyOps(book, inverse);
        expect(bytes(book)).toBe(before);
    });

    test.each<[string, Op]>([
        ['its row', lines('s2', true, false, 3)],
        ['its sheet', { kind: 'sheet', delete: ['s2'] }],
        [
            'the cells a block lands on',
            { kind: 'move', sheet: 's2', from: [8, 0, 8, 3], toSheet: 's2', toRow: 3, toColumn: 0 },
        ],
    ])('leave the scale undrawn once a delete or a move takes %s, and undo brings both back', (_name, op) => {
        const book = scaled();
        const before = bytes(book);
        const inverse = applyOps(book, [op]);
        expect(fills(book)).toEqual([]);
        applyOps(book, inverse);
        expect(bytes(book)).toBe(before);
        expect(fills(book)).toEqual(BLACK_TO_WHITE);
    });

    test('keep reading their cells when the range of the scale moves to another sheet', () => {
        const book = scaled();
        const before = bytes(book);
        const inverse = applyOps(book, [
            { kind: 'move', sheet: 's1', from: RIGHT, toSheet: 's2', toRow: 10, toColumn: 5 },
        ]);
        expect(limits(book)).toEqual([]);
        expect(limits(book, 's2')).toEqual([['=[s1]!R2C6', HIGH]]);
        expect(fills(book, 's2')).toEqual(BLACK_TO_WHITE);
        applyOps(book, inverse);
        expect(bytes(book)).toBe(before);
    });

    test('read the copy of a tab where they read the tab copied', () => {
        const book = workbookOf({
            cells: { A1: 10, A2: 15, A3: 20, F2: 10, F3: 20 },
            records: {
                conditionalFormat: { r: scaleRule([RIGHT], { number: '=R2C6' }, { number: '=[s1]!R3C6' }) },
            },
        });
        applyOps(book, [{ kind: 'sheet', copy: 's1', id: 'k', order: 'b0' }]);
        expect(limits(book, 'k')).toEqual([['=R2C6', '=[k]!R3C6']]);
        expect(limits(book)).toEqual([['=R2C6', '=[s1]!R3C6']]);
        expect(fills(book, 'k')).toEqual(BLACK_TO_WHITE);
    });
});
