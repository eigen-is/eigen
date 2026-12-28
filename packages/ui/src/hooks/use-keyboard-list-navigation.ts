// The keyboard model of a virtual list or grid of rows, such as Drive's listing, mail's message list or a contact
// list: the arrows move a cursor, Enter opens the row, Space quick-looks it, Delete removes it, the menu key opens its
// menu, ⌘A selects every row and Esc clears a selection of two or more. The list spreads the returned handleKeyDown on
// its focusable container, and the hook keeps the focus there while nothing else holds it and no dialog or menu is open.

import { matchesKeyboardEvent } from '@tanstack/react-hotkeys';
import { SELECT_ALL_HOTKEY } from '@workspace/lib/constants/hotkeys';
import type { KeyboardEvent, RefObject } from 'react';
import { useEffect, useRef, useState } from 'react';
import { isKeyboardContextMenu } from '../components/context-menu/use-context-menu';
import { isTypingTarget } from './is-typing-target';
import { isDialogOpen, isMenuOpen } from './use-dialog-open';
import type { UseListSelectionReturn } from './use-list-selection';

// A control inside a row with its own Enter and Space, such as the row's ⋮ button. A row's name link is not one: it
// stands for the row, so Enter there still opens the row.
const OWNS_ENTER_AND_SPACE = 'button, input, select, textarea';

// Both props or neither. With both, the parent owns the cursor, such as a list that tracks it by id so it survives a
// new sort. The hook then moves from cursorIndex, reports each move to onCursorChange, and leaves activeId alone,
// since the parent decides where the cursor goes when a row opens.
type LiftedCursorOptions =
    | { cursorIndex: number; onCursorChange: (index: number) => void }
    | { cursorIndex?: undefined; onCursorChange?: undefined };

type UseKeyboardListNavigationOptions<T> = {
    items: readonly T[];
    activeId?: string;
    getId: (item: T) => string;
    onSelect: (id: string) => void;
    onQuickLook?: (id: string) => void;
    containerRef: RefObject<HTMLElement | null>;
    onDelete?: (item: T) => void;
    // Shift+F10 and the ContextMenu key call this for the row Enter would open, so the list opens that row's menu at
    // anchor, as its ⋮ button would. The anchor is the row, a grid's tile, or the list when neither is drawn.
    onMenu?: (item: T, index: number, anchor: HTMLElement) => void;
    shouldNotify?: (item: T, index: number) => boolean;
    selection?: UseListSelectionReturn<T>;
    columns?: number;
    // The list draws only the rows near the view, so a key brings its row in through the list's virtualizer.
    scrollToIndex: (index: number) => void;
    // Off while another part of the page owns typing, such as mail's inline composer. The list then neither takes the
    // focus on mount nor takes it back from <body>, so the arrows can't switch conversations under a half-written
    // reply. On by default.
    reclaimFocus?: boolean;
} & LiftedCursorOptions;

type UseKeyboardListNavigationReturn = {
    selectedIndex: number;
    handleKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
};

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
    cursorIndex,
    onCursorChange,
}: UseKeyboardListNavigationOptions<T>): UseKeyboardListNavigationReturn {
    const lifted = cursorIndex !== undefined;
    const [internalIndex, setInternalIndex] = useState(-1);
    const selectedIndex = cursorIndex ?? internalIndex;
    const setSelectedIndex: (index: number) => void = onCursorChange ?? setInternalIndex;

    const getIdRef = useRef(getId);
    useEffect(() => {
        getIdRef.current = getId;
    });

    useEffect(() => {
        if (lifted) return;
        if (activeId && items.length > 0) {
            const index = items.findIndex((item) => getIdRef.current(item) === activeId);
            if (index !== -1) {
                setInternalIndex(index);
            }
        } else {
            setInternalIndex(-1);
        }
    }, [lifted, activeId, items]);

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

    const updateSelection = (item: T, e: KeyboardEvent<HTMLElement>) => {
        if (!selection) return;
        const id = getId(item);
        if (e.shiftKey) selection.selectRange(id);
        else selection.select(id);
    };

    // ⌘A on a list nobody clicked yet selects every row while the cursor is still at -1. Space, Enter, Delete and the
    // menu key then act on the topmost selected row, and a list's onDelete may widen that to the whole selection.
    const targetIndex = () =>
        selectedIndex >= 0 && selectedIndex < items.length
            ? selectedIndex
            : items.findIndex((item) => selection?.isSelected(getId(item)));

    // With no row to act on, the key does nothing here, and the page behind the list may open its own menu.
    const openMenu = (e: KeyboardEvent<HTMLElement> | MouseEvent) => {
        const index = targetIndex();
        if (!onMenu || index < 0) return false;
        e.preventDefault();
        scrollToIndex(index);
        // A row scrolled out of view is drawn only once its scroll lands, which the browser handles before the next
        // frame. The menu waits for that frame, so it opens at the row.
        const item = items[index];
        requestAnimationFrame(() => {
            const list = containerRef.current;
            if (!list) return;
            // Each drawn row's wrapper carries the virtualizer's data-index, and a grid's holds its tiles.
            const row = list.querySelector(`[data-index="${Math.floor(index / columns)}"]`);
            const anchor = columns > 1 ? row?.children[index % columns] : row;
            onMenu(item, index, anchor instanceof HTMLElement ? anchor : list);
        });
        return true;
    };

    const handleKeyDown = (e: KeyboardEvent<HTMLElement>) => {
        // React bubbles a key through its own tree, so a dialog that a row's menu portals to the body would reach the
        // list too: Enter in its field would open the row. Only a key pressed inside the list's own DOM is the list's.
        if (!(e.target instanceof Node) || !e.currentTarget.contains(e.target)) return;
        if (items.length === 0) return;
        const onControl = e.target instanceof Element && e.target.closest(OWNS_ENTER_AND_SPACE) !== null;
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
            if (onControl) containerRef.current?.focus({ preventScroll: true });
        };

        const moveTo = (computeNext: (prev: number) => number) => {
            e.preventDefault();
            leaveControl();
            const next = computeNext(selectedIndex);
            if (next >= 0 && next !== selectedIndex) {
                updateSelection(items[next], e);
                if (!e.shiftKey) notify(items[next], next);
                scrollToIndex(next);
            }
            setSelectedIndex(next);
        };

        const jumpTo = (index: number) => {
            e.preventDefault();
            leaveControl();
            setSelectedIndex(index);
            selection?.select(getId(items[index]));
            notify(items[index], index);
            scrollToIndex(index);
        };

        switch (e.key) {
            case 'ArrowDown':
                // With no row under the cursor, Down starts at the first row, also in a grid.
                moveTo((prev) => (prev < 0 ? 0 : Math.min(prev + columns, items.length - 1)));
                break;

            case 'ArrowUp':
                moveTo((prev) => Math.max(prev - columns, 0));
                break;

            case 'ArrowRight':
                if (columns > 1) moveTo((prev) => Math.min(prev + 1, items.length - 1));
                break;

            case 'ArrowLeft':
                if (columns > 1) moveTo((prev) => Math.max(prev - 1, 0));
                break;

            case ' ': {
                e.preventDefault();
                // React renders the quick-look overlay before this native event finishes bubbling. The overlay
                // closes on Space through a hotkey on the document, so without this it would close again on the
                // same press that opened it.
                e.stopPropagation();
                const index = targetIndex();
                if (index >= 0) {
                    const id = getId(items[index]);
                    if (onQuickLook) onQuickLook(id);
                    else onSelect(id);
                    scrollToIndex(index);
                }
                break;
            }

            case 'Enter': {
                // Cmd or Ctrl+Enter is the form's submit, such as a file picker's, which confirms the picked row once.
                if (e.metaKey || e.ctrlKey) break;
                e.preventDefault();
                const index = targetIndex();
                if (index >= 0) {
                    onSelect(getId(items[index]));
                    scrollToIndex(index);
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
                const index = targetIndex();
                if (onDelete && index >= 0) onDelete(items[index]);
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
