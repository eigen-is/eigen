// The cell and range shapes the sheet package shares with the rest of Eigen, the editor's extra sheet settings, its
// filter criteria and the cells a formula's reference covers. The editor's state and the engine's helpers, such as
// the formula reference reader, import them from here.

// The cell shapes live in lib, which can't import this package.
export type {
    Cell,
    CellMatrix,
    CellStyle,
    CellType,
    ConditionalFormatRule,
    DefaultConditionalFormatRule,
    InlineStringSegment,
    Range,
    SingleRange,
} from '@workspace/lib/sheets';

// Row and column size overrides the editor's state writes on top of the config lib holds.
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

// One column's filter.
export type FilterEntry = {
    // Set when the column filters by a condition instead of by values or color.
    byCondition?: FilterCondition;
    // Left out on an entry that hides no rows.
    rowhidden?: Record<string, number>;
    optionstate: boolean;
    str: number;
    edr: number;
    cindex: number;
    stc: number;
    edc: number;
};

export type FormulaDependency = {
    row: [number, number];
    column: [number, number];
    sheetId: string | undefined;
};
