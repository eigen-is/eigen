// The grid's right-click menu, with items for a cell, a row header, a column header or the select-all corner, such as
// the clipboard, inserting and deleting rows and columns, hiding, sorting and filters. useSheetContextMenu selects what
// was clicked and opens the menu for one area, on a right click or a long press on touch; while a field picks a range
// it only selects. A read-only grid opens it too, with only the rows that write nothing.

import { pasteFromClipboard } from '@workspace/lib/clipboard';
import { CommentLifecycleMenuItems } from '@workspace/ui/components/comments';
import type { MenuSectionsProps } from '@workspace/ui/components/context-menu';
import {
    ClipboardMenuItems,
    ContextMenuAnchor,
    MenuSections,
    useContextMenu,
} from '@workspace/ui/components/context-menu';
import { DropdownMenuItem, DropdownMenuSeparator } from '@workspace/ui/components/dropdown-menu';
import { handFocusReturnTo } from '@workspace/ui/hooks/use-focus-return';
import {
    ArrowDownAZ,
    ArrowDownZA,
    Eye,
    EyeOff,
    Filter,
    Image as ImageIcon,
    Link,
    MoveHorizontal,
    MoveVertical,
    Plus,
    SquareCheck,
    Trash2,
    X,
} from 'lucide-react';
import type React from 'react';
import { useCallback, useContext } from 'react';
import { useWorkbook, WorkbookContext } from '../../context';
import { useCellEditorRefocus } from '../../hooks/useCellEditorRefocus';
import { useDialog } from '../../hooks/useDialog';
import type { Axis, ContextMenuPoint, SheetMenuArea } from '../../state';
import {
    activeCell,
    endEditForMenu,
    flushPendingCopy,
    handleContextMenu,
    handleCopy,
    handleCut,
    handleLink,
    hasComment,
    restoreEditorSelection,
} from '../../state';
import { clearCells } from '../../state/writers/cells';
import { createFilter, sortSelection } from '../../state/writers/data';
import { hideLines, showLines } from '../../state/writers/layout';
import { deleteLines, insertLines } from '../../state/writers/lines';
import { insertTickBox } from '../../state/writers/rules';
import { saveEditThen } from '../../state/writers/typing';
import { ResizeDialog } from '../ResizeDialog';

// One menu per area, reused for every right click in it. The onContextMenu it returns selects what was clicked and
// opens the shared ContextMenuAnchor at the pointer.
export function useSheetContextMenu(area: SheetMenuArea): {
    onContextMenu: (e: React.MouseEvent) => void;
    openAtPoint: (x: number, y: number) => void;
    anchor: React.ReactNode;
} {
    const { getContext, setContext, refs } = useContext(WorkbookContext);
    const contextMenu = useContextMenu<boolean>();
    const refocusCellEditor = useCellEditorRefocus();
    const openMenu = contextMenu.handleContextMenu;
    const openMenuAt = contextMenu.openAt;

    const select = useCallback(
        (point: ContextMenuPoint) =>
            setContext((d) => {
                const cellArea = refs.cellArea.current;
                if (cellArea) handleContextMenu(d, point, cellArea, area);
            }),
        [setContext, refs.cellArea, area],
    );

    const onContextMenu = useCallback(
        (e: React.MouseEvent) => {
            const input = refs.cellInput.current;
            const inEditor = e.target instanceof Node && input?.contains(e.target);
            // The press kept the edit open, and a menu would act on its cell. WebKit moves the caret on the way here.
            if (input && !inEditor && getContext().editingCellPosition.length > 0) {
                e.preventDefault();
                restoreEditorSelection(input);
                return;
            }
            select(e.nativeEvent);
            if (getContext().pickingRange) e.preventDefault();
            else openMenu(e, true);
        },
        [getContext, select, openMenu, refs.cellInput],
    );

    // A long press on touch selects and opens the same way, at a point on screen.
    const openAtPoint = useCallback(
        (x: number, y: number) => {
            let ended = false;
            setContext((ctx, apply) => {
                ended = endEditForMenu(ctx, apply);
            });
            if (!ended) return;
            select({ clientX: x, clientY: y });
            if (!getContext().pickingRange) openMenuAt(true, x, y);
        },
        [getContext, setContext, select, openMenuAt],
    );

    return {
        onContextMenu,
        openAtPoint,
        anchor: (
            <ContextMenuAnchor
                contextMenu={contextMenu}
                onCloseAutoFocus={(event) => {
                    refocusCellEditor(event);
                    // A host's dialog that a row opened, such as Delete comment, gives the focus to the grid.
                    if (refs.cellInput.current) handFocusReturnTo(refs.cellInput.current);
                }}
            >
                {area === 'cell' && <CellMenu />}
                {area === 'row' && <RowMenu />}
                {area === 'column' && <ColumnMenu />}
                {area === 'corner' && <CornerMenu />}
            </ContextMenuAnchor>
        ),
    };
}

// The menus of the four areas, each in the shared section order. A read-only grid opens the same menus with only the
// sections that write nothing: the clipboard, and the comment rows that open a card.
function GridMenu({ clipboard, collaborate, ...writing }: MenuSectionsProps) {
    const allowEdit = useWorkbook((c) => c.allowEdit);
    return <MenuSections clipboard={clipboard} collaborate={collaborate} {...(allowEdit ? writing : {})} />;
}

function CellMenu() {
    return (
        <GridMenu
            clipboard={<ClipboardItems />}
            create={
                <>
                    <InsertItem axis="row" before label="Insert 1 row above" />
                    <InsertItem axis="column" before label="Insert 1 column to the left" />
                    <DropdownMenuSeparator />
                    <LinkItem />
                    <ImageItem />
                    <TickBoxItem />
                </>
            }
            organize={
                <>
                    <ClearItem label="Clear contents" />
                    <CreateFilterItem />
                    <SortItem ascending label="Sort range A → Z" />
                    <SortItem ascending={false} label="Sort range Z → A" />
                </>
            }
            collaborate={<CommentItems part="rows" />}
            destructive={
                <>
                    <DeleteItem axis="row" label="Delete row" />
                    <DeleteItem axis="column" label="Delete column" />
                    <CommentItems part="delete" />
                </>
            }
        />
    );
}

function RowMenu() {
    return (
        <GridMenu
            clipboard={<ClipboardItems />}
            create={
                <>
                    <InsertItem axis="row" before label="Insert 1 row above" />
                    <InsertItem axis="row" before={false} label="Insert 1 row below" />
                </>
            }
            organize={
                <>
                    <ClearItem label="Clear row" />
                    <HideItem axis="row" label="Hide row" />
                    <ShowHiddenItem axis="row" label="Show hidden rows" />
                    <ResizeItem axis="row" label="Resize the row" />
                    <DropdownMenuSeparator />
                    <CreateFilterItem />
                </>
            }
            destructive={<DeleteItem axis="row" label="Delete row" />}
        />
    );
}

function ColumnMenu() {
    return (
        <GridMenu
            clipboard={<ClipboardItems />}
            create={
                <>
                    <InsertItem axis="column" before label="Insert 1 column to the left" />
                    <InsertItem axis="column" before={false} label="Insert 1 column to the right" />
                </>
            }
            organize={
                <>
                    <ClearItem label="Clear column" />
                    <HideItem axis="column" label="Hide column" />
                    <ShowHiddenItem axis="column" label="Show hidden columns" />
                    <ResizeItem axis="column" label="Resize the column" />
                    <DropdownMenuSeparator />
                    <CreateFilterItem />
                    <SortItem ascending label="Sort column A → Z" />
                    <SortItem ascending={false} label="Sort column Z → A" />
                </>
            }
            destructive={<DeleteItem axis="column" label="Delete column" />}
        />
    );
}

// The corner selects the whole sheet, so it holds only the rows that act on any selection.
function CornerMenu() {
    return <GridMenu clipboard={<ClipboardItems />} />;
}

// The shared clipboard rows on the grid's own clipboard handlers. A read-only grid keeps only Copy.
function ClipboardItems() {
    const { setContext, pasteClipboard } = useContext(WorkbookContext);
    const allowEdit = useWorkbook((c) => c.allowEdit);
    return (
        <ClipboardMenuItems
            onCut={
                allowEdit
                    ? () =>
                          setContext((d) => {
                              handleCut(d);
                              flushPendingCopy();
                          })
                    : undefined
            }
            onCopy={() =>
                setContext((d) => {
                    if ((d.selections?.length ?? 0) > 1) {
                        d.warning =
                            'Cannot perform this operation on multiple selection areas, please select a single area';
                        return;
                    }
                    handleCopy(d);
                    flushPendingCopy();
                })
            }
            onPaste={allowEdit ? () => pasteFromClipboard(pasteClipboard) : undefined}
            onPasteValues={allowEdit ? () => pasteFromClipboard(pasteClipboard, { textOnly: true }) : undefined}
        />
    );
}

function InsertItem({ axis, before, label }: { axis: Axis; before: boolean; label: string }) {
    const { setContext } = useContext(WorkbookContext);
    return (
        <DropdownMenuItem
            onClick={() => saveEditThen(setContext, (d, apply) => insertLines(d, apply, axis === 'row', before))}
        >
            <Plus className="size-4" />
            {label}
        </DropdownMenuItem>
    );
}

function DeleteItem({ axis, label }: { axis: Axis; label: string }) {
    const { setContext } = useContext(WorkbookContext);
    return (
        <DropdownMenuItem
            variant="destructive"
            onClick={() => saveEditThen(setContext, (d, apply) => deleteLines(d, apply, axis === 'row'))}
        >
            <Trash2 className="size-4" />
            {label}
        </DropdownMenuItem>
    );
}

function ClearItem({ label }: { label: string }) {
    const { setContext } = useContext(WorkbookContext);
    return (
        <DropdownMenuItem onClick={() => saveEditThen(setContext, clearCells)}>
            <X className="size-4" />
            {label}
        </DropdownMenuItem>
    );
}

function HideItem({ axis, label }: { axis: Axis; label: string }) {
    const { setContext } = useContext(WorkbookContext);
    return (
        <DropdownMenuItem onClick={() => setContext((d, apply) => hideLines(d, apply, axis === 'row'))}>
            <EyeOff className="size-4" />
            {label}
        </DropdownMenuItem>
    );
}

function ShowHiddenItem({ axis, label }: { axis: Axis; label: string }) {
    const { setContext } = useContext(WorkbookContext);
    return (
        <DropdownMenuItem onClick={() => setContext((d, apply) => showLines(d, apply, axis === 'row'))}>
            <Eye className="size-4" />
            {label}
        </DropdownMenuItem>
    );
}

function ResizeItem({ axis, label }: { axis: Axis; label: string }) {
    const { showDialog } = useDialog();
    const Icon = axis === 'row' ? MoveVertical : MoveHorizontal;
    return (
        <DropdownMenuItem onClick={() => showDialog(<ResizeDialog mode={axis} />)}>
            <Icon className="size-4" />
            {label}
        </DropdownMenuItem>
    );
}

function CreateFilterItem() {
    const { setContext } = useContext(WorkbookContext);
    return (
        <DropdownMenuItem onClick={() => setContext(createFilter)}>
            <Filter className="size-4" />
            Create a filter
        </DropdownMenuItem>
    );
}

function SortItem({ ascending, label }: { ascending: boolean; label: string }) {
    const { setContext } = useContext(WorkbookContext);
    const Icon = ascending ? ArrowDownAZ : ArrowDownZA;
    return (
        <DropdownMenuItem
            onClick={() => saveEditThen(setContext, (d, _, derive) => sortSelection(d, derive, ascending))}
        >
            <Icon className="size-4" />
            {label}
        </DropdownMenuItem>
    );
}

function LinkItem() {
    const { setContext } = useContext(WorkbookContext);
    return (
        <DropdownMenuItem onClick={() => saveEditThen(setContext, handleLink)}>
            <Link className="size-4" />
            Insert link
        </DropdownMenuItem>
    );
}

function ImageItem() {
    const { refs } = useContext(WorkbookContext);
    const { hooks } = refs;
    if (!hooks.current.onInsertImage) return null;
    return (
        <DropdownMenuItem onClick={() => hooks.current.onInsertImage?.()}>
            <ImageIcon className="size-4" />
            Insert image
        </DropdownMenuItem>
    );
}

// Insert › Tick box again, as a person with a column of TRUE and FALSE looks for it in the cell's own menu.
function TickBoxItem() {
    const { setContext } = useContext(WorkbookContext);
    const selected = useWorkbook((c) => c.selections?.[0] != null);
    return (
        <DropdownMenuItem disabled={!selected} onClick={() => saveEditThen(setContext, insertTickBox)}>
            <SquareCheck className="size-4" />
            Tick box
        </DropdownMenuItem>
    );
}

function CommentItems({ part }: { part: 'rows' | 'delete' }) {
    const { refs } = useContext(WorkbookContext);
    const { hooks } = refs;
    const { getCommentInfo, onAddComment, commentLifecycle } = hooks.current;
    const row = useWorkbook((c) => activeCell(c)?.row ?? 0);
    const col = useWorkbook((c) => activeCell(c)?.column ?? 0);
    const book = useWorkbook((c) => c.book);
    const currentSheetId = useWorkbook((c) => c.currentSheetId);
    const allowEdit = useWorkbook((c) => c.allowEdit);
    const commented = hasComment({ book, currentSheetId }, row, col);
    const item = (commented && getCommentInfo?.(row, col)) || null;

    if (!commentLifecycle) return null;

    return (
        <CommentLifecycleMenuItems
            lifecycle={commentLifecycle}
            item={item}
            canWrite={allowEdit}
            onAddComment={onAddComment && (() => hooks.current.onAddComment?.(row, col))}
            part={part}
        />
    );
}
