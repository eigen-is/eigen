// Which rows of the grid a change of cells makes the painter draw again, for a frame that keeps the rest of its pixels.
// A changed cell means its whole row, as text spills along it. Rows that show a changed cell from elsewhere come with
// it: the ranges of a rule that counts the cell, the cells of a list that offers it and the rows of its merge. The
// frame asks once per draw, over all that changed since the last one.

import type { Rect, Span } from '@workspace/lib/sheets/ops';
import { meets } from '@workspace/lib/sheets/rect';
import { joinedSpans } from '../../engine/book/line-runs';
import type { ChangedCells } from '../../engine/book/value-view';
import { countsRanges } from '../../engine/conditional-format';
import { mainVisibleRange } from './geometry';
import type { Painted } from './types';

// How far a row's thickest border reaches into the rows beside it, in CSS pixels.
const BORDER_REACH = 2;

// The rows whose cells may look different after the change, wherever they lie on the sheet.
export function changedRows(ctx: Painted, changed: ChangedCells): Span[] {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet || changed.length === 0) return [];
    const reads = (id: string, ranges: readonly Rect[]) =>
        changed.some(([at, rect]) => at === id && ranges.some((range) => meets(range, rect)));
    const stale: Rect[] = changed.flatMap(([id, rect]) => (id === sheet.id ? [rect] : []));
    for (const rule of sheet.records('conditionalFormat').values()) {
        if (countsRanges(rule) && reads(sheet.id, rule.ranges)) stale.push(...rule.ranges);
    }
    for (const { rule, ranges } of sheet.records('validation').values()) {
        if (rule.type !== 'list' || !('source' in rule) || !rule.source) continue;
        if (reads(rule.source.sheet, [rule.source.rect])) stale.push(...ranges);
    }
    return joinedSpans(stale.map(rowsOf));
}

// The rows to draw again in a pane that shows `height` pixels of the sheet from `top`: the changed ones and the rows
// their borders reach into, each with all of its merge, so no box to repaint cuts through a text.
export function staleRows(ctx: Painted, changed: readonly Span[], top: number, height: number): Span[] {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    const { visibledatarow: edges, visibledatacolumn } = ctx;
    if (!sheet || changed.length === 0) return [];
    const { start, end } = mainVisibleRange(edges, top, height);
    const merges = sheet.mergesIn([start, 0, end, visibledatacolumn.length - 1]).map(rowsOf);
    const beside = ([first, last]: Span): Span => {
        const y0 = (edges[first - 1] ?? 0) - BORDER_REACH;
        const y1 = edges[Math.min(last, edges.length - 1)] + BORDER_REACH;
        const rows = mainVisibleRange(edges, y0, y1 - y0);
        return [rows.start, rows.end];
    };
    const inGrid = withMerges(changed, merges).filter(([first]) => first < edges.length);
    return withMerges(inGrid.map(beside), merges).filter(([first, last]) => first <= end && last >= start);
}

function rowsOf([top, , bottom]: Rect): Span {
    return [top, bottom];
}

// The spans grown over every merge they meet, and over the ones those meet.
function withMerges(spans: readonly Span[], merges: readonly Span[]): Span[] {
    const grown = joinedSpans(spans);
    const cut = merges.filter(([top, bottom]) =>
        grown.some(([first, last]) => top <= last && first <= bottom && (top < first || last < bottom)),
    );
    return cut.length === 0 ? grown : withMerges([...grown, ...cut], merges);
}
