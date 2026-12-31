// The editor's state: one Context object holding the book every reader reads the workbook through, the selection, the
// open edit and the view. The Session gives it a new book for every version of the workbook. defaultContext builds a
// fresh one.

import {
    SHEET_COLUMN_HEADER_HEIGHT,
    SHEET_DEFAULT_COL_WIDTH,
    SHEET_DEFAULT_ROW_HEIGHT,
    SHEET_ROW_HEADER_WIDTH,
} from '@workspace/lib/sheets';
import type { ConditionalFormatRecord, Rect } from '@workspace/lib/sheets/ops';
import type { RefusalKey } from '@workspace/lib/sheets/refusal';
import type { CommentCard } from '@workspace/lib/types/comments';
import type { RefObject } from 'react';
import type { Book } from '../engine/book/handle';
import type { CellGlyph } from './modules/cell-glyph';
import type { ActiveObject } from './modules/floating';
import type { FormulaFunctionEntry } from './modules/function-list';
import { RangePicker } from './modules/range-picker';
import { RuleAnswers } from './rule-answers';
import type { Hooks } from './settings';
import type {
    CellAddress,
    FilterOptions,
    GlobalCache,
    LinkCardProps,
    PixelRect,
    Presence,
    SearchHighlight,
    Selection,
    TakenCells,
    TakenRange,
} from './types';

export type RefValues = {
    globalCache: GlobalCache;
    cellInput: RefObject<HTMLDivElement | null>;
    fxInput: RefObject<HTMLDivElement | null>;
    canvas: RefObject<HTMLCanvasElement | null>;
    cellArea: RefObject<HTMLDivElement | null>;
    workbookContainer: RefObject<HTMLDivElement | null>;
    hooks: RefObject<Hooks>;
};

export type Context = {
    // The workbook as it is now. A new object for every version of it, so a reader that kept one reads again.
    book: Book;
    // Why the document could not be loaded. The book is then the blank one, shown read-only.
    refusal?: RefusalKey;
    // Whether the document has yet to load: until it has, the grid takes no edit.
    loading: boolean;
    // Whether a value on screen may still change with no further edit: the book loads or computes, or the worker has
    // yet to answer an edit or a press.
    computing: boolean;
    // How many steps undo and redo can take.
    steps: readonly [undo: number, redo: number];
    // What the book's formula rules and scale limits answered so far: a new object for each version in which answers
    // landed or were dropped, so a reader of rule colors renders again.
    rules: RuleAnswers;
    devicePixelRatio: number;
    activeObject?: ActiveObject;
    presences?: Presence[];
    // The find highlights, which are this tab's own and never stored.
    searchHighlights?: SearchHighlight[];
    searchActive?: SearchHighlight | null;
    linkCard?: LinkCardProps;
    // The cell the link dialog last opened on, which moves with its row and column, or none once it is deleted. It
    // outlasts the dialog, which a range pick closes for a while.
    linkTarget?: CellAddress;
    // A notice for the overlay to toast, such as why an edit was refused. The overlay clears it once shown.
    warning?: string;
    validationListOpen?: boolean;

    // The filter menu's anchor and column. It reads the filter's range from the book, which a peer may move.
    filterContextMenu?: { x: number; y: number; col: number };

    currentSheetId: string;

    visibledatarow: number[];
    visibledatacolumn: number[];
    ch_width: number;
    rh_height: number;

    cellmainWidth: number;
    cellmainHeight: number;
    tableContentSize: number[];

    defaultcollen: number;
    defaultrowlen: number;

    scrollLeft: number;
    scrollTop: number;

    // A scroll the code asks for, such as following the selection. scrollLeft and scrollTop only mirror the live
    // position, so a fresh object here is what tells the effect to scroll.
    scrollRequest?: { left?: number; top?: number };

    // What this tab had on each sheet when it left it, which a switch back restores.
    sheetViewRecord: Record<
        string,
        {
            scrollLeft: number;
            scrollTop: number;
            selections: Selection[] | undefined;
        }
    >;

    selectionActive: boolean;
    selections: Selection[] | undefined;
    // Whether a range field or the range picker follows the selection, so a press on the grid only selects.
    pickingRange?: boolean;
    // The ranges outlined on the grid, of the rule pointed at in its panel or edited there.
    ruleOutline?: { sheetId: string; ranges: readonly Rect[] };
    // The conditional format being edited, not stored yet, which the grid paints in place of the one under its id.
    draftRule?: { sheetId: string; id: string; rule: Readonly<ConditionalFormatRecord> };
    formulaRangeSelections: TakenRange[];
    formulaRangeHighlight: ({
        rangeIndex: number;
        backgroundColor: string;
    } & PixelRect)[];
    formulaRangeSelect: PixelRect | undefined;
    functionCandidates: FormulaFunctionEntry[];
    functionHint: string | null | undefined;

    // The workbook's last copy or cut of cells. A paste is that copy when the clipboard's table carries its id, and a
    // values paste when it brings its text.
    copyState?: {
        id: string;
        text: string;
        cut: boolean;
        dataSheetId: string;
        copyRange: TakenRange[];
    };
    // The range the format painter took, while the painter is on.
    painterSource?: TakenCells;

    filterOptions?: FilterOptions;
    filterButtonHover?: number;
    cellGlyphHover?: CellGlyph;

    dragging: boolean;

    rowsResizing: boolean;
    rowsResizeStart: number[];
    colsResizing: boolean;
    colsResizeStart: number[];
    colsFreezeDragging: boolean;
    rowsFreezeDragging: boolean;

    editingCellPosition: number[];
    // Whether the open cell is gone, such as deleted, or under a cut-paste of a peer: its text has no cell to be typed in.
    editingCellGone?: boolean;
    // The markup the open cell was loaded as, or none where a typed key opened it.
    editingCellLoaded?: string;

    cellSelectMoving: boolean;
    cellSelectMoveIndex: number[];

    cellSelectExtending: boolean;

    showGridLines: boolean;
    allowEdit: boolean;

    // The formula editor's reference picker.
    picker: RangePicker;
    commentCards?: Record<string, CommentCard>;
    // The host's Keep aspect ratio, which the selected object's corner grips follow.
    aspectLocked: boolean;

    sheetFocused: boolean;

    getRefs: () => RefValues;
};

// The open sheet's cells and their pixel edges, which a part laid out on the grid reads.
export type GridView = Pick<Context, 'book' | 'currentSheetId' | 'visibledatarow' | 'visibledatacolumn'>;

// The open sheet's cells and the answers its rules have had, which a rule's colors read.
export type RuleView = Pick<Context, 'book' | 'currentSheetId' | 'rules'>;

export function defaultContext(refs: RefValues): Context {
    return {
        book: { sheets: () => [], sheet: () => undefined },
        loading: false,
        computing: false,
        steps: [0, 0],
        rules: new RuleAnswers(() => {}),
        devicePixelRatio: globalThis.devicePixelRatio,

        currentSheetId: '',

        validationListOpen: false,

        visibledatarow: [],
        visibledatacolumn: [],
        ch_width: 0,
        rh_height: 0,

        cellmainWidth: 0,
        cellmainHeight: 0,
        tableContentSize: [0, 0],

        defaultcollen: SHEET_DEFAULT_COL_WIDTH,
        defaultrowlen: SHEET_DEFAULT_ROW_HEIGHT,

        scrollLeft: 0,
        scrollTop: 0,

        sheetViewRecord: {},

        selectionActive: false,
        selections: undefined,
        formulaRangeSelections: [],
        formulaRangeHighlight: [],
        formulaRangeSelect: undefined,
        functionCandidates: [],
        functionHint: null,

        dragging: false,

        rowsResizing: false,
        rowsResizeStart: [],
        colsResizing: false,
        colsResizeStart: [],
        colsFreezeDragging: false,
        rowsFreezeDragging: false,

        editingCellPosition: [],

        cellSelectMoving: false,
        cellSelectMoveIndex: [],

        cellSelectExtending: false,

        showGridLines: true,
        allowEdit: true,
        aspectLocked: false,

        sheetFocused: true,

        picker: new RangePicker(),

        getRefs: () => refs,
    };
}

// Sizes the canvas to its place in the page, at the screen's own pixels, and the view with it.
export function updateContextWithCanvas(ctx: Context, canvas: HTMLCanvasElement, placeholder: HTMLDivElement) {
    ctx.tableContentSize = [placeholder.clientWidth, placeholder.clientHeight];
    ctx.cellmainHeight = placeholder.clientHeight - SHEET_COLUMN_HEADER_HEIGHT;
    ctx.cellmainWidth = placeholder.clientWidth - SHEET_ROW_HEADER_WIDTH;

    canvas.style.width = `${ctx.tableContentSize[0]}px`;
    canvas.style.height = `${ctx.tableContentSize[1]}px`;

    canvas.width = Math.ceil(ctx.tableContentSize[0] * ctx.devicePixelRatio);
    canvas.height = Math.ceil(ctx.tableContentSize[1] * ctx.devicePixelRatio);
}
