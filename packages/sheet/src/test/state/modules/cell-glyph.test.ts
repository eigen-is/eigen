// Which painted cell glyph sits under a sheet-space point. The selection box carries two DOM drag targets, the move
// band and the fill handle, over the canvas, and a press on a list chevron or a tick box in the same place belongs to
// the glyph. A corner mark claims nothing, as in Google Sheets: a press on it is a press on the cell or the band.

import { describe, expect, test } from 'bun:test';
import type { Context } from '../../../state/context';
import { cellGlyphAt, cellTextBox, checkboxRect, dropdownChevronRect } from '../../../state/modules/cell-glyph';
import type { DataValidationRule } from '../../../state/types';
import { workbookOf } from '../../book';
import { bookContext } from '../factories/book-context';
import type { SheetsContext } from '../factories/context';
import { contextFactory, loaded } from '../factories/context';
import { validationsByCell } from '../factories/validations';

const LIST_RULE: DataValidationRule = { type: 'dropdown', type2: '', value1: 'Red,Green,Blue', value2: '' };
const TICK_BOX: DataValidationRule = { type: 'checkbox', type2: '', value1: 'TRUE', value2: 'FALSE' };
const NUMBER_RULE: DataValidationRule = { type: 'number', type2: 'moreThanThe', value1: '3', value2: '' };

// A1 spans x 0..74, y 0..20 in the factory's grid; its text box is 72×18.
const A1_BOX = cellTextBox(0, 0, 74, 20);

describe('cellGlyphAt', () => {
    test('the list chevron, on the same rect the painter uses', () => {
        const ctx = contextFactory({ selections: [] }) as SheetsContext;
        ctx.sheets[0].dataValidations = validationsByCell({ '0_0': LIST_RULE });
        loaded(ctx);
        const glyph = dropdownChevronRect(A1_BOX)!;
        expect(cellGlyphAt(ctx, glyph.x + glyph.size - 1, glyph.y + glyph.size - 1)).toBe('dropdown');
        // Left of the finger-sized hit box: plain cell.
        expect(cellGlyphAt(ctx, 30, 10)).toBeUndefined();
    });

    test('the tick box', () => {
        const ctx = contextFactory({ selections: [] }) as SheetsContext;
        ctx.sheets[0].data![0][0] = { v: false, m: 'FALSE', ct: { fa: 'General', t: 'b' } };
        ctx.sheets[0].dataValidations = validationsByCell({ '0_0': TICK_BOX });
        loaded(ctx);
        expect(cellGlyphAt(ctx, 36, 10)).toBe('checkbox');
        expect(cellGlyphAt(ctx, 5, 10)).toBeUndefined();
    });

    test('a tick box holding a value its rule does not name paints no box, so it answers none', () => {
        const ctx = contextFactory({ selections: [] }) as SheetsContext;
        ctx.sheets[0].data![0][0] = { v: 'Maybe', m: 'Maybe' };
        ctx.sheets[0].dataValidations = validationsByCell({ '0_0': TICK_BOX });
        loaded(ctx);
        expect(cellGlyphAt(ctx, 36, 10)).toBeUndefined();
    });

    test('a corner mark is no glyph: a comment, an invalid value and a number stored as text', () => {
        const ctx = contextFactory({ selections: [] }) as SheetsContext;
        ctx.sheets[0].data![0][0] = { v: 'hi', m: 'hi', commentCardIds: ['card'] };
        loaded(ctx);
        expect(cellGlyphAt(ctx, 72, 1)).toBeUndefined();

        ctx.sheets[0].data![0][0] = { v: 1, m: '1' };
        ctx.sheets[0].dataValidations = validationsByCell({ '0_0': NUMBER_RULE });
        loaded(ctx);
        expect(cellGlyphAt(ctx, 1, 5)).toBeUndefined();

        ctx.sheets[0].dataValidations = {};
        ctx.sheets[0].data![0][0] = { v: '00123', m: '00123', qp: 1 };
        loaded(ctx);
        expect(cellGlyphAt(ctx, 1, 5)).toBeUndefined();
    });
});

describe('cellTextBox', () => {
    test('insets the cell by the grid lines it must not paint over', () => {
        expect(cellTextBox(0, 0, 74, 20)).toEqual({ left: 0, top: 1, width: 72, height: 18 });
    });
});

// The box cellGlyphAt lays a cell's glyphs out in: the painter's edges of the cell, in sheet pixels.
function textBoxOf(ctx: Context, r: number, c: number) {
    const left = c === 0 ? 0 : ctx.visibledatacolumn[c - 1];
    const top = r === 0 ? 0 : ctx.visibledatarow[r - 1];
    return cellTextBox(left + 1, top, ctx.visibledatacolumn[c] + 1, ctx.visibledatarow[r] + 1);
}

describe('a press on a tick box', () => {
    const box = cellTextBox(0, 0, 74, 20);
    const YES_NO: DataValidationRule = { type: 'checkbox', type2: '', value1: 'Yes', value2: 'No' };
    const oneCell = (value: string | boolean, rule: DataValidationRule) =>
        bookContext(
            workbookOf({
                cells: { A1: value },
                records: { validation: { box: { ranges: [[0, 0, 0, 0]], order: 'a0', rule } } },
            }),
        );

    test('a tick box is centered, as in Google Sheets, unless its cell is aligned', () => {
        const x = (ht?: number) => checkboxRect(box, { ht }).x;
        expect([undefined, 0, 7, 1, 2].map(x)).toEqual([31, 31, 31, 2, 60]);
    });

    test('places the box by the cell alignment, and at the bottom without one, as text sits', () => {
        expect(checkboxRect(box, { ht: 1, vt: 0 })).toEqual({ x: 2, y: 5, size: 10 });
        expect(checkboxRect(box, { ht: 0, vt: 1 })).toEqual({ x: 31, y: 3, size: 10 });
        expect(checkboxRect(box, { ht: 2, vt: 2 })).toEqual({ x: 60, y: 7, size: 10 });
        expect(checkboxRect(box, {})).toEqual({ x: 31, y: 7, size: 10 });
        expect(checkboxRect(box, { vt: 7 })).toEqual({ x: 31, y: 7, size: 10 });
    });

    test('a press finds the box of a rule with its own values in the centre, where the painter draws it', () => {
        const ctx = oneCell('Yes', YES_NO);
        const { x, y } = checkboxRect(textBoxOf(ctx, 0, 0), {});
        expect(cellGlyphAt(ctx, x + 5, y + 5)).toBe('checkbox');
        expect(cellGlyphAt(ctx, 7, y + 5)).toBeUndefined();
    });

    test('a cell holding a value its rule does not name has no box to press', () => {
        for (const ctx of [oneCell('Maybe', YES_NO), oneCell('Yes', TICK_BOX)]) {
            const { x, y } = checkboxRect(textBoxOf(ctx, 0, 0), {});
            expect(cellGlyphAt(ctx, x + 5, y + 5)).toBeUndefined();
        }
    });

    test('every corner pixel of the box answers a press, and no pixel around it', () => {
        const ctx = oneCell(false, TICK_BOX);
        const rect = checkboxRect(textBoxOf(ctx, 0, 0), {});
        const last = rect.size - 1;
        for (const [x, y] of [
            [rect.x, rect.y],
            [rect.x + last, rect.y],
            [rect.x, rect.y + last],
            [rect.x + last, rect.y + last],
        ]) {
            expect(cellGlyphAt(ctx, x, y)).toBe('checkbox');
        }
        for (const [x, y] of [
            [rect.x, rect.y - 1],
            [rect.x - 1, rect.y],
            [rect.x + rect.size, rect.y + last],
            [rect.x + last, rect.y + rect.size],
        ]) {
            expect(cellGlyphAt(ctx, x, y)).toBeUndefined();
        }
    });

    test('where its cell aligns it', () => {
        const ctx = bookContext(
            workbookOf({
                cells: { A1: true },
                looks: [['A1', { ht: 1, vt: 1 }]],
                records: { validation: { box: { ranges: [[0, 0, 0, 0]], order: 'a0', rule: TICK_BOX } } },
            }),
        );
        const { left, top } = textBoxOf(ctx, 0, 0);
        expect(cellGlyphAt(ctx, left + 2, top + 2)).toBe('checkbox');
        expect(cellGlyphAt(ctx, left + 1, top + 2)).toBeUndefined();
        expect(cellGlyphAt(ctx, left + 12, top + 2)).toBeUndefined();
    });
});

describe('a press on a list chevron', () => {
    const DROPDOWN_CHEVRON_HIT_WIDTH = 20;
    const listContext = (columns: Parameters<typeof workbookOf>[0]['columns'] = []) =>
        bookContext(
            workbookOf({
                columns,
                records: {
                    validation: {
                        list: { ranges: [[0, 0, 0, 0]], order: 'a0', rule: LIST_RULE },
                        box: { ranges: [[1, 0, 1, 0]], order: 'a1', rule: TICK_BOX },
                        number: { ranges: [[2, 0, 2, 0]], order: 'a2', rule: NUMBER_RULE },
                    },
                },
            }),
        );

    test('right-aligns the glyph and centres it vertically, whatever the cell alignment', () => {
        const box = cellTextBox(0, 0, 74, 20);
        expect(dropdownChevronRect(box)).toEqual({ x: 62, y: 6, size: 8 });
        expect(dropdownChevronRect({ left: 100, top: 40, width: 40, height: 30 })).toEqual({ x: 130, y: 51, size: 8 });
    });

    test('drops the glyph in a column too narrow to carry it', () => {
        const box = cellTextBox(0, 0, 74, 20);
        // The threshold is the glyph, its padding, and as much again clear to its left.
        expect(dropdownChevronRect({ ...box, width: 18 })).toEqual({ x: 8, y: 6, size: 8 });
        expect(dropdownChevronRect({ ...box, width: 17 })).toBeUndefined();
        expect(dropdownChevronRect({ ...box, width: 0 })).toBeUndefined();
    });

    test('only a press on the finger-sized box around the chevron counts', () => {
        const ctx = listContext();
        const box = textBoxOf(ctx, 0, 0);
        const chevron = dropdownChevronRect(box);
        if (!chevron) throw new Error('A1 is wide enough for a chevron');
        const right = chevron.x + chevron.size;
        expect(cellGlyphAt(ctx, right - 1, 9)).toBe('dropdown');
        expect(cellGlyphAt(ctx, right - DROPDOWN_CHEVRON_HIT_WIDTH, box.top)).toBe('dropdown');
        expect(cellGlyphAt(ctx, right, box.top + box.height - 1)).toBe('dropdown');
        // One pixel outside each edge that lies in the cell.
        expect(cellGlyphAt(ctx, right - DROPDOWN_CHEVRON_HIT_WIDTH - 1, 9)).toBeUndefined();
        expect(cellGlyphAt(ctx, right + 1, 9)).toBeUndefined();
        expect(cellGlyphAt(ctx, right - 1, box.top - 1)).toBeUndefined();
    });

    test('ignores every rule type that draws no chevron, and cells with no rule', () => {
        const ctx = listContext();
        const right = ctx.visibledatacolumn[0] - 3;
        expect(cellGlyphAt(ctx, right, ctx.visibledatarow[0] + 9)).toBeUndefined();
        expect(cellGlyphAt(ctx, right, ctx.visibledatarow[1] + 9)).toBeUndefined();
        expect(cellGlyphAt(ctx, ctx.visibledatacolumn[3] - 3, ctx.visibledatarow[2] + 9)).toBeUndefined();
    });

    test('a column too narrow to paint the chevron has nothing to press either', () => {
        const ctx = listContext([[[0, 0], { size: 18 }]]);
        const { left, width } = textBoxOf(ctx, 0, 0);
        expect(width).toBeLessThan(18);
        expect(cellGlyphAt(ctx, left + width - 1, 9)).toBeUndefined();
    });
});
