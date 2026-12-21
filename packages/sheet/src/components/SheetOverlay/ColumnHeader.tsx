// The column header strip above the grid: the column letters, the hovered and selected columns, the resize handle and
// the freeze handle. Its mouse handlers hand the press to the state layer, such as handleHeaderMouseDown, and a right
// click or long press opens the column menu. A read-only grid resizes and freezes nothing, nor does one on which a
// field picks a range. RowHeader is its twin on the other axis.

import { SHEET_COLUMN_HEADER_HEIGHT } from '@workspace/lib/sheets';
import { useLongPress } from '@workspace/ui/hooks/use-long-press';
import { ChevronDown } from 'lucide-react';
import type React from 'react';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useWorkbook, WorkbookContext } from '../../context';
import type { Freeze } from '../../state';
import {
    colLocation,
    colLocationByIndex,
    computeColumnHeaderRegions,
    freezeOf,
    getFrozenHandleLeft,
    handleFreezeHandleMouseDown,
    handleHeaderMouseDown,
    handleSizeHandleMouseDown,
    overlayRegionForCell,
    selectTitlesMap,
    selectTitlesRange,
    sheetPoint,
} from '../../state';
import { fitColumn } from '../../state/writers/layout';
import { useSheetContextMenu } from '../ContextMenu/useSheetContextMenu';
import { OverlayRegion } from './OverlayRegion';

export const ColumnHeader: React.FC = () => {
    const { getContext, setContext, refs } = useContext(WorkbookContext);
    const book = useWorkbook((c) => c.book);
    const currentSheetId = useWorkbook((c) => c.currentSheetId);
    const selections = useWorkbook((c) => c.selections);
    const visibledatarow = useWorkbook((c) => c.visibledatarow);
    const visibledatacolumn = useWorkbook((c) => c.visibledatacolumn);
    const cellmainWidth = useWorkbook((c) => c.cellmainWidth);
    const scrollLeft = useWorkbook((c) => c.scrollLeft);
    const colsResizing = useWorkbook((c) => c.colsResizing);
    const allowEdit = useWorkbook((c) => c.allowEdit);
    const pickingRange = useWorkbook((c) => c.pickingRange);
    const { onContextMenu, openAtPoint, anchor: columnMenuAnchor } = useSheetContextMenu('column');
    // A long press opens the column menu on touch, as it does on the cell area. A touch browser sends no contextmenu,
    // so without it a header has no menu there.
    const longPress = useLongPress<null>((_item, x, y) => openAtPoint(x, y));
    const contentRef = useRef<HTMLDivElement>(null);
    const [hoverLocation, setHoverLocation] = useState({
        col: -1,
        col_pre: -1,
        col_index: -1,
    });
    const freezeHandleLeft = getFrozenHandleLeft({ book, currentSheetId, visibledatacolumn, scrollLeft });
    const onMouseMove = useCallback(
        (e: React.MouseEvent<HTMLDivElement, MouseEvent>) => {
            const ctx = getContext();
            if (ctx.colsResizing) return;
            const cellArea = refs.cellArea.current;
            if (!cellArea) return;
            const [col_pre, col, col_index] = colLocation(sheetPoint(ctx, e, cellArea).x, ctx.visibledatacolumn);
            if (col_index === hoverLocation.col_index) return;
            setHoverLocation({ col_pre, col, col_index });
        },
        [getContext, hoverLocation.col_index, refs.cellArea],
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

    const onMouseLeave = useCallback(() => {
        if (getContext().colsResizing) return;
        setHoverLocation({ col: -1, col_pre: -1, col_index: -1 });
    }, [getContext]);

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
            setContext((draftCtx, apply) => fitColumn(draftCtx, apply, hoverLocation.col_index));
            e.stopPropagation();
        },
        [hoverLocation.col_index, setContext],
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

    const selectedLocation = useMemo(() => {
        let columnTitleMap: Record<number, number> = {};
        for (const selection of selections ?? []) {
            columnTitleMap = selectTitlesMap(columnTitleMap, selection.column[0], selection.column[1]);
        }
        const selects: { col: number; col_pre: number; c1: number; c2: number }[] = [];
        for (const columns of selectTitlesRange(columnTitleMap)) {
            const c1 = columns[0];
            const c2 = columns[columns.length - 1];
            const col = colLocationByIndex(c2, visibledatacolumn)[1];
            const col_pre = colLocationByIndex(c1, visibledatacolumn)[0];
            if (typeof col === 'number' && typeof col_pre === 'number') {
                selects.push({ col, col_pre, c1, c2 });
            }
        }
        return selects;
    }, [selections, visibledatacolumn]);

    // The header follows the one scroll offset on the bus by translating its content. The scroll handler calls it
    // synchronously, so the header moves in step with the canvas labels, and the first call sets the offset on mount.
    useEffect(() => {
        const applyOffset = () => {
            if (contentRef.current) {
                contentRef.current.style.transform = `translateX(${-refs.globalCache.scrollLeft}px)`;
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
    const headerHeight = SHEET_COLUMN_HEADER_HEIGHT - 1.5;
    const freeze = freezeOf({ book, currentSheetId, visibledatarow, visibledatacolumn });
    const colFreeze: Freeze | undefined = freeze?.columns ? { columns: freeze.columns } : undefined;
    const regions = computeColumnHeaderRegions(colFreeze, cellmainWidth, headerHeight);
    const hoverRegion = overlayRegionForCell(regions, colFreeze, 0, hoverLocation.col_index);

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
                        {selectedLocation.map(({ col, col_pre, c1, c2 }) => (
                            <div
                                className="sheet-col-header-selected"
                                key={`${c1}-${c2}`}
                                style={{
                                    left: col_pre,
                                    width: col - col_pre - 1,
                                    height: headerHeight,
                                    display: 'block',
                                }}
                            />
                        ))}
                    </OverlayRegion>
                ))}
                {/* The hover highlight and the resize handle exist once, in the region that holds the hovered column. A
                    read-only grid has no resize handle, as a resize there would be dropped. */}
                <OverlayRegion {...hoverRegion}>
                    {changesLines && (
                        <div
                            className="sheet-cols-change-size"
                            id="sheet-cols-change-size"
                            onMouseDown={onColSizeHandleMouseDown}
                            onDoubleClick={onColSizeHandleDoubleClick}
                            style={{
                                left: hoverLocation.col - 5,
                                height: headerHeight,
                                opacity: colsResizing ? 1 : 0,
                            }}
                        />
                    )}
                    {!colsResizing && hoverLocation.col_index >= 0 ? (
                        <div
                            className="sheet-col-header-hover"
                            style={{
                                left: hoverLocation.col_pre,
                                width: hoverLocation.col - hoverLocation.col_pre - 1,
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
                {/* The freeze handle's position adds the scroll offset, so it stays put while the content scrolls. It
                    sits outside the panes, so no clip cuts it, as none cuts the body's drag lines. A freeze drag moves
                    it directly. On a read-only grid it only shows the split and takes no press. */}
                <div ref={contentRef} style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
                    <div
                        className="sheet-cols-freeze-handle"
                        onMouseDown={onColFreezeHandleMouseDown}
                        style={{
                            left: freezeHandleLeft || 0,
                            pointerEvents: changesLines ? undefined : 'none',
                        }}
                    />
                </div>
            </div>
            {/* Beside the header, not in it: a portal's events still bubble up the React tree, so the pointer over the
                menu would hover the row or column behind it. */}
            {columnMenuAnchor}
        </>
    );
};
