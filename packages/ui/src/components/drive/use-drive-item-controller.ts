// The behavior a Drive listing's rows share, whichever view draws them, such as DriveTable or DriveGrid:
// selection, keyboard navigation, drag and drop onto folders and the row menu's open state. Keyboard
// keys and drops reach the same Drive action runner the menu does.

import { DELETE_HOTKEY } from '@workspace/lib/constants/hotkeys';
import { movesAcrossDrives } from '@workspace/lib/drive';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { DragEvent, RefObject } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useKeyboardListNavigation } from '../../hooks/use-keyboard-list-navigation';
import { useListDrag } from '../../hooks/use-list-drag';
import type { UseListSelectionReturn } from '../../hooks/use-list-selection';
import { useListSelection } from '../../hooks/use-list-selection';
import { useSelectableContextMenu } from '../../hooks/use-selectable-context-menu';
import type { DriveActionRunner } from './drive-action-runner';

export type UseDriveItemControllerOptions = {
    // Already sorted by the caller: the controller selects and navigates over them as they are.
    items: readonly DrivePath[];
    activeItemId?: string;
    // The grid's column count, for the arrow keys. DriveTable keeps the default of one column.
    columns?: number;
    scrollToIndex?: (index: number, opts?: { align?: 'center' }) => void;
    containerRef: RefObject<HTMLElement | null>;
    // Held by the caller, such as DriveList, so the selection survives a switch between list and grid.
    selection?: UseListSelectionReturn<DrivePath>;
    onItemClick?: (item: DrivePath) => void;
    // Which rows a key may click as the cursor moves onto them while a row is open; every row when omitted.
    clicksOnMove?: (item: DrivePath) => boolean;
    onQuickLook?: (item: DrivePath) => void;
    onSelectionChange?: (items: readonly DrivePath[]) => void;
    // Absent in a picker, whose rows have no actions, and in a listing with rows of its own, such as Trash.
    actions?: DriveActionRunner;
    // Off in a view with no row menu, such as a picker's table, where the menu key would replace the rows a
    // multi-select picker holds. Trash passes no actions and still has a menu.
    hasMenu?: boolean;
    reclaimFocus?: boolean;
};

export function useDriveItemController({
    items,
    activeItemId,
    columns = 1,
    scrollToIndex,
    containerRef,
    selection: externalSelection,
    onItemClick,
    clicksOnMove,
    onQuickLook,
    onSelectionChange,
    actions,
    hasMenu = true,
    reclaimFocus,
}: UseDriveItemControllerOptions) {
    const handleItemSelect = useCallback(
        (id: string) => {
            const item = items.find((item) => item.id === id);
            if (item) onItemClick?.(item);
        },
        [items, onItemClick],
    );

    const handleQuickLook = useCallback(
        (id: string) => {
            if (!onQuickLook) return;
            const item = items.find((item) => item.id === id);
            if (item) onQuickLook(item);
        },
        [items, onQuickLook],
    );

    const internalSelection = useListSelection({ items, getId: (item) => item.id });
    const selection = externalSelection ?? internalSelection;

    // A row picked through the URL, such as Drive's `pid`, is selected for real and not only drawn as
    // active, because the palette's selection actions and the Shift range read the selection.
    useEffect(() => {
        if (activeItemId) selection.select(activeItemId);
    }, [activeItemId, selection.select]);

    useEffect(() => {
        onSelectionChange?.(selection.selectedItems);
    }, [selection.selectedItems, onSelectionChange]);

    // A right-click, a touch long-press, the ⋮ button and the menu key all select the row, then open its menu.
    const {
        contextMenu,
        handleContextMenu,
        openAt: openContextMenuAt,
        openBelow: openContextMenuBelow,
    } = useSelectableContextMenu({ selection, getId: (item) => item.id });

    const { selectedIndex, handleKeyDown } = useKeyboardListNavigation<DrivePath>({
        items,
        activeId: activeItemId,
        getId: (item) => item.id,
        onSelect: handleItemSelect,
        onQuickLook: onQuickLook ? handleQuickLook : undefined,
        containerRef,
        // A click on the row already open does more, such as confirm a picker's file.
        shouldNotify: (item) => !!activeItemId && item.id !== activeItemId && (clicksOnMove?.(item) ?? true),
        // Delete and Backspace run the row the menu marks with DELETE_HOTKEY. Like the menu, it acts on the
        // whole selection when more than one row is selected.
        onDelete: actions
            ? (item) => {
                  const items = selection.selectedCount > 1 ? selection.selectedItems : [item];
                  const remove = actions.actionsFor(items).find(({ shortcut }) => shortcut === DELETE_HOTKEY);
                  if (remove) actions.run(remove.id, items);
              }
            : undefined,
        onMenu: hasMenu ? (item, _index, anchor) => openContextMenuBelow(anchor, item) : undefined,
        selection,
        columns,
        reclaimFocus,
        // The grid has no scrollToIndex until it is measured, and a key before then has no row to scroll.
        scrollToIndex: (index) => scrollToIndex?.(index),
    });

    // A deep-linked active item scrolls into view once, on mount. A later select doesn't center it again.
    const initialActiveId = useRef(activeItemId);
    const didInitialScroll = useRef(false);
    useEffect(() => {
        if (didInitialScroll.current || !initialActiveId.current || !scrollToIndex) return;
        const index = items.findIndex((item) => item.id === initialActiveId.current);
        if (index >= 0) {
            scrollToIndex(index, { align: 'center' });
            didInitialScroll.current = true;
        }
    }, [items, scrollToIndex]);

    const drag = useListDrag({ selection, getId: (item) => item.id, dragType: 'drive-item' });
    const [dragOverItemId, setDragOverItemId] = useState<string | null>(null);

    // A view that can't move items, such as a read-only share or a picker, has no onMove and so no drop targets. A drag
    // moves what Move to would.
    const isValidFolderDrop = (targetItem: DrivePath) =>
        !!actions?.onMove &&
        targetItem.type === 'folder' &&
        !drag.draggedItems.some((dragged) => dragged.id === targetItem.id) &&
        !movesAcrossDrives(drag.draggedItems, targetItem) &&
        actions.actionsFor(drag.draggedItems).some(({ id }) => id === 'move-to');

    // The drop handlers a folder row or tile spreads on its root, next to getDragProps.
    const getDropProps = (item: DrivePath) => ({
        onDragOver: (e: DragEvent) => {
            e.preventDefault();
            if (drag.isDragging) e.dataTransfer.dropEffect = isValidFolderDrop(item) ? 'move' : 'none';
        },
        onDragEnter: () => {
            if (drag.isDragging) setDragOverItemId(item.id);
        },
        onDrop: (e: DragEvent) => {
            e.preventDefault();
            setDragOverItemId(null);
            if (isValidFolderDrop(item)) actions?.onMove?.(drag.draggedItems, item.id);
        },
    });

    return {
        selection,
        selectedIndex,
        handleKeyDown,
        drag,
        contextMenu,
        handleContextMenu,
        openContextMenuBelow,
        openContextMenuAt,
        isValidFolderDrop,
        dragOverItemId,
        getDropProps,
    };
}
