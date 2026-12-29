// The rectangles drawn over the grid in each pane region, such as the selection, the focus box, formula ranges, the
// cells of the rule pointed at and peers' rings, plus the last range's move band and fill handle, whose press starts a
// cell move or a fill drag. Each pane renders them once in content coordinates, and its overflow clip shows its part; a
// peer's name shows only in the pane holding its cell. The state layer moves some of them itself, such as the move
// preview.

import type { Rect } from '@workspace/lib/sheets/ops';
import { intersect } from '@workspace/lib/sheets/rect';
import { PresenceLabel } from '@workspace/ui/components/collab';
import { cn } from '@workspace/ui/lib/utils';
import type React from 'react';
import { useContext } from 'react';
import { useGrid, useWorkbook, WorkbookContext } from '../../context';
import type { OverlayRegionSpec, Presence } from '../../state';
import {
    cellGlyphAtPointer,
    cellSelection,
    freezeOf,
    onCellsMoveStart,
    onFillStart,
    paneOfCell,
    rangeBox,
    rectOf,
} from '../../state';

type Props = {
    containerRef: React.RefObject<HTMLDivElement | null>;
    pane: OverlayRegionSpec['pane'];
};

// The dashed frame of a copied or picked range, one div per edge and the fill under them.
const COPY_EDGES = (
    <>
        <div className="sheet-selection-copy-top sheet-copy" />
        <div className="sheet-selection-copy-right sheet-copy" />
        <div className="sheet-selection-copy-bottom sheet-copy" />
        <div className="sheet-selection-copy-left sheet-copy" />
        <div className="sheet-selection-copy-hc" />
    </>
);

// An imported rule can hold thousands of ranges, and the first ones show where it is.
const MAX_OUTLINED_RANGES = 100;

export function OverlayVisuals({ containerRef, pane }: Props) {
    const { getContext, setContext, refs } = useContext(WorkbookContext);
    const currentSheetId = useWorkbook((c) => c.currentSheetId);
    const visibledatarow = useWorkbook((c) => c.visibledatarow);
    const visibledatacolumn = useWorkbook((c) => c.visibledatacolumn);
    const selections = useWorkbook((c) => c.selections);
    const ruleOutline = useWorkbook((c) => c.ruleOutline);
    const formulaRangeSelect = useWorkbook((c) => c.formulaRangeSelect);
    const formulaRangeHighlight = useWorkbook((c) => c.formulaRangeHighlight);
    const formulaRangeSelections = useWorkbook((c) => c.formulaRangeSelections);
    const presences = useWorkbook((c) => c.presences);
    const allowEdit = useWorkbook((c) => c.allowEdit);
    const pickingRange = useWorkbook((c) => c.pickingRange);
    const editing = useWorkbook((c) => c.editingCellPosition.length > 0);

    // A press on a list chevron or a tick box goes on to the cell area, which opens the list or toggles the box, and so
    // does a right press, for the menu.
    const onHandleMouseDown = (e: React.MouseEvent<HTMLDivElement>, handle: 'move' | 'fill') => {
        const { nativeEvent } = e;
        const cellArea = refs.cellArea.current;
        if (!cellArea || e.button !== 0 || cellGlyphAtPointer(getContext(), nativeEvent, cellArea) != null) return;
        e.stopPropagation();
        // The focus stays where it is, while a press left to the cell takes it to the grid.
        if (handle === 'move') e.preventDefault();
        setContext((draftCtx) => {
            const container = containerRef.current;
            if (!container) return;
            if (handle === 'fill') {
                onFillStart(draftCtx, refs.globalCache, nativeEvent);
            } else {
                onCellsMoveStart(draftCtx, refs.globalCache, nativeEvent, cellArea, container);
            }
        });
    };
    const focus = selections?.at(-1);
    const lines = { visibledatarow, visibledatacolumn };
    const outlined = ruleOutline?.sheetId === currentSheetId ? ruleOutline.ranges : [];
    // A whole column can run past the lines laid out, where no box can be placed.
    const [lastRow, lastColumn] = [visibledatarow.length - 1, visibledatacolumn.length - 1];
    const laidOut: Rect = [0, 0, lastRow, lastColumn];

    return (
        <>
            {formulaRangeSelect && (
                <div className="sheet-selection-copy sheet-formula-functionrange-select" style={formulaRangeSelect}>
                    {COPY_EDGES}
                </div>
            )}
            {formulaRangeHighlight.map(({ backgroundColor, ...box }) => (
                <div
                    key={box.rangeIndex}
                    className="sheet-selection-highlight sheet-formula-functionrange-highlight"
                    style={box}
                >
                    {['top', 'right', 'bottom', 'left'].map((d) => (
                        <div
                            key={d}
                            data-type={d}
                            className={`sheet-selection-copy-${d} sheet-copy`}
                            style={{ backgroundColor }}
                        />
                    ))}
                    <div className="sheet-selection-copy-hc" style={{ backgroundColor }} />
                    {['lt', 'rt', 'lb', 'rb'].map((d) => (
                        <div
                            key={d}
                            data-type={d}
                            className={`sheet-selection-highlight-${d} sheet-highlight`}
                            style={{ backgroundColor }}
                        />
                    ))}
                </div>
            ))}
            <div
                className="sheet-cell-selected-focus"
                style={
                    focus
                        ? {
                              left: focus.left,
                              top: focus.top,
                              width: focus.width || 0,
                              height: focus.height || 0,
                              display: 'block',
                          }
                        : {}
                }
            />
            {formulaRangeSelections.length > 0 && (
                <div>
                    {formulaRangeSelections.map((range) => {
                        const [top, left, bottom, right] = rectOf(range);
                        const { column_select, row_select } = range;
                        const rect: Rect = [
                            top,
                            left,
                            column_select ? lastRow : bottom,
                            row_select ? lastColumn : right,
                        ];
                        const box = rangeBox(lines, rect);
                        if (!box) return null;
                        return (
                            <div className="sheet-selection-copy" key={rect.join('-')} style={box}>
                                {COPY_EDGES}
                            </div>
                        );
                    })}
                </div>
            )}
            {outlined.slice(0, MAX_OUTLINED_RANGES).map((range, at) => {
                const shown = intersect(range, laidOut);
                const box = shown && rangeBox(lines, shown);
                if (!box) return null;
                return (
                    // biome-ignore lint/suspicious/noArrayIndexKey: a rule may name one range twice
                    <div className="sheet-selection-copy" key={at} style={box}>
                        {COPY_EDGES}
                    </div>
                );
            })}
            <div className="sheet-cell-selected-extend" />
            <div className="sheet-cell-selected-move" onMouseDown={(e) => e.preventDefault()} />
            {selections && selections.length > 0 && (
                <div>
                    {selections.map((selection, at) => (
                        <div
                            // biome-ignore lint/suspicious/noArrayIndexKey: one range may be selected twice
                            key={at}
                            className="sheet-cell-selected"
                            style={{
                                left: selection.left_move,
                                top: selection.top_move,
                                width: selection.width_move || 0,
                                height: selection.height_move || 0,
                                display: 'block',
                            }}
                            onMouseDown={(e) => onHandleMouseDown(e, 'move')}
                        >
                            <div className="sheet-cs-inner-border" />
                            {/* Without the handles a press on the selection's edge is one on the cell under it, which
                                an open formula or a range field picks. */}
                            {selection === focus && allowEdit && !pickingRange && !editing && (
                                <>
                                    {/* Its stopPropagation keeps the parent's move-start off: at the corner the fill
                                        wins. */}
                                    <div
                                        className="sheet-cs-fillhandle"
                                        onMouseDown={(e) => onHandleMouseDown(e, 'fill')}
                                    />
                                    {(['top', 'bottom', 'left', 'right'] as const).map((side) => (
                                        <div key={side} className={`sheet-cs-draghandle-${side} sheet-cs-draghandle`} />
                                    ))}
                                </>
                            )}
                        </div>
                    ))}
                </div>
            )}
            {!!presences?.length && <PeerRings presences={presences} pane={pane} />}
        </>
    );
}

// The peers' cursors, in a leaf of their own: a cursor on a merge takes the merge's box, so they read the book.
function PeerRings({ presences, pane }: { presences: readonly Presence[]; pane: OverlayRegionSpec['pane'] }) {
    const grid = useGrid();
    const { currentSheetId } = grid;
    const freeze = freezeOf(grid);
    return presences.map(({ clientId, sheetId, selection, color, username }) => {
        if (sheetId !== currentSheetId) return null;
        const peer = cellSelection(grid, selection.r, selection.c);
        const { left_move, top_move, width_move, height_move } = peer;
        // A peer can publish a cursor before this client's view is laid out, or past its last line.
        if (![left_move, top_move, width_move, height_move].every(Number.isFinite)) return null;
        // Every pane draws the ring and clips it, but only the pane holding its first cell draws the name,
        // which hangs below the box on the pane's first row, as nothing shows above it there.
        const [top] = peer.row;
        const named = paneOfCell(freeze, top, peer.column[0]) === pane;
        return (
            <div
                key={clientId}
                className={cn(
                    'sheet-presence-selection eigen-selection-ring eigen-selection-ring-peer',
                    (top === 0 || top === freeze?.rows?.boundary) && 'sheet-presence-first-row',
                )}
                style={{
                    left: left_move,
                    top: top_move,
                    width: width_move,
                    height: height_move,
                    '--peer-color': color,
                }}
            >
                {named && <PresenceLabel color={color} name={username} />}
            </div>
        );
    });
}
