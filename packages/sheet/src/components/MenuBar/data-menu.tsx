// The menu bar's Data menu: sorting the selection, a filter, data validation and splitting text into columns. Each
// item opens its dialog or calls its writer, and Data validation asks the host to open its rules panel.

import {
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
} from '@workspace/ui/components/dropdown-menu';
import { ArrowDownAZ, Columns2, Funnel, FunnelX, ShieldCheck } from 'lucide-react';
import { useContext } from 'react';
import { useWorkbook, WorkbookContext } from '../../context';
import { useDialog } from '../../hooks/useDialog';
import { clearFilter, createFilter, sortSelection } from '../../state/writers/data';
import { CustomSort } from '../CustomSort';
import { SplitColumn } from '../SplitColumn';

export function DataMenu() {
    const { getContext, setContext, refs } = useContext(WorkbookContext);
    const { showDialog } = useDialog();
    const { hooks } = refs;

    const filterActive = useWorkbook((c) => (c.book.sheet(c.currentSheetId)?.records('filter').size ?? 0) > 0);
    // A sort works on one selected range.
    const sortable = useWorkbook((c) => c.selections?.length === 1);
    const customSort = () => {
        const [selection] = getContext().selections ?? [];
        if (selection) showDialog(<CustomSort selection={selection} />);
    };

    return (
        <>
            <DropdownMenuSub>
                <DropdownMenuSubTrigger disabled={!sortable}>
                    <ArrowDownAZ className="h-4 w-4" /> Sort range
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="sheet-mousedown-cancel">
                    <DropdownMenuItem onClick={() => setContext((ctx, _, derive) => sortSelection(ctx, derive, true))}>
                        Ascending
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setContext((ctx, _, derive) => sortSelection(ctx, derive, false))}>
                        Descending
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={customSort}>Custom sort</DropdownMenuItem>
                </DropdownMenuSubContent>
            </DropdownMenuSub>

            <DropdownMenuSeparator />

            <DropdownMenuItem onClick={() => setContext(filterActive ? clearFilter : createFilter)}>
                {filterActive ? (
                    <>
                        <FunnelX className="h-4 w-4" /> Clear filter
                    </>
                ) : (
                    <>
                        <Funnel className="h-4 w-4" /> Create filter
                    </>
                )}
            </DropdownMenuItem>

            <DropdownMenuSeparator />

            {hooks.current.onOpenRules && (
                <DropdownMenuItem onClick={() => hooks.current.onOpenRules?.('validation')}>
                    <ShieldCheck className="h-4 w-4" /> Data validation
                </DropdownMenuItem>
            )}
            <DropdownMenuItem onClick={() => showDialog(<SplitColumn />)}>
                <Columns2 className="h-4 w-4" /> Split text
            </DropdownMenuItem>
        </>
    );
}
