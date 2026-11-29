// The box left of the formula bar that names the selection, such as A1, B2:C5 or a selected merge by its first cell.
// The formula bar renders it, lined up with the row header below it, and it updates with the selection. It only
// shows the name: it takes no focus, so the keys stay with the grid.

import { SHEET_ROW_HEADER_WIDTH } from '@workspace/lib/sheets';
import { useContext, useMemo } from 'react';
import { WorkbookContext } from '../../context';
import type { Context } from '../../state';
import { getRangetxt } from '../../state';

export function NameBox() {
    const { context } = useContext(WorkbookContext);

    // biome-ignore lint/correctness/useExhaustiveDependencies: depending on the full context object would re-compute on every change; a merge changes the book
    const rangeText = useMemo(() => selectionName(context), [context.book, context.currentSheetId, context.selections]);

    return (
        // A press here would move the focus off the grid, which holds it for the keys.
        <div
            className="border-r border-border text-xs flex items-center"
            style={{ minWidth: SHEET_ROW_HEADER_WIDTH }}
            onMouseDown={(e) => e.preventDefault()}
        >
            <div className="w-full text-center px-2 whitespace-nowrap overflow-hidden" dir="ltr">
                {rangeText}
            </div>
        </div>
    );
}

// The last selection's name: a selection that is one merge is named by its first cell, as one cell is, a wider one by
// its range. The screen reader's line names it so too.
export function selectionName(context: Context): string {
    const last = context.selections?.at(-1);
    if (!(last && last.row_focus != null && last.column_focus != null)) return '';
    const { row, column } = last;
    const merge = context.book.sheet(context.currentSheetId)?.merge(last.row_focus, last.column_focus);
    const oneMerge = merge?.join() === [row[0], column[0], row[1], column[1]].join();
    const named = merge && oneMerge ? { row: [merge[0], merge[0]], column: [merge[1], merge[1]] } : last;
    return getRangetxt(context, context.currentSheetId, named);
}
