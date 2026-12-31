// The selection of a list of rows, such as files, emails or people: a click selects one row, a
// Shift-click a range from the anchor and a Cmd- or Ctrl-click toggles one. It also holds the cursor,
// the row touched last, where the keys start, which a Cmd-click off or a cleared selection drops. The
// list draws the selected rows and its context menu, drag and keyboard act on them.

import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';

type UseListSelectionOptions<T> = {
    items: readonly T[];
    getId: (item: T) => string;
    // The row whose detail the page has open, for a list where the closed row should not look selected.
    // A row that opens becomes the selection, also when a link or the back button opens it.
    openId?: string;
};

export type UseListSelectionReturn<T> = {
    selectedIds: ReadonlySet<string>;
    isSelected: (id: string) => boolean;
    selectedItems: readonly T[];
    selectedCount: number;
    hasSelection: boolean;
    select: (id: string) => void;
    toggle: (id: string) => void;
    selectRange: (toId: string) => void;
    selectAll: () => void;
    setSelection: (ids: readonly string[]) => void;
    clearSelection: () => void;
    // An id, so the cursor stays on its row through a new sort. The row may have left the list.
    cursorId: string | null;
    setCursor: (id: string | null) => void;
    handleItemClick: (id: string, e: React.MouseEvent) => void;
};

export function useListSelection<T>({ items, getId, openId }: UseListSelectionOptions<T>): UseListSelectionReturn<T> {
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    const [cursorId, setCursor] = useState<string | null>(null);
    // The row a Shift-click range starts from. Only selectRange reads it and no render shows it, so a ref.
    const anchorRef = useRef<string | null>(null);

    const select = useCallback((id: string) => {
        setSelectedIds(new Set([id]));
        setCursor(id);
        anchorRef.current = id;
    }, []);

    const toggle = useCallback(
        (id: string) => {
            const next = new Set(selectedIds);
            const removed = next.delete(id);
            if (!removed) next.add(id);
            setSelectedIds(next);
            setCursor(removed ? null : id);
            anchorRef.current = removed ? null : id;
        },
        [selectedIds],
    );

    const selectRange = useCallback(
        (toId: string) => {
            setCursor(toId);
            const toIndex = items.findIndex((i) => getId(i) === toId);
            // A row that can't be selected, such as an account outside the organization, takes the cursor only.
            if (toIndex === -1) return;
            const listedAnchor = items.findIndex((i) => getId(i) === anchorRef.current);
            // Without an anchor, the topmost selected row has the stripe, so the range starts there.
            const anchorIndex = listedAnchor >= 0 ? listedAnchor : items.findIndex((i) => selectedIds.has(getId(i)));
            if (anchorIndex === -1) {
                select(toId);
                return;
            }
            anchorRef.current = getId(items[anchorIndex]);

            const start = Math.min(anchorIndex, toIndex);
            const end = Math.max(anchorIndex, toIndex);
            const ids = new Set<string>();
            for (let i = start; i <= end; i++) {
                ids.add(getId(items[i]));
            }
            setSelectedIds(ids);
        },
        [items, getId, select, selectedIds],
    );

    const selectAll = useCallback(() => {
        setSelectedIds(new Set(items.map(getId)));
    }, [items, getId]);

    // Set the whole selection to an explicit subset (leaves the anchor untouched, like selectAll).
    const setSelection = useCallback((ids: readonly string[]) => {
        setSelectedIds(new Set(ids));
    }, []);

    const clearSelection = useCallback(() => {
        setSelectedIds(new Set());
        setCursor(null);
        anchorRef.current = null;
    }, []);

    // A selection the user built with Shift or Cmd stays when the detail closes.
    const onClose = useEffectEvent((id: string) => {
        if (selectedIds.size === 1 && selectedIds.has(id)) clearSelection();
    });
    useEffect(() => {
        if (!openId) return;
        select(openId);
        return () => onClose(openId);
    }, [openId, select]);

    const handleItemClick = useCallback(
        (id: string, e: React.MouseEvent) => {
            if (e.shiftKey) selectRange(id);
            else if (e.metaKey || e.ctrlKey) toggle(id);
            else select(id);
        },
        [select, toggle, selectRange],
    );

    const isSelected = useCallback((id: string) => selectedIds.has(id), [selectedIds]);

    const selectedItems = useMemo(
        () => items.filter((item) => selectedIds.has(getId(item))),
        [items, selectedIds, getId],
    );

    return {
        selectedIds,
        isSelected,
        selectedItems,
        selectedCount: selectedItems.length,
        hasSelection: selectedItems.length > 0,
        select,
        toggle,
        selectRange,
        selectAll,
        setSelection,
        clearSelection,
        cursorId,
        setCursor,
        handleItemClick,
    };
}
