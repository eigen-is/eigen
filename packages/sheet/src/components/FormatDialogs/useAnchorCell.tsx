// The cell a format applies from, its look and its value, for the custom format dialogs, which open on them. A part
// that shows only the look, such as the Format menu, reads anchorLook instead, so a new value renders nothing there.

import type { CellAttrs } from '@workspace/lib/sheets/ops';
import { useWorkbook } from '../../context';
import type { Literal } from '../../engine/book/handle';
import { anchorCell, anchorLook } from '../../state';

// The book hands out one look object while a cell's look is unchanged, and one value while its value is, so a reader
// renders again only when the anchor cell's look or value does.
export function useAnchorCell(): { look: Readonly<CellAttrs>; value: Literal | null } | null {
    const look = useWorkbook(anchorLook);
    const value = useWorkbook((ctx) => anchorCell(ctx, (sheet, row, column) => sheet.value(row, column)));
    return look === null ? null : { look, value };
}
