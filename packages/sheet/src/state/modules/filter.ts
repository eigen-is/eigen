// A sheet's autofilter: one range whose header row has a button on every column. This module builds the buttons'
// rects, which the canvas paints and the mousedown hit test reads, and gives the filter menu what it shows, such as a
// column's values, dates and colors and the conditions it offers.

import { numberDisplay } from '@workspace/formula/format';
import type { Sheet } from '../../engine/book/handle';
import type { Cell } from '../../engine/types';
import type { Context } from '../context';
import type { FilterConditionName, FilterOptions } from '../types';
import { rgbToHex } from '../utils';
import { scalarText } from './cell';
import type { RuleRead } from './condition-format';
import { checkCF, conditionalStyles } from './condition-format';
import { isRealNull } from './validation';

// A column narrower than the button gets one as wide as the column, so it never reaches over its neighbor's.
const FILTER_BUTTON_WIDTH = 20;
const FILTER_BUTTON_HEIGHT = 15;

// x and y are freeze-corrected sheet coordinates, as the mouse handlers produce them.
export function getFilterButtonAtPosition(ctx: Context, x: number, y: number) {
    return ctx.filterOptions?.items.find(
        (item) => x >= item.left && x < item.left + item.width && y >= item.top && y < item.top + item.height,
    );
}

// The current sheet's filter range as border and button rects, in sheet coordinates. Every canvas pass and every
// mouse move reads them, so the view builds them once, when the range or the grid geometry changes.
export function createFilterOptions(ctx: Context) {
    delete ctx.filterOptions;
    if (!ctx.allowEdit) return;
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    const [filter] = sheet?.records('filter').values() ?? [];
    if (!sheet || !filter) return;

    // An imported range can reach past the shown grid, which the buttons and the scans stop at.
    const [r1, c1, bottomRow, rightColumn] = filter.rect;
    const r2 = Math.min(bottomRow, ctx.visibledatarow.length - 1);
    const c2 = Math.min(rightColumn, ctx.visibledatacolumn.length - 1);
    if (r1 > r2 || c1 > c2) return;

    const bottom = ctx.visibledatarow[r2] ?? 0;
    const top = r1 === 0 ? 0 : (ctx.visibledatarow[r1 - 1] ?? 0);
    const right = ctx.visibledatacolumn[c2] ?? 0;
    const left = c1 === 0 ? 0 : (ctx.visibledatacolumn[c1 - 1] ?? 0);
    const options: FilterOptions = {
        startRow: r1,
        endRow: r2,
        startCol: c1,
        endCol: c2,
        left,
        top,
        width: right - left - 1,
        height: bottom - top - 1,
        items: [],
    };

    for (let c = c1; c <= c2; c += 1) {
        // A hidden column is zero-width, so it has no room for a button.
        if (sheet.column(c).hidden === 1) continue;

        const colStart = c === 0 ? 0 : ctx.visibledatacolumn[c - 1];
        const colEnd = ctx.visibledatacolumn[c];
        const buttonLeft = Math.max(colEnd - FILTER_BUTTON_WIDTH, colStart);
        options.items.push({ col: c, left: buttonLeft, top, width: colEnd - buttonLeft, height: FILTER_BUTTON_HEIGHT });
    }

    ctx.filterOptions = options;
}

export type FilterDate = {
    key: string;
    type: string;
    value: string;
    text: string;
    rows: number[];
    dateValues: string[];
    children: FilterDate[];
};

export type FilterValue = {
    key: string;
    value: Cell['v'] | null;
    mask: Cell['v'] | null;
    text: string;
    rows: number[];
};

// The rows the other columns' filters hide, and the rows this column's filter hides.
export function getFilterHiddenRows(sheet: Sheet, col: number) {
    const otherHiddenRows = new Set<number>();
    const hiddenRows = new Set<number>();
    for (const { column, rows } of sheet.records('filterColumn').values()) {
        const hidden = column === col ? hiddenRows : otherHiddenRows;
        for (const [first, last] of rows) {
            for (let r = first; r <= last; r += 1) hidden.add(r);
        }
    }
    return { otherHiddenRows, hiddenRows };
}

// The filter menu's conditions in menu order; arity is the number of operand inputs a condition needs.
export const FILTER_CONDITION_ITEMS: {
    name: FilterConditionName;
    label: string;
    arity: 0 | 1 | 2;
}[] = [
    { name: 'isEmpty', label: 'Is empty', arity: 0 },
    { name: 'isNotEmpty', label: 'Is not empty', arity: 0 },
    { name: 'textContains', label: 'Text contains', arity: 1 },
    { name: 'textNotContains', label: 'Text does not contain', arity: 1 },
    { name: 'textStartsWith', label: 'Text starts with', arity: 1 },
    { name: 'textEndsWith', label: 'Text ends with', arity: 1 },
    { name: 'textEquals', label: 'Text is exactly', arity: 1 },
    { name: 'dateEqual', label: 'Date is', arity: 1 },
    { name: 'dateBefore', label: 'Date is before', arity: 1 },
    { name: 'dateAfter', label: 'Date is after', arity: 1 },
    { name: 'greaterThan', label: 'Greater than', arity: 1 },
    { name: 'greaterThanOrEqual', label: 'Greater than or equal to', arity: 1 },
    { name: 'lessThan', label: 'Less than', arity: 1 },
    { name: 'lessThanOrEqual', label: 'Less than or equal to', arity: 1 },
    { name: 'equal', label: 'Is equal to', arity: 1 },
    { name: 'notEqual', label: 'Is not equal to', arity: 1 },
    { name: 'between', label: 'Is between', arity: 2 },
    { name: 'notBetween', label: 'Is not between', arity: 2 },
];

// Unknown names (a snapshot written by a newer client) report arity 0.
export function filterConditionArity(name: FilterConditionName): 0 | 1 | 2 {
    return FILTER_CONDITION_ITEMS.find((item) => item.name === name)?.arity ?? 0;
}

export function getFilterColumnValues(ctx: Context, col: number, startRow: number, endRow: number) {
    const visibleRows: number[] = [];
    const flattenValues: string[] = [];
    const dates: FilterDate[] = [];
    const datesUncheck: string[] = [];
    const datesUncheckSet = new Set<string>();
    const dateRowMap: Record<string, number[]> = {};

    const valuesMap: Map<string, FilterValue[]> = new Map();
    const valuesUncheck: string[] = [];
    const valuesUncheckSet = new Set<string>();
    const valueRowMap: Record<string, number[]> = {};

    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (sheet == null)
        return {
            dates,
            datesUncheck,
            dateRowMap,
            values: [],
            valuesUncheck,
            valueRowMap,
            visibleRows,
            flattenValues,
        };

    const { otherHiddenRows, hiddenRows } = getFilterHiddenRows(sheet, col);
    for (let r = startRow + 1; r <= endRow; r += 1) {
        if (otherHiddenRows.has(r)) continue;
        visibleRows.push(r);

        const date = sheet.date(r, col);
        if (date != null) {
            const dateStr: string = numberDisplay(date, 'YYYY-MM-DD');
            const [y, m, d] = dateStr.split('-');

            let yearValue = dates.find((v) => v.value === y);
            if (yearValue == null) {
                yearValue = {
                    key: y,
                    type: 'year',
                    value: y,
                    text: y,
                    children: [],
                    rows: [],
                    dateValues: [],
                };
                dates.push(yearValue);
                flattenValues.push(dateStr);
            }

            let monthValue = yearValue.children.find((v) => v.value === m);
            if (monthValue == null) {
                monthValue = {
                    key: `${y}-${m}`,
                    type: 'month',
                    value: m,
                    // Excel's tree reads 2024 > August > 5.
                    text: numberDisplay(date, 'MMMM'),
                    children: [],
                    rows: [],
                    dateValues: [],
                };
                yearValue.children.push(monthValue);
            }

            let dayValue = monthValue.children.find((v) => v.value === d);
            if (dayValue == null) {
                dayValue = {
                    key: dateStr,
                    type: 'day',
                    value: d,
                    text: String(Number(d)),
                    children: [],
                    rows: [],
                    dateValues: [],
                };
                monthValue.children.push(dayValue);
            }

            yearValue.rows.push(r);
            yearValue.dateValues.push(dateStr);
            monthValue.rows.push(r);
            monthValue.dateValues.push(dateStr);
            dayValue.rows.push(r);
            dayValue.dateValues.push(dateStr);
            (dateRowMap[dateStr] ||= []).push(r);

            if (hiddenRows.has(r) && !datesUncheckSet.has(dateStr)) {
                datesUncheckSet.add(dateStr);
                datesUncheck.push(dateStr);
            }
        } else {
            const blank = isRealNull(scalarText(sheet, r, col));
            const v = blank ? null : sheet.scalar(r, col);
            const m = blank ? null : sheet.display(r, col);

            const data = valuesMap.get(`${v}`);
            const text = m == null ? '(Null)' : `${m}`;
            const key = `${v}#$$$#${m}`;
            if (data != null) {
                let maskValue = data.find((value) => value.mask === m);
                if (maskValue == null) {
                    maskValue = {
                        key,
                        value: v,
                        text,
                        mask: m,
                        rows: [],
                    };
                    data.push(maskValue);
                    flattenValues.push(text);
                }
                maskValue.rows.push(r);
            } else {
                valuesMap.set(`${v}`, [{ key, value: v, text, mask: m, rows: [r] }]);
                flattenValues.push(text);
            }

            if (hiddenRows.has(r) && !valuesUncheckSet.has(key)) {
                valuesUncheckSet.add(key);
                valuesUncheck.push(key);
            }
            (valueRowMap[key] ||= []).push(r);
        }
    }
    return {
        dates,
        datesUncheck,
        dateRowMap,
        values: [...valuesMap.values()].flat(),
        valuesUncheck,
        valueRowMap,
        visibleRows,
        flattenValues,
    };
}

export type FilterColor = {
    color: string;
    checked: boolean;
    rows: number[];
};

export const SLOW_RULE_FILTER = 'The colors of this column are still being worked out.';

// The cell and text colors a column's rows show, conditional formats included. A kind with one color offers none. A
// formula rule whose answers are still on their way makes the column `late`, offering no color at all, since a row
// with no answer yet would be filtered by the wrong one.
export function getFilterColumnColors(ctx: Context, col: number, startRow: number, endRow: number) {
    const bgMap: Map<string, FilterColor> = new Map();
    const fcMap: Map<string, FilterColor> = new Map();

    const read: RuleRead = { late: false };
    const cfCompute = conditionalStyles(ctx, [[startRow + 1, col, endRow, col]], read);
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (sheet == null || read.late) return { bgColors: [], fcColors: [], late: read.late };

    for (let r = startRow + 1; r <= endRow; r += 1) {
        const look = sheet.look(r, col);
        const checksCF = checkCF(r, col, cfCompute);
        const bg = toHexColor(checksCF?.cellColor ?? look.bg ?? '#ffffff');
        const fc = toHexColor(checksCF?.textColor ?? (look.fc || '#000000'));

        // A row hidden by hand counts as one a filter hides, as both leave it out of view.
        const isRowHidden = sheet.isRowOut(r);
        const bgData = bgMap.get(bg);
        if (bgData != null) {
            bgData.rows.push(r);
            if (isRowHidden) bgData.checked = false;
        } else {
            bgMap.set(bg, { color: bg, checked: !isRowHidden, rows: [r] });
        }
        if (!isRealNull(scalarText(sheet, r, col))) {
            const fcData = fcMap.get(fc);
            if (fcData != null) {
                fcData.rows.push(r);
                if (isRowHidden) fcData.checked = false;
            } else {
                fcMap.set(fc, { color: fc, checked: !isRowHidden, rows: [r] });
            }
        }
    }
    const bgColors = [...bgMap.values()];
    const fcColors = [...fcMap.values()];
    return {
        bgColors: bgColors.length < 2 ? [] : bgColors,
        fcColors: fcColors.length < 2 ? [] : fcColors,
        late: false,
    };
}

// A color as six-digit hex, so one color written as rgb(), #rgb or #rrggbb lists once.
function toHexColor(color: string) {
    const hex = rgbToHex(color);
    return hex.length === 4 ? hex[0] + hex[1].repeat(2) + hex[2].repeat(2) + hex[3].repeat(2) : hex;
}
