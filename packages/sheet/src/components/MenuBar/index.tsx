// The workbook's app bar: the host's items and the Edit, View, Insert, Format and Data menus on the left, the format
// icon row in the middle and the host's other items on the right. The shared CenteredToolbar lays it out, as it does
// the other editors' bars, and Edit is the shared EditMenu with the workbook's clipboard and delete rows. While a cell
// is open, every menu hands the focus back to the cell editor as it closes.

import { pasteFromClipboard } from '@workspace/lib/clipboard';
import { ClipboardMenuItems } from '@workspace/ui/components/context-menu';
import {
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
} from '@workspace/ui/components/dropdown-menu';
import { AppBarMenu, CenteredToolbar, EditMenu } from '@workspace/ui/components/layout/toolbar';
import { Menubar } from '@workspace/ui/components/menubar';
import { PaintRoller, Trash2 } from 'lucide-react';
import type { ReactNode, Ref } from 'react';
import { useContext } from 'react';
import { useWorkbook, WorkbookContext } from '../../context';
import { useCellEditorRefocus } from '../../hooks/useCellEditorRefocus';
import { useEditorSelectionStyle } from '../../hooks/useEditorSelectionStyle';
import { copyActiveObject, flushPendingCopy, handleCopy, handleCut, handleFormatPainter, selectAll } from '../../state';
import { clearCells } from '../../state/writers/cells';
import { deleteLines } from '../../state/writers/lines';
import { DataMenu } from './data-menu';
import { FormatMenu } from './format-menu';
import { FormatToolbar } from './format-toolbar';
import { InsertMenu } from './insert-menu';
import { ViewMenu } from './view-menu';

type WorkbookMenuBarProps = {
    leftItems?: ReactNode;
    rightItems?: ReactNode;
    ref?: Ref<HTMLDivElement>;
};

// The bar is a size container, so the icon row folds by the bar's own width.
// Below 512px the menus get less padding, so they fit beside the share buttons.
export function WorkbookMenuBar({ leftItems, rightItems, ref }: WorkbookMenuBarProps) {
    const { getContext, setContext, handleUndo, handleRedo, pasteClipboard } = useContext(WorkbookContext);
    const allowEdit = useWorkbook((c) => c.allowEdit);
    const canUndo = useWorkbook((c) => c.steps[0] > 0);
    const canRedo = useWorkbook((c) => c.steps[1] > 0);
    const selectionEmpty = useWorkbook((c) => !c.activeObject && !c.selections?.length);
    const refocusCellEditor = useCellEditorRefocus();
    // Read once for the toolbar and the Format menu, so a caret move reads the editor once.
    const caret = useEditorSelectionStyle();

    // A selected chart or image cuts and copies itself, through the clipboard event the Workbook listens to.
    const cutOrCopy = (cut: boolean) => {
        if (getContext().activeObject) return copyActiveObject(cut);
        setContext((draftCtx) => {
            if (cut) handleCut(draftCtx);
            else handleCopy(draftCtx);
            flushPendingCopy();
        });
    };

    const deleteFocused = (type: 'row' | 'column') =>
        setContext((draftCtx, apply) => deleteLines(draftCtx, apply, type === 'row'));

    return (
        <div ref={ref} className="app-toolbar @container bg-background">
            <CenteredToolbar
                left={
                    <Menubar className="@max-[512px]:**:data-[slot=menubar-trigger]:px-2">
                        {leftItems}
                        <EditMenu
                            canEdit={allowEdit}
                            canUndo={canUndo}
                            canRedo={canRedo}
                            onUndo={handleUndo}
                            onRedo={handleRedo}
                            contentClassName="w-56 sheet-mousedown-cancel"
                            onCloseAutoFocus={refocusCellEditor}
                            selectionItems={
                                <>
                                    <ClipboardMenuItems
                                        onCut={allowEdit ? () => cutOrCopy(true) : undefined}
                                        onCopy={() => cutOrCopy(false)}
                                        onPaste={allowEdit ? () => pasteFromClipboard(pasteClipboard) : undefined}
                                        onPasteValues={
                                            allowEdit
                                                ? () => pasteFromClipboard(pasteClipboard, { textOnly: true })
                                                : undefined
                                        }
                                        onSelectAll={() => setContext(selectAll)}
                                        selectionEmpty={selectionEmpty}
                                    />
                                    {allowEdit && (
                                        <>
                                            <DropdownMenuItem onClick={() => setContext(handleFormatPainter)}>
                                                <PaintRoller className="h-4 w-4" /> Paint format
                                            </DropdownMenuItem>
                                            <DropdownMenuSeparator />
                                            <DropdownMenuSub>
                                                <DropdownMenuSubTrigger>
                                                    <Trash2 className="h-4 w-4" /> Delete
                                                </DropdownMenuSubTrigger>
                                                <DropdownMenuSubContent className="sheet-mousedown-cancel">
                                                    <DropdownMenuItem onClick={() => setContext(clearCells)}>
                                                        Clear contents
                                                    </DropdownMenuItem>
                                                    <DropdownMenuItem onClick={() => deleteFocused('row')}>
                                                        Row
                                                    </DropdownMenuItem>
                                                    <DropdownMenuItem onClick={() => deleteFocused('column')}>
                                                        Column
                                                    </DropdownMenuItem>
                                                </DropdownMenuSubContent>
                                            </DropdownMenuSub>
                                        </>
                                    )}
                                </>
                            }
                        />

                        {/* These only change the workbook, so a viewer doesn't see them. Edit stays, as Copy and Find
                            check each row. */}
                        {allowEdit && (
                            <>
                                <AppBarMenu
                                    label="View"
                                    contentClassName="w-56 sheet-mousedown-cancel"
                                    onCloseAutoFocus={refocusCellEditor}
                                >
                                    <ViewMenu />
                                </AppBarMenu>

                                <AppBarMenu
                                    label="Insert"
                                    contentClassName="w-56 sheet-mousedown-cancel"
                                    onCloseAutoFocus={refocusCellEditor}
                                >
                                    <InsertMenu />
                                </AppBarMenu>

                                <AppBarMenu
                                    label="Format"
                                    contentClassName="w-64 sheet-mousedown-cancel"
                                    onCloseAutoFocus={refocusCellEditor}
                                >
                                    <FormatMenu caret={caret} />
                                </AppBarMenu>

                                <AppBarMenu
                                    label="Data"
                                    contentClassName="w-56 sheet-mousedown-cancel"
                                    onCloseAutoFocus={refocusCellEditor}
                                >
                                    <DataMenu />
                                </AppBarMenu>
                            </>
                        )}
                    </Menubar>
                }
                center={<FormatToolbar caret={caret} />}
                right={rightItems}
            />
        </div>
    );
}
