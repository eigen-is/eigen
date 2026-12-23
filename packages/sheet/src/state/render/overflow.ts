// Text-overflow geometry: which text cells spill across their empty neighbors, as in Google Sheets and Excel. The
// painter works the spans out once a pass, row by row, and asks of a cell whether text from another covers it.

import type { CellAttrs, Rect } from '@workspace/lib/sheets/ops';
import { covers, meets } from '@workspace/lib/sheets/rect';
import type { Sheet } from '../../engine/book/handle';
import { withRuleLook } from '../../engine/conditional-format';
import { horizontalAlign } from '../../engine/format';
import { cellPills } from '../modules/data-validation';
import { getCellTextInfo } from '../modules/text';
import { textPartsAt } from './cell-text';
import { colEndX, colStartX } from './geometry';
import type { CellOverflowItem, CellOverflowMap, RenderPass } from './types';

// How many columns past the view's edge a row looks for a text that spills in. A longer text from further out is not
// drawn in the view.
export const OVERFLOW_REACH_COLUMNS = 256;

// The window with the columns on both sides of it that a text may spill in from.
export function overflowReach([top, left, bottom, right]: Rect, lastColumn: number): Rect {
    return [
        top,
        Math.max(0, left - OVERFLOW_REACH_COLUMNS),
        bottom,
        Math.min(lastColumn, right + OVERFLOW_REACH_COLUMNS),
    ];
}

// The cells whose look a paint of the window reads: the window, the first cell of a merge that starts outside it, and
// on each side the columns that hold a text which may spill in.
export function paintedFrom(sheet: Sheet, window: Rect, lastColumn: number): Rect[] {
    const [top, left, bottom, right] = window;
    const rects: Rect[] = [window];
    const merges = sheet.mergesIn(overflowReach(window, lastColumn));
    for (const merge of merges) {
        const [r, c] = merge;
        if (meets(merge, window) && !covers(window, r, c)) rects.push([r, c, r, c]);
    }
    const before: number[] = [];
    const after: number[] = [];
    const isText = (r: number, c: number) => c >= 0 && typeof sheet.value(r, c) === 'string';
    for (let r = top; r <= Math.min(bottom, sheet.extent().lastRow); r += 1) {
        const [first, last] = besideView(sheet, mergesAcross(merges, r), r, left, right, lastColumn);
        if (isText(r, first)) before.push(first);
        if (isText(r, last)) after.push(last);
    }
    for (const columns of [before, after]) {
        if (columns.length > 0) rects.push([top, Math.min(...columns), bottom, Math.max(...columns)]);
    }
    return rects;
}

// The painter lays text out 2px in from its side of a box that gives up 2px to the grid line (cellTextBox), so text
// needs 4px more than its own width to show whole.
const TEXT_INSET = 4;

// The spans of the rows in view that have one, from the merges along the overflow's reach.
export function computeCellOverflowMap(
    pass: Pick<RenderPass, 'sheetCtx' | 'sheet' | 'validationAt' | 'ruledAt' | 'renderCtx'>,
    merges: readonly Rect[],
    colStart: number,
    colEnd: number,
    rowStart: number,
    rowEnd: number,
): CellOverflowMap {
    const { sheetCtx, sheet, validationAt, ruledAt, renderCtx } = pass;
    const map: CellOverflowMap = {};
    // A row past the last one that holds a cell has no source to spill.
    const last = Math.min(rowEnd, sheet.extent().lastRow);
    for (let r = rowStart; r <= last; r += 1) {
        const spans = rowOverflowSpans(
            sheet,
            mergesAcross(merges, r),
            r,
            sheetCtx.visibledatacolumn,
            colStart,
            colEnd,
            // A tick box shows a glyph and a pill stays in its cell, so neither spills.
            (c, look) => {
                const rule = validationAt(r, c);
                const parts = textPartsAt(sheet, r, c, withRuleLook(look, ruledAt(r, c)));
                if (rule?.type === 'tickBox' || (rule && cellPills(sheetCtx, rule, parts.display).length > 0)) return 0;
                return getCellTextInfo(parts, renderCtx, {})?.textWidthAll ?? 0;
            },
        );
        if (spans.length > 0) map[r] = spans;
    }
    return map;
}

// The spilling text across column c of row r: its source column, its span, and whether c is the last column of the
// span the view paints. Where two spans cross c, the first that ends there wins, else the last.
export function overflowAt(map: CellOverflowMap, r: number, c: number, colEnd: number) {
    const spans = map[r];
    if (!spans) return undefined;
    let found: (CellOverflowItem & { last: boolean }) | undefined;
    for (const { source, stc, edc } of spans) {
        if (c < stc || c > edc) continue;
        found = { source, stc, edc, last: c === edc || c === colEnd };
        if (found.last) break;
    }
    return found;
}

function mergesAcross(merges: readonly Rect[], r: number): Rect[] {
    return merges.filter(([top, , bottom]) => top <= r && r <= bottom);
}

// The first cell from `from` toward `to` that stops a spill along the row, or -1. A value of any kind stops one, a
// formula's empty result included, and so does one of `merges`; an empty text is no value.
function blocker(sheet: Sheet, merges: readonly Rect[], r: number, from: number, to: number): number {
    const step = to < from ? -1 : 1;
    let found = sheet.nextInRow(r, from, to);
    while (found >= 0 && sheet.value(r, found) === '' && !sheet.hasFormula(r, found)) {
        found = found === to ? -1 : sheet.nextInRow(r, found + step, to);
    }
    for (const [, left, , right] of merges) {
        const near = step > 0 ? Math.max(left, from) : Math.min(right, from);
        if (near < left || near > right || (to - near) * step < 0) continue;
        if (found < 0 || (found - near) * step > 0) found = near;
    }
    return found;
}

// The columns before and after the view, -1 for none, whose text can reach into it along the row: only the nearest
// value can, since it stops everything behind it.
function besideView(
    sheet: Sheet,
    merges: readonly Rect[],
    r: number,
    colStart: number,
    colEnd: number,
    lastColumn: number,
): readonly [before: number, after: number] {
    const [, first, , last] = overflowReach([r, colStart, r, colEnd], lastColumn);
    return [
        colStart > 0 ? blocker(sheet, merges, r, colStart - 1, first) : -1,
        colEnd < lastColumn ? blocker(sheet, merges, r, colEnd + 1, last) : -1,
    ];
}

// The columns one row's spilling text covers, from left to right by source, only the spans that reach the view.
// `merges` are the ones across the row.
function rowOverflowSpans(
    sheet: Sheet,
    merges: readonly Rect[],
    r: number,
    edges: number[],
    colStart: number,
    colEnd: number,
    textWidth: (c: number, look: Readonly<CellAttrs>) => number,
): CellOverflowItem[] {
    const lastColumn = edges.length - 1;
    const blocks = (c: number) => blocker(sheet, merges, r, c, c) >= 0;
    const spans: CellOverflowItem[] = [];

    const consider = (c: number) => {
        const value = sheet.value(r, c);
        if (typeof value !== 'string' || value === '' || sheet.column(c).hidden) return;
        if (merges.some(([, left, , right]) => left <= c && c <= right)) return;
        const look = sheet.look(r, c);
        // Text overflows unless set to clip ('0') or wrap ('2'), as in Google Sheets and Excel.
        if ((look.tb || '1') !== '1') return;
        const align = horizontalAlign(look, value);
        const spillsLeft = align !== '1' && c > 0 && !blocks(c - 1);
        const spillsRight = align !== '2' && c < lastColumn && !blocks(c + 1);
        if (!spillsLeft && !spillsRight) return;

        const start = colStartX(edges, c, 0);
        const end = colEndX(edges, c, 0);
        const width = textWidth(c, look);
        const extra = width + TEXT_INSET - (end - start);
        if (extra <= 0) return;

        const textStart = align === '1' ? start : align === '2' ? start - extra : start - extra / 2;
        const textEnd = align === '1' ? end + extra : align === '2' ? end : end + extra / 2;
        let stc = c;
        let edc = c;
        while (stc > 0 && textStart < colStartX(edges, stc, 0) && !blocks(stc - 1)) stc -= 1;
        while (edc < lastColumn && textEnd > colEndX(edges, edc, 0) && !blocks(edc + 1)) edc += 1;

        // The text is painted at the last column of its span, which must be one that shows.
        while (edc > c && sheet.column(edc).hidden) edc -= 1;

        if (stc < edc && stc <= colEnd && edc >= colStart) spans.push({ source: c, stc, edc });
    };

    const [before, after] = besideView(sheet, merges, r, colStart, colEnd, lastColumn);
    if (before >= 0) consider(before);
    for (
        let c = sheet.nextInRow(r, colStart, colEnd);
        c >= 0;
        c = c === colEnd ? -1 : sheet.nextInRow(r, c + 1, colEnd)
    ) {
        consider(c);
    }
    if (after >= 0) consider(after);

    return spans;
}
