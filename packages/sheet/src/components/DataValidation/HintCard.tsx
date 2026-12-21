// The data-validation card beside the focus cell: the prompt a validated cell carries, or the reason the value in it
// was refused. It renders from the focus cell, so arrowing onto a cell shows it and arrowing away clears it. A popover
// anchored on the cell holds it under the cell, and flips or shifts it to stay inside the grid. The selection overlay
// mounts it, and getValidationHint says what it shows and where.

import { Popover, PopoverContent } from '@workspace/ui/components/popover';
import { cn } from '@workspace/ui/lib/utils';
import { useContext, useMemo } from 'react';
import { useWorkbook, WorkbookContext } from '../../context';
import { getValidationHint } from '../../state';
import { CellAnchor } from '../SheetOverlay/cell-anchor';

export function ValidationHintCard() {
    const { refs } = useContext(WorkbookContext);
    const listOpen = useWorkbook((c) => c.validationListOpen);
    const selections = useWorkbook((c) => c.selections);
    const book = useWorkbook((c) => c.book);
    const currentSheetId = useWorkbook((c) => c.currentSheetId);
    const visibledatarow = useWorkbook((c) => c.visibledatarow);
    const visibledatacolumn = useWorkbook((c) => c.visibledatacolumn);

    const hint = useMemo(() => {
        // The open list hangs over the same corner the card does.
        if (listOpen) return undefined;
        const last = selections?.at(-1);
        const row = last?.row_focus;
        const column = last?.column_focus;
        if (row == null || column == null) return undefined;
        return getValidationHint({ book, currentSheetId, visibledatarow, visibledatacolumn }, row, column);
    }, [listOpen, selections, book, currentSheetId, visibledatarow, visibledatacolumn]);

    if (!hint) return null;

    return (
        // Radix places the card again only for a new anchor element, so each cell gets its own.
        <Popover key={`${hint.position.left}_${hint.position.top}`} open>
            <CellAnchor {...hint.position} />
            <PopoverContent
                // A press on the card bubbles through React into the grid, and the class keeps it from reselecting.
                className={cn(
                    'sheet-mousedown-cancel w-max max-w-64 cursor-default select-none px-2.5 py-1.5',
                    'text-xs leading-relaxed',
                    hint.kind === 'invalid' && 'border-destructive/50',
                )}
                // Announced when the selection lands on the cell, so the explanation reaches a screen-reader user as
                // well as a sighted one.
                role="status"
                side="bottom"
                align="start"
                sideOffset={0}
                collisionBoundary={refs.cellArea.current}
                hideWhenDetached
                onOpenAutoFocus={(event) => event.preventDefault()}
                onCloseAutoFocus={(event) => event.preventDefault()}
            >
                {hint.kind === 'invalid' && <span className="font-medium text-destructive">{'Invalid: '}</span>}
                {hint.text}
            </PopoverContent>
        </Popover>
    );
}
