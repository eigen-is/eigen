// The scrolling cell area under the overlay, which takes the grid's presses, menu and scroll from the overlay and shows
// the pointer's cursor: a crosshair while a drag extends the selection, a hand on a filter button or on a cell's glyph.
// It scrolls to where a version asks, such as a jump to a far cell. A hover renders only this leaf: the overlay inside
// it is the children the overlay hands in.

import type React from 'react';
import { useContext, useEffect } from 'react';
import { useWorkbook, WorkbookContext } from '../../context';

type Props = Omit<React.HTMLAttributes<HTMLDivElement>, 'className' | 'style' | 'onScroll'> & {
    width: number;
    height: number;
    onScroll: () => void;
};

export function CellArea({ width, height, onScroll, children, ...handlers }: Props) {
    const { cellArea: cellAreaRef } = useContext(WorkbookContext).refs;
    const extending = useWorkbook((c) => c.cellSelectExtending);
    const filterButtonHover = useWorkbook((c) => c.filterButtonHover);
    const glyphHover = useWorkbook((c) => c.cellGlyphHover);
    const allowEdit = useWorkbook((c) => c.allowEdit);
    const scrollRequest = useWorkbook((c) => c.scrollRequest);

    // Keyed on scrollRequest, not on the scrollLeft and scrollTop mirror: the Session copies that into every step and
    // version, which would rewind a scroll in progress. Its tick runs at once, as the next version lays out on it.
    useEffect(() => {
        const area = cellAreaRef.current;
        if (!scrollRequest || !area) return;
        if (scrollRequest.left != null) area.scrollLeft = scrollRequest.left;
        if (scrollRequest.top != null) area.scrollTop = scrollRequest.top;
        onScroll();
    }, [scrollRequest, cellAreaRef, onScroll]);

    return (
        <div
            ref={cellAreaRef}
            className="sheet-cell-area"
            {...handlers}
            onScroll={onScroll}
            // A hovered glyph also stands the drag handles' cursors down.
            data-glyph-hover={glyphHover}
            style={{
                width,
                height,
                cursor: extending
                    ? 'crosshair'
                    : filterButtonHover != null || (allowEdit && glyphHover != null)
                      ? 'pointer'
                      : 'default',
            }}
        >
            {children}
        </div>
    );
}
