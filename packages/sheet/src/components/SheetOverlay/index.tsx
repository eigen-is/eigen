// The DOM layer over the grid canvas: the headers and the scrolling cell area with its overlays, such as the cell
// editor, the selections and the cards. It turns the pointer's presses and moves on the cell area into the state
// handlers, such as handleCellAreaMouseDown, one move per frame, and tells the host which comment the pointer is on. A
// press that closes an app-bar menu is marked first, so it puts no reference into a formula. While a field picks a
// range a press leaves the focus in that field.

import { SHEET_COLUMN_HEADER_HEIGHT, SHEET_ROW_HEADER_WIDTH } from '@workspace/lib/sheets';
import { pressClosesMenu } from '@workspace/ui/components/menubar';
import { useLongPress } from '@workspace/ui/hooks/use-long-press';
import { debounce } from 'es-toolkit/compat';
import type React from 'react';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import './index.css';
import { WorkbookContext } from '../../context';
import {
    commentHoverAt,
    computeOverlayRegions,
    freezeOf,
    getCellHyperlink,
    getCellRowColumn,
    handleCellAreaDoubleClick,
    handleCellAreaMouseDown,
    handleOverlayMouseMove,
    handleOverlayMouseUp,
    hasComment,
    overlayRegionForCell,
    reachView,
    selectAll,
    selectionName,
    showLinkCard,
} from '../../state';
import { useSheetContextMenu } from '../ContextMenu/useSheetContextMenu';
import { DropdownList } from '../DataValidation/DropdownList';
import { ValidationHintCard } from '../DataValidation/HintCard';
import { FloatingObjects } from '../FloatingObjects';
import { LinkEditCard } from '../LinkEditCard';
import { ColumnHeader } from './ColumnHeader';
import { InputBox } from './InputBox';
import { OverlayRegion } from './OverlayRegion';
import { OverlayVisuals } from './OverlayVisuals';
import { RowHeader } from './RowHeader';
import { SearchMatches } from './SearchMatches';

export const SheetOverlay: React.FC = () => {
    const { context, getContext, setContext, refs } = useContext(WorkbookContext);
    const {
        onContextMenu: cellAreaContextMenu,
        openAtPoint: cellAreaLongPressOpen,
        anchor: cellMenuAnchor,
    } = useSheetContextMenu('cell');
    // A long press opens the cell menu on touch. The cell surface has a single menu, so bind carries no item.
    const cellAreaLongPress = useLongPress<null>((_item, x, y) => cellAreaLongPressOpen(x, y)).bind(null);
    const {
        onContextMenu: cornerContextMenu,
        openAtPoint: cornerOpenAt,
        anchor: cornerMenuAnchor,
    } = useSheetContextMenu('corner');
    const cornerLongPress = useLongPress<null>((_item, x, y) => cornerOpenAt(x, y)).bind(null);
    const containerRef = useRef<HTMLDivElement>(null);
    const [lastRangeText, setLastRangeText] = useState('');
    const [lastCellValue, setLastCellValue] = useState('');
    const cellAreaMouseDown = useCallback(
        (event: React.MouseEvent<HTMLDivElement, MouseEvent>) => {
            const { nativeEvent } = event;
            refs.hooks.current.onCommentHover?.(null);
            const { pickingRange } = getContext();
            // A click inside a floating UI, such as a validation dropdown, must not move the selection.
            if (event.target instanceof Element && event.target.closest('.sheet-mousedown-cancel')) return;
            if (pickingRange) event.preventDefault();
            if (event.button !== 2) {
                setContext((draftCtx, apply) => {
                    // The recipe can run after the grid unmounts, and then its refs are unset.
                    const cellInput = refs.cellInput.current;
                    const cellArea = refs.cellArea.current;
                    if (!cellInput || !cellArea) return;
                    const consumed = handleCellAreaMouseDown(
                        draftCtx,
                        apply,
                        refs.globalCache,
                        nativeEvent,
                        cellInput,
                        cellArea,
                        refs.fxInput.current,
                    );

                    // Focusing the off-screen cell input scrolls the cell area, and the scroll or the focus shift
                    // closes a menu this mousedown just opened.
                    if (
                        !consumed &&
                        !pickingRange &&
                        !draftCtx.validationListOpen &&
                        draftCtx.selections?.[0] != null
                    ) {
                        setTimeout(() => {
                            refs.cellInput.current?.focus();
                        });
                    }
                });
            }
        },
        [getContext, setContext, refs.globalCache, refs.cellInput, refs.cellArea, refs.fxInput, refs.hooks],
    );

    const cellAreaDoubleClick = useCallback(
        (event: React.MouseEvent<HTMLDivElement, MouseEvent>) => {
            const { nativeEvent } = event;
            setContext((draftCtx) => {
                const cellArea = refs.cellArea.current;
                if (!cellArea) return;
                handleCellAreaDoubleClick(draftCtx, nativeEvent, cellArea);
            });
        },
        [refs.cellArea, setContext],
    );

    // No setContext on a scroll tick, which would re-render every context consumer, but where the tick reaches the end
    // of the axis it moved on, so the grid grows a screen past it: an axis that stands at its end grows nothing.
    const onCellAreaScroll = useCallback(() => {
        const area = refs.cellArea.current;
        if (!area) return;
        const cache = refs.globalCache;
        const grows =
            (area.scrollTop > cache.scrollTop && area.scrollTop + area.clientHeight >= area.scrollHeight - 1) ||
            (area.scrollLeft > cache.scrollLeft && area.scrollLeft + area.clientWidth >= area.scrollWidth - 1);
        cache.scrollLeft = area.scrollLeft;
        cache.scrollTop = area.scrollTop;
        for (const follow of cache.scrollListeners) follow();
        if (grows) setContext((ctx) => reachView(ctx));
    }, [refs.cellArea, refs.globalCache, setContext]);

    const onLeftTopClick = useCallback(() => setContext(selectAll), [setContext]);

    // A card the pointer is on or on its way to, the link card or the host's comment card, keeps the grid from opening
    // another beside it.
    const cardHeld = useCallback(
        () => refs.globalCache.linkCardHeld.current || refs.hooks.current.commentCardHeld?.current === true,
        [refs.globalCache, refs.hooks],
    );

    // A pointer on a link shows its card at once, and off a link the card closes after a pause. The close reads only the
    // link card's hold: the grid hears no move while the pointer is on the comment card, which lives outside it.
    const debouncedShowLinkCard = useMemo(
        () =>
            debounce((r: number, c: number) => {
                if (refs.globalCache.linkCardHeld.current) return;
                setContext((draftCtx) => {
                    showLinkCard(draftCtx, r, c);
                });
            }, 800),
        [refs.globalCache, setContext],
    );

    useEffect(() => () => debouncedShowLinkCard.cancel(), [debouncedShowLinkCard]);

    const pendingMouseMoveRef = useRef<MouseEvent | null>(null);
    const mouseMoveRafRef = useRef(0);

    const onMouseMove = useCallback(
        (nativeEvent: MouseEvent) => {
            pendingMouseMoveRef.current = nativeEvent;
            if (mouseMoveRafRef.current) return;
            mouseMoveRafRef.current = requestAnimationFrame(() => {
                mouseMoveRafRef.current = 0;
                const move = pendingMouseMoveRef.current;
                if (!move) return;
                pendingMouseMoveRef.current = null;
                const held = cardHeld();
                setContext((draftCtx) => {
                    const container = containerRef.current;
                    const cellArea = refs.cellArea.current;
                    const cellInput = refs.cellInput.current;
                    if (!container || !cellArea || !cellInput) return;
                    // A drag, a scroll, a range pick or a menu or dialog portaled above the grid hovers no cell.
                    const hovered =
                        !held &&
                        !draftCtx.pickingRange &&
                        !draftCtx.selectionActive &&
                        !draftCtx.scrolling &&
                        move.target instanceof Node &&
                        cellArea.contains(move.target);
                    const cell = hovered ? getCellRowColumn(draftCtx, move, cellArea) : null;
                    if (cell) {
                        // A link opens its card at once, and a comment closes it at once, as its own card opens.
                        if (
                            getCellHyperlink(draftCtx, cell.r, cell.c) != null ||
                            hasComment(draftCtx, cell.r, cell.c)
                        ) {
                            showLinkCard(draftCtx, cell.r, cell.c);
                            debouncedShowLinkCard.cancel();
                        } else {
                            debouncedShowLinkCard(cell.r, cell.c);
                        }
                    }
                    handleOverlayMouseMove(
                        draftCtx,
                        refs.globalCache,
                        move,
                        cellInput,
                        cellArea,
                        container,
                        refs.fxInput.current,
                    );
                });
                // Outside the recipe, because a host's report sets its state.
                const cellArea = refs.cellArea.current;
                if (!cellArea || held) return;
                refs.hooks.current.onCommentHover?.(commentHoverAt(getContext(), move, cellArea));
            });
        },
        [
            cardHeld,
            debouncedShowLinkCard,
            getContext,
            refs.cellArea,
            refs.cellInput,
            refs.fxInput,
            refs.globalCache,
            refs.hooks,
            setContext,
        ],
    );

    // A key or a double click opens the editor under a resting pointer, and no move comes to report it.
    const editing = context.editingCellPosition.length > 0;
    useEffect(() => {
        if (editing) refs.hooks.current.onCommentHover?.(null);
    }, [editing, refs.hooks]);

    const onMouseUp = useCallback(
        (nativeEvent: MouseEvent) => {
            setContext((draftCtx, apply) => {
                const cellArea = refs.cellArea.current;
                const container = containerRef.current;
                if (!cellArea || !container) return;
                handleOverlayMouseUp(
                    draftCtx,
                    apply,
                    refs.globalCache,
                    nativeEvent,
                    cellArea,
                    container,
                    refs.cellInput.current,
                    refs.fxInput.current,
                );
            });
        },
        [refs.cellArea, refs.cellInput, refs.fxInput, refs.globalCache, setContext],
    );

    // The field is cleared once shown, so the same refusal again warns again.
    useEffect(() => {
        if (!context.warning) return;
        toast.error(context.warning);
        setContext((ctx) => {
            ctx.warning = undefined;
        });
    }, [context.warning, setContext]);

    // Keyed on scrollRequest, not on the scrollLeft and scrollTop mirror: the Session copies that into every step and
    // version, which would rewind a scroll in progress. Its tick runs at once, as the next version lays out on it.
    useEffect(() => {
        const request = context.scrollRequest;
        const area = refs.cellArea.current;
        if (!request || !area) return;
        if (request.left != null) area.scrollLeft = request.left;
        if (request.top != null) area.scrollTop = request.top;
        onCellAreaScroll();
    }, [context.scrollRequest, refs.cellArea, onCellAreaScroll]);

    // The filter dropdown is position:fixed, so it detaches from its column icon once the grid scrolls.
    useEffect(() => {
        if (!context.filterContextMenu) return;
        const close = () => {
            setContext((ctx) => {
                ctx.filterContextMenu = undefined;
            });
        };
        refs.globalCache.scrollListeners.add(close);
        return () => {
            refs.globalCache.scrollListeners.delete(close);
        };
    }, [context.filterContextMenu, refs.globalCache, setContext]);

    useEffect(() => {
        document.addEventListener('mousemove', onMouseMove);
        return () => {
            document.removeEventListener('mousemove', onMouseMove);
            cancelAnimationFrame(mouseMoveRafRef.current);
        };
    }, [onMouseMove]);

    useEffect(() => {
        document.addEventListener('mouseup', onMouseUp);
        return () => {
            document.removeEventListener('mouseup', onMouseUp);
        };
    }, [onMouseUp]);

    // biome-ignore lint/correctness/useExhaustiveDependencies: range text recomputed on selection/sheet changes; a merge changes the book
    const rangeText = useMemo(
        // "A1:BB100" becomes "A. 1: BB. 100", which a screen reader reads better.
        () => selectionName(context).replace(/([A-Z]+)(\d+)/g, '$1. $2'),
        [context.book, context.currentSheetId, context.selections],
    );

    // One overlay region per frozen pane. Passive visuals render into every region, and its clip shows its portion.
    // A stateful singleton renders into the one region that holds its anchor cell.
    const freeze = freezeOf(context);
    const regions = computeOverlayRegions(freeze, context.cellmainWidth, context.cellmainHeight);
    const lastSelection = context.selections?.at(-1);
    const sheet = context.book.sheet(context.currentSheetId);
    const computedCellValue =
        lastSelection && sheet ? sheet.display(lastSelection.row_focus ?? 0, lastSelection.column_focus ?? 0) : '';
    const focusRegion = overlayRegionForCell(
        regions,
        freeze,
        lastSelection?.row_focus ?? 0,
        lastSelection?.column_focus ?? 0,
    );
    const linkRegion = context.linkCard
        ? overlayRegionForCell(regions, freeze, context.linkCard.r, context.linkCard.c)
        : regions[0];

    // biome-ignore lint/correctness/useExhaustiveDependencies: intentional one-shot snapshot on focus toggle — adding rangeText/cellValue as deps would re-snapshot on every selection change and overwrite the cached "last" values
    useEffect(() => {
        if (context.sheetFocused) {
            setLastRangeText(rangeText);
            setLastCellValue(computedCellValue);
        }
    }, [context.sheetFocused]);

    return (
        <main
            className="sheet-overlay"
            ref={containerRef}
            tabIndex={-1}
            // Radix closes an open menu on the pointerdown, before the mousedown of the cells or a header reads this.
            onPointerDownCapture={() => {
                refs.globalCache.pressClosedMenu = pressClosesMenu();
            }}
            style={{
                width: context.tableContentSize[0],
                height: context.tableContentSize[1],
            }}
        >
            <div className="sheet-col-header-wrap">
                <div
                    className="sheet-left-top"
                    {...cornerLongPress}
                    onMouseDown={(event) => {
                        if (context.pickingRange) event.preventDefault();
                    }}
                    onClick={onLeftTopClick}
                    onContextMenu={cornerContextMenu}
                    tabIndex={0}
                    style={{
                        width: SHEET_ROW_HEADER_WIDTH - 1.5,
                        height: SHEET_COLUMN_HEADER_HEIGHT - 1.5,
                    }}
                />
                {cornerMenuAnchor}
                <ColumnHeader />
            </div>
            <div className="sheet-row-body">
                <RowHeader />
                <div
                    ref={refs.cellArea}
                    className="sheet-cell-area"
                    onMouseDown={cellAreaMouseDown}
                    onDoubleClick={cellAreaDoubleClick}
                    onContextMenu={cellAreaContextMenu}
                    onScroll={onCellAreaScroll}
                    {...cellAreaLongPress}
                    // A press on an image or a chart is its own, and a long press there opens the object's menu.
                    onPointerDown={(event) => {
                        if (!(event.target instanceof Element && event.target.closest('[data-floating-id]'))) {
                            cellAreaLongPress.onPointerDown(event);
                        }
                    }}
                    // A hovered glyph also stands the drag handles' cursors down.
                    data-glyph-hover={context.cellGlyphHover}
                    style={{
                        width: context.cellmainWidth,
                        height: context.cellmainHeight,
                        cursor: context.cellSelectExtending
                            ? 'crosshair'
                            : context.filterButtonHover != null || (context.allowEdit && context.cellGlyphHover != null)
                              ? 'pointer'
                              : 'default',
                    }}
                >
                    <div className="sheet-cell-overlay-layer">
                        {/* Before the passive regions, so it paints under the selection tints. */}
                        <OverlayRegion {...focusRegion}>
                            <DropdownList />
                        </OverlayRegion>
                        {regions.map(({ pane, ...rect }) => (
                            <OverlayRegion key={pane} {...rect}>
                                <OverlayVisuals containerRef={containerRef} pane={pane} />
                                <SearchMatches {...rect} />
                                {pane === 'main' && <FloatingObjects />}
                            </OverlayRegion>
                        ))}
                        <OverlayRegion {...focusRegion}>
                            <InputBox />
                        </OverlayRegion>
                        {/* A popup pins with its anchor's pane but never clips, since it overflows the pane. */}
                        <OverlayRegion
                            left={0}
                            top={0}
                            width={0}
                            height={0}
                            clip={false}
                            fixedLeft={focusRegion.fixedLeft}
                            fixedTop={focusRegion.fixedTop}
                        >
                            <ValidationHintCard />
                        </OverlayRegion>
                        {context.linkCard?.sheetId === context.currentSheetId && (
                            <OverlayRegion
                                left={0}
                                top={0}
                                width={0}
                                height={0}
                                clip={false}
                                fixedLeft={linkRegion.fixedLeft}
                                fixedTop={linkRegion.fixedTop}
                            >
                                <LinkEditCard {...context.linkCard} />
                            </OverlayRegion>
                        )}
                        {/* Pane-spanning drag lines stay unclipped on the main transform. */}
                        <OverlayRegion
                            left={0}
                            top={0}
                            width={0}
                            height={0}
                            clip={false}
                            fixedLeft={null}
                            fixedTop={null}
                        >
                            <div
                                className="sheet-change-size-line"
                                hidden={
                                    !context.colsResizing &&
                                    !context.rowsResizing &&
                                    !context.colsFreezeDragging &&
                                    !context.rowsFreezeDragging
                                }
                            />
                            <div
                                className="sheet-freeze-drag-line"
                                hidden={!context.colsFreezeDragging && !context.rowsFreezeDragging}
                            />
                        </OverlayRegion>
                    </div>
                    {cellMenuAnchor}
                    <div className="sheet-cell-flow">
                        <div className="sheet-cell-flow-clip">
                            <div className="sheet-cell-flow-col">
                                <div
                                    className="sheet-cell-table"
                                    style={{
                                        height: context.rh_height,
                                        width: context.ch_width,
                                    }}
                                />
                            </div>
                        </div>
                    </div>
                </div>
            </div>
            <div id="sr-selection" className="sr-only" role="alert">
                {!rangeText.includes('NaN')
                    ? `${rangeText} ${computedCellValue}`
                    : 'A1. To release the sheet focus lock and let keys reach the rest of the app, use Shift, Control, F.'}
            </div>
            <div id="sr-sheetFocus" className="sr-only" role="alert">
                {context.sheetFocused
                    ? `${lastRangeText} ${lastCellValue ? `${lastCellValue}.` : ''} Sheet focus lock enabled.`
                    : 'Sheet focus lock disabled.'}
            </div>
        </main>
    );
};
