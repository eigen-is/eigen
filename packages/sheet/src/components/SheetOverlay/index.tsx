// The DOM layer over the grid canvas: the headers and the scrolling cell area with its overlays, such as the cell
// editor, the selections and the cards. It lays out the panes; the parts that follow the focus, a hover or a drag read
// their own fields, so a key renders those and not this. It turns the pointer's presses and moves into the state
// handlers, one move per frame, and tells the host which comment the pointer is on. A press that closes an app-bar menu
// is marked first, so it puts no reference into a formula, and during a range pick a press leaves the field focused.

import { SHEET_COLUMN_HEADER_HEIGHT, SHEET_ROW_HEADER_WIDTH } from '@workspace/lib/sheets';
import { pressClosesMenu } from '@workspace/ui/components/menubar';
import { useLongPress } from '@workspace/ui/hooks/use-long-press';
import { debounce } from 'es-toolkit/compat';
import type React from 'react';
import { useCallback, useContext, useEffect, useMemo, useRef } from 'react';
import { toast } from 'sonner';
import './index.css';
import { useWorkbook, WorkbookContext } from '../../context';
import type { GlobalCache } from '../../state';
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
    reachView,
    selectAll,
    showLinkCard,
} from '../../state';
import { useSheetContextMenu } from '../ContextMenu/useSheetContextMenu';
import { DropdownList } from '../DataValidation/DropdownList';
import { ValidationHintCard } from '../DataValidation/HintCard';
import { FloatingObjects } from '../FloatingObjects';
import { CellArea } from './CellArea';
import { ColumnHeader } from './ColumnHeader';
import { DragLines } from './DragLines';
import { FocusRegion } from './FocusRegion';
import { InputBox } from './InputBox';
import { LinkCardRegion } from './LinkCardRegion';
import { OverlayRegion } from './OverlayRegion';
import { OverlayVisuals } from './OverlayVisuals';
import { RowHeader } from './RowHeader';
import { SearchMatches } from './SearchMatches';
import { SelectionAnnouncer } from './SelectionAnnouncer';

export const SheetOverlay: React.FC = () => {
    const { getContext, setContext, refs } = useContext(WorkbookContext);
    const { cellArea: cellAreaRef, cellInput: cellInputRef, fxInput: fxInputRef, hooks: hooksRef, globalCache } = refs;
    const book = useWorkbook((c) => c.book);
    const currentSheetId = useWorkbook((c) => c.currentSheetId);
    const visibledatarow = useWorkbook((c) => c.visibledatarow);
    const visibledatacolumn = useWorkbook((c) => c.visibledatacolumn);
    const tableContentSize = useWorkbook((c) => c.tableContentSize);
    const cellmainWidth = useWorkbook((c) => c.cellmainWidth);
    const cellmainHeight = useWorkbook((c) => c.cellmainHeight);
    const rh_height = useWorkbook((c) => c.rh_height);
    const ch_width = useWorkbook((c) => c.ch_width);
    const warning = useWorkbook((c) => c.warning);
    const filterContextMenu = useWorkbook((c) => c.filterContextMenu);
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
    const cellAreaMouseDown = useCallback(
        (event: React.MouseEvent<HTMLDivElement, MouseEvent>) => {
            const { nativeEvent } = event;
            hooksRef.current.onCommentHover?.(null);
            const { pickingRange } = getContext();
            // A click inside a floating UI, such as a validation dropdown, must not move the selection.
            if (event.target instanceof Element && event.target.closest('.sheet-mousedown-cancel')) return;
            if (pickingRange) event.preventDefault();
            if (event.button !== 2) {
                setContext((draftCtx, apply) => {
                    // The recipe can run after the grid unmounts, and then its refs are unset.
                    const cellInput = cellInputRef.current;
                    const cellArea = cellAreaRef.current;
                    if (!cellInput || !cellArea) return;
                    const consumed = handleCellAreaMouseDown(
                        draftCtx,
                        apply,
                        globalCache,
                        nativeEvent,
                        cellInput,
                        cellArea,
                        fxInputRef.current,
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
                            cellInputRef.current?.focus();
                        });
                    }
                });
            }
        },
        [getContext, setContext, globalCache, cellInputRef, cellAreaRef, fxInputRef, hooksRef],
    );

    const cellAreaDoubleClick = useCallback(
        (event: React.MouseEvent<HTMLDivElement, MouseEvent>) => {
            const { nativeEvent } = event;
            setContext((draftCtx) => {
                const cellArea = cellAreaRef.current;
                if (!cellArea) return;
                handleCellAreaDoubleClick(draftCtx, nativeEvent, cellArea);
            });
        },
        [cellAreaRef, setContext],
    );

    // No setContext on a scroll tick, which would re-render every context consumer, but where the tick reaches the end
    // of the axis it moved on, so the grid grows a screen past it: an axis that stands at its end grows nothing.
    const onCellAreaScroll = useCallback(() => {
        const area = cellAreaRef.current;
        if (!area) return;
        if (followScroll(globalCache, area)) setContext((ctx) => reachView(ctx));
    }, [cellAreaRef, globalCache, setContext]);

    const onLeftTopClick = useCallback(() => setContext(selectAll), [setContext]);

    // A card the pointer is on or on its way to, the link card or the host's comment card, keeps the grid from opening
    // another beside it.
    const cardHeld = useCallback(
        () => globalCache.linkCardHeld.current || hooksRef.current.commentCardHeld?.current === true,
        [globalCache, hooksRef],
    );

    // A pointer on a link shows its card at once, and off a link the card closes after a pause. The close reads only the
    // link card's hold: the grid hears no move while the pointer is on the comment card, which lives outside it.
    const debouncedShowLinkCard = useMemo(
        () =>
            debounce((r: number, c: number) => {
                if (globalCache.linkCardHeld.current) return;
                setContext((draftCtx) => {
                    showLinkCard(draftCtx, r, c);
                });
            }, 800),
        [globalCache, setContext],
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
                    const cellArea = cellAreaRef.current;
                    const cellInput = cellInputRef.current;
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
                        globalCache,
                        move,
                        cellInput,
                        cellArea,
                        container,
                        fxInputRef.current,
                    );
                });
                // Outside the recipe, because a host's report sets its state.
                const cellArea = cellAreaRef.current;
                if (!cellArea || held) return;
                hooksRef.current.onCommentHover?.(commentHoverAt(getContext(), move, cellArea));
            });
        },
        [
            cardHeld,
            debouncedShowLinkCard,
            getContext,
            cellAreaRef,
            cellInputRef,
            fxInputRef,
            globalCache,
            hooksRef,
            setContext,
        ],
    );

    const onMouseUp = useCallback(
        (nativeEvent: MouseEvent) => {
            setContext((draftCtx, apply) => {
                const cellArea = cellAreaRef.current;
                const container = containerRef.current;
                if (!cellArea || !container) return;
                handleOverlayMouseUp(
                    draftCtx,
                    apply,
                    globalCache,
                    nativeEvent,
                    cellArea,
                    container,
                    cellInputRef.current,
                    fxInputRef.current,
                );
            });
        },
        [cellAreaRef, cellInputRef, fxInputRef, globalCache, setContext],
    );

    // The field is cleared once shown, so the same refusal again warns again.
    useEffect(() => {
        if (!warning) return;
        toast.error(warning);
        setContext((ctx) => {
            ctx.warning = undefined;
        });
    }, [warning, setContext]);

    // The filter dropdown is position:fixed, so it detaches from its column icon once the grid scrolls.
    useEffect(() => {
        if (!filterContextMenu) return;
        const close = () => {
            setContext((ctx) => {
                ctx.filterContextMenu = undefined;
            });
        };
        globalCache.scrollListeners.add(close);
        return () => {
            globalCache.scrollListeners.delete(close);
        };
    }, [filterContextMenu, globalCache, setContext]);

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

    // One overlay region per frozen pane. Passive visuals render into every region, and its clip shows its portion.
    // A stateful singleton renders into the one region that holds its anchor cell.
    const freeze = freezeOf({ book, currentSheetId, visibledatarow, visibledatacolumn });
    const regions = computeOverlayRegions(freeze, cellmainWidth, cellmainHeight);

    return (
        <main
            className="sheet-overlay"
            ref={containerRef}
            tabIndex={-1}
            // Radix closes an open menu on the pointerdown, before the mousedown of the cells or a header reads this.
            onPointerDownCapture={() => notePress(globalCache)}
            style={{
                width: tableContentSize[0],
                height: tableContentSize[1],
            }}
        >
            <div className="sheet-col-header-wrap">
                <div
                    className="sheet-left-top"
                    {...cornerLongPress}
                    onMouseDown={(event) => {
                        if (getContext().pickingRange) event.preventDefault();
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
                <CellArea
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
                >
                    <div className="sheet-cell-overlay-layer">
                        {/* Before the passive regions, so it paints under the selection tints. */}
                        <FocusRegion regions={regions} freeze={freeze}>
                            <DropdownList />
                        </FocusRegion>
                        {regions.map(({ pane, ...rect }) => (
                            <OverlayRegion key={pane} {...rect}>
                                <OverlayVisuals containerRef={containerRef} pane={pane} />
                                <SearchMatches {...rect} />
                                {pane === 'main' && <FloatingObjects />}
                            </OverlayRegion>
                        ))}
                        <FocusRegion regions={regions} freeze={freeze}>
                            <InputBox />
                        </FocusRegion>
                        <FocusRegion regions={regions} freeze={freeze} popup>
                            <ValidationHintCard />
                        </FocusRegion>
                        <LinkCardRegion regions={regions} freeze={freeze} />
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
                            <DragLines />
                        </OverlayRegion>
                    </div>
                    {cellMenuAnchor}
                    <div className="sheet-cell-flow">
                        <div className="sheet-cell-flow-clip">
                            <div className="sheet-cell-flow-col">
                                <div
                                    className="sheet-cell-table"
                                    style={{
                                        height: rh_height,
                                        width: ch_width,
                                    }}
                                />
                            </div>
                        </div>
                    </div>
                </CellArea>
            </div>
            <SelectionAnnouncer />
            <ScrollToRequest follow={onCellAreaScroll} />
        </main>
    );
};

// Keyed on scrollRequest, not on the scrollLeft and scrollTop mirror: the Session copies that into every step and
// version, which would rewind a scroll in progress. Its tick runs at once, as the next version lays out on it.
function ScrollToRequest({ follow }: { follow: () => void }) {
    const { cellArea: cellAreaRef } = useContext(WorkbookContext).refs;
    const scrollRequest = useWorkbook((c) => c.scrollRequest);
    useEffect(() => {
        const area = cellAreaRef.current;
        if (!scrollRequest || !area) return;
        if (scrollRequest.left != null) area.scrollLeft = scrollRequest.left;
        if (scrollRequest.top != null) area.scrollTop = scrollRequest.top;
        follow();
    }, [scrollRequest, cellAreaRef, follow]);
    return null;
}

// The scroll bus and the press mark are shared state outside React, written here and not in the component, which may
// not change what its context hands out. A scroll tick reports whether it reached the end of the axis it moved on.
function followScroll(cache: GlobalCache, area: HTMLElement): boolean {
    const grows =
        (area.scrollTop > cache.scrollTop && area.scrollTop + area.clientHeight >= area.scrollHeight - 1) ||
        (area.scrollLeft > cache.scrollLeft && area.scrollLeft + area.clientWidth >= area.scrollWidth - 1);
    cache.scrollLeft = area.scrollLeft;
    cache.scrollTop = area.scrollTop;
    for (const follow of cache.scrollListeners) follow();
    return grows;
}

function notePress(cache: GlobalCache) {
    cache.pressClosedMenu = pressClosesMenu();
}
