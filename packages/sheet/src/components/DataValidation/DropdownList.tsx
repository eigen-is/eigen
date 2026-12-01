// The list a drop-down validation rule offers, opened from the chevron the grid paints on the focus cell, with the
// items the cell holds ticked. No writer of a pick is built yet, so a pick says so. The menu hangs off a hidden anchor
// the hit test moves to the cell, and the selection overlay mounts it.

import {
    DropdownMenu,
    DropdownMenuCheckboxItem,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@workspace/ui/components/dropdown-menu';
import { useContext, useMemo } from 'react';
import { WorkbookContext } from '../../context';
import { getCellDataValidation, getDropdownList, notYet, scalarText } from '../../state';

export function DropdownList() {
    const { context, setContext } = useContext(WorkbookContext);
    const open = !!context.validationListOpen;

    const cellInfo = useMemo(() => {
        if (!open) return null;
        const last = context.selections?.at(-1);
        const row = last?.row_focus;
        const column = last?.column_focus;
        if (row == null || column == null) return null;
        const rule = getCellDataValidation(context, row, column);
        if (!rule) return null;
        const list = getDropdownList(context, rule.value1);
        const allowsSeveral = rule.type2 === 'true';
        const sheet = context.book.sheet(context.currentSheetId);
        const text = sheet ? scalarText(sheet, row, column) : '';
        const selected = text !== '' ? text.split(',') : [];
        return { list, allowsSeveral, selected };
    }, [open, context]);

    // The hint card hangs over the same corner of the cell and hides while this flag is set.
    const setOpen = (next: boolean) => {
        setContext((ctx) => {
            ctx.validationListOpen = next;
        });
    };

    const onSelect = () => setContext((ctx) => notYet(ctx, 'Picking from a list'));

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
                {cellInfo?.list.map((item, index) => {
                    const label = String(item);
                    if (cellInfo.allowsSeveral) {
                        return (
                            <DropdownMenuCheckboxItem
                                // biome-ignore lint/suspicious/noArrayIndexKey: dropdown values can repeat, position is the stable identity
                                key={index}
                                checked={cellInfo.selected.includes(label)}
                                onCheckedChange={onSelect}
                                onSelect={(e) => e.preventDefault()}
                            >
                                {label}
                            </DropdownMenuCheckboxItem>
                        );
                    }
                    return (
                        <DropdownMenuItem
                            // biome-ignore lint/suspicious/noArrayIndexKey: dropdown values can repeat, position is the stable identity
                            key={index}
                            onSelect={onSelect}
                        >
                            {label}
                        </DropdownMenuItem>
                    );
                })}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
