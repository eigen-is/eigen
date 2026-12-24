// The Insert menu of the sheet editor's menu bar, with items such as rows and columns beside the selection, a sheet, a
// chart from the selected range, an image or a comment through the host, and the Auto SUM functions. A host that
// can't insert an image or a comment, such as one without a media folder, gets no such row.

import {
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
} from '@workspace/ui/components/dropdown-menu';
import {
    ChartColumn,
    CheckSquare,
    Columns3,
    ImagePlus,
    Link,
    MessageSquare,
    MessageSquarePlus,
    Rows3,
    Sheet,
    Sigma,
} from 'lucide-react';
import { useContext } from 'react';
import { useWorkbook, WorkbookContext } from '../../context';
import { useDialog } from '../../hooks/useDialog';
import { activeCell, handleLink, hasComment } from '../../state';
import { autosum } from '../../state/writers/cells';
import { addSheet, saveEdit } from '../../state/writers/layout';
import { insertLines } from '../../state/writers/lines';
import { insertChart } from '../../state/writers/objects';
import { insertTickBox } from '../../state/writers/rules';
import { InsertFunctionDialog } from '../InsertFunctionDialog';

const AUTO_SUM_FUNCTIONS = [
    { formula: 'SUM', label: 'Sum (SUM)' },
    { formula: 'AVERAGE', label: 'Average' },
    { formula: 'COUNT', label: 'Count' },
    { formula: 'MAX', label: 'Max' },
    { formula: 'MIN', label: 'Min' },
] as const;

export function InsertMenu() {
    const { setContext, refs } = useContext(WorkbookContext);
    const { hooks } = refs;
    const { showDialog } = useDialog();

    const row = useWorkbook((c) => activeCell(c.selections)?.row);
    const column = useWorkbook((c) => activeCell(c.selections)?.column);
    const book = useWorkbook((c) => c.book);
    const currentSheetId = useWorkbook((c) => c.currentSheetId);
    const commentRow = row ?? 0;
    const commentColumn = column ?? 0;
    const commented = hasComment({ book, currentSheetId }, commentRow, commentColumn);

    const insert = (rows: boolean, before: boolean) => () =>
        setContext((ctx, apply) => insertLines(ctx, apply, rows, before));

    return (
        <>
            <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                    <Rows3 className="h-4 w-4" /> Row
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="sheet-mousedown-cancel">
                    <DropdownMenuItem disabled={row == null} onClick={insert(true, true)}>
                        Insert 1 row above
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={row == null} onClick={insert(true, false)}>
                        Insert 1 row below
                    </DropdownMenuItem>
                </DropdownMenuSubContent>
            </DropdownMenuSub>

            <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                    <Columns3 className="h-4 w-4" /> Column
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="sheet-mousedown-cancel">
                    <DropdownMenuItem disabled={column == null} onClick={insert(false, true)}>
                        Insert 1 column left
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={column == null} onClick={insert(false, false)}>
                        Insert 1 column right
                    </DropdownMenuItem>
                </DropdownMenuSubContent>
            </DropdownMenuSub>

            <DropdownMenuItem
                onClick={() => {
                    setContext(saveEdit);
                    setContext(addSheet);
                }}
            >
                <Sheet className="h-4 w-4" /> Sheet
            </DropdownMenuItem>

            <DropdownMenuSeparator />

            <DropdownMenuItem disabled={row == null} onClick={() => setContext(insertChart)}>
                <ChartColumn className="h-4 w-4" /> Chart
            </DropdownMenuItem>

            {hooks.current.onInsertImage && (
                <DropdownMenuItem onClick={() => hooks.current.onInsertImage?.()}>
                    <ImagePlus className="h-4 w-4" /> Image
                </DropdownMenuItem>
            )}

            <DropdownMenuSeparator />

            <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                    <Sigma className="h-4 w-4" /> Auto SUM
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="sheet-mousedown-cancel">
                    {AUTO_SUM_FUNCTIONS.map(({ formula, label }) => (
                        <DropdownMenuItem
                            key={formula}
                            onClick={() => setContext((ctx, apply) => autosum(ctx, apply, formula))}
                        >
                            {label}
                        </DropdownMenuItem>
                    ))}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={() => showDialog(<InsertFunctionDialog />)}>
                        More functions…
                    </DropdownMenuItem>
                </DropdownMenuSubContent>
            </DropdownMenuSub>

            <DropdownMenuItem onClick={() => setContext(handleLink)}>
                <Link className="h-4 w-4" /> Link
            </DropdownMenuItem>

            <DropdownMenuItem disabled={row == null} onClick={() => setContext(insertTickBox)}>
                <CheckSquare className="h-4 w-4" /> Tick box
            </DropdownMenuItem>

            <DropdownMenuSeparator />

            {commented
                ? hooks.current.commentLifecycle && (
                      <DropdownMenuItem
                          onClick={() => {
                              const { getCommentInfo, commentLifecycle } = hooks.current;
                              const card = getCommentInfo?.(commentRow, commentColumn)?.card;
                              if (card) commentLifecycle?.setOpenCardId(card.id);
                          }}
                      >
                          <MessageSquare className="h-4 w-4" /> View comment
                      </DropdownMenuItem>
                  )
                : hooks.current.onAddComment && (
                      <DropdownMenuItem onClick={() => hooks.current.onAddComment?.(commentRow, commentColumn)}>
                          <MessageSquarePlus className="h-4 w-4" /> Comment
                      </DropdownMenuItem>
                  )}
        </>
    );
}
