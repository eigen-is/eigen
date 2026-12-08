// A list of people under letter headers, such as a contact book or a team's members, with the shared keyboard
// navigation and opt-in selection, drag and a context menu. It draws only the rows near the view, so a book of
// thousands opens fast. The page renders each row's content and owns the chrome around it, such as toolbars, loading
// states and the detail beside the list.

import { useKeyboardListNavigation } from '@workspace/ui/hooks/use-keyboard-list-navigation';
import { useListDrag } from '@workspace/ui/hooks/use-list-drag';
import { useListSelection } from '@workspace/ui/hooks/use-list-selection';
import { useListVirtualizer } from '@workspace/ui/hooks/use-list-virtualizer';
import { useLongPress } from '@workspace/ui/hooks/use-long-press';
import { useSelectableContextMenu } from '@workspace/ui/hooks/use-selectable-context-menu';
import { cn, HOVER_REVEAL_CLASS } from '@workspace/ui/lib/utils';
import type { ReactNode } from 'react';
import { useMemo, useRef } from 'react';
import { ContextMenuAnchor, ContextMenuButton } from '../context-menu';
import { USER_ITEM_AVATAR_SIZE } from './user-item';

// A first guess only: every row is measured, and a letter's first row carries its header.
const ROW_HEIGHT = 60;

type PersonListProps<T> = {
    items: readonly T[];
    searchQuery: string;
    activeId?: string;
    getId: (item: T) => string;
    // The list sorts by this name, and its letter headers come from it too.
    getName: (item: T) => string;
    getSearchFields: (item: T) => string[];
    onRowClick: (id: string) => void;
    renderPerson: (item: T) => ReactNode;
    emptyState: ReactNode;
    selectable?: boolean;
    dragType?: string;
    // With menu items, a right-click, a long press, a row's ⋮ button or the menu key opens one shared menu. The pressed
    // row joins the selection first, and the menu acts on the whole selection.
    renderMenuItems?: (items: T[], close: () => void) => ReactNode;
    // The Delete and Backspace keys call this, as the menu's delete entry does.
    onDelete?: (items: T[]) => void;
};

export function PersonList<T>({
    items,
    searchQuery,
    activeId,
    getId,
    getName,
    getSearchFields,
    onRowClick,
    renderPerson,
    emptyState,
    selectable,
    dragType,
    renderMenuItems,
    onDelete,
}: PersonListProps<T>) {
    const listRef = useRef<HTMLDivElement>(null);

    const visible = useMemo(() => {
        // Letter by letter, as the headers group them, so the keyboard cursor's index is the drawn row's.
        const sorted = [...items].sort(
            (a, b) =>
                alphaGroupKey(getName(a)).localeCompare(alphaGroupKey(getName(b))) ||
                getName(a).localeCompare(getName(b)),
        );
        if (!searchQuery) return sorted;
        const query = searchQuery.toLowerCase();
        return sorted.filter((item) => getSearchFields(item).some((field) => field.toLowerCase().includes(query)));
    }, [items, searchQuery, getName, getSearchFields]);

    // The open row is looked up in all items, so a search that hides it doesn't count as closing it.
    const openItem = activeId === undefined ? undefined : items.find((item) => getId(item) === activeId);
    const selection = useListSelection({ items: visible, getId, openId: openItem && getId(openItem) });
    const drag = useListDrag({ selection, getId, dragType: dragType ?? 'person' });

    const { contextMenu, handleContextMenu, openAt, openBelow } = useSelectableContextMenu({ selection, getId });
    const longPress = useLongPress(openAt);

    const { virtualizer, rows, spacerStyle, rowProps } = useListVirtualizer({
        items: visible,
        getId,
        scrollRef: listRef,
        rowHeight: ROW_HEIGHT,
    });

    const { selectedIndex, handleKeyDown } = useKeyboardListNavigation({
        items: visible,
        activeId,
        getId,
        onSelect: onRowClick,
        containerRef: listRef,
        scrollToIndex: virtualizer.scrollToIndex,
        selection: selectable ? selection : undefined,
        // With several rows selected, the keys delete them all and not just the cursor's row, as the menu does.
        onDelete: onDelete
            ? (item) => onDelete(selection.selectedCount > 1 ? selection.selectedItems : [item])
            : undefined,
        // The menu key opens the menu at the row, as its ⋮ does, found by its data-index. The hook scrolls a row out of
        // the window in and calls this a frame later, once the row is drawn. The list is only a fallback.
        onMenu: renderMenuItems
            ? (item, index) => {
                  const list = listRef.current;
                  const row = list?.querySelector(`[data-index="${index}"]`);
                  const anchor = row instanceof HTMLElement ? row : list;
                  if (anchor) openBelow(anchor, item);
              }
            : undefined,
    });

    // The pressed row as the list holds it now, so a change the menu made, such as a label it toggled, shows in it.
    const pressed = contextMenu.item;
    const pressedNow = pressed && (items.find((item) => getId(item) === getId(pressed)) ?? pressed);
    const menuItems = pressedNow ? (selection.selectedCount > 1 ? selection.selectedItems : [pressedNow]) : [];

    return (
        <div className="flex-1 overflow-y-auto outline-none" tabIndex={0} ref={listRef} onKeyDown={handleKeyDown}>
            {visible.length === 0 ? (
                emptyState
            ) : (
                <div style={spacerStyle}>
                    {rows.map((row) => {
                        const item = visible[row.index];
                        const id = getId(item);
                        const letter = alphaGroupKey(getName(item));
                        const startsLetter =
                            row.index === 0 || alphaGroupKey(getName(visible[row.index - 1])) !== letter;
                        return (
                            <div key={id} {...rowProps(row)}>
                                {startsLetter && (
                                    <div
                                        className={cn(
                                            'flex items-center app-gutter-x py-2 bg-muted/50',
                                            row.index > 0 && 'border-t',
                                        )}
                                    >
                                        <h2
                                            className={cn(
                                                USER_ITEM_AVATAR_SIZE,
                                                'h-auto text-center text-sm font-medium',
                                            )}
                                        >
                                            {letter}
                                        </h2>
                                    </div>
                                )}
                                <div
                                    className={cn(
                                        'flex items-center gap-3 app-gutter-x py-3 eigen-list-item',
                                        renderMenuItems && 'group',
                                        // As in Mail: the open row gets the stripe and the wash, the cursor on another
                                        // row the stripe only.
                                        activeId === id && 'eigen-list-item-active',
                                        activeId !== id && selectedIndex === row.index && 'eigen-list-item-cursor',
                                        selectable && selection.isSelected(id) && 'eigen-list-item-selected',
                                    )}
                                    onClick={(e) => {
                                        if (selectable) {
                                            selection.handleItemClick(id, e);
                                            if (e.shiftKey || e.metaKey || e.ctrlKey) return;
                                        }
                                        onRowClick(id);
                                    }}
                                    onContextMenu={renderMenuItems ? (e) => handleContextMenu(e, item) : undefined}
                                    {...(dragType ? drag.getDragProps(item) : undefined)}
                                    {...(renderMenuItems ? longPress.bind(item) : undefined)}
                                >
                                    {renderPerson(item)}
                                    {renderMenuItems && (
                                        <ContextMenuButton
                                            onOpen={(button) => openBelow(button, item)}
                                            className={cn(HOVER_REVEAL_CLASS, 'h-7 w-7 shrink-0')}
                                        />
                                    )}
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

            {renderMenuItems && (
                <ContextMenuAnchor contextMenu={contextMenu} className="min-w-[200px]">
                    {renderMenuItems(menuItems, contextMenu.close)}
                </ContextMenuAnchor>
            )}
        </div>
    );
}

// A name's letter header: diacritics fold (É → E), and anything outside A–Z goes under #.
function alphaGroupKey(name: string): string {
    const first = name.normalize('NFD').charAt(0).toUpperCase();
    return /[A-Z]/.test(first) ? first : '#';
}
