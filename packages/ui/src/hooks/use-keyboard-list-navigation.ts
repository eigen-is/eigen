// The keyboard model of a virtual list or grid of rows, such as Drive's listing, mail's message list or a contact
// list: the arrows move a cursor, Enter opens the row, Space quick-looks it, Delete removes it, the menu key opens its
// menu, ⌘A selects every row and Esc clears a selection of two or more. The list spreads the returned handleKeyDown on
// its focusable container, and the hook keeps the focus there while nothing else holds it and no dialog or menu is open.

import { matchesKeyboardEvent } from '@tanstack/react-hotkeys';
import { SELECT_ALL_HOTKEY } from '@workspace/lib/constants/hotkeys';
import type { KeyboardEvent, RefObject } from 'react';
import { useEffect, useState } from 'react';
import { isKeyboardContextMenu } from '../components/context-menu/use-context-menu';
import { isTypingTarget } from './is-typing-target';
import { isDialogOpen, isMenuOpen } from './use-dialog-open';
import type { UseListSelectionReturn } from './use-list-selection';

// A control inside a row with its own Enter and Space, such as the row's ⋮ button. A row's name link is not one: it
// stands for the row, so Enter there still opens the row.
const OWNS_ENTER_AND_SPACE = 'button, input, select, textarea';

type UseKeyboardListNavigationOptions<T> = {
    items: readonly T[];
    activeId?: string;
    getId: (item: T) => string;
    onSelect: (id: string) => void;
    onQuickLook?: (id: string) => void;
    containerRef: RefObject<HTMLElement | null>;
    // Gets the selected rows, else the row the keys act on.
    onDelete?: (items: readonly T[]) => void;
    // Shift+F10 and the ContextMenu key call this for the row Enter would open, so the list opens that row's menu at
    // anchor, as its ⋮ button would. The anchor is the row, a grid's tile, or the list when neither is drawn.
    onMenu?: (item: T, index: number, anchor: HTMLElement) => void;
    shouldNotify?: (item: T, index: number) => boolean;
    selection?: UseListSelectionReturn<T>;
    columns?: number;
    // The list draws only the rows near the view, so a key brings its row in through the list's virtualizer.
    scrollToIndex: (index: number) => void;
    // Off while another part of the page owns typing, such as mail's inline composer, so the arrows can't switch
    // conversations under a half-written reply.
    reclaimFocus?: boolean;
};

type UseKeyboardListNavigationReturn = {
    selectedIndex: number;
    handleKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
};

// The row the keys act on, which the list marks with the stripe: the cursor's, else the topmost selected one, such as
// after ⌘A in a fresh list, else the open one.
export function currentRowIndex<T>(
    items: readonly T[],
    getId: (item: T) => string,
    { cursorId, isSelected }: Pick<UseListSelectionReturn<T>, 'cursorId' | 'isSelected'>,
    activeId: string | undefined,
): number {
    const indexWhere = (matches: (id: string) => boolean) => items.findIndex((item) => matches(getId(item)));
    const cursorIndex = indexWhere((id) => id === cursorId);
    if (cursorIndex >= 0) return cursorIndex;
    const topmostSelected = indexWhere(isSelected);
    return topmostSelected >= 0 ? topmostSelected : indexWhere((id) => id === activeId);
}

export function useKeyboardListNavigation<T>({
    items,
    activeId,
    getId,
    onSelect,
    containerRef,
    onDelete,
    onMenu,
    shouldNotify,
    selection,
    onQuickLook,
    columns = 1,
    scrollToIndex,
    reclaimFocus = true,
}: UseKeyboardListNavigationOptions<T>): UseKeyboardListNavigationReturn {
    // The cursor of a list without a selection, such as Admin's teams.
    const [ownCursorId, setOwnCursorId] = useState<string | null>(null);
    useEffect(() => setOwnCursorId(activeId ?? null), [activeId]);
    const cursor = selection ?? { cursorId: ownCursorId, isSelected: () => false };
    const selectedIndex = currentRowIndex(items, getId, cursor, activeId);

    // The list owns the keyboard, so it takes the focus on mount and whenever the focus falls to <body>, as after a
    // click on the detail column or a page restored from the back/forward cache.
    useEffect(() => {
        if (!reclaimFocus) return;
        const focusList = () => {
            if (!isDialogOpen() && !isMenuOpen()) containerRef.current?.focus({ preventScroll: true });
        };

        // A field the user types in keeps it, such as a picker's name while its folder list opens.
        const timer = setTimeout(() => {
            if (!containerRef.current?.contains(document.activeElement) && !isTypingTarget()) focusList();
        }, 100);

        // A press on the detail's text drops the focus to <body>, and Chrome ends a drag that selects text when the
        // focus moves during it. So while a pointer is down the list waits, and takes the focus back on release.
        let pressed = false;
        const reclaim = () => {
            if (!pressed && document.activeElement === document.body) focusList();
        };
        const onPointerDown = () => {
            pressed = true;
        };
        const onPointerUp = () => {
            pressed = false;
            reclaim();
        };
        // focusout fires before the next element takes focus, so re-check on the next tick.
        const onFocusOut = () => setTimeout(reclaim, 0);
        document.addEventListener('focusout', onFocusOut);
        window.addEventListener('pointerdown', onPointerDown, true);
        window.addEventListener('pointerup', onPointerUp, true);
        window.addEventListener('pointercancel', onPointerUp, true);
        window.addEventListener('pageshow', reclaim);

        return () => {
            clearTimeout(timer);
            document.removeEventListener('focusout', onFocusOut);
            window.removeEventListener('pointerdown', onPointerDown, true);
            window.removeEventListener('pointerup', onPointerUp, true);
            window.removeEventListener('pointercancel', onPointerUp, true);
            window.removeEventListener('pageshow', reclaim);
        };
    }, [containerRef, reclaimFocus]);

    const notify = (item: T, index: number) => {
        if (!shouldNotify || shouldNotify(item, index)) {
            onSelect(getId(item));
        }
    };

    const moveCursor = (index: number, extend: boolean) => {
        const id = getId(items[index]);
        if (!selection) setOwnCursorId(id);
        else if (extend) selection.selectRange(id);
        else selection.select(id);
        scrollToIndex(index);
    };

    // With no row to act on, the key does nothing here, and the page behind the list may open its own menu.
    const openMenu = (e: KeyboardEvent<HTMLElement> | MouseEvent) => {
        if (!onMenu || selectedIndex < 0) return false;
        e.preventDefault();
        scrollToIndex(selectedIndex);
        // A row scrolled out of view is drawn only once its scroll lands, which the browser handles before the next
        // frame. The menu waits for that frame, so it opens at the row.
        requestAnimationFrame(() => {
            const list = containerRef.current;
            if (!list) return;
            // Each drawn row's wrapper carries the virtualizer's data-index, and a grid's holds its tiles.
            const row = list.querySelector(`[data-index="${Math.floor(selectedIndex / columns)}"]`);
            const anchor = columns > 1 ? row?.children[selectedIndex % columns] : row;
            onMenu(items[selectedIndex], selectedIndex, anchor instanceof HTMLElement ? anchor : list);
        });
        return true;
    };

    const handleKeyDown = (e: KeyboardEvent<HTMLElement>) => {
        // React bubbles a key through its own tree, so a dialog that a row's menu portals to the body would reach the
        // list too: Enter in its field would open the row. Only a key pressed inside the list's own DOM is the list's.
        if (!(e.target instanceof Node) || !e.currentTarget.contains(e.target)) return;
        if (items.length === 0) return;
        const control = e.target instanceof Element ? e.target.closest(OWNS_ENTER_AND_SPACE) : null;
        // A row that is itself a button, as in Admin's tables, is no control in a row: the list's keys act on it.
        const onControl = control !== null && !control.hasAttribute('data-index');
        if (onControl && (e.key === 'Enter' || e.key === ' ')) return;

        if (selection && matchesKeyboardEvent(e.nativeEvent, SELECT_ALL_HOTKEY)) {
            e.preventDefault();
            selection.selectAll();
            return;
        }

        // A single selected row is the open one, so its Esc is left to the page, where a detail column closes it.
        if (selection && e.key === 'Escape' && selection.selectedCount > 1) {
            e.preventDefault();
            selection.clearSelection();
            return;
        }

        // After a row's menu closes, the focus is back on that row's ⋮ button, where Enter opens the menu again. A
        // key that moves the cursor hands the focus back to the list, so the next Enter opens the cursor's row.
        const leaveControl = () => {
            if (control) containerRef.current?.focus({ preventScroll: true });
        };

        const moveTo = (index: number) => {
            e.preventDefault();
            leaveControl();
            if (getId(items[index]) === cursor.cursorId) return;
            moveCursor(index, e.shiftKey);
            if (!e.shiftKey) notify(items[index], index);
        };

        const jumpTo = (index: number) => {
            e.preventDefault();
            leaveControl();
            moveCursor(index, false);
            notify(items[index], index);
        };

        switch (e.key) {
            case 'ArrowDown':
                // With no row to go on from, Down starts at the first row, also in a grid.
                moveTo(selectedIndex < 0 ? 0 : Math.min(selectedIndex + columns, items.length - 1));
                break;

            case 'ArrowUp':
                moveTo(Math.max(selectedIndex - columns, 0));
                break;

            case 'ArrowRight':
                if (columns > 1) moveTo(Math.min(selectedIndex + 1, items.length - 1));
                break;

            case 'ArrowLeft':
                if (columns > 1) moveTo(Math.max(selectedIndex - 1, 0));
                break;

            case ' ': {
                e.preventDefault();
                // The quick-look overlay is drawn before this event reaches the document, where a hotkey closes it on
                // Space, so the press that opened it would close it again.
                e.stopPropagation();
                if (selectedIndex >= 0) {
                    const id = getId(items[selectedIndex]);
                    if (onQuickLook) onQuickLook(id);
                    else onSelect(id);
                    scrollToIndex(selectedIndex);
                }
                break;
            }

            case 'Enter': {
                // Cmd or Ctrl+Enter is the form's submit, such as a file picker's, which confirms the picked row once.
                if (e.metaKey || e.ctrlKey) break;
                e.preventDefault();
                if (selectedIndex >= 0) {
                    onSelect(getId(items[selectedIndex]));
                    scrollToIndex(selectedIndex);
                }
                break;
            }

            // The menu key is the ContextMenu key or Shift+F10. F10 alone belongs to the browser.
            case 'ContextMenu':
            case 'F10':
                if (e.key === 'ContextMenu' || e.shiftKey) openMenu(e);
                break;

            // Backspace deletes too, the way Finder, Apple Mail and Contacts do on macOS.
            case 'Delete':
            case 'Backspace': {
                e.preventDefault();
                if (selectedIndex >= 0) {
                    onDelete?.(selection?.hasSelection ? selection.selectedItems : [items[selectedIndex]]);
                }
                break;
            }

            case 'PageUp':
            case 'Home':
                jumpTo(0);
                break;

            case 'PageDown':
            case 'End':
                jumpTo(items.length - 1);
                break;
        }
    };

    // The browser follows the menu key with a contextmenu event a keydown can't stop, so it opens the row's menu here,
    // before React's handlers. Bound on every render, so it reads this render's cursor and finds a late list.
    useEffect(() => {
        const list = containerRef.current;
        if (!list || !onMenu) return;
        const onContextMenu = (e: MouseEvent) => {
            if (isKeyboardContextMenu(e) && openMenu(e)) e.stopPropagation();
        };
        list.addEventListener('contextmenu', onContextMenu);
        return () => list.removeEventListener('contextmenu', onContextMenu);
    });

    return { selectedIndex, handleKeyDown };
}
