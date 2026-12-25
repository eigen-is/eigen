// The row header strip left of the grid: the row numbers, the hovered and selected rows, the resize handle and the
// freeze handle. Its mouse handlers hand the press to the state layer, such as handleHeaderMouseDown, and a right click
// or long press opens the row menu. A read-only grid resizes and freezes nothing, nor does one on which a field picks a
// range. ColumnHeader is its twin on the other axis.

import { SHEET_ROW_HEADER_WIDTH } from '@workspace/lib/sheets';
import { useLongPress } from '@workspace/ui/hooks/use-long-press';
import type React from 'react';
import { useCallback, useContext, useState } from 'react';
import { useWorkbook, WorkbookContext } from '../../context';
import { useFreeze } from '../../hooks/useFreeze';
import type { Freeze } from '../../state';
import {
    computeRowHeaderRegions,
    getFrozenHandleTop,
    handleFreezeHandleMouseDown,
    handleHeaderMouseDown,
    handleSizeHandleMouseDown,
    overlayRegionForCell,
    rowLocation,
    rowLocationByIndex,
    sheetPoint,
} from '../../state';
import { useSheetContextMenu } from '../ContextMenu/useSheetContextMenu';
import { HeaderSelection } from './header-selection';
import { OverlayRegion } from './OverlayRegion';

export const RowHeader: React.FC = () => {
    const { getContext, setContext, refs } = useContext(WorkbookContext);
    const freeze = useFreeze();
    const cellmainHeight = useWorkbook((c) => c.cellmainHeight);
    const rowsResizing = useWorkbook((c) => c.rowsResizing);
    const rowEdges = useWorkbook((c) => c.visibledatarow);
    const allowEdit = useWorkbook((c) => c.allowEdit);
    const pickingRange = useWorkbook((c) => c.pickingRange);
    const { onContextMenu, openAtPoint, anchor: rowMenuAnchor } = useSheetContextMenu('row');
    // A long press opens the row menu on touch, as it does on the cell area. A touch browser sends no contextmenu,
    // so without it a header has no menu there.
    const longPress = useLongPress<null>((_item, x, y) => openAtPoint(x, y));
    // The row under the pointer, or -1.
    const [hovered, setHovered] = useState(-1);
    // While a resize runs, the handle stays with the row it resizes, wherever the pointer goes.
    const line = useWorkbook((c) => (c.rowsResizing ? c.rowsResizeStart[1] : hovered));

    const onMouseMove = useCallback(
        (e: React.MouseEvent<HTMLDivElement, MouseEvent>) => {
            const ctx = getContext();
            // The resized row keeps the hover, as a drag that ends on the header moves its edge to the pointer.
            if (ctx.rowsResizing) return;
            const cellArea = refs.cellArea.current;
            if (!cellArea) return;
            setHovered(rowLocation(sheetPoint(ctx, e, cellArea).y, ctx.visibledatarow)[2]);
        },
        [getContext, refs.cellArea],
    );

    const onMouseDown = useCallback(
        (e: React.MouseEvent<HTMLDivElement, MouseEvent>) => {
            const { nativeEvent } = e;
            if (getContext().pickingRange) e.preventDefault();
            setContext((draftCtx, apply) => {
                const cellArea = refs.cellArea.current;
                const cellInput = refs.cellInput.current;
                if (!cellArea || !cellInput) return;
                handleHeaderMouseDown(
                    draftCtx,
                    apply,
                    refs.globalCache,
                    nativeEvent,
                    cellArea,
                    cellInput,
                    refs.fxInput.current,
                    'row',
                );
            });
        },
        [getContext, refs.cellArea, refs.globalCache, refs.cellInput, refs.fxInput, setContext],
    );

    const onMouseLeave = useCallback(() => setHovered(-1), []);

    const onRowSizeHandleMouseDown = useCallback(
        (e: React.MouseEvent<HTMLDivElement, MouseEvent>) => {
            const { nativeEvent } = e;
            setContext((draftCtx) => {
                const workbookContainer = refs.workbookContainer.current;
                const cellArea = refs.cellArea.current;
                if (!workbookContainer || !cellArea) return;
                handleSizeHandleMouseDown(draftCtx, nativeEvent, 'rows', workbookContainer, cellArea);
            });
            e.stopPropagation();
        },
        [refs.cellArea, refs.workbookContainer, setContext],
    );

    const onRowFreezeHandleMouseDown = useCallback(
        (e: React.MouseEvent<HTMLDivElement, MouseEvent>) => {
            const { nativeEvent } = e;
            setContext((draftCtx) => {
                const workbookContainer = refs.workbookContainer.current;
                const cellArea = refs.cellArea.current;
                if (!workbookContainer || !cellArea) return;
                handleFreezeHandleMouseDown(draftCtx, nativeEvent, 'rows', workbookContainer, cellArea);
            });
            e.stopPropagation();
        },
        [refs.cellArea, refs.workbookContainer, setContext],
    );

    // The header splits into the body's panes on its own axis: a frozen band that stays put and a main band that
    // scrolls. Each band's clip cuts the highlights at the freeze boundary.
    const headerWidth = SHEET_ROW_HEADER_WIDTH - 1.5;
    const rowFreeze: Freeze | undefined = freeze?.rows ? { rows: freeze.rows } : undefined;
    const regions = computeRowHeaderRegions(rowFreeze, headerWidth, cellmainHeight);

    // A row past the edges laid out, such as after a switch to a smaller sheet, shows nothing.
    const laidOut = line >= 0 && line < rowEdges.length;
    const [start, end] = laidOut ? rowLocationByIndex(line, rowEdges) : [0, 0];
    const hoverRegion = overlayRegionForCell(regions, rowFreeze, line, 0);

    // A read-only grid changes no lines, and while a field picks a range a press on a header only selects.
    const changesLines = allowEdit && !pickingRange;

    return (
        <>
            <div
                className="sheet-row-header"
                style={{
                    width: headerWidth,
                    height: cellmainHeight,
                }}
                onMouseMove={onMouseMove}
                onMouseDown={onMouseDown}
                onMouseLeave={onMouseLeave}
                onContextMenu={onContextMenu}
                {...longPress.bind(null)}
            >
                {/* The container is pulled up 2px by its margin and padding. This wrapper moves 2px back down, so the
                    regions inside use grid coordinates. The offset must sit on an ancestor, because OverlayRegion pins
                    its content to the origin of its containing block. */}
                <div style={{ position: 'absolute', top: 2, right: 0, bottom: 0, left: 0, pointerEvents: 'none' }}>
                    {/* Each region draws every selected highlight in content coordinates. Its clip shows only its own
                        part. */}
                    {regions.map(({ pane, ...rect }) => (
                        <OverlayRegion key={pane} {...rect}>
                            <HeaderSelection axis="row" thickness={headerWidth} />
                        </OverlayRegion>
                    ))}
                    {/* The hover highlight and the resize handle exist once, in the region that holds the hovered or
                        resized row. A read-only grid has no resize handle, as a resize there would be dropped. */}
                    <OverlayRegion {...hoverRegion}>
                        {changesLines && (
                            <div
                                className="sheet-rows-change-size"
                                onMouseDown={onRowSizeHandleMouseDown}
                                style={{
                                    top: end - 5,
                                    width: headerWidth,
                                    opacity: rowsResizing ? 1 : 0,
                                }}
                            />
                        )}
                        {!rowsResizing && laidOut ? (
                            <div
                                className="sheet-row-header-hover"
                                style={{
                                    top: start,
                                    height: end - start - 1,
                                    width: headerWidth,
                                    display: 'block',
                                }}
                            />
                        ) : null}
                    </OverlayRegion>
                </div>
                {/* The handle sits outside the panes, so no clip cuts it, as none cuts the body's drag lines. A freeze drag
                    moves it directly. On a read-only grid it only shows the split and takes no press. */}
                <div
                    className="sheet-rows-freeze-handle"
                    onMouseDown={onRowFreezeHandleMouseDown}
                    style={{
                        top: getFrozenHandleTop(freeze),
                        pointerEvents: changesLines ? undefined : 'none',
                    }}
                />
            </div>
            {/* Beside the header, not in it: a portal's events still bubble up the React tree, so the pointer over the
                menu would hover the row or column behind it. */}
            {rowMenuAnchor}
        </>
    );
};
