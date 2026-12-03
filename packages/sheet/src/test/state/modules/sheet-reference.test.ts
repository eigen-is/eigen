// A range on another sheet as the grid writes it (a link's or a validation's range, a chart's Data range) and reads it
// back (the link, the list's source, the formula editor's highlight), for sheet names of every script and shape. The
// formula grammar is the one rule: a name it reads bare is written bare, and a name typed bare reads.

import { describe, expect, test } from 'bun:test';
import { chartRangeText, parseChartRangeText } from '../../../engine/chart-range';
import { rangeLabel, referenceRange } from '../../../state/modules/cell';
import { dropdownItems, validationRange } from '../../../state/modules/data-validation';
import { functionHTMLGenerate } from '../../../state/modules/formula-editor';
import { isLinkValid } from '../../../state/modules/hyperlink';
import type { DataValidationRule } from '../../../state/types';
import { workbookOf } from '../../book';
import { bookContext } from '../factories/book-context';

const NAMES: [string, string][] = [
    ['Sheet2', 'Sheet2!A1:A2'],
    ['Лист1', 'Лист1!A1:A2'],
    ['日本', '日本!A1:A2'],
    ['Φύλλο', 'Φύλλο!A1:A2'],
    ['Sales.2024', 'Sales.2024!A1:A2'],
    ["It's", "'It''s'!A1:A2"],
    ['A1', "'A1'!A1:A2"],
    ['Q1', "'Q1'!A1:A2"],
    ['R1C1', "'R1C1'!A1:A2"],
    ['R2D2', "'R2D2'!A1:A2"],
    ['My sheet', "'My sheet'!A1:A2"],
];

const RANGE = { row: [0, 1], column: [0, 0] };

function contextWith(name: string) {
    return bookContext(workbookOf({ name: 'Main', cells: { A1: 'main' } }, { name, cells: { A1: 'x', A2: 'y' } }));
}

function listOf(value1: string): DataValidationRule {
    return { type: 'dropdown', type2: '', value1, value2: '' };
}

describe('a range on another sheet', () => {
    for (const [name, written] of NAMES) {
        test(`round-trips on a sheet named ${name}`, () => {
            const ctx = contextWith(name);
            const label = rangeLabel(ctx, 's2', RANGE);
            expect(label).toBe(written);
            const sheets = ctx.book.sheets().map((sheet) => ({ id: sheet.id, name: sheet.fields.name }));
            const chart = chartRangeText({ sheetId: 's2', row: [0, 1], column: [0, 0] }, sheets, 's1');
            expect(chart).toBe(written);
            expect(parseChartRangeText(chart, sheets, 's1')).toEqual({ sheetId: 's2', row: [0, 1], column: [0, 0] });

            // A link's range: checked as the link dialog checks it, and followed as a click follows it.
            expect(isLinkValid('cellrange', label).isValid).toBe(true);
            expect(referenceRange(ctx, label)).toEqual({ row: [0, 1], column: [0, 0], sheetId: 's2' });
            // A validation's range and a list's source on that sheet.
            expect(validationRange(ctx, label)).toEqual({ row: [0, 1], column: [0, 0] });
            expect([...dropdownItems(ctx, listOf(label))]).toEqual(['x', 'y']);
            // The formula editor colours the range, and its highlight reads it.
            expect(functionHTMLGenerate(`=SUM(${label})`)).toContain('sheet-formula-functionrange-cell');
        });
    }

    test('a name typed bare reads as a formula reads it', () => {
        const ctx = contextWith('Лист1');
        expect(isLinkValid('cellrange', 'Лист1!A1:B2').isValid).toBe(true);
        expect(referenceRange(ctx, 'лист1!A1:A2')).toEqual({ row: [0, 1], column: [0, 0], sheetId: 's2' });
        expect([...dropdownItems(ctx, listOf('Лист1!$A$1:$A$2'))]).toEqual(['x', 'y']);
    });

    test('a range the older writer quoted still reads', () => {
        const ctx = contextWith('Лист1');
        expect(referenceRange(ctx, "'Лист1'!A1:A2")).toEqual({ row: [0, 1], column: [0, 0], sheetId: 's2' });
        expect(referenceRange(contextWith('Sales.2024'), "'Sales.2024'!A1")?.sheetId).toBe('s2');
    });
});
