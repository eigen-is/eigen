// The column header strip above the grid: the column letters, the hovered and selected columns, the resize handle and
// the freeze handle. Its mouse handlers hand the press to the state layer, such as handleHeaderMouseDown, and a right
// click or long press opens the column menu. A read-only grid resizes and freezes nothing, nor does one on which a
// field picks a range. RowHeader is its twin on the other axis.

import { SHEET_COLUMN_HEADER_HEIGHT } from '@workspace/lib/sheets';
import { useLongPress } from '@workspace/ui/hooks/use-long-press';
import { ChevronDown } from 'lucide-react';
import type React from 'react';
import { useCallback, useContext, useState } from 'react';
import { useWorkbook, WorkbookContext } from '../../context';
import { useFreeze } from '../../hooks/useFreeze';
import type { Freeze } from '../../state';
import {
    colLocation,
    colLocationByIndex,
    computeColumnHeaderRegions,
    getFrozenHandleLeft,
    handleFreezeHandleMouseDown,
    handleHeaderMouseDown,
    handleSizeHandleMouseDown,
    overlayRegionForCell,
    sheetPoint,
} from '../../state';
import { fitColumn } from '../../state/writers/layout';
import { useSheetContextMenu } from '../ContextMenu/useSheetContextMenu';
import { HeaderSelection } from './header-selection';
import { OverlayRegion } from './OverlayRegion';

export const ColumnHeader: React.FC = () => {
    const { getContext, setContext, refs } = useContext(WorkbookContext);
    const freeze = useFreeze();
    const cellmainWidth = useWorkbook((c) => c.cellmainWidth);
    const colsResizing = useWorkbook((c) => c.colsResizing);
    const columnEdges = useWorkbook((c) => c.visibledatacolumn);
    const allowEdit = useWorkbook((c) => c.allowEdit);
    const pickingRange = useWorkbook((c) => c.pickingRange);
    const { onContextMenu, openAtPoint, anchor: columnMenuAnchor } = useSheetContextMenu('column');
    // A long press opens the column menu on touch, as it does on the cell area. A touch browser sends no contextmenu,
    // so without it a header has no menu there.
    const longPress = useLongPress<null>((_item, x, y) => openAtPoint(x, y));
    // The column under the pointer, or -1.
    const [hovered, setHovered] = useState(-1);
    // While a resize runs, the handle stays with the column it resizes, wherever the pointer goes.
    const line = useWorkbook((c) => (c.colsResizing ? c.colsResizeStart[1] : hovered));

    const onMouseMove = useCallback(
        (e: React.MouseEvent<HTMLDivElement, MouseEvent>) => {
            const ctx = getContext();
            // The resized column keeps the hover, as a drag that ends on the header moves its edge to the pointer.
            if (ctx.colsResizing) return;
            const cellArea = refs.cellArea.current;
            if (!cellArea) return;
            setHovered(colLocation(sheetPoint(ctx, e, cellArea).x, ctx.visibledatacolumn)[2]);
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
                    'column',
                );
            });
        },
        [getContext, refs.cellArea, refs.globalCache, refs.cellInput, refs.fxInput, setContext],
    );

    const onMouseLeave = useCallback(() => setHovered(-1), []);

    const onColSizeHandleMouseDown = useCallback(
        (e: React.MouseEvent<HTMLDivElement, MouseEvent>) => {
            const { nativeEvent } = e;
            setContext((draftCtx) => {
                const workbookContainer = refs.workbookContainer.current;
                const cellArea = refs.cellArea.current;
                if (!workbookContainer || !cellArea) return;
                handleSizeHandleMouseDown(draftCtx, nativeEvent, 'columns', workbookContainer, cellArea);
            });
            e.stopPropagation();
        },
        [refs.cellArea, refs.workbookContainer, setContext],
    );

    const onColSizeHandleDoubleClick = useCallback(
        (e: React.MouseEvent<HTMLDivElement, MouseEvent>) => {
            setContext((draftCtx, apply) => fitColumn(draftCtx, apply, hovered));
            e.stopPropagation();
        },
        [hovered, setContext],
    );

    const onColFreezeHandleMouseDown = useCallback(
        (e: React.MouseEvent<HTMLDivElement, MouseEvent>) => {
            const { nativeEvent } = e;
            setContext((draftCtx) => {
                const workbookContainer = refs.workbookContainer.current;
                const cellArea = refs.cellArea.current;
                if (!workbookContainer || !cellArea) return;
                handleFreezeHandleMouseDown(draftCtx, nativeEvent, 'columns', workbookContainer, cellArea);
            });
            e.stopPropagation();
        },
        [refs.cellArea, refs.workbookContainer, setContext],
    );

    // The header splits into the body's panes on its own axis: a frozen band that stays put and a main band that
    // scrolls. Each band's clip cuts the highlights at the freeze boundary.
    const headerHeight = SHEET_COLUMN_HEADER_HEIGHT - 1.5;
    const colFreeze: Freeze | undefined = freeze?.columns ? { columns: freeze.columns } : undefined;
    const regions = computeColumnHeaderRegions(colFreeze, cellmainWidth, headerHeight);

    // A column past the edges laid out, such as after a switch to a smaller sheet, shows nothing.
    const laidOut = line >= 0 && line < columnEdges.length;
    const [start, end] = laidOut ? colLocationByIndex(line, columnEdges) : [0, 0];
    const hoverRegion = overlayRegionForCell(regions, colFreeze, 0, line);

    // A read-only grid changes no lines, and while a field picks a range a press on a header only selects.
    const changesLines = allowEdit && !pickingRange;

    return (
        <>
            <div
                className="sheet-col-header"
                style={{
                    height: headerHeight,
                }}
                onMouseMove={onMouseMove}
                onMouseDown={onMouseDown}
                onMouseLeave={onMouseLeave}
                onContextMenu={onContextMenu}
                {...longPress.bind(null)}
            >
                {/* Each region draws every selected highlight in content coordinates. Its clip shows only its own part. */}
                {regions.map(({ pane, ...rect }) => (
                    <OverlayRegion key={pane} {...rect}>
                        <HeaderSelection axis="column" thickness={headerHeight} />
                    </OverlayRegion>
                ))}
                {/* The hover highlight and the resize handle exist once, in the region that holds the hovered or
                    resized column. A read-only grid has no resize handle, as a resize there would be dropped. */}
                <OverlayRegion {...hoverRegion}>
                    {changesLines && (
                        <div
                            className="sheet-cols-change-size"
                            id="sheet-cols-change-size"
                            onMouseDown={onColSizeHandleMouseDown}
                            onDoubleClick={onColSizeHandleDoubleClick}
                            style={{
                                left: end - 5,
                                height: headerHeight,
                                opacity: colsResizing ? 1 : 0,
                            }}
                        />
                    )}
                    {!colsResizing && laidOut ? (
                        <div
                            className="sheet-col-header-hover"
                            style={{
                                left: start,
                                width: end - start - 1,
                                height: headerHeight,
                                display: 'block',
                            }}
                        >
                            {changesLines && (
                                <span
                                    className="header-arrow"
                                    role="button"
                                    aria-label="Column options"
                                    tabIndex={0}
                                    onClick={onContextMenu}
                                    onKeyDown={(e) => {
                                        if (e.key !== 'Enter' && e.key !== ' ') return;
                                        e.preventDefault();
                                        const rect = e.currentTarget.getBoundingClientRect();
                                        openAtPoint(rect.left, rect.bottom);
                                    }}
                                >
                                    <ChevronDown
                                        width={12}
                                        height={12}
                                        className="text-muted-foreground"
                                        aria-hidden="true"
                                    />
                                </span>
                            )}
                        </div>
                    ) : null}
                </OverlayRegion>
                {/* The handle sits outside the panes, so no clip cuts it, as none cuts the body's drag lines. A freeze drag
                    moves it directly. On a read-only grid it only shows the split and takes no press. */}
                <div
                    className="sheet-cols-freeze-handle"
                    onMouseDown={onColFreezeHandleMouseDown}
                    style={{
                        left: getFrozenHandleLeft(freeze),
                        pointerEvents: changesLines ? undefined : 'none',
                    }}
                />
            </div>
            {/* Beside the header, not in it: a portal's events still bubble up the React tree, so the pointer over the
                menu would hover the row or column behind it. */}
            {columnMenuAnchor}
        </>
    );
};
