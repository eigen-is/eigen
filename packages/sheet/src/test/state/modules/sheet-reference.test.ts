// A range on another sheet as the grid writes it (a link's range, a list's source, a chart's Data range) and reads it
// back (the link, the list's source, the formula editor's highlight), for sheet names of every script and shape. The
// formula grammar is the one rule: a name it reads bare is written bare, and a name typed bare reads.

import { describe, expect, test } from 'bun:test';
import { chartRangeText, parseChartRangeText } from '../../../engine/chart-range';
import { rangeLabel, referenceRange } from '../../../state/modules/cell';
import { dropdownItems } from '../../../state/modules/data-validation';
import { functionHTMLGenerate } from '../../../state/modules/formula-editor';
import { linkText, typedLink } from '../../../state/modules/hyperlink';
import { refText, typedRef } from '../../../state/modules/rule-ranges';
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

// The list whose source is the cells `text` names, typed on the first sheet.
function listOf(ctx: ReturnType<typeof contextWith>, text: string) {
    const source = typedRef(ctx.book, text, 's1');
    return { type: 'list' as const, source: source ?? null };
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

            // A link's range, typed as the link dialog takes it and shown in its field again.
            const link = typedLink(ctx.book, 'range', label, 's1');
            expect(link).toEqual({ type: 'range', ref: { sheet: 's2', rect: [0, 0, 1, 0] } });
            expect(link && linkText(ctx.book, link)).toBe(written);
            expect(referenceRange(ctx, label)).toEqual({ row: [0, 1], column: [0, 0], sheetId: 's2' });
            // A list's source on that sheet, read and shown in the editor again.
            const list = listOf(ctx, label);
            expect([...dropdownItems(ctx, list).options.keys()]).toEqual(['x', 'y']);
            expect(refText(ctx.book, list.source)).toBe(written);
            // The formula editor colours the range, and its highlight reads it.
            expect(functionHTMLGenerate(`=SUM(${label})`)).toContain('sheet-formula-functionrange-cell');
        });
    }

    test('a name typed bare reads as a formula reads it', () => {
        const ctx = contextWith('Лист1');
        expect(typedLink(ctx.book, 'range', 'Лист1!A1:B2', 's1')).toMatchObject({ ref: { sheet: 's2' } });
        expect(referenceRange(ctx, 'лист1!A1:A2')).toEqual({ row: [0, 1], column: [0, 0], sheetId: 's2' });
        expect([...dropdownItems(ctx, listOf(ctx, 'Лист1!$A$1:$A$2')).options.keys()]).toEqual(['x', 'y']);
    });

    test('a range the older writer quoted still reads', () => {
        const ctx = contextWith('Лист1');
        expect(referenceRange(ctx, "'Лист1'!A1:A2")).toEqual({ row: [0, 1], column: [0, 0], sheetId: 's2' });
        expect(referenceRange(contextWith('Sales.2024'), "'Sales.2024'!A1")?.sheetId).toBe('s2');
    });
});

test('a link to a deleted sheet reads #REF!', () => {
    expect(linkText(contextWith('Data').book, { type: 'sheet', sheet: 'gone' })).toBe('#REF!');
});
