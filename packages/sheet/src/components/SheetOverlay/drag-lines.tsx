// The lines a header drag shows across the grid: where a resized row or column will end, and where a dragged freeze
// will fall. A leaf, so a drag's moves render only these.

import { useWorkbook } from '../../context';

export function DragLines() {
    const colsResizing = useWorkbook((c) => c.colsResizing);
    const rowsResizing = useWorkbook((c) => c.rowsResizing);
    const colsFreezeDragging = useWorkbook((c) => c.colsFreezeDragging);
    const rowsFreezeDragging = useWorkbook((c) => c.rowsFreezeDragging);
    const freezing = colsFreezeDragging || rowsFreezeDragging;
    return (
        <>
            <div className="sheet-change-size-line" hidden={!colsResizing && !rowsResizing && !freezing} />
            <div className="sheet-freeze-drag-line" hidden={!freezing} />
        </>
    );
}
