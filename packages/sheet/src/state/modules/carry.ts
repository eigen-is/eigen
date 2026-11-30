// The lines a copy or a cut of cells takes: every row and column of its ranges, hidden ones too, as in Excel, except the
// rows an active filter hides, so the block closes up. A cut moves every cell of its range, so a row a filter hides
// refuses it, as does a merge a filter's row straddles, each with a notice.

import type { Context } from '../context';
import type { SingleRange } from '../types';

const FILTERED_MERGE_REFUSAL = 'Cannot copy merged cells a filter partly hides. Clear the filter first.';
const FILTERED_MOVE_REFUSAL = 'Cannot cut or move rows a filter hides. Clear the filter first.';

type CarriedLines = { sheetId: string; rows: readonly number[]; columns: readonly number[] };

// The rows and columns a carry takes, in order: hidden ones too, as in Excel, except the rows an active filter hides,
// so the block closes up. A merge can't close up, so one a filter's row straddles refuses the carry before any write.
export function carriedLines(ctx: Context, sheetId: string, ranges: readonly SingleRange[]): CarriedLines | undefined {
    const sheet = ctx.book.sheet(sheetId);
    if (!sheet) return undefined;
    const filtered = (row: number) => sheet.row(row).filtered === 1;
    // A merge the ranges touch with both rows the filter leaves out and rows it shows.
    const straddles = ranges.some(({ row, column }) =>
        sheet.mergesIn([row[0], column[0], row[1], column[1]]).some(([top, , bottom]) => {
            let out = 0;
            for (let r = top; r <= bottom; r += 1) if (filtered(r)) out += 1;
            return out > 0 && out < bottom - top + 1;
        }),
    );
    if (straddles) {
        ctx.warning = FILTERED_MERGE_REFUSAL;
        return undefined;
    }
    const rows = new Set<number>();
    const columns = new Set<number>();
    for (const { row, column } of ranges) {
        for (let r = row[0]; r <= row[1]; r += 1) {
            if (!filtered(r)) rows.add(r);
        }
        for (let c = column[0]; c <= column[1]; c += 1) columns.add(c);
    }
    return { sheetId, rows: [...rows], columns: [...columns] };
}

// The lines of a cut or a drag, which moves every cell of its range. A row a filter hides would land out of sight, or
// stay behind, so it refuses the move, with a notice.
export function movedLines(ctx: Context, sheetId: string, range: SingleRange): CarriedLines | undefined {
    const lines = carriedLines(ctx, sheetId, [range]);
    if (lines?.rows.length === range.row[1] - range.row[0] + 1) return lines;
    ctx.warning = FILTERED_MOVE_REFUSAL;
    return undefined;
}
