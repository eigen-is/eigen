// A formula rule holds its formula as a stored key, as a cell does: a line edit, a move and a rename keep it reading
// the cells it read, and the book's ask compiles the key with no anchor, so a rule highlights where it did.

import { expect, test } from 'bun:test';
import { parseA1, sheetFinder, storedKey } from '@workspace/formula/text';
import type { DefaultRuleRecord, Rect } from '@workspace/lib/sheets/ops';
import { applyOps } from '../../../engine/book/apply-ops';
import type { Workbook } from '../../../engine/book/workbook';
import { workbookOf } from '../../book';
import { formulaRule } from './records-fixtures';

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
