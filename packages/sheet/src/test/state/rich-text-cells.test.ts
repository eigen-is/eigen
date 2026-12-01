// A rich-text cell keeps its text in its runs alone, no `v` or `m` (engine/format.ts). Every reader of a cell's
// text reads it through richText or cellValue, so a rich cell, imported or typed, is never read as empty. Every
// writer that writes plain text drops the runs, which would otherwise outrank what it wrote.

import { describe, expect, test } from 'bun:test';
import { evaluateConditionalFormat } from '../../engine/conditional-format';
import { cellValue } from '../../engine/format';
import type { Cell, CellMatrix } from '../../engine/types';
import { dropdownItems } from '../../state/modules/data-validation';
import { showLinkCard } from '../../state/modules/hyperlink';
import { calcSelectionInfo } from '../../state/modules/selection';
import { reader, workbookOf } from '../book';
import type { SheetsContext } from './factories/context';
import { contextFactory, selectionFactory } from './factories/context';
import { listRule } from './factories/validations';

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
    }) as SheetsContext;
}

describe('cellValue', () => {
    test('reads a rich cell from its runs and any other from v', () => {
        expect(cellValue(rich('Hello'))).toBe('Hello');
        expect(cellValue(plain(3))).toBe(3);
        expect(cellValue(null)).toBeUndefined();
    });
});

describe('readers of a rich cell', () => {
    test('a dropdown sourced from a range lists the rich cells', () => {
        const ctx = sheetContext([[rich('Alpha')], [plain('Beta')]]);
        expect([...dropdownItems(ctx, listRule('Sheet1!A1:A2'))]).toEqual(['Alpha', 'Beta']);
    });

    test('a dropdown lists a cell whose display is empty by its value', () => {
        const ctx = sheetContext([[{ v: 5, m: '', ct: { fa: ';;;', t: 'n' } }], [plain('Beta')]]);
        expect([...dropdownItems(ctx, listRule('Sheet1!A1:A2'))]).toEqual(['5', 'Beta']);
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
        const book = reader(
            workbookOf({ cells: { A1: runs('Hello'), B1: runs('World') }, records: { conditionalFormat } }),
        );
        const styles = evaluateConditionalFormat(book.sheets()[0]);
        expect(styles['0_0']?.cellColor).toBe('#ff0000');
        expect(styles['0_1']?.cellColor).toBe('#00ff00');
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
});
