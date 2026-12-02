// The writers of rows and columns: one line inserted beside each selection, or the selections' lines deleted, each
// edit as one `lines` op. The worker renumbers the cells, so nothing shows before its post, and the selection stays on
// the lines it names: the new line where one was inserted before it, and what moved up where lines were deleted.

import type { Span } from '@workspace/lib/sheets/ops';
import { filteredRows, runsOutside } from '../../engine/book/block-ops';
import { joinedSpans } from '../../engine/book/line-runs';
import type { Context } from '../context';
import type { Apply } from '../session';
import type { Selection } from '../types';

// `rows` picks rows over columns, and `before` the side of each selection the new line stands on. The new lines look
// like the line before them, or like the one after where the first is the sheet's first.
export function insertLines(ctx: Context, apply: Apply, rows: boolean, before: boolean): void {
    // Each line inserted before a later one pushes it on by one.
    const spans = spansOf(ctx.selections ?? [], rows).map(([first, end], at): Span => {
        const line = (before ? first : end + 1) + at;
        return [line, line];
    });
    if (spans.length === 0) return;
    const like = spans[0][0] === 0 ? 'after' : 'before';
    apply([{ kind: 'lines', sheet: ctx.currentSheetId, rows, insert: true, spans, like }]);
}

// A row the filter leaves out stays, as every writer skips it, and one hidden by hand goes.
export function deleteLines(ctx: Context, apply: Apply, rows: boolean): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet) return;
    const out = rows ? filteredRows(sheet) : [];
    const spans = spansOf(ctx.selections ?? [], rows).flatMap(([first, end]) => runsOutside(first, end, out));
    if (spans.length > 0) apply([{ kind: 'lines', sheet: sheet.id, rows, insert: false, spans }]);
}

// The lines of these selections on one axis, in the one form a line op lists them.
export function spansOf(selections: readonly Selection[], rows: boolean): Span[] {
    return joinedSpans(selections.map(({ row, column }): Span => (rows ? [row[0], row[1]] : [column[0], column[1]])));
}
