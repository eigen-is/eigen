// The leaf shapes of a workbook, such as a border side, a link and a validation rule, which the ops, the sheet engine,
// the editor and the API share, and a few helpers that read them. They live in lib so the backend can import them
// without React. A whole sheet as one object, such as Sheet and its SheetConfig, is how the editor's state once held
// a workbook: only tests still build one, and a running workbook is the engine's.

import type { ChartLook, ChartSpecPartKey } from '../types/chart';

export type CellStyle = {
    bl?: number;
    it?: number;
    ff?: number | string;
    fs?: number;
    fc?: string;
    ht?: number;
    vt?: number;
    tb?: string;
    cl?: number;
    un?: number;
};

export type InlineStringSegment = CellStyle & {
    v?: string;
    si?: number;
    measureText?: unknown;
};

export type Cell = CellStyle & {
    v?: string | number | boolean;
    m?: string | number;
    mc?: { r: number; c: number; rs?: number; cs?: number };
    f?: string;
    ct?: { fa?: string; t?: string; s?: InlineStringSegment[] };
    qp?: number;
    bg?: string;
    // Signed degrees in [-90, 90], positive counter-clockwise, or 'vertical' for stacked characters, as Excel's
    // textRotation.
    rt?: number | 'vertical';
    link?: CellLink;
    commentCardIds?: string[];
};

export type Rect = readonly [top: number, left: number, bottom: number, right: number];
// Cells on a sheet named by its id, as a drop-down's source and a link to a range hold them, so a rename keeps them.
export type SheetRef = { sheet: string; rect: Rect };

// A link belongs to its cell, so whatever moves the cell moves it. A sheet is named by its id, so a rename keeps it.
export type CellLink =
    | { type: 'webpage'; address: string }
    | { type: 'sheet'; sheet: string }
    | { type: 'range'; ref: SheetRef };

export type CellLinkType = CellLink['type'];

export type CellMatrix = (Cell | null)[][];

type CellWithRowAndCol = {
    r: number;
    c: number;
    v: Cell | null;
};

// One rectangle of cells, each span its first and last index. A rule's ranges and the engine's ranges are these.
export type SingleRange = { row: number[]; column: number[] };

export type BorderSide = { style: number; color: string };
export type RunStyle = { bl?: 1; it?: 1; ff?: number | string; fs?: number; fc?: string; cl?: 1; un?: 1 };
// A cell's look as an op and a snapshot carry it.
export type CellAttrs = RunStyle & {
    fa?: string;
    ht?: number;
    vt?: number;
    tb?: string;
    bg?: string;
    rt?: number | 'vertical';
    bdt?: BorderSide;
    bdb?: BorderSide;
    bdl?: BorderSide;
    bdr?: BorderSide;
    bdd?: BorderSide;
};
// A border belongs to the cell it was drawn on and is never mirrored onto the neighbor across the edge. `s` is the
// diagonal slash from top left to bottom right, xlsx's diagonalDown.
export type CellBorderSides = {
    l?: BorderSide;
    r?: BorderSide;
    t?: BorderSide;
    b?: BorderSide;
    s?: BorderSide;
};
// The toolbar's border layouts, which the editor expands into each cell's own sides when it writes them.
export type BorderType =
    | 'border-all'
    | 'border-slash'
    | 'border-left'
    | 'border-right'
    | 'border-top'
    | 'border-bottom'
    | 'border-outside'
    | 'border-inside'
    | 'border-horizontal'
    | 'border-vertical'
    | 'border-none';

// OOXML's names (`ST_BorderStyle`), one for each `BORDER_STYLES` ordinal.
export type BorderStyleName =
    | 'thin'
    | 'hair'
    | 'dotted'
    | 'dashed'
    | 'dashDot'
    | 'dashDotDot'
    | 'double'
    | 'medium'
    | 'mediumDashed'
    | 'mediumDashDot'
    | 'mediumDashDotDot'
    | 'slantDashDot'
    | 'thick';

export type MergeCell = { r: number; c: number; rs: number; cs: number };

// Unzoomed grid pixels from A1's top-left, rotated about the center by `angle` degrees clockwise. `index` is a
// fractional key that orders images and charts together for painting, ties broken by id.
export type SheetFloatingObject = {
    id: string;
    index: string;
    x: number;
    y: number;
    width: number;
    height: number;
    angle?: number;
};

// `mediaName` names the file in the document's `media/` folder, which the editor and the server renderers resolve at
// render time. `crop` is the text parseCrop reads, and a flip mirrors the cropped picture before it turns.
export type SheetPicture = { mediaName: string; crop?: string; flipH?: 1; flipV?: 1 };
export type SheetImage = SheetFloatingObject & SheetPicture;

// The spec is stored a field per part and read only through readChartSpec, its range refs naming sheets by id. The
// look is a canvas chart's own fields, each written apart and read through readChartLook.
export type SheetChart = SheetFloatingObject & Partial<ChartLook> & Record<ChartSpecPartKey, string>;

// How many values each comparison of a number, length or date rule takes, in the conditional formats' words, which
// OOXML uses too.
export const VALUE_COUNT = {
    between: 2,
    notBetween: 2,
    equal: 1,
    notEqual: 1,
    greaterThan: 1,
    greaterThanOrEqual: 1,
    lessThan: 1,
    lessThanOrEqual: 1,
} as const satisfies { readonly [C in ConditionalFormatConditionName]?: 1 | 2 };
export type ValueCondition = keyof typeof VALUE_COUNT;
type RuleValues = [number] | [number, number];
export type ListOption = { text: string; color?: string };

// A list's source turns null once its cells are deleted, and a date rule's values are day serials.
export type DataValidationRule = { help?: string; reject?: 1 } & (
    | { type: 'list'; options: ListOption[]; several?: 1 }
    | { type: 'list'; source: SheetRef | null; several?: 1 }
    | { type: 'number'; kind?: 'whole'; condition: ValueCondition; values: RuleValues }
    | { type: 'length'; condition: ValueCondition; values: RuleValues }
    | { type: 'date'; condition: ValueCondition; values: RuleValues }
    | { type: 'text'; match: 'contains' | 'notContains' | 'exactly'; text: string }
    | { type: 'tickBox'; checked: string; unchecked: string }
);

// What every rule a sheet holds over cells shares. `order` is a fractional key that sorts a sheet's rules of one kind.
type RangeRule = { ranges: SingleRange[]; order: string };

// One rule over its ranges, stored under an id in `Sheet.dataValidations`. Where two rules cover a cell, the last in
// order has it.
export type SheetValidation = RangeRule & { rule: DataValidationRule };

export type SheetConfig = {
    merge?: Record<string, MergeCell>;
    rowlen?: Record<string, number>;
    columnlen?: Record<string, number>;
    rowhidden?: Record<string, number>;
    colhidden?: Record<string, number>;
    borderInfo?: Record<string, CellBorderSides>;
};

export type ConditionalFormatConditionName =
    | 'greaterThan'
    | 'greaterThanOrEqual'
    | 'lessThan'
    | 'lessThanOrEqual'
    | 'equal'
    | 'notEqual'
    | 'textContains'
    | 'between'
    | 'notBetween'
    | 'occurrenceDate'
    | 'duplicateValue'
    | 'top10'
    | 'top10_percent'
    | 'last10'
    | 'last10_percent'
    | 'aboveAverage'
    | 'belowAverage'
    | 'formula';

// What a highlight rule gives the cells it styles, in a cell's look keys.
export type RuleLook = Pick<CellAttrs, 'fc' | 'bg' | 'bl' | 'it' | 'un' | 'cl'>;
// Where a scale's color stands, its stops listed lowest first. A percent is of the way from the lowest value to the
// highest, and a string is the stored key of a formula, read at A1 of the rule's sheet.
export type ScaleStop<Value = number | string> = {
    color: string;
    at: 'min' | 'max' | { number: Value } | { percent: Value } | { percentile: Value };
};

// What a conditional format does to the cells of its ranges. `stop` keeps the rules before it in order from styling a
// cell it styles.
export type ConditionalFormat =
    | { type: 'dataBar'; color: string }
    | { type: 'colorGradation'; stops: ScaleStop[] }
    | {
          type: 'default';
          look: RuleLook;
          stop?: 1;
          conditionName: ConditionalFormatConditionName;
          conditionValue: (string | number)[];
      };

// A conditional-format rule over its ranges, stored under an id in `Sheet.conditionalFormats`. The rules apply first
// to last in order, so the last rule's look wins a cell.
export type ConditionalFormatRule = RangeRule & ConditionalFormat;
export type DefaultConditionalFormatRule = Extract<ConditionalFormatRule, { type: 'default' }>;

export type Sheet = {
    name: string;
    id: string;
    order?: number;
    // 1 hides the tab (View > Hidden sheets shows it again); the editor opens on a sheet it shows.
    hide?: number;
    // The tab's color, a CSS color.
    color?: string;
    // The CSS pixels of a column or row with no stored size, read through sheetDefaultColWidth/RowHeight.
    defaultColWidth?: number;
    defaultRowHeight?: number;
    config?: SheetConfig;
    celldata?: CellWithRowAndCol[];
    data?: CellMatrix;
    row?: number;
    column?: number;
    showGridLines?: boolean | number;
    // Frozen panes. `row_focus` and `column_focus` are the 0-based index of the last frozen row and column.
    // A bare type such as 'row' freezes the same axes as its range form, and its range applies the same way.
    frozen?: {
        type: 'row' | 'column' | 'both' | 'rangeRow' | 'rangeColumn' | 'rangeBoth';
        range?: { row_focus: number; column_focus: number };
    };
    // The autofilter's range, whose header row shows the filter buttons. Each column's criteria live on the
    // editor-only `filter` field.
    filterRange?: SingleRange;
    // The conditional formats, the data-validation rules and the floating images and charts, each by id.
    conditionalFormats?: Record<string, ConditionalFormatRule>;
    dataValidations?: Record<string, SheetValidation>;
    images?: Record<string, SheetImage>;
    charts?: Record<string, SheetChart>;
};

// Whether a frozen pane freezes rows: 'row', 'both', and their range forms 'rangeRow' and 'rangeBoth'.
export function freezesRows(frozen: Sheet['frozen']): boolean {
    const type = frozen?.type;
    return type === 'row' || type === 'both' || type === 'rangeRow' || type === 'rangeBoth';
}

// Whether a frozen pane freezes columns: 'column', 'both', and their range forms 'rangeColumn' and 'rangeBoth'.
export function freezesColumns(frozen: Sheet['frozen']): boolean {
    const type = frozen?.type;
    return type === 'column' || type === 'both' || type === 'rangeColumn' || type === 'rangeBoth';
}

// The value a stop stands at, none for one at the lowest or highest value.
export function stopValue(at: ScaleStop['at']): number | string | undefined {
    if (typeof at === 'string') return undefined;
    if ('number' in at) return at.number;
    return 'percent' in at ? at.percent : at.percentile;
}

// The same kind of place at another value; one at the lowest or highest value takes none.
export function withStopValue<Value>(at: ScaleStop['at'], value: Value): ScaleStop<Value>['at'] {
    if (typeof at === 'string') return at;
    if ('number' in at) return { number: value };
    return 'percent' in at ? { percent: value } : { percentile: value };
}

export function isValueCondition(value: unknown): value is ValueCondition {
    return typeof value === 'string' && Object.hasOwn(VALUE_COUNT, value);
}

// Whether a rule's operand is a number, as a comparison holds one. Any other is a text.
export function isRuleNumber(operand: string): boolean {
    return /^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(operand);
}

// A list's options from their texts, as written with their spaces, the empty and repeated ones left out.
export function listOptions(texts: readonly string[]): ListOption[] {
    return [...new Set(texts)].filter((option) => option !== '').map((option) => ({ text: option }));
}
