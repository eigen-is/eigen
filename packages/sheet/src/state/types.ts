// The editor's own types: the context's parts, such as a selection, a presence and the caches beside the context.
// Some of the sheet's stored shapes, which are lib's and the engine's, are re-exported here.

import type { CellLink, CellLinkType, DataValidationRule } from '@workspace/lib/sheets';
import type { ChartRecord } from '@workspace/lib/sheets/ops';
import type { ChartSpecTexts } from '@workspace/lib/types/chart';
import type { RefObject } from 'react';
import type { RuleKind } from '../engine/book/records';
import type { Cell, FilterConditionName, SingleRange } from '../engine/types';

export type { Cell, DataValidationRule, FilterConditionName, RuleKind, SingleRange };

export type PixelRect = {
    top: number;
    left: number;
    width: number;
    height: number;
};

export type Selection = {
    left?: number;
    width?: number;
    top?: number;
    height?: number;
    left_move?: number;
    width_move?: number;
    top_move?: number;
    height_move?: number;
    row: number[];
    column: number[];
    row_focus?: number;
    column_focus?: number;
    moveXY?: { x: number; y: number };
    row_select?: boolean;
    column_select?: boolean;
};

// The cells an action took to act on later, such as a copy's or the format painter's. Whole rows or columns stay whole
// when their other lines move.
export type TakenRange = Pick<Selection, 'row' | 'column' | 'row_select' | 'column_select'>;

// One such range with the sheet it is on.
export type TakenCells = { sheetId: string; range: TakenRange };

// The reference a pick writes into a formula. `[null, null]` on one axis means the whole axis: `row: [null, null]` is a
// whole-column reference, and `column: [null, null]` a whole-row one.
export type RangeOrWholeAxis =
    | SingleRange
    | { row: [null, null]; column: number[] }
    | { row: number[]; column: [null, null] };

export type Presence = {
    // The awareness client, one per window, so one user's two windows are two rows.
    clientId: number;
    sheetId: string;
    username: string;
    userId?: string;
    color: string;
    selection: {
        r: number;
        c: number;
    };
};

export type SearchResult = {
    r: number;
    c: number;
    sheetName: string;
    sheetId: string;
    cellPosition: string;
    value: string;
};

export type SearchHighlight = {
    sheetId: string;
    r: number;
    c: number;
};

// A cell's edges in content pixels, a merged cell's whole, for what hangs off it.
export type CellRect = {
    left: number;
    top: number;
    right: number;
    bottom: number;
};

// A cell's text and link as its card or dialog opened on them, the link by its type and the address a person reads.
export type LinkOrigin = {
    originText: string;
    originType: CellLinkType;
    originAddress: string;
    originLink?: CellLink;
};

export type LinkCardProps = LinkOrigin & {
    sheetId: string;
    r: number;
    c: number;
    position: CellRect;
    isEditing: boolean;
};

export type FilterOptions = {
    startRow: number;
    endRow: number;
    startCol: number;
    endCol: number;
    left: number;
    top: number;
    width: number;
    height: number;
    // One button per visible column, in the rect the canvas paints and the mousedown hit test reads.
    items: (PixelRect & { col: number })[];
};

export type FrozenAxis = {
    // Pixels from the sheet's edge to the end of the frozen pane.
    pos: number;
    // The first row or column past the frozen pane.
    boundary: number;
};

export type Freeze = {
    rows?: FrozenAxis;
    columns?: FrozenAxis;
};

export type GlobalCache = {
    // Kept outside React's state, so a scroll tick doesn't render every reader of the context.
    scrollLeft: number;
    scrollTop: number;
    scrollListeners: Set<() => void>;
    // The link card's hold: the pointer is on the card or on its straight way to it, so the grid's hover opens no card.
    linkCardHeld: RefObject<boolean>;
    dragCellStartPos?: {
        x: number;
        y: number;
    };
    // The last press on the grid landed while a menu was open, so it only closes the menu. Read on the mousedown,
    // after Radix has closed the menu on the press's pointerdown.
    pressClosedMenu?: boolean;
    // The chart this workbook last copied: the inline parts it put on the clipboard and the chart itself, with its
    // ranges, which a paste of those same parts here keeps, as the wire carries only what every other app can read.
    copiedChart?: { inline: ChartSpecTexts; chart: Readonly<ChartRecord> };
};
