// The cell a format applies from: the focus cell of the last range selected, or its top-left cell without one. The
// custom format dialogs open on its format and value, and the format toolbar and menus show its look.

import type { CellAttrs } from '@workspace/lib/sheets/ops';
import { useContext } from 'react';
import { WorkbookContext } from '../../context';
import type { Literal } from '../../engine/book/handle';

export function useAnchorCell(): { look: Readonly<CellAttrs>; value: Literal | null } | null {
    const { context } = useContext(WorkbookContext);
    const selection = context.selections?.at(-1);
    const row = selection?.row_focus ?? selection?.row?.[0];
    const column = selection?.column_focus ?? selection?.column?.[0];
    const sheet = context.book.sheet(context.currentSheetId);
    if (row == null || column == null || !sheet) return null;
    return { look: sheet.look(row, column), value: sheet.value(row, column) };
}
