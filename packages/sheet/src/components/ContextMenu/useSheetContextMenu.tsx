// The grid's right-click menu, with items for a cell, a row header, a column header or the select-all corner, such as
// the clipboard, inserting and deleting rows and columns, hiding, sorting and filters. useSheetContextMenu selects what
// was clicked and opens the menu for one area, on a right click or a long press on touch; while a field picks a range
// it only selects. A read-only grid opens it too, with only the rows that write nothing.

import { pasteFromClipboard } from '@workspace/lib/clipboard';
import { CommentLifecycleMenuItems, DeleteCommentDialog } from '@workspace/ui/components/comments';
import type { MenuSectionsProps } from '@workspace/ui/components/context-menu';
import {
    ClipboardMenuItems,
    ContextMenuAnchor,
    MenuSections,
    useContextMenu,
} from '@workspace/ui/components/context-menu';
import { DropdownMenuItem, DropdownMenuSeparator } from '@workspace/ui/components/dropdown-menu';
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
import { useDialog, useDialogProps } from '../../hooks/useDialog';
import type { ContextMenuPoint } from '../../state';
import {
    activeCell,
    flushPendingCopy,
    handleContextMenu,
    handleCopy,
    handleCut,
    handleLink,
    hasComment,
} from '../../state';
import { clearCells } from '../../state/writers/cells';
import { createFilter, sortSelection } from '../../state/writers/data';
import { hideLines, showLines } from '../../state/writers/layout';
import { deleteLines, insertLines } from '../../state/writers/lines';
import { insertTickBox } from '../../state/writers/rules';
import { saveEditThen } from '../../state/writers/typing';
import { ResizeDialog } from '../ResizeDialog';

export type SheetMenuArea = 'cell' | 'row' | 'column' | 'corner';

// The state layer names the right-click areas by the surface clicked, and the menus by the axis.
const STATE_AREA = { cell: 'cell', row: 'rowHeader', column: 'columnHeader', corner: 'corner' } as const;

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
                if (cellArea) handleContextMenu(d, point, cellArea, STATE_AREA[area]);
            }),
        [setContext, refs.cellArea, area],
    );

    const onContextMenu = useCallback(
        (e: React.MouseEvent) => {
            select(e.nativeEvent);
            if (getContext().pickingRange) e.preventDefault();
            else openMenu(e, true);
        },
        [getContext, select, openMenu],
    );

    // A long press on touch selects and opens the same way, at a point on screen.
    const openAtPoint = useCallback(
        (x: number, y: number) => {
            select({ clientX: x, clientY: y });
            if (!getContext().pickingRange) openMenuAt(true, x, y);
        },
        [getContext, select, openMenuAt],
    );

    return {
        onContextMenu,
        openAtPoint,
        anchor: (
            <ContextMenuAnchor contextMenu={contextMenu} onCloseAutoFocus={refocusCellEditor}>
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
                    <InsertItem type="row" before label="Insert 1 row above" />
                    <InsertItem type="column" before label="Insert 1 column to the left" />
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
                    <DeleteItem type="row" label="Delete row" />
                    <DeleteItem type="column" label="Delete column" />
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
                    <InsertItem type="row" before label="Insert 1 row above" />
                    <InsertItem type="row" before={false} label="Insert 1 row below" />
                </>
            }
            organize={
                <>
                    <ClearItem label="Clear row" />
                    <HideItem type="row" label="Hide row" />
                    <ShowHiddenItem type="row" label="Show hidden rows" />
                    <ResizeItem type="row" label="Resize the row" />
                    <DropdownMenuSeparator />
                    <CreateFilterItem />
                </>
            }
            destructive={<DeleteItem type="row" label="Delete row" />}
        />
    );
}

function ColumnMenu() {
    return (
        <GridMenu
            clipboard={<ClipboardItems />}
            create={
                <>
                    <InsertItem type="column" before label="Insert 1 column to the left" />
                    <InsertItem type="column" before={false} label="Insert 1 column to the right" />
                </>
            }
            organize={
                <>
                    <ClearItem label="Clear column" />
                    <HideItem type="column" label="Hide column" />
                    <ShowHiddenItem type="column" label="Show hidden columns" />
                    <ResizeItem type="column" label="Resize the column" />
                    <DropdownMenuSeparator />
                    <CreateFilterItem />
                    <SortItem ascending label="Sort column A → Z" />
                    <SortItem ascending={false} label="Sort column Z → A" />
                </>
            }
            destructive={<DeleteItem type="column" label="Delete column" />}
        />
    );
}

// The corner selects the whole sheet, so it holds only the rows that act on any selection.
function CornerMenu() {
    return <GridMenu clipboard={<ClipboardItems />} />;
}

type RowColType = 'row' | 'column';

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

function InsertItem({ type, before, label }: { type: RowColType; before: boolean; label: string }) {
    const { setContext } = useContext(WorkbookContext);
    return (
        <DropdownMenuItem
            onClick={() => saveEditThen(setContext, (d, apply) => insertLines(d, apply, type === 'row', before))}
        >
            <Plus className="size-4" />
            {label}
        </DropdownMenuItem>
    );
}

function DeleteItem({ type, label }: { type: RowColType; label: string }) {
    const { setContext } = useContext(WorkbookContext);
    return (
        <DropdownMenuItem
            variant="destructive"
            onClick={() => saveEditThen(setContext, (d, apply) => deleteLines(d, apply, type === 'row'))}
        >
            <Trash2 className="size-4" />
            {label}
        </DropdownMenuItem>
    );
}

function ClearItem({ label }: { label: string }) {
    const { setContext } = useContext(WorkbookContext);
    return (
        <DropdownMenuItem onClick={() => setContext(clearCells)}>
            <X className="size-4" />
            {label}
        </DropdownMenuItem>
    );
}

function HideItem({ type, label }: { type: RowColType; label: string }) {
    const { setContext } = useContext(WorkbookContext);
    return (
        <DropdownMenuItem onClick={() => setContext((d, apply) => hideLines(d, apply, type === 'row'))}>
            <EyeOff className="size-4" />
            {label}
        </DropdownMenuItem>
    );
}

function ShowHiddenItem({ type, label }: { type: RowColType; label: string }) {
    const { setContext } = useContext(WorkbookContext);
    return (
        <DropdownMenuItem onClick={() => setContext((d, apply) => showLines(d, apply, type === 'row'))}>
            <Eye className="size-4" />
            {label}
        </DropdownMenuItem>
    );
}

function ResizeItem({ type, label }: { type: RowColType; label: string }) {
    const { showDialog } = useDialog();
    const Icon = type === 'row' ? MoveVertical : MoveHorizontal;
    return (
        <DropdownMenuItem onClick={() => showDialog(<ResizeDialog mode={type} />)}>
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

// The same action as Insert › Tick box. Someone who wants to turn a column of TRUE and FALSE into tick boxes looks
// in the cell's menu first, not under a menu that reads as creating something.
function TickBoxItem() {
    const { setContext } = useContext(WorkbookContext);
    const selected = useWorkbook((c) => c.selections?.[0] != null);
    return (
        <DropdownMenuItem disabled={!selected} onClick={() => setContext(insertTickBox)}>
            <SquareCheck className="size-4" />
            Tick box
        </DropdownMenuItem>
    );
}

// A dialog of the sheet's slot, which outlives the menu and hands the focus back to the grid as it closes.
function DeleteCommentAsk({ onDelete }: { onDelete: () => void }) {
    return <DeleteCommentDialog {...useDialogProps()} onConfirm={onDelete} />;
}

function CommentItems({ part }: { part: 'rows' | 'delete' }) {
    const { refs } = useContext(WorkbookContext);
    const { showDialog } = useDialog();
    const { hooks } = refs;
    const { getCommentInfo, onAddComment, onDeleteComment, commentLifecycle } = hooks.current;
    const row = useWorkbook((c) => activeCell(c.selections)?.row ?? 0);
    const col = useWorkbook((c) => activeCell(c.selections)?.column ?? 0);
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
            onDelete={
                onDeleteComment &&
                ((cardId) => showDialog(<DeleteCommentAsk onDelete={() => hooks.current.onDeleteComment?.(cardId)} />))
            }
            part={part}
        />
    );
}
