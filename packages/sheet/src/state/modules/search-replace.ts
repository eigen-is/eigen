// Find over the workbook. collectMatches lists every cell of the book whose shown value matches, sheet by sheet in tab
// order, and the highlight and reveal calls act on those matches, as Replace does through the text a cell matches by.
// The Workbook's imperative API exposes them to the shared find bar, the same bar Docs uses.

import { buildSearchRegex } from '@workspace/lib/doc-search';
import { columnIndexToLabel } from '@workspace/lib/sheets';
import type { DocSearchOptions } from '@workspace/lib/types/doc-search';
import type { Sheet } from '../../engine/book/handle';
import { numberText, parseCellInput, plainNumberText } from '../../engine/format';
import type { Context } from '../context';
import type { Apply } from '../session';
import type { SearchHighlight, SearchResult } from '../types';
import { byRow } from '../utils';
import { selectSheet } from '../writers/layout';
import { SECOND } from '../writers/series';
import { scalarText } from './cell';
import { lineEdges } from './location';
import { normalizeSelection } from './selection';

// The matching cells of the shown sheets, in tab order then row by row, one per cell as in Excel and Sheets. It changes
// nothing, as search() needs.
export function collectMatches(ctx: Context, query: string, opts: DocSearchOptions): SearchResult[] {
    const regex = buildSearchRegex(query, opts);
    if (regex == null) return [];

    const out: SearchResult[] = [];
    for (const sheet of ctx.book.sheets()) {
        if (sheet.fields.hide === 1) continue;
        const found: SearchResult[] = [];
        for (const { r, c } of sheet.values()) {
            const text = matchText(sheet, r, c);
            if (text === '') continue;
            // The search regex is global, so each test starts again from the text's first character.
            regex.lastIndex = 0;
            if (!regex.test(text)) continue;
            found.push({
                r,
                c,
                sheetId: sheet.id,
                sheetName: sheet.fields.name,
                cellPosition: `${columnIndexToLabel(c)}${r + 1}`,
                value: text,
            });
        }
        // A spread would pass every match as an argument, which overflows the stack on a sheet of many matches.
        for (const match of found.sort(byRow)) out.push(match);
    }
    return out;
}

// The text a cell matches by and a replace rewrites: a date, a boolean and a percent as it shows, any other number
// without its format and a text as it is.
export function matchText(sheet: Sheet, r: number, c: number): string {
    const value = sheet.value(r, c);
    const display = sheet.display(r, c);
    if (typeof value === 'boolean') return display;
    if (typeof value !== 'number') return scalarText(sheet, r, c);
    return sheet.date(r, c) !== null || display.includes('%') ? display : plainNumberText(value);
}

// From here on a number has more than the 15 digits it is sure to keep.
const LONG_NUMBER = 1e15;

// Whether a replace may rewrite the text a cell matches by. A number's must read back as that number, or the replace
// would lose what the cell holds. A date or time may be half a second off, as a fill leaves float noise in it.
export function rewritable(sheet: Sheet, r: number, c: number): boolean {
    const value = sheet.value(r, c);
    if (typeof value !== 'number') return true;
    if (Math.abs(value) >= LONG_NUMBER) return false;
    const { value: read } = parseCellInput(matchText(sheet, r, c), new Date().getFullYear());
    if (typeof read !== 'number') return false;
    return sheet.date(r, c) === null ? numberText(read) === numberText(value) : Math.abs(read - value) < SECOND / 2;
}

export function setSearchHighlights(ctx: Context, cells: SearchHighlight[]) {
    ctx.searchHighlights = cells;
    if (cells.length === 0) ctx.searchActive = null;
}

// Centers the cell, such as a match, so the floating find bar can't cover it. The scroll surface clamps the request, so
// a stale match out of range scrolls nowhere.
export function centerCellInView(ctx: Context, r: number, c: number) {
    const [rowTop, rowBottom] = lineEdges(r, ctx.visibledatarow);
    const [colLeft, colRight] = lineEdges(c, ctx.visibledatacolumn);
    if (rowBottom == null || colRight == null) return;
    ctx.scrollRequest = {
        top: Math.max(0, (rowTop + rowBottom) / 2 - ctx.cellmainHeight / 2),
        left: Math.max(0, (colLeft + colRight) / 2 - ctx.cellmainWidth / 2),
    };
}

// selectSheet lays the target sheet out first, so centerCellInView reads the right geometry.
export function revealSearchMatch(ctx: Context, apply: Apply, cell: SearchHighlight) {
    if (!selectSheet(ctx, apply, cell.sheetId)) return;
    ctx.selections = normalizeSelection(ctx, [{ row: [cell.r, cell.r], column: [cell.c, cell.c] }]);
    ctx.searchActive = cell;
    centerCellInView(ctx, cell.r, cell.c);
}
