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
import { handleLink, hasComment } from '../../state';
import { autosum } from '../../state/writers/cells';
import { addSheet } from '../../state/writers/layout';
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
    const { onInsertImage, onAddComment, commentLifecycle, getCommentInfo } = refs.hooks.current;
    const { showDialog } = useDialog();

    const selected = useWorkbook((c) => c.selections?.[0] != null);
    const rowFocus = useWorkbook((c) => c.selections?.[0]?.row_focus);
    const columnFocus = useWorkbook((c) => c.selections?.[0]?.column_focus);

    const commentRow = useWorkbook((c) => {
        const last = c.selections?.at(-1);
        return last?.row_focus ?? last?.row[0] ?? 0;
    });
    const commentColumn = useWorkbook((c) => {
        const last = c.selections?.at(-1);
        return last?.column_focus ?? last?.column[0] ?? 0;
    });
    const book = useWorkbook((c) => c.book);
    const currentSheetId = useWorkbook((c) => c.currentSheetId);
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
                    <DropdownMenuItem disabled={rowFocus == null} onClick={insert(true, true)}>
                        Insert 1 row above
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={rowFocus == null} onClick={insert(true, false)}>
                        Insert 1 row below
                    </DropdownMenuItem>
                </DropdownMenuSubContent>
            </DropdownMenuSub>

            <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                    <Columns3 className="h-4 w-4" /> Column
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="sheet-mousedown-cancel">
                    <DropdownMenuItem disabled={columnFocus == null} onClick={insert(false, true)}>
                        Insert 1 column left
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={columnFocus == null} onClick={insert(false, false)}>
                        Insert 1 column right
                    </DropdownMenuItem>
                </DropdownMenuSubContent>
            </DropdownMenuSub>

            <DropdownMenuItem onClick={() => setContext(addSheet)}>
                <Sheet className="h-4 w-4" /> Sheet
            </DropdownMenuItem>

            <DropdownMenuSeparator />

            <DropdownMenuItem disabled={!selected} onClick={() => setContext(insertChart)}>
                <ChartColumn className="h-4 w-4" /> Chart
            </DropdownMenuItem>

            {onInsertImage && (
                <DropdownMenuItem onClick={onInsertImage}>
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

            <DropdownMenuItem disabled={!selected} onClick={() => setContext(insertTickBox)}>
                <CheckSquare className="h-4 w-4" /> Tick box
            </DropdownMenuItem>

            <DropdownMenuSeparator />

            {commented
                ? commentLifecycle && (
                      <DropdownMenuItem
                          onClick={() => {
                              const card = getCommentInfo?.(commentRow, commentColumn)?.card;
                              if (card) commentLifecycle.setOpenCardId(card.id);
                          }}
                      >
                          <MessageSquare className="h-4 w-4" /> View comment
                      </DropdownMenuItem>
                  )
                : onAddComment && (
                      <DropdownMenuItem onClick={() => onAddComment(commentRow, commentColumn)}>
                          <MessageSquarePlus className="h-4 w-4" /> Comment
                      </DropdownMenuItem>
                  )}
        </>
    );
}
