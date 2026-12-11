// The marks in a cell's own box that take a press: a list chevron opens its list and a tick box toggles, and both sit
// where the selection's drag handles have their hit targets. cellGlyphAt is the one question the grid's mousedown and
// hover paths ask before a handle gets its say. A corner mark, such as a comment's, takes no press. The painter places
// each glyph through the same rects, in canvas pixels, so what is drawn is what answers.

import type { CellAttrs } from '@workspace/lib/sheets/ops';
import { verticalAlign } from '../../engine/format';
import type { Context } from '../context';
import type { PixelRect } from '../types';
import { mergeBorder } from './cell';
import { cellPassesRule, getCellDataValidation } from './data-validation';
import { colLocation, rowLocation } from './location';

export type CellGlyph = 'dropdown' | 'checkbox';

// A square glyph inside a cell's text box. It sits at the same offset from the box in canvas and in sheet pixels.
export type CellGlyphRect = { x: number; y: number; size: number };

const CHECKBOX_SIZE = 10;
// The same padding the painter keeps inside a cell.
const CHECKBOX_PADDING = 2;

const DROPDOWN_CHEVRON_SIZE = 8;
const DROPDOWN_CHEVRON_PADDING = 2;
// The click target around the chevron is wide enough for a finger, as the filter button's is.
const DROPDOWN_CHEVRON_HIT_WIDTH = 20;
// The narrowest text box that still gets a chevron: the glyph, its padding, and as much again clear to its left. In a
// narrower cell the glyph would look like the cell's content, so it is left out, as Google Sheets does.
const DROPDOWN_CHEVRON_MIN_WIDTH = DROPDOWN_CHEVRON_SIZE * 2 + DROPDOWN_CHEVRON_PADDING;

// Which glyph that takes a press sits under a sheet-space point, if any. Only a press on the glyph counts, so a tick box
// can be selected, copied and filled without flipping. A cell that fails its tick box rule paints no box to press.
export function cellGlyphAt(ctx: Context, x: number, y: number): CellGlyph | undefined {
    let [rowPre, row, r] = rowLocation(y, ctx.visibledatarow);
    let [colPre, col, c] = colLocation(x, ctx.visibledatacolumn);
    const merged = mergeBorder(ctx, r, c);
    if (merged) {
        [rowPre, row, r] = merged.row;
        [colPre, col, c] = merged.column;
    }
    const rule = getCellDataValidation(ctx, r, c);
    // The painter's edges of the cell, in sheet pixels. It takes a column's edges as they are and a row's top a pixel
    // higher, and the canvas shows a sheet pixel one to the left and one up.
    const box = cellTextBox(colPre + 1, rowPre, col + 1, row + 1);

    if (rule?.type === 'dropdown') {
        const chevron = dropdownChevronRect(box);
        if (!chevron) return undefined;
        const right = chevron.x + chevron.size;
        const hit = x >= right - DROPDOWN_CHEVRON_HIT_WIDTH && x <= right && y >= box.top && y <= box.top + box.height;
        return hit ? 'dropdown' : undefined;
    }

    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (rule?.type !== 'checkbox' || !sheet) return undefined;
    if (!cellPassesRule(ctx, rule, sheet.scalar(r, c), sheet.display(r, c))) return undefined;
    const tickBox = checkboxRect(box, sheet.look(r, c));
    const hit = x >= tickBox.x && x < tickBox.x + tickBox.size && y >= tickBox.y && y < tickBox.y + tickBox.size;
    return hit ? 'checkbox' : undefined;
}

// The box a cell lays its text out in, from the painter's edges of the cell less the grid lines: one pixel at the top,
// two off the width and the height. A hit test passes the same edges in sheet pixels.
export function cellTextBox(left: number, top: number, right: number, bottom: number): PixelRect {
    return { left, top: top + 1, width: right - left - 2, height: bottom - top - 2 };
}

// A tick box sits where the cell's alignment puts it, as in Google Sheets: across, its own or else the center, as General
// alignment does not move it, and up and down as text sits, at the bottom without one.
export function checkboxRect(box: PixelRect, look: Readonly<CellAttrs>): CellGlyphRect {
    let x = box.left + (box.width - CHECKBOX_SIZE) / 2;
    if (look.ht === 1) {
        x = box.left + CHECKBOX_PADDING;
    } else if (look.ht === 2) {
        x = box.left + box.width - CHECKBOX_PADDING - CHECKBOX_SIZE;
    }

    let y = box.top + (box.height - CHECKBOX_SIZE) / 2;
    const vertical = verticalAlign(look);
    if (vertical === '1') {
        y = box.top + CHECKBOX_PADDING;
    } else if (vertical === '2') {
        y = box.top + box.height - CHECKBOX_PADDING - CHECKBOX_SIZE;
    }

    return { x, y, size: CHECKBOX_SIZE };
}

// A list rule's chevron is on every cell the rule covers, selected or not, so keyboard users and viewers see the
// list too. It sits right and centered whatever the cell's alignment: it marks the cell and is not its content.
export function dropdownChevronRect(box: PixelRect): CellGlyphRect | undefined {
    if (box.width < DROPDOWN_CHEVRON_MIN_WIDTH) return undefined;
    return {
        x: box.left + box.width - DROPDOWN_CHEVRON_PADDING - DROPDOWN_CHEVRON_SIZE,
        y: box.top + (box.height - DROPDOWN_CHEVRON_SIZE) / 2,
        size: DROPDOWN_CHEVRON_SIZE,
    };
}
