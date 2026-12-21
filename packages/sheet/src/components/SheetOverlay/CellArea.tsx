// The scrolling cell area under the overlay, which takes the grid's presses, menu and scroll from the overlay and shows
// the pointer's cursor: a crosshair while a drag extends the selection, a hand on a filter button or on a cell's glyph.
// A hover renders only this leaf: the overlay inside it is the children the overlay hands in.

import type React from 'react';
import { useContext } from 'react';
import { useWorkbook, WorkbookContext } from '../../context';

type Props = Omit<React.HTMLAttributes<HTMLDivElement>, 'className' | 'style'>;

export function CellArea({ children, ...handlers }: Props) {
    const { cellArea: cellAreaRef } = useContext(WorkbookContext).refs;
    const width = useWorkbook((c) => c.cellmainWidth);
    const height = useWorkbook((c) => c.cellmainHeight);
    const extending = useWorkbook((c) => c.cellSelectExtending);
    const filterButtonHover = useWorkbook((c) => c.filterButtonHover);
    const glyphHover = useWorkbook((c) => c.cellGlyphHover);
    const allowEdit = useWorkbook((c) => c.allowEdit);
    return (
        <div
            ref={cellAreaRef}
            className="sheet-cell-area"
            {...handlers}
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
