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
import { dropdownItems, getCellDataValidation, scalarText } from '../../state';
import { typeCell } from '../../state/writers/typing';

export function DropdownList() {
    const { setContext } = useContext(WorkbookContext);
    const open = useWorkbook((c) => !!c.validationListOpen);
    // A closed list reads neither, so an arrow or an edit leaves its menu alone.
    const selections = useWorkbook((c) => (c.validationListOpen ? c.selections : undefined));
    const book = useWorkbook((c) => (c.validationListOpen ? c.book : undefined));
    const currentSheetId = useWorkbook((c) => c.currentSheetId);

    const cellInfo = useMemo(() => {
        if (!book) return null;
        const last = selections?.at(-1);
        const row = last?.row_focus;
        const column = last?.column_focus;
        if (row == null || column == null) return null;
        const rule = getCellDataValidation({ book, currentSheetId }, row, column);
        if (!rule) return null;
        const list = [...dropdownItems({ book }, rule).options.keys()];
        const allowsSeveral = rule.type === 'list' && rule.several === 1;
        const sheet = book.sheet(currentSheetId);
        // The item 7 in a 0.00 cell shows as 7.00, and May 2026 is held as a day number.
        const texts = sheet ? [sheet.display(row, column), scalarText(sheet, row, column)] : [];
        const selected = texts.flatMap((text) => text.split(','));
        return { row, column, list, allowsSeveral, selected };
    }, [book, currentSheetId, selections]);

    // The hint card hangs over the same corner of the cell and hides while this flag is set.
    const setOpen = (next: boolean) => {
        setContext((ctx) => {
            ctx.validationListOpen = next;
        });
    };

    const pick = (item: string, ticked: boolean) =>
        setContext((ctx, apply) => {
            if (!cellInfo) return;
            const { row, column, list, allowsSeveral, selected } = cellInfo;
            const kept = new Set(selected.filter((held) => held !== item));
            if (ticked) kept.add(item);
            const typed = allowsSeveral ? list.filter((listed) => kept.has(listed)).join(',') : item;
            if (typeCell(ctx, apply, row, column, typed) && !allowsSeveral) ctx.validationListOpen = false;
        });

    return (
        <DropdownMenu open={open} onOpenChange={setOpen}>
            {/* The chevron is painted on the canvas, so Radix places the menu against this box, which cellFocus moves
                to the focus cell. */}
            <DropdownMenuTrigger asChild>
                <div id="sheet-validation-list-anchor" style={{ display: 'none' }} tabIndex={-1} aria-hidden="true" />
            </DropdownMenuTrigger>
            {/* React events bubble through the portal, and the class keeps a click on an item from selecting the cell
                under the menu. */}
            <DropdownMenuContent align="start" className="sheet-mousedown-cancel text-xs">
                {cellInfo?.list.map((item) => {
                    if (cellInfo.allowsSeveral) {
                        return (
                            <DropdownMenuCheckboxItem
                                key={item}
                                checked={cellInfo.selected.includes(item)}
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
