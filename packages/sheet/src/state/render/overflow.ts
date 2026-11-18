// Text-overflow geometry: which text cells spill across their empty neighbours, as in Google Sheets and Excel. The
// painter works the spans out once a pass, row by row, and asks of a cell whether text from another covers it.

import type { Sheet } from '../../engine/book/handle';
import { horizontalAlign } from '../../engine/format';
import { getCellTextInfo } from '../modules/text';
import { textPartsAt } from './cell-text';
import { colEndX, colStartX } from './geometry';
import type { CellOverflowItem, CellOverflowMap, RenderPass } from './types';

// Bounds the per-row walk for a source scrolled out of view: 256 columns is wider than any text a cell shows.
export const OVERFLOW_REACH_COLUMNS = 256;

// The painter lays text out 2px in from its side of a box that gives up 2px to the grid line (cellTextBox), so text
// needs 4px more than its own width to show whole.
const TEXT_INSET = 4;

// The columns one row's spilling text covers, by source column, only the spans that reach the view. Past the view's
// edges only the first value can reach in, since it blocks everything behind it.
function rowOverflowSpans(
    sheet: Sheet,
    mergeAt: RenderPass['mergeAt'],
    r: number,
    edges: number[],
    colStart: number,
    colEnd: number,
    textWidth: (c: number) => number,
): Record<number, CellOverflowItem> | undefined {
    const lastColumn = edges.length - 1;
    // A value of any kind stops a spill, a space or a formula's empty result included, and so does a merge; style
    // doesn't. An empty text is no value.
    const blocks = (c: number) => {
        const value = sheet.value(r, c);
        return (value !== null && value !== '') || sheet.hasFormula(r, c) || mergeAt(r, c) !== undefined;
    };
    let spans: Record<number, CellOverflowItem> | undefined;

    const consider = (c: number) => {
        const value = sheet.value(r, c);
        if (typeof value !== 'string' || value === '' || mergeAt(r, c) || sheet.column(c).hidden) return;
        const look = sheet.look(r, c);
        // Text overflows unless set to clip ('0') or wrap ('2'), as in Google Sheets and Excel.
        if ((look.tb || '1') !== '1') return;
        const align = horizontalAlign(look, value);
        const spillsLeft = align !== '1' && c > 0 && !blocks(c - 1);
        const spillsRight = align !== '2' && c < lastColumn && !blocks(c + 1);
        if (!spillsLeft && !spillsRight) return;

        const start = colStartX(edges, c, 0);
        const end = colEndX(edges, c, 0);
        const width = textWidth(c);
        const extra = width + TEXT_INSET - (end - start);
        if (extra <= 0) return;

        const textStart = align === '1' ? start : align === '2' ? start - extra : start - extra / 2;
        const textEnd = align === '1' ? end + extra : align === '2' ? end : end + extra / 2;
        let stc = c;
        let edc = c;
        while (stc > 0 && textStart < colStartX(edges, stc, 0) && !blocks(stc - 1)) stc -= 1;
        while (edc < lastColumn && textEnd > colEndX(edges, edc, 0) && !blocks(edc + 1)) edc += 1;

        if (stc < edc && stc <= colEnd && edc >= colStart) {
            spans ??= {};
            spans[c] = { r, stc, edc };
        }
    };

    for (let c = Math.max(0, colStart - 1); c >= Math.max(0, colStart - OVERFLOW_REACH_COLUMNS); c -= 1) {
        if (blocks(c)) {
            consider(c);
            break;
        }
    }
    for (let c = colStart; c <= colEnd; c += 1) consider(c);
    for (let c = colEnd + 1; c <= Math.min(lastColumn, colEnd + OVERFLOW_REACH_COLUMNS); c += 1) {
        if (blocks(c)) {
            consider(c);
            break;
        }
    }

    return spans;
}

export function computeCellOverflowMap(
    pass: Pick<RenderPass, 'sheetCtx' | 'sheet' | 'mergeAt' | 'validationAt' | 'renderCtx'>,
    colStart: number,
    colEnd: number,
    rowStart: number,
    rowEnd: number,
): CellOverflowMap {
    const { sheetCtx, sheet, mergeAt, validationAt, renderCtx } = pass;
    const map: CellOverflowMap = {};
    for (let r = rowStart; r <= rowEnd; r += 1) {
        map[r] = rowOverflowSpans(
            sheet,
            mergeAt,
            r,
            sheetCtx.visibledatacolumn,
            colStart,
            colEnd,
            // A tick box shows a glyph; its label never spills.
            (c) =>
                validationAt(r, c)?.type === 'checkbox'
                    ? 0
                    : (getCellTextInfo(textPartsAt(sheet, r, c), renderCtx, {})?.textWidthAll ?? 0),
        );
    }
    return map;
}

export function overflowColIn(map: CellOverflowMap, r: number, c: number, colEnd: number) {
    let colIn = false;
    let colLast = false;
    let rowIndex: number | undefined;
    let colIndex: number | undefined;
    let stc: number | undefined;
    let edc: number | undefined;

    const row = map[r];
    if (row) {
        for (const ckey of Object.keys(row)) {
            const mapItem = row[Number(ckey)];
            if (c >= mapItem.stc && c <= mapItem.edc) {
                colIn = true;
                rowIndex = r;
                colIndex = Number(ckey);
                stc = mapItem.stc;
                edc = mapItem.edc;

                if (c === mapItem.edc || c === colEnd) {
                    colLast = true;
                    break;
                }
            }
        }
    }

    return {
        colIn,
        colLast,
        rowIndex,
        colIndex,
        stc,
        edc,
    };
}
