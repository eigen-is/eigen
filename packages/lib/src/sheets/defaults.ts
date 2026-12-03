// The sizes every reader of a workbook must agree on: a row's and a column's default pixels, the header strips, Excel's
// grid and where on it a merge may lie. Readers such as the editor and the server's renderers take them from here,
// since a floating image stored in pixels lands over other cells where two readers differ.

import { GRID_COLUMNS, GRID_ROWS } from '@workspace/formula/text';
import { isRecord } from '../core/guards';
import type { MergeCell, Sheet } from './types';

// In CSS pixels, for a row or column with no stored size on a sheet with no default of its own, which only an import
// sets.
export const SHEET_DEFAULT_COL_WIDTH = 100;
export const SHEET_DEFAULT_ROW_HEIGHT = 20;

export function sheetDefaultColWidth(sheet: Pick<Sheet, 'defaultColWidth'>): number {
    return sheet.defaultColWidth ?? SHEET_DEFAULT_COL_WIDTH;
}

export function sheetDefaultRowHeight(sheet: Pick<Sheet, 'defaultRowHeight'>): number {
    return sheet.defaultRowHeight ?? SHEET_DEFAULT_ROW_HEIGHT;
}

// The header strips and the cell text size a fresh workbook starts with, which the chart's Edit data grid draws at too.
export const SHEET_ROW_HEADER_WIDTH = 46;
export const SHEET_COLUMN_HEADER_HEIGHT = 20;
export const SHEET_DEFAULT_FONT_SIZE = 10; // points

// Excel's grid (A1:XFD1048576): imported workbooks carry refs this far out, past the sheet's own insert limits.
export const REFERENCE_ROW_COUNT = GRID_ROWS;
export const REFERENCE_COLUMN_COUNT = GRID_COLUMNS;

// Whether a merge lies on whole lines of Excel's grid.
export function isMerge(value: unknown): value is MergeCell {
    if (!isRecord(value)) return false;
    return (
        spans(value['r'], value['rs'], REFERENCE_ROW_COUNT) && spans(value['c'], value['cs'], REFERENCE_COLUMN_COUNT)
    );
}

function spans(start: unknown, size: unknown, count: number): boolean {
    return isCount(start, count - 1) && isCount(size, count) && size >= 1 && start + size <= count;
}

function isCount(value: unknown, max: number): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max;
}
