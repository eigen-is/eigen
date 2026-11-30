// The types of the sheet engine: the cell and range shapes it shares with the rest of Eigen, the editor's extra
// sheet settings and filter criteria, and the engine's own types for formulas, their dependencies and the parser.

// The stored sheet shapes live in lib, which can't import this package, and the engine reads them from here.
export type {
    Cell,
    CellMatrix,
    CellStyle,
    CellType,
    CellWithRowAndCol,
    ConditionalFormatRule,
    DefaultConditionalFormatRule,
    InlineStringSegment,
    Range,
    SingleRange,
} from '@workspace/lib/sheets';

// Row and column size overrides the state layer writes and the engine's row and column shifter moves, on top of the
// config lib stores.
export type EditorSheetConfigExtras = {
    customHeight?: Record<string, number>;
    customWidth?: Record<string, number>;
};

// A filter-by-condition rule. A name it shares with conditional formatting, such as greaterThan, means the same there.
export type FilterConditionName =
    | 'isEmpty'
    | 'isNotEmpty'
    | 'textContains'
    | 'textNotContains'
    | 'textStartsWith'
    | 'textEndsWith'
    | 'textEquals'
    | 'dateEqual'
    | 'dateBefore'
    | 'dateAfter'
    | 'greaterThan'
    | 'greaterThanOrEqual'
    | 'lessThan'
    | 'lessThanOrEqual'
    | 'equal'
    | 'notEqual'
    | 'between'
    | 'notBetween';

export type FilterCondition = {
    conditionName: FilterConditionName;
    // The rule's operands: none for isEmpty and isNotEmpty, two for between and notBetween, one for the rest.
    values: string[];
};

// One column's filter. Fields an older snapshot stored, which nothing reads any more, pass through the index signature.
export type FilterEntry = {
    // Set when the column filters by a condition instead of by values or color.
    byCondition?: FilterCondition;
    // Legacy data and a peer's op can leave it out on an entry that hides no rows.
    rowhidden?: Record<string, number>;
    optionstate: boolean;
    str: number;
    edr: number;
    cindex: number;
    stc: number;
    edc: number;
    [key: string]: unknown;
};

export type FormulaDependency = {
    row: [number, number];
    column: [number, number];
    sheetId: string | undefined;
};

// A scalar in a formula or a cell, an error a cell holds included.
export type FormulaValue = string | number | boolean | null | undefined | Error;

// What an operator or function takes: a scalar for a cell, an array for a range. A scalar may be an Error, since an
// operand is another operator's output, which IF, IFERROR, AND and OR inspect to decide what to return.
export type FormulaArg = FormulaValue | FormulaValue[] | FormulaValue[][];
