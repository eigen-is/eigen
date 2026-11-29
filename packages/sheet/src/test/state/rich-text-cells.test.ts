// A rich-text cell keeps its text in its runs alone, no `v` or `m` (engine/format.ts). Every reader of a cell's
// text reads it through richText or cellValue, so a rich cell, imported or typed, is never read as empty. Every
// writer that writes plain text drops the runs, which would otherwise outrank what it wrote.

import { describe, expect, test } from 'bun:test';
import { produce } from 'immer';
import { cellsOf } from '../../engine/book/handle';
import { evaluateConditionalFormat } from '../../engine/conditional-format';
import { cellDisplay, cellValue } from '../../engine/format';
import type { Cell, CellMatrix } from '../../engine/types';
import type { Context } from '../../state/context';
import { autoSelectionFormula } from '../../state/modules/autosum';
import { getCellValue, getRealCellValue, setCellValue, updateCell } from '../../state/modules/cell';
import { getDropdownList, sheetCellPassesRule } from '../../state/modules/data-validation';
import { buildFilterConditionMatcher, getFilterColumnValues } from '../../state/modules/filter';
import { removeHyperlink, saveHyperlink, showLinkCard } from '../../state/modules/hyperlink';
import { calcSelectionInfo } from '../../state/modules/selection';
import { sortSelection } from '../../state/modules/sort';
import { handleMerge } from '../../state/modules/toolbar';
import type { DataValidationRule } from '../../state/types';
import { workbookOf } from '../book';
import { contextFactory, selectionFactory } from './factories/context';

function rich(text: string): Cell {
    return { ct: { fa: 'General', t: 'inlineStr', s: [{ v: text.slice(0, 2), bl: 1 }, { v: text.slice(2) }] } };
}

function plain(v: string | number): Cell {
    return { v, m: String(v), ct: { fa: 'General', t: typeof v === 'number' ? 'n' : 'g' } };
}

function sheetContext(data: CellMatrix, selection = selectionFactory([0, 0], [0, 0], 0, 0)) {
    return contextFactory({
        selections: selection,
        sheets: [{ name: 'Sheet1', id: 'id_1', order: 0, data, row: data.length, column: data[0].length }],
    }) as Context;
}

describe('cellValue', () => {
    test('reads a rich cell from its runs and any other from v', () => {
        expect(cellValue(rich('Hello'))).toBe('Hello');
        expect(cellValue(plain(3))).toBe(3);
        expect(cellValue(null)).toBeUndefined();
    });
});

describe('cellDisplay', () => {
    test('reads the runs, else m, else v; an empty m is the display', () => {
        expect(cellDisplay(rich('Hello'))).toBe('Hello');
        expect(cellDisplay({ v: 5, m: '5.00' })).toBe('5.00');
        expect(cellDisplay({ v: 5 })).toBe(5);
        expect(cellDisplay({ v: 5, m: '' })).toBe('');
        expect(cellDisplay(null)).toBeUndefined();
    });
});

describe('readers of a rich cell', () => {
    test('getCellValue and getRealCellValue read the text, so a dropdown over it validates', () => {
        const data = [[rich('Red')]];
        expect(getCellValue(0, 0, data)).toBe('Red');
        expect(getCellValue(0, 0, data, 'm')).toBe('Red');
        const value = getRealCellValue(0, 0, data);
        expect(value).toBe('Red');
        const sheet = cellsOf(workbookOf({ cells: { A1: { s: [{ v: 'Re', bl: 1 }, { v: 'd' }] } } })).sheet('s1');
        if (!sheet) throw new Error('no sheet');
        const rule: DataValidationRule = { type: 'dropdown', type2: '', value1: 'Red,Green', value2: '' };
        expect(sheetCellPassesRule(sheetContext([[]]), rule, sheet, 0, 0, sheet.display(0, 0))).toBe(true);
    });

    test('a dropdown sourced from a range lists the rich cells', () => {
        const ctx = sheetContext([[rich('Alpha')], [plain('Beta')]]);
        expect(getDropdownList(ctx, 'Sheet1!A1:A2')).toEqual(['Alpha', 'Beta']);
    });

    test('a dropdown lists a cell whose display is empty by its value', () => {
        const ctx = sheetContext([[{ v: 5, m: '', ct: { fa: ';;;', t: 'n' } }], [plain('Beta')]]);
        expect(getDropdownList(ctx, 'Sheet1!A1:A2')).toEqual([5, 'Beta']);
    });

    test('conditional formats compare the text', () => {
        const runs = (text: string) => ({ s: [{ v: text.slice(0, 2), bl: 1 as const }, { v: text.slice(2) }] });
        const format = { textColor: '#000000', cellColor: '#ff0000' };
        const conditionalFormat = {
            f1: {
                type: 'default' as const,
                ranges: [[0, 0, 0, 1] as const],
                order: 'a0',
                format,
                conditionName: 'textContains' as const,
                conditionValue: ['hell'],
            },
            f2: {
                type: 'default' as const,
                ranges: [[0, 0, 0, 1] as const],
                order: 'a1',
                format: { textColor: '#0000ff', cellColor: '#00ff00' },
                conditionName: 'equal' as const,
                conditionValue: ['World'],
            },
        };
        const book = cellsOf(
            workbookOf({ cells: { A1: runs('Hello'), B1: runs('World') }, records: { conditionalFormat } }),
        );
        const styles = evaluateConditionalFormat(book.sheets()[0]);
        expect(styles['0_0']?.cellColor).toBe('#ff0000');
        expect(styles['0_1']?.cellColor).toBe('#00ff00');
    });

    test('sort orders rich cells by their text and takes a rich first row into the range', () => {
        const ctx = sheetContext(
            [[rich('Cherry')], [plain('apple')], [rich('Banana')]],
            selectionFactory([0, 2], [0, 0], 0, 0),
        );
        const next = produce(ctx, (draft: Context) => sortSelection(draft, true));
        expect(next.sheets[0].data!.map((row) => cellValue(row[0]))).toEqual(['apple', 'Banana', 'Cherry']);
    });

    test('filter conditions and the value list read the text', () => {
        const sheet = cellsOf(
            workbookOf({
                cells: { A1: { s: [{ v: 'Hel', bl: 1 }, { v: 'lo' }] }, A2: 5 },
                looks: [['A2', { fa: '0.00' }]],
            }),
        ).sheet('s1');
        if (!sheet) throw new Error('no sheet');
        expect(buildFilterConditionMatcher({ conditionName: 'textContains', values: ['ell'] })(sheet, 0, 0)).toBe(true);
        expect(buildFilterConditionMatcher({ conditionName: 'isEmpty', values: [] })(sheet, 0, 0)).toBe(false);
        expect(buildFilterConditionMatcher({ conditionName: 'textContains', values: ['5.0'] })(sheet, 1, 0)).toBe(true);
        const ctx = sheetContext([[plain('Head')], [rich('Hello')], [plain('x')]]);
        const { values } = getFilterColumnValues(ctx, 0, 0, 2);
        expect(values.map((value) => value.text)).toEqual(['Hello', 'x']);
    });

    test('the status bar counts rich cells', () => {
        const ctx = sheetContext([[rich('Hello'), plain(2)]], selectionFactory([0, 0], [0, 1], 0, 0));
        expect(calcSelectionInfo(ctx).count).toBe(2);
    });

    test('the link card shows the text', () => {
        const ctx = sheetContext([[{ ...rich('Docs'), link: { type: 'webpage', address: 'https://eigen.is' } }]]);
        showLinkCard(ctx, 0, 0);
        expect(ctx.linkCard?.originText).toBe('Docs');
    });

    test('a merge keeps the rich text of its first cell', () => {
        const ctx = sheetContext([[null], [rich('Hello')]], selectionFactory([0, 1], [0, 0], 0, 0));
        ctx.sheets[0].config = {};
        handleMerge(ctx, 'merge-vertical');
        expect(cellValue(ctx.sheets[0].data![0][0])).toBe('Hello');
    });

    test('autosum writes past a rich cell, never over it', () => {
        const ctx = sheetContext(
            [[plain(1)], [plain(2)], [rich('Note')], [null]],
            selectionFactory([0, 1], [0, 0], 0, 0),
        );
        autoSelectionFormula(ctx, {} as HTMLDivElement, null, 'SUM');
        const d = ctx.sheets[0].data!;
        expect(cellValue(d[2][0])).toBe('Note');
        expect(d[3][0]?.f).toBe('=SUM(A1:A2)');
    });
});

describe('writers over a rich cell', () => {
    test('a plain write into a text-formatted rich cell drops the runs', () => {
        const cell = rich('Hello');
        cell.ct!.fa = '@';
        const data: CellMatrix = [[cell]];
        setCellValue(sheetContext(data), 0, 0, data, 'plain');
        expect(data[0][0]?.ct?.s).toBeUndefined();
        expect(cellValue(data[0][0])).toBe('plain');
        expect(data[0][0]?.ct?.fa).toBe('@');
    });

    test('a formula result written over a rich cell drops the runs', () => {
        const data: CellMatrix = [[rich('Hello')]];
        setCellValue(sheetContext(data), 0, 0, data, { v: 3, f: '=1+2' });
        expect(data[0][0]?.ct?.s).toBeUndefined();
        expect(cellValue(data[0][0])).toBe(3);
    });

    test('a rich write keeps its runs', () => {
        const data: CellMatrix = [[null]];
        setCellValue(sheetContext(data), 0, 0, data, rich('Hello'));
        expect(cellValue(data[0][0])).toBe('Hello');
    });

    test('a formula written over a rich cell drops its runs', () => {
        const ctx = sheetContext([[plain('Hi'), rich('Hello')]]);
        updateCell(ctx, 0, 1, null, '=A1&"!"');
        const cell = ctx.sheets[0].data![0][1];
        expect(cell?.ct?.s).toBeUndefined();
        expect(cellValue(cell)).toBe('Hi!');
    });

    test('a link saved with new text writes it plain; one saved with the same text keeps the runs', () => {
        const ctx = sheetContext([[rich('Hello'), rich('Docs')]]);
        saveHyperlink(ctx, 0, 0, 'Other', 'webpage', 'https://eigen.is');
        const renamed = ctx.sheets[0].data![0][0];
        expect(renamed?.ct?.s).toBeUndefined();
        expect(cellValue(renamed)).toBe('Other');

        saveHyperlink(ctx, 0, 1, 'Docs', 'webpage', 'https://eigen.is');
        const kept = ctx.sheets[0].data![0][1];
        expect(kept?.ct?.s?.length).toBe(2);
        expect(kept?.v).toBeUndefined();
    });

    test('a link saved over a number with its text unchanged keeps the number', () => {
        const ctx = sheetContext([[plain(5)]]);
        saveHyperlink(ctx, 0, 0, '5', 'webpage', 'https://eigen.is');
        const cell = ctx.sheets[0].data![0][0];
        expect(cell?.v).toBe(5);
        expect(cell?.ct?.t).toBe('n');
        expect(cell?.link).toBeDefined();
    });

    test('removing a link keeps the rich text', () => {
        const ctx = sheetContext([[rich('Docs')]]);
        saveHyperlink(ctx, 0, 0, 'Docs', 'webpage', 'https://eigen.is');
        removeHyperlink(ctx, 0, 0);
        const cell = ctx.sheets[0].data![0][0];
        expect(cellValue(cell)).toBe('Docs');
        expect(cell?.link).toBeUndefined();
        expect(cell?.un).toBeUndefined();
    });
});
