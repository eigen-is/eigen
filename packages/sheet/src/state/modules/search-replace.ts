// Find and replace over the workbook. collectMatches lists every cell whose shown value matches, sheet by sheet in
// tab order, and the highlight, reveal and replace calls act on those matches. The Workbook's imperative API exposes
// them to the shared find bar, the same bar Docs uses.

import { isDateFormat } from '@workspace/formula/format';
import { applyPreserveCase, buildSearchRegex } from '@workspace/lib/doc-search';
import { columnIndexToLabel } from '@workspace/lib/sheets';
import type { DocSearchOptions } from '@workspace/lib/types/doc-search';
import { valueShowEs } from '../../engine/format';
import type { Context } from '../context';
import { getFlowdata } from '../context';
import type { FormulaCell, SearchHighlight, SearchResult } from '../types';
import { setCellValue as setCellValueInternal, textAt } from './cell';
import { execFunctionGroup } from './formula-exec';
import { normalizeSelection } from './selection';
import { changeSheet } from './sheet';

function cellText(r: number, c: number, flowdata: NonNullable<ReturnType<typeof getFlowdata>>): string {
    const shown = valueShowEs(r, c, flowdata);
    if (shown == null || shown === '') return '';
    return String(shown);
}

function matches(value: string, regex: RegExp): boolean {
    regex.lastIndex = 0; // buildSearchRegex is global — reset before each membership test
    return regex.test(value);
}

// PURE: scan every non-hidden sheet (tab order, row-major) for cells whose value matches as a person would type it:
// a date, a boolean and a percent as they show, any other value as it is. No ctx mutation — this drives the
// side-effect-free contract search(); highlight and reveal are the side-effecting calls. Match unit = cell (the
// Excel/Sheets convention).
export function collectMatches(ctx: Context, query: string, opts: DocSearchOptions): SearchResult[] {
    const regex = buildSearchRegex(query, opts);
    if (regex == null) return [];

    const out: SearchResult[] = [];
    for (const sheet of ctx.book.sheets()) {
        if (sheet.fields.hide === 1) continue;
        const found: SearchResult[] = [];
        for (const { r, c } of sheet.values()) {
            const value = sheet.value(r, c);
            const shown = sheet.display(r, c);
            const typed =
                typeof value === 'boolean' ||
                (typeof value === 'number' && (isDateFormat(sheet.look(r, c).fa ?? 'General') || shown.includes('%')));
            const text = typed ? shown : textAt(sheet, r, c);
            if (text === '' || !matches(text, regex)) continue;
            found.push({
                r,
                c,
                sheetId: sheet.id,
                sheetName: sheet.fields.name,
                cellPosition: `${columnIndexToLabel(c)}${r + 1}`,
                value: text,
            });
        }
        out.push(...found.sort((a, b) => a.r - b.r || a.c - b.c));
    }
    return out;
}

export function setSearchHighlights(ctx: Context, cells: SearchHighlight[]) {
    ctx.searchHighlights = cells;
    if (cells.length === 0) ctx.searchActive = null;
}

// Center the match in the viewport (amendment 11) so the floating find bar can't cover it. The
// native scroll surface clamps the request, so out-of-range coordinates from a stale id no-op
// instead of throwing (contract rule 2).
function centerCellInView(ctx: Context, r: number, c: number) {
    const rowBottom = ctx.visibledatarow[r];
    const colRight = ctx.visibledatacolumn[c];
    if (rowBottom == null || colRight == null) return;
    const rowTop = r - 1 < 0 ? 0 : ctx.visibledatarow[r - 1];
    const colLeft = c - 1 < 0 ? 0 : ctx.visibledatacolumn[c - 1];
    ctx.scrollRequest = {
        top: Math.max(0, (rowTop + rowBottom) / 2 - ctx.cellmainHeight / 2),
        left: Math.max(0, (colLeft + colRight) / 2 - ctx.cellmainWidth / 2),
    };
}

// changeSheet derives the target sheet's geometry first, so centerCellInView reads the right one.
export function revealSearchMatch(ctx: Context, cell: SearchHighlight) {
    if (cell.sheetId !== ctx.currentSheetId) {
        changeSheet(ctx, cell.sheetId);
        if (ctx.currentSheetId !== cell.sheetId) return; // switch vetoed/invalid
    }
    ctx.selections = normalizeSelection(ctx, [{ row: [cell.r, cell.r], column: [cell.c, cell.c] }]);
    ctx.searchActive = cell;
    centerCellInView(ctx, cell.r, cell.c);
}

// Rewrites every occurrence of the query in one cell via the recalc path, and returns whether it did.
// A formula cell is left alone, as in Excel and Google Sheets, and so is a value a peer changed since the search.
function replaceInCell(
    ctx: Context,
    cell: SearchHighlight,
    regex: RegExp,
    replacement: string,
    preserveCase: boolean,
): boolean {
    const flowdata = getFlowdata(ctx, cell.sheetId);
    if (!flowdata) return false;
    const cellData = flowdata[cell.r]?.[cell.c];
    if (cellData == null || cellData.f != null) return false;

    const oldText = cellText(cell.r, cell.c, flowdata);
    regex.lastIndex = 0;
    // Function-form replacement suppresses $1/$& expansion — literal, one semantic across surfaces.
    const newText = oldText.replace(regex, (m) => (preserveCase ? applyPreserveCase(m, replacement) : replacement));
    if (newText === oldText) return false;

    setCellValueInternal(ctx, cell.r, cell.c, flowdata, newText);
    return true;
}

// Rewrite the one targeted cell (every occurrence within it — the cell is the atomic unit), then recompute its
// dependents. Returns whether it changed anything.
export function replaceSearchMatch(
    ctx: Context,
    cell: SearchHighlight,
    query: string,
    replacement: string,
    opts: DocSearchOptions,
    preserveCase: boolean,
): boolean {
    const regex = buildSearchRegex(query, opts);
    if (regex == null) return false;
    const changed = replaceInCell(ctx, cell, regex, replacement, preserveCase);
    if (changed) execFunctionGroup(ctx, [{ r: cell.r, c: cell.c, id: cell.sheetId }]);
    return changed;
}

// Replace across every matching cell in one pass (one setContext recipe = one undo when driven from
// the Workbook API), skipping formula cells. Returns the count of cells actually rewritten.
export function replaceAllMatches(
    ctx: Context,
    query: string,
    replacement: string,
    opts: DocSearchOptions,
    preserveCase: boolean,
): number {
    const regex = buildSearchRegex(query, opts);
    if (regex == null) return 0;
    const replaced: FormulaCell[] = [];
    for (const { sheetId, r, c } of collectMatches(ctx, query, opts)) {
        if (replaceInCell(ctx, { sheetId, r, c }, regex, replacement, preserveCase))
            replaced.push({ r, c, id: sheetId });
    }
    execFunctionGroup(ctx, replaced);
    return replaced.length;
}
