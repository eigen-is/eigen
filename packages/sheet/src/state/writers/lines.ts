// The writers of rows and columns: one line inserted beside the last selection, or that selection's lines deleted,
// each as one `lines` op. The worker renumbers the cells, so nothing shows before its post, and the selection stays on
// the lines it names: the new line where one was inserted before it, and what moved up where lines were deleted.

import type { Context } from '../context';
import type { Apply } from '../session';

// `rows` picks rows over columns, and `before` the side of the selection the new line stands on. It looks like the
// line before it, or like the one after it where it is the first.
export function insertLines(ctx: Context, apply: Apply, rows: boolean, before: boolean): void {
    const last = ctx.selections?.at(-1);
    if (!last) return;
    const [first, end] = rows ? last.row : last.column;
    const at = before ? first : end + 1;
    apply([
        {
            kind: 'lines',
            sheet: ctx.currentSheetId,
            rows,
            insert: true,
            spans: [[at, at]],
            like: at === 0 ? 'after' : 'before',
        },
    ]);
}

export function deleteLines(ctx: Context, apply: Apply, rows: boolean): void {
    const last = ctx.selections?.at(-1);
    if (!last) return;
    const [first, end] = rows ? last.row : last.column;
    apply([{ kind: 'lines', sheet: ctx.currentSheetId, rows, insert: false, spans: [[first, end]] }]);
}
