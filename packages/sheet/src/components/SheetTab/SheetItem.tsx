// One tab in the sheet tab strip: its name, renamed in place on a double click (Enter saves, Escape drops), its color,
// its context menu, and the drag and drop that moves it. A drop renumbers every sheet's order from 0. On a read-only
// grid a tab only switches the sheet, as the rename, the menu, the drag and the drop each start from a gate on allowEdit.

import { MenuSections } from '@workspace/ui/components/context-menu';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@workspace/ui/components/dropdown-menu';
import { ColorPickerMenuItem } from '@workspace/ui/components/media';
import { cn } from '@workspace/ui/lib/utils';
import { ChevronDown } from 'lucide-react';
import type React from 'react';
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { WorkbookContext } from '../../context';
import type { Sheet } from '../../engine/book/handle';
import { useCellEditorRefocus } from '../../hooks/useCellEditorRefocus';
import { useDialog } from '../../hooks/useDialog';
import type { Sheet as OldSheet } from '../../state';
import {
    api,
    cancelNormalSelected,
    changeSheet,
    deleteSheet,
    deselectFloatingObject,
    editSheetName,
    getSheetIndex,
    lastShownSheetRefusal,
    sheetOrder,
} from '../../state';

export const SheetItem: React.FC<{ sheet: Sheet }> = ({ sheet }) => {
    const { id } = sheet;
    const { context, setContext, refs } = useContext(WorkbookContext);
    const [editing, setEditing] = useState(false);
    const [menuOpen, setMenuOpen] = useState(false);
    const editable = useRef<HTMLSpanElement>(null);
    const [dragOver, setDragOver] = useState(false);
    const { showConfirm } = useDialog();

    useEffect(() => {
        const name = editable.current;
        if (!name || !editing) return;
        name.focus();
        const range = document.createRange();
        range.selectNodeContents(name);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
    }, [editing]);

    // Radix would refocus the menu's trigger and its typeahead would take the next keys, so the grid takes them.
    // Rename starts here, so that the closing menu can't take the focus from the name.
    const refocusGrid = useCellEditorRefocus();
    const renamePicked = useRef(false);
    const onMenuCloseAutoFocus = useCallback(
        (event: Event) => {
            if (!renamePicked.current) {
                refocusGrid(event);
                return;
            }
            renamePicked.current = false;
            event.preventDefault();
            setEditing(true);
        },
        [refocusGrid],
    );

    // A refused name throws out of the write, which then applies nothing.
    const onBlur = useCallback(() => {
        const input = editable.current;
        if (input) {
            try {
                setContext((draftCtx) => editSheetName(draftCtx, id, input));
            } catch (e) {
                if (e instanceof Error) toast.error(e.message);
            }
        }
        setEditing(false);
    }, [id, setContext]);

    const onKeyDown = useCallback(
        (e: React.KeyboardEvent<HTMLSpanElement>) => {
            // The blur saves, so Escape puts the old name back first. Either way the next keys go to the grid.
            if (e.key === 'Escape' && editable.current) editable.current.innerText = sheet.fields.name;
            if (e.key === 'Enter' || e.key === 'Escape') {
                e.preventDefault();
                editable.current?.blur();
                refs.cellInput.current?.focus({ preventScroll: true });
            }
            e.stopPropagation();
        },
        [refs.cellInput, sheet.fields.name],
    );

    const onDragStart = useCallback(
        (e: React.DragEvent<HTMLDivElement>) => {
            e.dataTransfer.setData('sheetId', id);
            e.stopPropagation();
        },
        [id],
    );

    const onDrop = useCallback(
        (e: React.DragEvent<HTMLDivElement>) => {
            if (!context.allowEdit) return;
            const draggingId = e.dataTransfer.getData('sheetId');
            setContext((draftCtx) => {
                let draggingSheet: OldSheet | undefined;
                let droppingSheet: OldSheet | undefined;
                const sorted = [...draftCtx.sheets].sort((a, b) => sheetOrder(a) - sheetOrder(b));
                for (const [i, f] of sorted.entries()) {
                    f.order = i;
                    if (f.id === draggingId) draggingSheet = f;
                    else if (f.id === id) droppingSheet = f;
                }
                if (draggingSheet && droppingSheet) {
                    draggingSheet.order = sheetOrder(droppingSheet) - 0.1;
                    const resorted = [...draftCtx.sheets].sort((a, b) => sheetOrder(a) - sheetOrder(b));
                    for (const [i, f] of resorted.entries()) {
                        f.order = i;
                    }
                }
            });
            setDragOver(false);
            e.stopPropagation();
        },
        [context.allowEdit, setContext, id],
    );

    const moveSheet = useCallback(
        (delta: number) => {
            setContext((ctx) => {
                let currentOrder = -1;
                const sorted = ctx.sheets.slice().sort((a, b) => sheetOrder(a) - sheetOrder(b));
                for (const [i, s] of sorted.entries()) {
                    s.order = i;
                    if (s.id === id) currentOrder = i;
                }
                api.setSheetOrder(ctx, { [id]: currentOrder + delta });
            });
        },
        [setContext, id],
    );

    const menuItems = (
        <MenuSections
            create={
                <>
                    <DropdownMenuItem
                        onClick={() => {
                            renamePicked.current = true;
                        }}
                    >
                        Rename
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setContext((ctx) => api.copySheet(ctx, id))}>
                        Duplicate
                    </DropdownMenuItem>
                </>
            }
            organize={
                <>
                    <ColorPickerMenuItem
                        label="Change color"
                        value={sheet.fields.color ?? ''}
                        resetLabel="Reset color"
                        contentClassName="sheet-mousedown-cancel"
                        onChange={(color) =>
                            setContext((ctx) => {
                                const index = getSheetIndex(ctx, id);
                                if (index != null) ctx.sheets[index].color = color || undefined;
                            })
                        }
                    />
                    <DropdownMenuItem onClick={() => setContext((ctx) => api.hideSheet(ctx, id))}>
                        Hide
                    </DropdownMenuItem>
                </>
            }
            arrange={
                <>
                    <DropdownMenuItem onClick={() => moveSheet(-1.5)}>Move left</DropdownMenuItem>
                    <DropdownMenuItem onClick={() => moveSheet(1.5)}>Move right</DropdownMenuItem>
                </>
            }
            destructive={
                <DropdownMenuItem
                    variant="destructive"
                    onClick={() => {
                        const refusal = lastShownSheetRefusal(context, id, 'delete');
                        if (refusal) {
                            toast.error(refusal);
                            return;
                        }
                        showConfirm({
                            title: 'Delete sheet?',
                            description: (
                                <>
                                    Delete <strong>{sheet.fields.name}</strong>? Formulas that refer to it will show a
                                    #REF! error.
                                </>
                            ),
                            confirmText: 'Delete',
                            destructive: true,
                            onConfirm: () => setContext((ctx) => deleteSheet(ctx, id)),
                        });
                    }}
                >
                    Delete
                </DropdownMenuItem>
            }
        />
    );

    const selectSheet = useCallback(() => {
        setContext((draftCtx) => {
            changeSheet(draftCtx, id);
            deselectFloatingObject(draftCtx);
            cancelNormalSelected(draftCtx);
        });
    }, [setContext, id]);

    const onRootKeyDown = useCallback(
        (e: React.KeyboardEvent<HTMLDivElement>) => {
            if (editing) return;
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                // Space reaching the workbook grid would start editing the focused cell.
                e.stopPropagation();
                selectSheet();
            }
        },
        [editing, selectSheet],
    );

    const isActive = context.currentSheetId === id;

    return (
        <div
            role="button"
            aria-current={isActive || undefined}
            onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
            }}
            onDragEnter={(e) => {
                setDragOver(true);
                e.stopPropagation();
            }}
            onDragLeave={(e) => {
                setDragOver(false);
                e.stopPropagation();
            }}
            onDragEnd={(e) => {
                setDragOver(false);
                e.stopPropagation();
            }}
            onDrop={onDrop}
            onDragStart={onDragStart}
            draggable={context.allowEdit && !editing}
            className={cn(
                'relative flex shrink-0 items-center outline-hidden',
                'cursor-pointer px-2 text-xs',
                isActive
                    ? 'bg-background text-foreground'
                    : 'text-muted-foreground hover:bg-background hover:text-foreground',
                dragOver && 'border-l-2 border-primary',
                sheet.fields.hide === 1 && 'hidden',
            )}
            onClick={selectSheet}
            onKeyDown={onRootKeyDown}
            onContextMenu={
                context.allowEdit
                    ? (e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          selectSheet();
                          setMenuOpen(true);
                      }
                    : undefined
            }
            tabIndex={0}
        >
            <span
                className={cn(
                    'px-0.5 outline-hidden',
                    editing && 'min-w-2 select-text rounded-sm border border-input bg-background focus:border-ring',
                )}
                spellCheck="false"
                suppressContentEditableWarning
                contentEditable={editing}
                onDoubleClick={context.allowEdit ? () => setEditing(true) : undefined}
                onBlur={onBlur}
                onKeyDown={onKeyDown}
                ref={editable}
                style={dragOver ? { pointerEvents: 'none' } : undefined}
            >
                {sheet.fields.name}
            </span>
            {context.allowEdit && (
                <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
                    <DropdownMenuTrigger asChild>
                        <span
                            className="ml-0.5 inline-flex text-muted-foreground hover:text-foreground"
                            // Select this tab before its menu opens, so every action targets this sheet.
                            onClick={(e) => {
                                e.stopPropagation();
                                selectSheet();
                            }}
                            tabIndex={0}
                            aria-label="Sheet options"
                        >
                            <ChevronDown width={12} height={12} aria-hidden="true" />
                        </span>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                        side="top"
                        align="start"
                        collisionPadding={8}
                        onCloseAutoFocus={onMenuCloseAutoFocus}
                    >
                        {menuItems}
                    </DropdownMenuContent>
                </DropdownMenu>
            )}
            {!!sheet.fields.color && (
                <span
                    className="absolute inset-x-0 bottom-0 h-1"
                    style={{ backgroundColor: sheet.fields.color }}
                    aria-hidden="true"
                />
            )}
        </div>
    );
};
