// The row header strip left of the grid: the row numbers, the hovered and selected rows, the resize handle and the
// freeze handle. Its mouse handlers hand the press to the state layer, such as handleHeaderMouseDown, and a right click
// or long press opens the row menu. A read-only grid resizes and freezes nothing, nor does one on which a field picks a
// range. ColumnHeader is its twin on the other axis.

import { SHEET_ROW_HEADER_WIDTH } from '@workspace/lib/sheets';
import { useLongPress } from '@workspace/ui/hooks/use-long-press';
import type React from 'react';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useWorkbook, WorkbookContext } from '../../context';
import type { Freeze } from '../../state';
import {
    computeRowHeaderRegions,
    freezeOf,
    getFrozenHandleTop,
    handleFreezeHandleMouseDown,
    handleHeaderMouseDown,
    handleSizeHandleMouseDown,
    overlayRegionForCell,
    rowLocation,
    rowLocationByIndex,
    selectTitlesMap,
    selectTitlesRange,
    sheetPoint,
} from '../../state';
import { useSheetContextMenu } from '../ContextMenu/useSheetContextMenu';
import { OverlayRegion } from './OverlayRegion';

export const RowHeader: React.FC = () => {
    const { getContext, setContext, refs } = useContext(WorkbookContext);
    const book = useWorkbook((c) => c.book);
    const currentSheetId = useWorkbook((c) => c.currentSheetId);
    const selections = useWorkbook((c) => c.selections);
    const visibledatarow = useWorkbook((c) => c.visibledatarow);
    const visibledatacolumn = useWorkbook((c) => c.visibledatacolumn);
    const cellmainHeight = useWorkbook((c) => c.cellmainHeight);
    const scrollTop = useWorkbook((c) => c.scrollTop);
    const rowsResizing = useWorkbook((c) => c.rowsResizing);
    const allowEdit = useWorkbook((c) => c.allowEdit);
    const pickingRange = useWorkbook((c) => c.pickingRange);
    const { onContextMenu, openAtPoint, anchor: rowMenuAnchor } = useSheetContextMenu('row');
    // A long press opens the row menu on touch, as it does on the cell area. A touch browser sends no contextmenu,
    // so without it a header has no menu there.
    const longPress = useLongPress<null>((_item, x, y) => openAtPoint(x, y));
    const contentRef = useRef<HTMLDivElement>(null);
    const [hoverLocation, setHoverLocation] = useState({
        row: -1,
        row_pre: -1,
        row_index: -1,
    });
    const freezeHandleTop = getFrozenHandleTop({ book, currentSheetId, visibledatarow, scrollTop });

    const onMouseMove = useCallback(
        (e: React.MouseEvent<HTMLDivElement, MouseEvent>) => {
            const ctx = getContext();
            if (ctx.rowsResizing) return;
            const cellArea = refs.cellArea.current;
            if (!cellArea) return;
            const [row_pre, row, row_index] = rowLocation(sheetPoint(ctx, e, cellArea).y, ctx.visibledatarow);
            if (row_pre !== hoverLocation.row_pre || row !== hoverLocation.row) {
                setHoverLocation({ row_pre, row, row_index });
            }
        },
        [getContext, hoverLocation.row, hoverLocation.row_pre, refs.cellArea],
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

    const onMouseLeave = useCallback(() => {
        if (getContext().rowsResizing) return;
        setHoverLocation({ row: -1, row_pre: -1, row_index: -1 });
    }, [getContext]);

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

    const selectedLocation = useMemo(() => {
        let rowTitleMap: Record<number, number> = {};
        for (const selection of selections ?? []) {
            rowTitleMap = selectTitlesMap(rowTitleMap, selection.row[0], selection.row[1]);
        }
        const selects: { row: number; row_pre: number; r1: number; r2: number }[] = [];
        for (const rows of selectTitlesRange(rowTitleMap)) {
            const r1 = rows[0];
            const r2 = rows[rows.length - 1];
            const row = rowLocationByIndex(r2, visibledatarow)[1];
            const row_pre = rowLocationByIndex(r1, visibledatarow)[0];
            if (typeof row_pre === 'number' && typeof row === 'number') {
                selects.push({ row, row_pre, r1, r2 });
            }
        }
        return selects;
    }, [selections, visibledatarow]);

    // The header follows the one scroll offset on the bus by translating its content. The scroll handler calls it
    // synchronously, so the header moves in step with the canvas labels, and the first call sets the offset on mount.
    useEffect(() => {
        const applyOffset = () => {
            if (contentRef.current) {
                contentRef.current.style.transform = `translateY(${-refs.globalCache.scrollTop}px)`;
            }
        };
        applyOffset();
        refs.globalCache.scrollListeners.add(applyOffset);
        return () => {
            refs.globalCache.scrollListeners.delete(applyOffset);
        };
    }, [refs.globalCache]);

    // The header splits into the body's panes on its own axis: a frozen band that stays put and a main band that
    // scrolls. Each band's clip cuts the highlights at the freeze boundary.
    const headerWidth = SHEET_ROW_HEADER_WIDTH - 1.5;
    const freeze = freezeOf({ book, currentSheetId, visibledatarow, visibledatacolumn });
    const rowFreeze: Freeze | undefined = freeze?.rows ? { rows: freeze.rows } : undefined;
    const regions = computeRowHeaderRegions(rowFreeze, headerWidth, cellmainHeight);
    const hoverRegion = overlayRegionForCell(regions, rowFreeze, hoverLocation.row_index, 0);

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
                            {selectedLocation.map(({ row, row_pre, r1, r2 }) => (
                                <div
                                    className="sheet-row-header-selected"
                                    key={`${r1}-${r2}`}
                                    style={{
                                        top: row_pre,
                                        height: row - row_pre - 1,
                                        width: headerWidth,
                                        display: 'block',
                                    }}
                                />
                            ))}
                        </OverlayRegion>
                    ))}
                    {/* The hover highlight and the resize handle exist once, in the region that holds the hovered row.
                        A read-only grid has no resize handle, as a resize there would be dropped. */}
                    <OverlayRegion {...hoverRegion}>
                        {changesLines && (
                            <div
                                className="sheet-rows-change-size"
                                onMouseDown={onRowSizeHandleMouseDown}
                                style={{
                                    top: hoverLocation.row - 5,
                                    width: headerWidth,
                                    opacity: rowsResizing ? 1 : 0,
                                }}
                            />
                        )}
                        {!rowsResizing && hoverLocation.row_index >= 0 ? (
                            <div
                                className="sheet-row-header-hover"
                                style={{
                                    top: hoverLocation.row_pre,
                                    height: hoverLocation.row - hoverLocation.row_pre - 1,
                                    width: headerWidth,
                                    display: 'block',
                                }}
                            />
                        ) : null}
                    </OverlayRegion>
                </div>
                {/* The freeze handle's position adds the scroll offset, so it stays put in the viewport while the content
                    scrolls. It sits outside the panes, so no clip cuts it, as none cuts the body's drag lines. A freeze
                    drag moves it directly. On a read-only grid it only shows the split and takes no press. */}
                <div ref={contentRef} style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
                    <div
                        className="sheet-rows-freeze-handle"
                        onMouseDown={onRowFreezeHandleMouseDown}
                        style={{
                            top: freezeHandleTop || 0,
                            pointerEvents: changesLines ? undefined : 'none',
                        }}
                    />
                </div>
            </div>
            {/* Beside the header, not in it: a portal's events still bubble up the React tree, so the pointer over the
                menu would hover the row or column behind it. */}
            {rowMenuAnchor}
        </>
    );
};
