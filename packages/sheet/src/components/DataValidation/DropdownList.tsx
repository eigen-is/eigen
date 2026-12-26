// The list a drop-down validation rule offers, opened from the chevron the grid paints on the focus cell, with the
// items the cell holds ticked. A pick types the item into the cell and closes the list; a rule that allows several
// keeps it open and types the ticked items in the list's order. The menu hangs off a hidden anchor the hit test moves
// to the cell, and the selection overlay mounts it.

import {
    DropdownMenu,
    DropdownMenuCheckboxItem,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@workspace/ui/components/dropdown-menu';
import { useContext, useMemo } from 'react';
import { useWorkbook, WorkbookContext } from '../../context';
import type { Context } from '../../state';
import { activeCell, dropdownItems, getCellDataValidation, scalarText } from '../../state';
import { typeCell } from '../../state/writers/typing';

// The list the focus cell's rule offers, with the items the cell holds, or null without a rule there.
function listAt(ctx: Pick<Context, 'book' | 'currentSheetId' | 'selections'>) {
    const cell = activeCell(ctx.selections);
    const rule = cell && getCellDataValidation(ctx, cell.row, cell.column);
    if (!rule) return null;
    const { row, column } = cell;
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    // The item 7 in a 0.00 cell shows as 7.00, and May 2026 is held as a day number.
    const texts = sheet ? [sheet.display(row, column), scalarText(sheet, row, column)] : [];
    return {
        row,
        column,
        items: [...dropdownItems(ctx, rule).options.keys()],
        allowsSeveral: rule.type === 'list' && rule.several === 1,
        selected: texts.flatMap((text) => text.split(',')),
    };
}

export function DropdownList() {
    const { setContext } = useContext(WorkbookContext);
    const open = useWorkbook((c) => !!c.validationListOpen);
    // A closed list reads neither, so an arrow or an edit leaves its menu alone.
    const selections = useWorkbook((c) => (c.validationListOpen ? c.selections : undefined));
    const book = useWorkbook((c) => (c.validationListOpen ? c.book : undefined));
    const currentSheetId = useWorkbook((c) => c.currentSheetId);

    const list = useMemo(
        () => (book ? listAt({ book, currentSheetId, selections }) : null),
        [book, currentSheetId, selections],
    );

    // The hint card hangs over the same corner of the cell and hides while this flag is set.
    const setOpen = (next: boolean) => {
        setContext((ctx) => {
            ctx.validationListOpen = next;
        });
    };

    const pick = (item: string, ticked: boolean) =>
        setContext((ctx, apply) => {
            // Rows or columns that moved since the last render close the list in this same step, before the pick.
            const picked = ctx.validationListOpen ? listAt(ctx) : null;
            if (!picked) return;
            const { row, column, items, allowsSeveral, selected } = picked;
            const kept = new Set(selected.filter((held) => held !== item));
            if (ticked) kept.add(item);
            const typed = allowsSeveral ? items.filter((listed) => kept.has(listed)).join(',') : item;
            if (typeCell(ctx, apply, row, column, typed) && !allowsSeveral) ctx.validationListOpen = false;
        });

    return (
        <DropdownMenu open={open} onOpenChange={setOpen}>
            {/* The chevron is painted on the canvas, so Radix places the menu against this box, which
                placeListAnchor moves to the focus cell. */}
            <DropdownMenuTrigger asChild>
                <div id="sheet-validation-list-anchor" style={{ display: 'none' }} tabIndex={-1} aria-hidden="true" />
            </DropdownMenuTrigger>
            {/* React events bubble through the portal, and the class keeps a click on an item from selecting the cell
                under the menu. */}
            <DropdownMenuContent align="start" className="sheet-mousedown-cancel text-xs">
                {list?.items.map((item) => {
                    if (list.allowsSeveral) {
                        return (
                            <DropdownMenuCheckboxItem
                                key={item}
                                checked={list.selected.includes(item)}
                                onCheckedChange={(ticked) => pick(item, ticked === true)}
                                onSelect={(e) => e.preventDefault()}
                            >
                                {item}
                            </DropdownMenuCheckboxItem>
                        );
                    }
                    return (
                        <DropdownMenuItem key={item} onSelect={() => pick(item, true)}>
                            {item}
                        </DropdownMenuItem>
                    );
                })}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
