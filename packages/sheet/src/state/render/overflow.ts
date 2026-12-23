// Text-overflow geometry: which text cells spill across their empty neighbors, as in Google Sheets and Excel. The
// painter works the spans out once a pass, row by row, and asks of a cell whether text from another covers it.

import type { CellAttrs, Rect } from '@workspace/lib/sheets/ops';
import type { Sheet } from '../../engine/book/handle';
import { withRuleLook } from '../../engine/conditional-format';
import { horizontalAlign } from '../../engine/format';
import { checkCF, conditionalStyles } from '../modules/condition-format';
import { cellPills } from '../modules/data-validation';
import { getCellTextInfo } from '../modules/text';
import { textPartsAt } from './cell-text';
import { colEndX, colStartX } from './geometry';
import type { CellOverflowItem, CellOverflowMap, RenderPass } from './types';

// How many columns past the view's edge a row looks for a text that spills in. A longer text from further out is not
// drawn in the view.
export const OVERFLOW_REACH_COLUMNS = 256;

// Where the cells a paint of the window reads may lie, those outside it included: along its rows as far as a text spills
// in from, and the first cell of each merge that shows in it.
export function paintedFrom(sheet: Sheet, window: Rect): Rect[] {
    const [top, left, bottom, right] = window;
    const anchors = sheet.mergesIn(window).map(([r, c]): Rect => [r, c, r, c]);
    return [[top, Math.max(0, left - OVERFLOW_REACH_COLUMNS), bottom, right + OVERFLOW_REACH_COLUMNS], ...anchors];
}

// The painter lays text out 2px in from its side of a box that gives up 2px to the grid line (cellTextBox), so text
// needs 4px more than its own width to show whole.
const TEXT_INSET = 4;

// The spans of the rows in view that have one, from the merges along the overflow's reach.
export function computeCellOverflowMap(
    pass: Pick<RenderPass, 'sheetCtx' | 'sheet' | 'validationAt' | 'renderCtx'>,
    merges: readonly Rect[],
    colStart: number,
    colEnd: number,
    rowStart: number,
    rowEnd: number,
): CellOverflowMap {
    const { sheetCtx, sheet, validationAt, renderCtx } = pass;
    const map: CellOverflowMap = {};
    // A row past the last one that holds a cell has no source to spill.
    const last = Math.min(rowEnd, sheet.extent().lastRow);
    for (let r = rowStart; r <= last; r += 1) {
        const spans = rowOverflowSpans(
            sheet,
            merges.filter(([top, , bottom]) => top <= r && r <= bottom),
            r,
            sheetCtx.visibledatacolumn,
            colStart,
            colEnd,
            // A tick box shows a glyph and a pill stays in its cell, so neither spills. The rules style the cells these
            // spans name only later, so a source asks for its rule look alone.
            (c, look) => {
                const rule = validationAt(r, c);
                const styles = conditionalStyles(sheetCtx, [[r, c, r, c]], undefined, sheetCtx.draftRule);
                const parts = textPartsAt(sheet, r, c, withRuleLook(look, checkCF(r, c, styles)));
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

// The columns one row's spilling text covers, from left to right by source, only the spans that reach the view. Past
// the view's edges only the first value can reach in, since it blocks everything behind it. `merges` are the ones
// across the row.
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
    // The first cell from `from` toward `to` that stops a spill, or -1. A value of any kind stops one, a space or a
    // formula's empty result included, and so does a merge; style doesn't. An empty text is no value.
    const blocker = (from: number, to: number) => {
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
    };
    const blocks = (c: number) => blocker(c, c) >= 0;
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

        if (stc < edc && stc <= colEnd && edc >= colStart) spans.push({ source: c, stc, edc });
    };

    if (colStart > 0) {
        const before = blocker(colStart - 1, Math.max(0, colStart - OVERFLOW_REACH_COLUMNS));
        if (before >= 0) consider(before);
    }
    for (
        let c = sheet.nextInRow(r, colStart, colEnd);
        c >= 0;
        c = c === colEnd ? -1 : sheet.nextInRow(r, c + 1, colEnd)
    ) {
        consider(c);
    }
    if (colEnd < lastColumn) {
        const after = blocker(colEnd + 1, Math.min(lastColumn, colEnd + OVERFLOW_REACH_COLUMNS));
        if (after >= 0) consider(after);
    }

    return spans;
}
