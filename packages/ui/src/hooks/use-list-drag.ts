// Makes the rows of a list draggable, such as messages in Mail or people in a member list. A drag carries the ids of
// the whole selection when it starts on a selected row, and of that row alone otherwise, under one payload type that
// useListDropTarget reads. Dragging several shows a count badge in place of the row.

import { useCallback, useState } from 'react';
import type { UseListSelectionReturn } from './use-list-selection';

export const EIGEN_DRAG_TYPE = 'application/eigen-drag';

type UseListDragOptions<T> = {
    selection: UseListSelectionReturn<T>;
    getId: (item: T) => string;
    dragType: string;
};

export function useListDrag<T>({ selection, getId, dragType }: UseListDragOptions<T>) {
    const [isDragging, setIsDragging] = useState(false);
    const [draggedItems, setDraggedItems] = useState<readonly T[]>([]);

    const getDragProps = useCallback(
        (item: T) => ({
            draggable: true,
            onDragStart: (e: React.DragEvent) => {
                const selected = selection.isSelected(getId(item));
                // select() lands next render; this render's selectedItems is still the old selection.
                if (!selected) selection.select(getId(item));
                const items = selected ? selection.selectedItems : [item];
                setDraggedItems(items);
                setIsDragging(true);

                e.dataTransfer.setData(
                    EIGEN_DRAG_TYPE,
                    JSON.stringify({
                        type: dragType,
                        ids: items.map(getId),
                    }),
                );
                e.dataTransfer.effectAllowed = 'move';

                if (items.length > 1) {
                    const badge = document.createElement('div');
                    badge.textContent = `${items.length} items`;
                    badge.className = 'drag-badge';
                    document.body.appendChild(badge);
                    e.dataTransfer.setDragImage(badge, 0, 0);
                    requestAnimationFrame(() => document.body.removeChild(badge));
                }
            },
            onDragEnd: () => {
                setIsDragging(false);
                setDraggedItems([]);
            },
        }),
        [selection, getId, dragType],
    );

    return { isDragging, draggedItems, getDragProps };
}
