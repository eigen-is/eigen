// Text overflow follows Google Sheets and Excel: a text cell without a wrap or
// clip setting spills into neighbours that hold no value, whatever their
// style, and stops at the first cell with a value or a merge. A source that
// has scrolled off-screen still spills into the visible empty cells.

import { describe, expect, spyOn, test } from 'bun:test';
import { columnIndexToLabel } from '@workspace/lib/sheets';
import type { CellAttrs, Scalar } from '@workspace/lib/sheets/ops';
import { checkCF, conditionalStyles } from '../../../state/modules/condition-format';
import { clearMeasureTextCache } from '../../../state/modules/fonts';
import { computeCellOverflowMap, OVERFLOW_REACH_COLUMNS, overflowAt } from '../../../state/render/overflow';
import type { SheetSpec } from '../../book';
import { workbookOf } from '../../book';
import { bookContext } from '../factories/book-context';
import { listRule } from '../factories/validations';

// 100px columns: the right edge of column c sits at (c + 1) * 100.
const edges = (count: number) => Array.from({ length: count }, (_, c) => (c + 1) * 100);
const at = (c: number, r = 0) => `${columnIndexToLabel(c)}${r + 1}`;
// What the xlsx import writes into the empty cells of a styled range.
const STYLED: CellAttrs = { fs: 11, ff: 'Inter', bg: '#FFFFFF', vt: 0 };
// A long text is 350px wide: it covers its own column and reaches 2.5 more.
const wide = (text: string, _font: string): number => (text.length > 2 ? 350 : 10);

type Cells = Record<number, Scalar | { v?: Scalar; look?: CellAttrs }>;

// A sheet of these cells on one row, its text as wide as `width` makes what the cell shows in its font, measured on a
// canvas that knows no other width, and the pass the painter would hand the overflow.
function passOf(cells: Cells, { row = 0, count = 10, width = wide, more = {} as SheetSpec } = {}) {
    const spec: SheetSpec = { cells: {}, looks: [], ...more };
    const held: Record<string, Scalar> = {};
    const looks: (readonly [string, CellAttrs])[] = [...(spec.looks ?? [])];
    for (const [c, cell] of Object.entries(cells)) {
        const column = Number(c);
        if (typeof cell !== 'object') held[at(column, row)] = cell;
        else {
            if (cell.v !== undefined) held[at(column, row)] = cell.v;
            if (cell.look) looks.push([at(column, row), cell.look]);
        }
    }
    const sheetCtx = bookContext(workbookOf({ ...spec, cells: held, looks }));
    sheetCtx.visibledatacolumn = edges(count);
    const sheet = sheetCtx.book.sheet('s1');
    if (!sheet) throw new Error('No sheet');
    clearMeasureTextCache();
    // A canvas the layout only measures on.
    const canvas = {
        font: '',
        save() {},
        restore() {},
        measureText(text: string) {
            return { width: width(text, this.font), actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 };
        },
    };
    const renderCtx = canvas as unknown as CanvasRenderingContext2D;
    const styles = conditionalStyles(sheetCtx, [[0, 0, 9, count - 1]]);
    const ruledAt = (r: number, c: number) => checkCF(r, c, styles);
    return { sheet, pass: { sheetCtx, sheet, validationAt: () => undefined, ruledAt, renderCtx } };
}

// The spans of the cells' row, the view from colStart to colEnd.
function spans(
    cells: Cells,
    { colStart = 0, colEnd = 9, row = 0, count = 10, width = wide, more = {} as SheetSpec } = {},
) {
    const { sheet, pass } = passOf(cells, { row, count, width, more });
    // The merges of the rows around too, as the painter's list holds them for every row of a pass.
    return computeCellOverflowMap(pass, sheet.mergesIn([0, 0, 9, count - 1]), colStart, colEnd, row, row)[row];
}

describe('computeCellOverflowMap', () => {
    test('text without a wrap setting spills over styled-but-empty neighbours', () => {
        const cells = { 0: 'Before September', 1: { look: STYLED }, 2: { look: STYLED }, 3: { look: STYLED } };
        expect(spans(cells)).toEqual([{ source: 0, stc: 0, edc: 3 }]);
    });

    test('a neighbour with a value stops the spill', () => {
        expect(spans({ 0: 'Before September', 2: 'x' })).toEqual([{ source: 0, stc: 0, edc: 1 }]);
    });

    test('a space, a zero or an empty formula result is a value too', () => {
        expect(spans({ 0: 'Before September', 2: ' ' })?.[0]?.edc).toBe(1);
        expect(spans({ 0: 'Before September', 2: 0 })?.[0]?.edc).toBe(1);
        expect(spans({ 0: 'Before September', 2: '=""' })?.[0]?.edc).toBe(1);
    });

    test('an empty text is no value, and a value its format hides still stops the spill', () => {
        expect(spans({ 0: 'Before September', 2: '' })?.[0]?.edc).toBe(3);
        expect(spans({ 0: 'Before September', 2: { v: 5, look: { fa: ';;;' } } })?.[0]?.edc).toBe(1);
    });

    test('an empty text with no formula stops no spill, on either side, in view or past its edges', () => {
        expect(spans({ 0: 'Before September', 1: '', 2: '' })).toEqual([{ source: 0, stc: 0, edc: 3 }]);
        expect(spans({ 3: '', 4: '', 5: { v: 'Before September', look: { ht: 2 } } })).toEqual([
            { source: 5, stc: 2, edc: 5 },
        ]);
        expect(spans({ 0: '', 1: { v: 'Before September', look: { ht: 2 } } }, { colStart: 1 })).toEqual([
            { source: 1, stc: 0, edc: 1 },
        ]);
        expect(spans({ 0: 'Before September', 1: '' }, { colStart: 2 })).toEqual([{ source: 0, stc: 0, edc: 3 }]);
        const behind = { 8: '', 9: { v: 'Before September', look: { ht: 2 } } };
        expect(spans(behind, { colEnd: 7 })).toEqual([{ source: 9, stc: 6, edc: 9 }]);
    });

    test('a merge past the view’s edge stops the source behind it, and one on another row stops nothing', () => {
        expect(spans({ 0: 'Before September' }, { colStart: 3, more: { merges: ['B1:C1'] } })).toBe(undefined);
        const right = { 9: { v: 'Before September', look: { ht: 2 } } };
        expect(spans(right, { colEnd: 6, more: { merges: ['H1:I1'] } })).toBe(undefined);
        expect(spans({ 0: 'Before September' }, { more: { merges: ['C2:D2'] } })?.[0]?.edc).toBe(3);
        expect(spans(right, { colEnd: 7, more: { merges: ['B1:C1'] } })).toEqual([{ source: 9, stc: 6, edc: 9 }]);
    });

    test('a merge stops the spill on its own rows only, and one in view hides no source scrolled off to the left', () => {
        expect(spans({ 0: 'Before September' }, { row: 1, more: { merges: ['C1:D1'] } })?.[0]?.edc).toBe(3);
        expect(spans({ 0: 'Before September' }, { row: 1, more: { merges: ['C1:D2'] } })?.[0]?.edc).toBe(1);
        expect(spans({ 0: 'Before September' }, { colStart: 2, more: { merges: ['F1:G1'] } })).toEqual([
            { source: 0, stc: 0, edc: 3 },
        ]);
        expect(spans({ 0: 'Before September' }, { colStart: 5, more: { merges: ['B1:C1'] } })).toBe(undefined);
    });

    test('text in the view’s last column spills out of it, past a value before it', () => {
        expect(spans({ 8: 'x', 9: 'Before September' }, { colEnd: 9, count: 12 })).toEqual([
            { source: 9, stc: 9, edc: 11 },
        ]);
    });

    test('a merge stops the spill, and text in a merge stays in it', () => {
        expect(spans({ 0: 'Before September' }, { more: { merges: ['C1:D1'] } })?.[0]?.edc).toBe(1);
        expect(spans({ 0: 'Before September' }, { more: { merges: ['A1:B1'] } })).toBe(undefined);
    });

    test('text in a merge stays in it where the cell beside the merge is empty', () => {
        expect(spans({ 0: 'Before September' }, { more: { merges: ['A1:A2'] } })).toBe(undefined);
        expect(spans({ 1: { v: 'Before September', look: { ht: 2 } } }, { more: { merges: ['B1:C1'] } })).toBe(
            undefined,
        );
    });

    test('wrapped and clipped text stays in its cell; explicit overflow spills', () => {
        for (const tb of ['0', '2']) {
            expect(spans({ 0: { v: 'Before September', look: { tb } } })).toBe(undefined);
        }
        expect(spans({ 0: { v: 'Before September', look: { tb: '1' } } })?.[0]?.edc).toBe(3);
    });

    test('an option a cell shows as a pill stays in its cell, and one of a list with no colors spills', () => {
        const { pass } = passOf({ 0: 'Before September' });
        const spill = (options: Parameters<typeof listRule>[0]) =>
            computeCellOverflowMap({ ...pass, validationAt: () => listRule(options) }, [], 0, 9, 0, 0)[0];
        expect(spill([{ text: 'Before September', color: '#2b7fff' }])).toBe(undefined);
        expect(spill(['Before September'])?.[0]?.edc).toBe(3);
    });

    test("a rule's bold is measured, so the text it widens spills as far as it paints", () => {
        const bold = {
            records: {
                conditionalFormat: {
                    f: {
                        type: 'default',
                        ranges: [[0, 0, 0, 0]],
                        order: 'a0',
                        look: { bl: 1 },
                        conditionName: 'textContains',
                        conditionValue: ['Sept'],
                    },
                },
            },
        } satisfies SheetSpec;
        const width = (text: string, font: string) => (font.includes('bold') ? 350 : wide(text, font) / 7);
        expect(spans({ 0: 'Before September' }, { width })).toBe(undefined);
        expect(spans({ 0: 'Before September' }, { width, more: bold })?.[0]?.edc).toBe(3);
    });

    test('right-aligned text spills left, centred text both ways', () => {
        expect(spans({ 5: { v: 'Before September', look: { ht: 2 } } })).toEqual([{ source: 5, stc: 2, edc: 5 }]);
        expect(spans({ 5: { v: 'Before September', look: { ht: 0 } } })).toEqual([{ source: 5, stc: 3, edc: 7 }]);
    });

    test('a hidden column’s text does not spill', () => {
        const hidden = { columns: [[[0, 0], { hidden: 1 }]] } satisfies SheetSpec;
        expect(spans({ 0: 'Before September' }, { more: hidden })).toBe(undefined);
    });

    // The painter draws the text at the span's last column and passes over a hidden one, so the text would not show.
    test('a spill stopped past a hidden column ends at the last column that shows', () => {
        const hidden = { columns: [[[2, 3], { hidden: 1 }]] } satisfies SheetSpec;
        expect(spans({ 0: 'Before September', 4: 'x' }, { more: hidden })).toEqual([{ source: 0, stc: 0, edc: 1 }]);
        expect(spans({ 1: 'Before September', 4: 'x' }, { more: hidden })).toBe(undefined);
    });

    // The painter lays text out 2px in from its side of a box that gives up 2px to the grid line.
    test('text that ends within 4px of its edge spills, whichever way it is aligned', () => {
        const width = () => 97;
        expect(spans({ 5: 'Nearly' }, { width })).toEqual([{ source: 5, stc: 5, edc: 6 }]);
        expect(spans({ 5: { v: 'Nearly', look: { ht: 2 } } }, { width })).toEqual([{ source: 5, stc: 4, edc: 5 }]);
        expect(spans({ 5: { v: 'Nearly', look: { ht: 0 } } }, { width })).toEqual([{ source: 5, stc: 4, edc: 6 }]);
        expect(spans({ 5: 'Nearly' }, { width: () => 96 })).toBe(undefined);
    });

    test('numbers and text that fits never spill', () => {
        expect(spans({ 0: 123456789, 4: 'ok' })).toBe(undefined);
    });

    test('a source scrolled off to the left still spills into the visible empty cells', () => {
        expect(spans({ 0: 'Before September' }, { colStart: 2 })).toEqual([{ source: 0, stc: 0, edc: 3 }]);
    });

    test('a right-aligned source scrolled off to the right spills into the view', () => {
        const cells = { 9: { v: 'Before September', look: { ht: 2 } } };
        expect(spans(cells, { colEnd: 7 })).toEqual([{ source: 9, stc: 6, edc: 9 }]);
    });

    test('an off-screen source behind a value cannot reach the view', () => {
        expect(spans({ 0: 'Before September', 1: 'x' }, { colStart: 2 })).toBe(undefined);
    });

    test(`the look past the view's edge stops after ${OVERFLOW_REACH_COLUMNS} empty columns`, () => {
        const count = OVERFLOW_REACH_COLUMNS + 10;
        // Wide enough to reach any column of the row.
        const far = (gap: number) =>
            spans({ 0: 'Very long' }, { colStart: gap, colEnd: count - 1, count, width: () => count * 100 });
        expect(far(OVERFLOW_REACH_COLUMNS)?.[0]?.stc).toBe(0);
        expect(far(OVERFLOW_REACH_COLUMNS + 1)).toBe(undefined);
        const right = { [count - 1]: { v: 'Very long', look: { ht: 2 } } };
        const farRight = (gap: number) => spans(right, { colEnd: count - 1 - gap, count, width: () => count * 100 });
        expect(farRight(OVERFLOW_REACH_COLUMNS)?.[0]?.edc).toBe(count - 1);
        expect(farRight(OVERFLOW_REACH_COLUMNS + 1)).toBe(undefined);
    });

    test('rows past the last one that holds a cell ask the sheet nothing', () => {
        const { sheet, pass } = passOf({ 0: 'Before September', 3: 'x' });
        const asks = spyOn(sheet, 'nextInRow');
        expect(computeCellOverflowMap(pass, [], 0, 9, 1, 40)).toEqual({});
        expect(asks).not.toHaveBeenCalled();
        expect(computeCellOverflowMap(pass, [], 0, 9, 0, 40)).toEqual({ 0: [{ source: 0, stc: 0, edc: 2 }] });
    });
});

describe('overflowAt', () => {
    test('reads only its own row and marks the last spanned column', () => {
        const map = { 0: [{ source: 0, stc: 0, edc: 3 }], 1: [{ source: 0, stc: 0, edc: 5 }] };
        expect(overflowAt(map, 0, 2, 9)).toEqual({ source: 0, stc: 0, edc: 3, last: false });
        expect(overflowAt(map, 0, 3, 9)).toEqual({ source: 0, stc: 0, edc: 3, last: true });
        expect(overflowAt(map, 0, 4, 9)).toBe(undefined);
        expect(overflowAt(map, 1, 4, 4)?.last).toBe(true);
    });

    test('where two spans cross a column, the first that ends there wins, else the last', () => {
        const map = {
            0: [
                { source: 2, stc: 0, edc: 4 },
                { source: 6, stc: 3, edc: 6 },
            ],
        };
        expect(overflowAt(map, 0, 4, 9)).toMatchObject({ source: 2, last: true });
        expect(overflowAt(map, 0, 3, 9)).toMatchObject({ source: 6, last: false });
    });
});
