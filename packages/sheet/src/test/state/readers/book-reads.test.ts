// The reads that moved from the old sheets to the book: a range's part of a merge, the cells a reference covers, the
// tick box a key toggles, the split preview, the formula hint's function and the reference the picker writes for a
// merge.

import { describe, expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { referenceRange } = await import('../../../state/modules/cell');
const { holdsTickBox } = await import('../../../state/modules/data-validation');
const { functionHTMLGenerate } = await import('../../../state/modules/formula-editor');
const { createRangeHighlight, rangeSetValue } = await import('../../../state/modules/formula-range');
const { FUNCTIONS_BY_NAME } = await import('../../../state/modules/function-list');
const { splitPieces } = await import('../../../state/modules/split-column');
const { handleFormatPainter } = await import('../../../state/modules/toolbar');
const { hasPartMC } = await import('../../../state/modules/validation');
const { workbookOf } = await import('../../book');
const { bookContext } = await import('../factories/book-context');
const { tickBox } = await import('../factories/validations');

const TICK = tickBox();

describe('a range and the merges it meets', () => {
    const ctx = () => bookContext(workbookOf({ merges: ['B2:C3'] }));

    test('a range that holds part of a merge cuts it, one that holds it whole or misses it does not', () => {
        expect(hasPartMC(ctx(), 1, 1, 1, 1)).toBe(true);
        expect(hasPartMC(ctx(), 0, 2, 0, 1)).toBe(true);
        expect(hasPartMC(ctx(), 1, 2, 1, 2)).toBe(false);
        expect(hasPartMC(ctx(), 0, 4, 0, 4)).toBe(false);
        expect(hasPartMC(ctx(), 5, 6, 5, 6)).toBe(false);
    });

    test('the format painter takes no range that cuts a merge', () => {
        const cut = { ...ctx(), allowEdit: true, selections: [{ row: [1, 1], column: [1, 1] }] };
        handleFormatPainter(cut);
        expect(cut.painterSource).toBeUndefined();
        const whole = { ...ctx(), allowEdit: true, selections: [{ row: [1, 2], column: [1, 2] }] };
        handleFormatPainter(whole);
        expect(whole.painterSource?.range).toEqual({ row: [1, 2], column: [1, 2] });
    });
});

describe('the cells a reference covers', () => {
    test('a whole column or row stops at the last line the sheet shows, and a reversed range reads in order', () => {
        const ctx = bookContext(workbookOf({ cells: { A1: 1 } }));
        const rows = ctx.visibledatarow.length;
        const columns = ctx.visibledatacolumn.length;
        expect(referenceRange(ctx, 'A:A')).toEqual({ row: [0, rows - 1], column: [0, 0], sheetId: ctx.currentSheetId });
        expect(referenceRange(ctx, '2:4')).toEqual({
            row: [1, 3],
            column: [0, columns - 1],
            sheetId: ctx.currentSheetId,
        });
        expect(referenceRange(ctx, 'C3:A1')).toEqual({ row: [0, 2], column: [0, 2], sheetId: ctx.currentSheetId });
    });

    test('a reference with spaces around it in a formula is highlighted too', () => {
        const ctx = bookContext(workbookOf({}));
        createRangeHighlight(ctx, functionHTMLGenerate('=SUM( A1 , B2:C3)'));
        expect(ctx.formulaRangeHighlight).toHaveLength(2);
    });
});

describe('the tick box a key toggles', () => {
    const tickBook = (cells: Record<string, string | boolean>) =>
        workbookOf({
            cells,
            records: { validation: { t: { ranges: [[0, 0, 2, 0]], order: 'a0', rule: TICK } } },
        });

    test('a box is one the rule paints: a value it names, no formula, a grid that may edit', () => {
        const ctx = { ...bookContext(tickBook({ A1: false, A2: 'maybe', A3: '=1=1' })), allowEdit: true };
        expect(holdsTickBox(ctx, 0, 0)).toBe(true);
        expect(holdsTickBox(ctx, 1, 0)).toBe(false);
        expect(holdsTickBox(ctx, 2, 0)).toBe(false);
        expect(holdsTickBox({ ...ctx, allowEdit: false }, 0, 0)).toBe(false);
    });
});

describe('the split preview', () => {
    test('a cell splits as it shows, a date by its shown text', () => {
        const ctx = {
            ...bookContext(workbookOf({ cells: { A1: 'a,b', A2: 45306 }, looks: [['A2', { fa: 'yyyy-mm-dd' }]] })),
            selections: [{ row: [0, 1], column: [0, 0] }],
        };
        expect(splitPieces(',', ctx).rows).toEqual([
            ['a', 'b'],
            ['2024-01-15', ''],
        ]);
    });
});

describe('the function hint', () => {
    test('a function is found by its name', () => {
        expect(FUNCTIONS_BY_NAME.get('SUM')?.n).toBe('SUM');
        expect(FUNCTIONS_BY_NAME.get('NOSUCH')).toBeUndefined();
    });
});

describe('the reference the picker writes', () => {
    test("a pick that starts on a merge's head names its head cell, and any other pick names its range", () => {
        const pick = (selected: { row: number[]; column: number[] }) => {
            const ctx = bookContext(workbookOf({ merges: ['B2:C3'] }));
            ctx.picker.started = true;
            ctx.picker.changeIndex = 0;
            const input = document.createElement('div');
            input.innerHTML = '<span rangeindex="0">x</span>';
            rangeSetValue(ctx, input, selected);
            return input.textContent;
        };
        expect(pick({ row: [1, 2], column: [1, 2] })).toBe('B2');
        expect(pick({ row: [0, 2], column: [0, 2] })).toBe('A1:C3');
        expect(pick({ row: [2, 3], column: [2, 2] })).toBe('C3:C4');
    });
});
