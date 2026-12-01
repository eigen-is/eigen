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
import { WorkbookContext } from '../../context';
import { useDialog } from '../../hooks/useDialog';
import { handleLink, hasComment, notYet } from '../../state';
import { autosum } from '../../state/writers/cells';
import { insertLines } from '../../state/writers/lines';
import { InsertFunctionDialog } from '../InsertFunctionDialog';

const AUTO_SUM_FUNCTIONS = [
    { formula: 'SUM', label: 'Sum (SUM)' },
    { formula: 'AVERAGE', label: 'Average' },
    { formula: 'COUNT', label: 'Count' },
    { formula: 'MAX', label: 'Max' },
    { formula: 'MIN', label: 'Min' },
] as const;

export function InsertMenu() {
    const { context, setContext, refs } = useContext(WorkbookContext);
    const { onInsertImage, onAddComment, commentLifecycle, getCommentInfo } = refs.hooks.current;
    const { showDialog } = useDialog();

    const selection = context.selections?.[0];
    const rowFocus = selection?.row_focus;
    const columnFocus = selection?.column_focus;

    const last = context.selections?.at(-1);
    const commentRow = last?.row_focus ?? last?.row[0] ?? 0;
    const commentColumn = last?.column_focus ?? last?.column[0] ?? 0;
    const commented = hasComment(context, commentRow, commentColumn);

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

            <DropdownMenuItem onClick={() => setContext((ctx) => notYet(ctx, 'Adding a sheet'))}>
                <Sheet className="h-4 w-4" /> Sheet
            </DropdownMenuItem>

            <DropdownMenuSeparator />

            <DropdownMenuItem
                disabled={selection == null}
                onClick={() => setContext((ctx) => notYet(ctx, 'Inserting a chart'))}
            >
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

            <DropdownMenuItem
                disabled={selection == null}
                onClick={() => setContext((ctx) => notYet(ctx, 'Inserting a tick box'))}
            >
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
