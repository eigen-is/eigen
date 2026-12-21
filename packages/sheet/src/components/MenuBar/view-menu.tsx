// The menu bar's View menu: freezing rows and columns at the selection, and showing a hidden sheet again. Each item
// is one writer's batch through the session door.

import {
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
} from '@workspace/ui/components/dropdown-menu';
import { EyeOff, Snowflake } from 'lucide-react';
import { useContext } from 'react';
import { useWorkbook, WorkbookContext } from '../../context';
import { freezeAtFocus, showSheet } from '../../state/writers/layout';

export function ViewMenu() {
    const { setContext } = useContext(WorkbookContext);
    const book = useWorkbook((c) => c.book);

    const freeze = (rows: boolean, columns: boolean) => () =>
        setContext((ctx, apply) => freezeAtFocus(ctx, apply, rows, columns));

    const hidden = book.sheets().filter(({ fields }) => fields.hide === 1);

    return (
        <>
            <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                    <Snowflake className="h-4 w-4" /> Freeze
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="sheet-mousedown-cancel">
                    <DropdownMenuItem onClick={freeze(false, false)}>Cancel freezing</DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={freeze(true, false)}>Freeze to current row</DropdownMenuItem>
                    <DropdownMenuItem onClick={freeze(false, true)}>Freeze to current column</DropdownMenuItem>
                    <DropdownMenuItem onClick={freeze(true, true)}>Freeze to current cell</DropdownMenuItem>
                </DropdownMenuSubContent>
            </DropdownMenuSub>

            {hidden.length > 0 && (
                <>
                    <DropdownMenuSeparator />
                    <DropdownMenuSub>
                        <DropdownMenuSubTrigger>
                            <EyeOff className="h-4 w-4" /> Hidden sheets
                        </DropdownMenuSubTrigger>
                        <DropdownMenuSubContent className="sheet-mousedown-cancel">
                            {hidden.map((sheet) => (
                                <DropdownMenuItem
                                    key={sheet.id}
                                    onClick={() =>
                                        setContext((draftCtx, apply) => showSheet(draftCtx, apply, sheet.id))
                                    }
                                >
                                    {sheet.fields.name}
                                </DropdownMenuItem>
                            ))}
                        </DropdownMenuSubContent>
                    </DropdownMenuSub>
                </>
            )}
        </>
    );
}
