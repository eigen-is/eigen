// A list of people under letter headers, such as a contact book or a team's members, with the shared keyboard
// navigation and opt-in selection, drag and a context menu. It draws only the rows near the view, so a book of
// thousands opens fast. The page renders each row's content and owns the chrome around it, such as toolbars, loading
// states and the detail beside the list.

import { nameCollator } from '@workspace/lib/collator';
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

// First guesses only, as every row is measured. A letter's first row carries its header too.
const ROW_HEIGHT = 60;
const HEADER_HEIGHT = 37;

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
    // Leaves the menu off a row it has nothing for, such as your own in a team's list.
    hasMenu?: (item: T) => boolean;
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
    hasMenu = () => true,
    onDelete,
}: PersonListProps<T>) {
    const listRef = useRef<HTMLDivElement>(null);

    // Letter by letter, as the headers group them, so the keyboard cursor's index is the drawn row's. A search only
    // filters this order, so a keystroke doesn't sort a book of thousands again.
    const sorted = useMemo(
        () =>
            items
                .map((item) => {
                    const name = getName(item);
                    return { item, name, letter: alphaGroupKey(name) };
                })
                .sort((a, b) => nameCollator.compare(a.letter, b.letter) || nameCollator.compare(a.name, b.name)),
        [items, getName],
    );
    const shown = useMemo(() => {
        if (!searchQuery) return sorted;
        const query = foldForSearch(searchQuery);
        return sorted.filter(({ item }) => getSearchFields(item).some((field) => foldForSearch(field).includes(query)));
    }, [sorted, searchQuery, getSearchFields]);
    const visible = useMemo(() => shown.map(({ item }) => item), [shown]);
    const startsLetter = (index: number) => index === 0 || shown[index - 1].letter !== shown[index].letter;

    // The open row is looked up in all items, so a search that hides it doesn't count as closing it.
    const openItem = activeId === undefined ? undefined : items.find((item) => getId(item) === activeId);
    const selection = useListSelection({ items: visible, getId, openId: openItem && getId(openItem) });
    const drag = useListDrag({ selection, getId, dragType: dragType ?? 'person' });

    const { contextMenu, handleContextMenu, openAt, openBelow } = useSelectableContextMenu({ selection, getId });
    const longPress = useLongPress(openAt);

    const { virtualizer, rows, spacerStyle, rowProps } = useListVirtualizer({
        items: visible,
        getKey: (item, index) => (startsLetter(index) ? `${getId(item)}:letter` : getId(item)),
        scrollRef: listRef,
        estimateSize: (index) => (startsLetter(index) ? ROW_HEIGHT + HEADER_HEIGHT : ROW_HEIGHT),
        resetKey: searchQuery,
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
        onMenu: renderMenuItems
            ? (item, _index, anchor) => {
                  if (hasMenu(item)) openBelow(anchor, item);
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
                        const showsMenu = !!renderMenuItems && hasMenu(item);
                        return (
                            <div key={id} {...rowProps(row)}>
                                {startsLetter(row.index) && (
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
                                            {shown[row.index].letter}
                                        </h2>
                                    </div>
                                )}
                                <div
                                    className={cn(
                                        'flex items-center gap-3 app-gutter-x py-3 eigen-list-item',
                                        showsMenu && 'group',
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
                                    onContextMenu={showsMenu ? (e) => handleContextMenu(e, item) : undefined}
                                    {...(dragType ? drag.getDragProps(item) : undefined)}
                                    {...(showsMenu ? longPress.bind(item) : undefined)}
                                >
                                    {renderPerson(item)}
                                    {showsMenu && (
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

// Blind to case and accents, as the sort is, so "emile" finds "Émile".
function foldForSearch(text: string): string {
    return text
        .normalize('NFD')
        .replace(/\p{Diacritic}/gu, '')
        .toLowerCase();
}

// A name's letter header: diacritics fold (É → E), and anything outside A–Z goes under #.
function alphaGroupKey(name: string): string {
    const first = name.normalize('NFD').charAt(0).toUpperCase();
    return /[A-Z]/.test(first) ? first : '#';
}
