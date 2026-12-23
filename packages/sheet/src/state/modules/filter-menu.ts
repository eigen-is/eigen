// What the filter menu of one column shows: the conditions it offers, the column's values and its date tree with
// the ones a filter has unchecked, and the cell and text colors to filter by. The menu calls these each time it
// opens, on the rows the other columns' filters leave in view, and on Apply reads the rows a condition hides.

import { formatKind, numberDisplay } from '@workspace/formula/format';
import type { FilterColumnRecord, Span } from '@workspace/lib/sheets/ops';
import { runsOutside } from '../../engine/book/block-ops';
import type { Sheet } from '../../engine/book/handle';
import { withRuleLook } from '../../engine/conditional-format';
import { parseCellInput } from '../../engine/format';
import type { Cell } from '../../engine/types';
import { isRealNull, isRealNum } from '../../engine/validation';
import type { Context, RuleView } from '../context';
import type { FilterConditionName } from '../types';
import { rgbToHex } from '../utils';
import { scalarText } from './cell';
import type { RuleRead } from './condition-format';
import { checkCF, conditionalStyles } from './condition-format';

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

export function filterConditionArity(name: FilterConditionName): 0 | 1 | 2 {
    return FILTER_CONDITION_ITEMS.find((item) => item.name === name)?.arity ?? 0;
}

// The rows under the header of the filter's range that a condition on one column hides. A row another column's filter
// hides already stays out, as the by-values list offers only the rows in view.
export function conditionHiddenRows(
    sheet: Sheet,
    col: number,
    startRow: number,
    endRow: number,
    condition: NonNullable<FilterColumnRecord['condition']>,
): number[] {
    const matches = conditionMatcher(condition);
    const hidden: number[] = [];
    for (const [first, last] of runsOutside(startRow + 1, endRow, othersHide(sheet, col))) {
        for (let r = first; r <= last; r += 1) if (!matches(sheet, r, col)) hidden.push(r);
    }
    return hidden;
}

// A condition's operand: its text in lower case, and the number a cell would hold with it typed in, such as €5 or 25%.
type Operand = { text: string; number?: number };

function readOperand(typed: string): Operand {
    const { value } = parseCellInput(typed);
    return { text: typed.toLowerCase(), number: typeof value === 'number' ? value : undefined };
}

// Numeric when both sides read as numbers, a text compare that ignores case otherwise.
function compareFilterValues(cellValue: string, { text, number }: Operand): number {
    const numeric = number !== undefined && isRealNum(cellValue);
    const a = numeric ? Number(cellValue) : cellValue.toLowerCase();
    const b = numeric ? number : text;
    return a < b ? -1 : a > b ? 1 : 0;
}

// A blank cell matches only isEmpty and the negative conditions, as each negative is its positive's complement. A
// condition with an operand missing or a date that does not read, and a name this build does not know, hide nothing.
function conditionMatcher({ name, values }: NonNullable<FilterColumnRecord['condition']>) {
    const known = FILTER_CONDITION_ITEMS.find((item) => item.name === name);
    if (!known) return () => true;
    for (let i = 0; i < known.arity; i += 1) {
        if (isRealNull(values[i])) return () => true;
    }
    const needle = known.arity > 0 ? values[0].toLowerCase() : '';

    if (name === 'dateEqual' || name === 'dateBefore' || name === 'dateAfter') {
        const { value: serial, fa } = parseCellInput(values[0]);
        if (!fa || formatKind(fa) !== 'date') return () => true;
        const day = numberDisplay(serial, 'YYYY-MM-DD');
        return (sheet: Sheet, r: number, c: number) => {
            const value = sheet.date(r, c);
            if (value == null) return false;
            const cellDay = numberDisplay(value, 'YYYY-MM-DD');
            if (name === 'dateEqual') return cellDay === day;
            if (name === 'dateBefore') return cellDay < day;
            return cellDay > day;
        };
    }

    const [first, second] = values.map(readOperand);
    return (sheet: Sheet, r: number, c: number) => {
        const raw = scalarText(sheet, r, c);
        const blank = isRealNull(raw);
        const display = blank ? '' : sheet.display(r, c).toLowerCase();
        switch (known.name) {
            case 'isEmpty':
                return blank;
            case 'isNotEmpty':
                return !blank;
            case 'textContains':
                return !blank && display.includes(needle);
            case 'textNotContains':
                return blank || !display.includes(needle);
            case 'textStartsWith':
                return !blank && display.startsWith(needle);
            case 'textEndsWith':
                return !blank && display.endsWith(needle);
            case 'textEquals':
                return !blank && display === needle;
            case 'greaterThan':
                return !blank && compareFilterValues(raw, first) > 0;
            case 'greaterThanOrEqual':
                return !blank && compareFilterValues(raw, first) >= 0;
            case 'lessThan':
                return !blank && compareFilterValues(raw, first) < 0;
            case 'lessThanOrEqual':
                return !blank && compareFilterValues(raw, first) <= 0;
            case 'equal':
                return !blank && compareFilterValues(raw, first) === 0;
            case 'notEqual':
                return blank || compareFilterValues(raw, first) !== 0;
            default: {
                if (blank) return name === 'notBetween';
                // Both ways round, so reversed bounds work without a min and max over numbers and texts.
                const lo = compareFilterValues(raw, first);
                const hi = compareFilterValues(raw, second);
                const within = (lo >= 0 && hi <= 0) || (hi >= 0 && lo <= 0);
                return name === 'between' ? within : !within;
            }
        }
    };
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

export function getFilterColumnValues(
    ctx: Pick<Context, 'book' | 'currentSheetId'>,
    col: number,
    startRow: number,
    endRow: number,
) {
    const visibleRows: number[] = [];
    const flattenValues: string[] = [];
    const dates: FilterDate[] = [];
    const datesUncheck = new Set<string>();
    const dateRowMap: Record<string, number[]> = {};

    const valuesMap = new Map<string, FilterValue[]>();
    const valuesUncheck = new Set<string>();
    const valueRowMap: Record<string, number[]> = {};

    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (sheet == null) {
        return {
            dates,
            datesUncheck: [],
            dateRowMap,
            values: [],
            valuesUncheck: [],
            valueRowMap,
            visibleRows,
            flattenValues,
        };
    }

    // The rows the other columns' filters hide are walked past as runs.
    const hiddenByOwn = ownFilterHides(sheet, col);
    const rows = runsOutside(startRow + 1, endRow, othersHide(sheet, col)).flatMap(([first, last]) =>
        Array.from({ length: last - first + 1 }, (_, offset) => first + offset),
    );
    for (const r of rows) {
        visibleRows.push(r);
        const hidden = hiddenByOwn(r);

        const date = sheet.date(r, col);
        if (date != null) {
            const dateStr: string = numberDisplay(date, 'YYYY-MM-DD');
            const [year, month, day] = dateStr.split('-');

            let yearValue = dates.find((node) => node.value === year);
            if (yearValue == null) {
                yearValue = {
                    key: year,
                    type: 'year',
                    value: year,
                    text: year,
                    children: [],
                    rows: [],
                    dateValues: [],
                };
                dates.push(yearValue);
                flattenValues.push(dateStr);
            }

            let monthValue = yearValue.children.find((node) => node.value === month);
            if (monthValue == null) {
                monthValue = {
                    key: `${year}-${month}`,
                    type: 'month',
                    value: month,
                    // Excel's tree reads 2024 > August > 5.
                    text: numberDisplay(date, 'MMMM'),
                    children: [],
                    rows: [],
                    dateValues: [],
                };
                yearValue.children.push(monthValue);
            }

            let dayValue = monthValue.children.find((node) => node.value === day);
            if (dayValue == null) {
                dayValue = {
                    key: dateStr,
                    type: 'day',
                    value: day,
                    text: String(Number(day)),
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

            if (hidden) datesUncheck.add(dateStr);
        } else {
            const blank = isRealNull(scalarText(sheet, r, col));
            const value = blank ? null : sheet.scalar(r, col);
            const mask = blank ? null : sheet.display(r, col);

            const text = mask ?? '(Null)';
            const sameValue = valuesMap.get(`${value}`);
            const shown = sameValue?.find((entry) => entry.mask === mask);
            // A row files under the entry it joins, so the number 1 and the text "1" uncheck together.
            const entry = shown ?? { key: JSON.stringify([value, mask]), value, text, mask, rows: [] };
            if (!shown) {
                if (sameValue) sameValue.push(entry);
                else valuesMap.set(`${value}`, [entry]);
                flattenValues.push(text);
            }
            entry.rows.push(r);

            if (hidden) valuesUncheck.add(entry.key);
            (valueRowMap[entry.key] ||= []).push(r);
        }
    }
    return {
        dates,
        datesUncheck: [...datesUncheck],
        dateRowMap,
        values: [...valuesMap.values()].flat(),
        valuesUncheck: [...valuesUncheck],
        valueRowMap,
        visibleRows,
        flattenValues,
    };
}

// The spans the other columns' filters hide, in no order.
function othersHide(sheet: Sheet, col: number): Span[] {
    return [...sheet.records('filterColumn').values()].flatMap(({ column, rows }) => (column === col ? [] : rows));
}

export type FilterColor = {
    color: string;
    checked: boolean;
    rows: number[];
};

export const SLOW_RULE_FILTER = 'The colors of this column are still being worked out.';

// Whether the column's own filter hides a row, asked for rows in ascending order: its spans, ascending too, are walked
// beside them, so a forged span of a million rows costs no more than one of a row.
function ownFilterHides(sheet: Sheet, col: number): (row: number) => boolean {
    const own = [...sheet.records('filterColumn').values()].find(({ column }) => column === col)?.rows ?? [];
    let at = 0;
    return (row) => {
        while (at < own.length && own[at][1] < row) at += 1;
        return at < own.length && own[at][0] <= row;
    };
}

// The cell and text colors a column's rows show, conditional formats included. A kind with one color offers none,
// and a formula rule still waiting for answers makes the column `late`: a row with no answer would filter wrongly.
// A color is unchecked where the column's own filter hides one of its rows. A row out of view for another reason, by
// hand or by another column's filter, says nothing about its color.
export function getFilterColumnColors(ctx: RuleView, col: number, startRow: number, endRow: number) {
    const bgMap = new Map<string, FilterColor>();
    const fcMap = new Map<string, FilterColor>();

    const read: RuleRead = { late: false };
    const cfCompute = conditionalStyles(ctx, [[startRow + 1, col, endRow, col]], read);
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (sheet == null || read.late) return { bgColors: [], fcColors: [], late: read.late };

    const hiddenByOwn = ownFilterHides(sheet, col);
    for (let r = startRow + 1; r <= endRow; r += 1) {
        const look = withRuleLook(sheet.look(r, col), checkCF(r, col, cfCompute));
        const bg = toHexColor(look.bg ?? '#ffffff');
        const fc = toHexColor(look.fc || '#000000');

        const hidden = hiddenByOwn(r);
        const bgData = bgMap.get(bg);
        if (bgData != null) {
            bgData.rows.push(r);
            if (hidden) bgData.checked = false;
        } else {
            bgMap.set(bg, { color: bg, checked: !hidden, rows: [r] });
        }
        if (!isRealNull(scalarText(sheet, r, col))) {
            const fcData = fcMap.get(fc);
            if (fcData != null) {
                fcData.rows.push(r);
                if (hidden) fcData.checked = false;
            } else {
                fcMap.set(fc, { color: fc, checked: !hidden, rows: [r] });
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
