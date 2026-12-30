// One tab in the sheet tab strip: its name, renamed in place on a double click (Enter saves, Escape drops), its color,
// its context menu, and the drag and drop that moves it before the tab it is dropped on. On a read-only grid a tab only
// switches the sheet, as the rename, the menu, the drag and the drop each start from a gate on allowEdit.

import { MenuSections } from '@workspace/ui/components/context-menu';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@workspace/ui/components/dropdown-menu';
import { ColorPickerMenuItem, IDENTITY_COLORS } from '@workspace/ui/components/media';
import { isImeKey } from '@workspace/ui/hooks/is-ime-key';
import { cn } from '@workspace/ui/lib/utils';
import { ArrowLeft, ArrowRight, ChevronDown, CopyPlus, EyeOff, Palette, Pencil, Trash2 } from 'lucide-react';
import type React from 'react';
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useWorkbook, WorkbookContext } from '../../context';
import { useCellEditorRefocus } from '../../hooks/useCellEditorRefocus';
import { useDialog } from '../../hooks/useDialog';
import { lastShownSheetRefusal } from '../../state';
import {
    colorSheet,
    deleteSheet,
    duplicateSheet,
    hideSheet,
    moveSheet,
    placeSheet,
    renameSheet,
    selectSheet,
} from '../../state/writers/layout';

export const SheetItem: React.FC<{ id: string }> = ({ id }) => {
    const { setContext, saveThen, refs } = useContext(WorkbookContext);
    const { name = '', color, hide } = useWorkbook((c) => c.book.sheet(id)?.fields) ?? {};
    const isActive = useWorkbook((c) => c.currentSheetId === id);
    const allowEdit = useWorkbook((c) => c.allowEdit);
    const [editing, setEditing] = useState(false);
    const [menuOpen, setMenuOpen] = useState(false);
    const editable = useRef<HTMLSpanElement>(null);
    const [dragOver, setDragOver] = useState(false);
    const { showConfirm } = useDialog();

    useEffect(() => {
        const label = editable.current;
        if (!label || !editing) return;
        label.focus();
        const range = document.createRange();
        range.selectNodeContents(label);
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

    // The tab shows the name the rename stores, such as a pasted name on one line, or its old name when the rename
    // refuses and says why.
    const onBlur = useCallback(() => {
        const input = editable.current;
        if (input) {
            setContext((ctx, apply) => {
                input.innerText = renameSheet(ctx, apply, id, input.innerText) ?? name;
            });
        }
        setEditing(false);
    }, [id, setContext, name]);

    const onKeyDown = useCallback(
        (e: React.KeyboardEvent<HTMLSpanElement>) => {
            e.stopPropagation();
            if (isImeKey(e.nativeEvent)) return;
            // The blur saves, so Escape puts the old name back first. Either way the next keys go to the grid.
            if (e.key === 'Escape' && editable.current) editable.current.innerText = name;
            if (e.key === 'Enter' || e.key === 'Escape') {
                e.preventDefault();
                editable.current?.blur();
                refs.cellInput.current?.focus({ preventScroll: true });
            }
        },
        [refs.cellInput, name],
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
            const dragged = e.dataTransfer.getData('sheetId');
            saveThen((ctx, apply) => placeSheet(ctx, apply, dragged, id));
            setDragOver(false);
            e.preventDefault();
            e.stopPropagation();
        },
        [id, saveThen],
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
                        <Pencil className="size-4" />
                        Rename
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => saveThen((ctx, apply) => duplicateSheet(ctx, apply, id))}>
                        <CopyPlus className="size-4" />
                        Duplicate
                    </DropdownMenuItem>
                </>
            }
            organize={
                <>
                    <ColorPickerMenuItem
                        label="Change color"
                        icon={Palette}
                        value={color ?? ''}
                        colors={IDENTITY_COLORS}
                        resetLabel="Reset color"
                        onChange={(color) => saveThen((ctx, apply) => colorSheet(ctx, apply, id, color))}
                    />
                    <DropdownMenuItem onClick={() => saveThen((ctx, apply) => hideSheet(ctx, apply, id))}>
                        <EyeOff className="size-4" />
                        Hide
                    </DropdownMenuItem>
                </>
            }
            arrange={
                <>
                    <DropdownMenuItem onClick={() => saveThen((ctx, apply) => moveSheet(ctx, apply, id, false))}>
                        <ArrowLeft className="size-4" />
                        Move left
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => saveThen((ctx, apply) => moveSheet(ctx, apply, id, true))}>
                        <ArrowRight className="size-4" />
                        Move right
                    </DropdownMenuItem>
                </>
            }
            destructive={
                <DropdownMenuItem
                    variant="destructive"
                    onClick={() =>
                        saveThen((ctx) => {
                            const refusal = lastShownSheetRefusal(ctx, id, 'delete');
                            if (refusal) {
                                ctx.warning = refusal;
                                return;
                            }
                            showConfirm({
                                title: 'Delete sheet?',
                                description: (
                                    <>
                                        Delete <strong>{name}</strong>? Formulas that refer to it will show a #REF!
                                        error.
                                    </>
                                ),
                                confirmText: 'Delete',
                                destructive: true,
                                onConfirm: () => setContext((ctx, apply) => deleteSheet(ctx, apply, id)),
                            });
                        })
                    }
                >
                    <Trash2 className="size-4" />
                    Delete
                </DropdownMenuItem>
            }
        />
    );

    const select = useCallback(() => {
        setContext((ctx, apply) => {
            selectSheet(ctx, apply, id);
        });
    }, [setContext, id]);

    const onRootKeyDown = useCallback(
        (e: React.KeyboardEvent<HTMLDivElement>) => {
            if (editing) return;
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                // Space reaching the workbook grid would start editing the focused cell.
                e.stopPropagation();
                select();
            }
        },
        [editing, select],
    );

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
            draggable={allowEdit && !editing}
            className={cn(
                'relative flex shrink-0 items-center outline-hidden',
                'cursor-pointer px-2 text-xs',
                isActive
                    ? 'bg-background text-foreground'
                    : 'text-muted-foreground hover:bg-background hover:text-foreground',
                dragOver && 'border-l-2 border-primary',
                hide === 1 && 'hidden',
            )}
            onClick={select}
            onKeyDown={onRootKeyDown}
            onContextMenu={
                allowEdit
                    ? (e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          select();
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
                onDoubleClick={allowEdit ? () => setEditing(true) : undefined}
                onBlur={onBlur}
                onKeyDown={onKeyDown}
                ref={editable}
                style={dragOver ? { pointerEvents: 'none' } : undefined}
            >
                {name}
            </span>
            {allowEdit && (
                <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
                    <DropdownMenuTrigger asChild>
                        <span
                            className="ml-0.5 inline-flex text-muted-foreground hover:text-foreground"
                            // Select this tab before its menu opens, so every action targets this sheet.
                            onClick={(e) => {
                                e.stopPropagation();
                                select();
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
            {!!color && (
                <span
                    className="absolute inset-x-0 bottom-0 h-1"
                    style={{ backgroundColor: color }}
                    aria-hidden="true"
                />
            )}
        </div>
    );
};
