// The menu bar's View menu: freezing rows and columns at the selection, and showing a hidden sheet again. No writer
// of either is built yet, so each row says so.

import {
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
} from '@workspace/ui/components/dropdown-menu';
import { EyeOff, Snowflake } from 'lucide-react';
import { useContext } from 'react';
import { WorkbookContext } from '../../context';
import { notYet } from '../../state';

export function ViewMenu() {
    const { context, setContext } = useContext(WorkbookContext);

    const freeze = () => setContext((ctx) => notYet(ctx, 'Freezing'));

    const hidden = context.book.sheets().filter(({ fields }) => fields.hide === 1);

    return (
        <>
            <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                    <Snowflake className="h-4 w-4" /> Freeze
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="sheet-mousedown-cancel">
                    <DropdownMenuItem onClick={freeze}>Cancel freezing</DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={freeze}>Freeze to current row</DropdownMenuItem>
                    <DropdownMenuItem onClick={freeze}>Freeze to current column</DropdownMenuItem>
                    <DropdownMenuItem onClick={freeze}>Freeze to current cell</DropdownMenuItem>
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
                                    onClick={() => setContext((draftCtx) => notYet(draftCtx, 'Showing a sheet'))}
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
