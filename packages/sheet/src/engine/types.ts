// The cell and range shapes the sheet package shares with the rest of Eigen, the editor's extra sheet settings, its
// filter criteria and the cells a formula's reference covers. The editor's state and the engine's helpers, such as
// the formula reference reader, import them from here.

// The cell shapes live in lib, which can't import this package.
export type { Cell, CellStyle, CellType, InlineStringSegment, SingleRange } from '@workspace/lib/sheets';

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

export type FormulaDependency = {
    row: [number, number];
    column: [number, number];
    sheetId: string | undefined;
};
