// What the filter menu of one column shows: the conditions it offers, and the column's values, its tree of dates and its
// cell and text colors, each with its rows and a tick that says whether they show. The menu reads them as it opens and
// again on Apply, since a peer may have moved the rows meanwhile, and here the ticks become the rows to hide.

import { formatKind, isError, numberDisplay } from '@workspace/formula/format';
import type { FilterColumnRecord, Span } from '@workspace/lib/sheets/ops';
import { runsOutside } from '../../engine/book/block-ops';
import type { Literal, Sheet } from '../../engine/book/handle';
import { withRuleLook } from '../../engine/conditional-format';
import { parseCellInput, textColor } from '../../engine/format';
import { isRealNull } from '../../engine/validation';
import type { Context, RuleView } from '../context';
import type { FilterConditionName } from '../types';
import { rgbToHex } from '../utils';
import { scalarText } from './cell';
import type { RuleRead } from './condition-format';
import { checkCF, conditionalStyles } from './condition-format';
import { DEFAULT_TEXT_COLOR } from './inline-string';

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

// Tells of a cell whether it passes the condition, by Google Sheets' rules. A condition with an operand missing or a
// date that does not read, and a name this build does not know, hide nothing.
function conditionMatcher({ name, values }: NonNullable<FilterColumnRecord['condition']>) {
    const known = FILTER_CONDITION_ITEMS.find((item) => item.name === name);
    if (!known) return () => true;
    const typed = values.slice(0, known.arity);
    if (typed.length < known.arity || typed.some(isRealNull)) return () => true;
    const inputs = typed.map((text) => parseCellInput(text, new Date().getFullYear()));

    if (name === 'dateEqual' || name === 'dateBefore' || name === 'dateAfter') {
        const [{ value: date, fa = 'General' }] = inputs;
        if (typeof date !== 'number' || formatKind(fa) !== 'date') return () => true;
        const day = Math.floor(date);
        return (sheet: Sheet, r: number, c: number) => {
            const value = sheet.value(r, c);
            if (typeof value !== 'number') return false;
            const cellDay = Math.floor(value);
            if (name === 'dateEqual') return cellDay === day;
            if (name === 'dateBefore') return cellDay < day;
            return cellDay > day;
        };
    }

    const texts = typed.map((text) => text.toLowerCase());
    const numbers = inputs.map(({ value }) => value).filter((value) => typeof value === 'number');
    // One text among the operands makes the whole condition compare as text.
    const [first, second] = numbers.length === inputs.length ? numbers : texts;
    const [text] = texts;

    return (sheet: Sheet, r: number, c: number) => {
        const value = sheet.value(r, c);
        const blank = isRealNull(value);
        const display = blank ? '' : sheet.display(r, c).toLowerCase();
        switch (known.name) {
            case 'isEmpty':
                return blank;
            case 'isNotEmpty':
                return !blank;
            case 'textContains':
                return !blank && display.includes(text);
            case 'textNotContains':
                return blank || !display.includes(text);
            case 'textStartsWith':
                return !blank && display.startsWith(text);
            case 'textEndsWith':
                return !blank && display.endsWith(text);
            case 'textEquals':
                return !blank && display === text;
        }
        if (blank) return name === 'notEqual';
        if (isError(value)) return false;
        const order = compareToOperand(value, first);
        switch (known.name) {
            case 'greaterThan':
                return order > 0;
            case 'greaterThanOrEqual':
                return order >= 0;
            case 'lessThan':
                return order < 0;
            case 'lessThanOrEqual':
                return order <= 0;
            case 'equal':
                return order === 0;
            case 'notEqual':
                return order !== 0;
            default: {
                // Both ways round, so reversed bounds work without a min and max over numbers and texts.
                const other = compareToOperand(value, second);
                const within = (order >= 0 && other <= 0) || (other >= 0 && order <= 0);
                return name === 'between' ? within : !within;
            }
        }
    };
}

// A cell's value beside an operand: below 0, 0 or above 0 as it comes before, equals or follows it. Beside a number a
// text or a boolean is NaN, which equals and orders with nothing.
function compareToOperand(value: Literal | null, operand: string | number): number {
    if (typeof operand === 'number') return typeof value === 'number' ? value - operand : Number.NaN;
    const text = String(value).toLowerCase();
    return text < operand ? -1 : text > operand ? 1 : 0;
}

// Something the menu lists with a tick box. As read, the tick is 'indeterminate', Radix's word for a minus in the box,
// when the column's own filter hides only some of the rows.
export type FilterEntry = {
    key: string;
    rows: number[];
    tick: boolean | 'indeterminate';
};

export type FilterValue = FilterEntry & { text: string };

// A day's key is its ISO date, and `texts` holds what its cells show, as two formats can show one day.
export type FilterDay = FilterEntry & { month: string; texts: Set<string> };

export type FilterDateNode = {
    key: string;
    text: string;
    days: FilterDay[];
    children: FilterDateNode[];
};

// The values and days a column's rows show, and in `hidden` which of those rows its own filter hides.
export function getFilterColumnValues(
    ctx: Pick<Context, 'book' | 'currentSheetId'>,
    col: number,
    startRow: number,
    endRow: number,
) {
    const values = new Map<string, FilterValue>();
    const days = new Map<string, FilterDay>();
    const hidden: number[] = [];

    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (sheet == null) return { values: [], days: [], hidden };

    // The rows the other columns' filters hide are walked past as runs.
    const hiddenByOwn = ownFilterHides(sheet, col);
    for (const [first, last] of runsOutside(startRow + 1, endRow, othersHide(sheet, col))) {
        for (let r = first; r <= last; r += 1) {
            const hides = hiddenByOwn(r);
            if (hides) hidden.push(r);
            const value = sheet.value(r, col);
            if (typeof value === 'number' && formatKind(sheet.look(r, col).fa ?? 'General') === 'date') {
                const key = numberDisplay(value, 'YYYY-MM-DD');
                const day = days.get(key) ?? {
                    key,
                    month: numberDisplay(value, 'MMMM'),
                    texts: new Set(),
                    rows: [],
                    tick: !hides,
                };
                days.set(key, day);
                day.texts.add(sheet.display(r, col));
                addRow(day, r, hides);
            } else {
                // The user ticks what is on screen, so all that shows alike is one entry.
                const shown = isRealNull(value) ? null : sheet.display(r, col);
                const key = JSON.stringify(shown);
                const entry = values.get(key) ?? { key, text: shown ?? '(Null)', rows: [], tick: !hides };
                values.set(key, entry);
                addRow(entry, r, hides);
            }
        }
    }
    return { values: [...values.values()], days: [...days.values()], hidden };
}

// An entry starts with the tick of its first row.
function addRow(entry: FilterEntry, row: number, hidden: boolean) {
    entry.rows.push(row);
    if (entry.tick === hidden) entry.tick = 'indeterminate';
}

// The values and days a typed text finds, by what the user sees of them or a day's ISO date.
export function foundEntries(listed: { values: FilterValue[]; days: FilterDay[] }, typed: string) {
    if (typed === '') return listed;
    const query = typed.toLowerCase();
    const finds = (text: string) => text.toLowerCase().includes(query);
    return {
        values: listed.values.filter(({ text }) => finds(text)),
        days: listed.days.filter(({ key, month, texts }) => [key, month, ...texts].some(finds)),
    };
}

// The days as Excel's tree reads them: 2024 > August > 5.
export function dateTree(days: readonly FilterDay[]): FilterDateNode[] {
    return [...Map.groupBy(days, ({ key }) => key.slice(0, -6))].map(([year, days]) => ({
        key: year,
        text: year,
        days,
        children: [...Map.groupBy(days, ({ key }) => key.slice(0, -3))].map(([month, days]) => ({
            key: month,
            text: days[0].month,
            days,
            children: days.map((day) => ({
                key: day.key,
                text: String(Number(day.key.slice(-2))),
                days: [day],
                children: [],
            })),
        })),
    }));
}

// The rows an Apply hides, from the ticks the menu shows by their entries' keys: every row of an unticked entry, and
// the rows hidden now that no ticked entry holds. An entry the menu never listed has no tick and changes nothing.
export function rowsToHide(
    entries: readonly FilterEntry[],
    hiddenNow: readonly number[],
    ticks: ReadonlyMap<string, FilterEntry['tick']>,
): number[] {
    const rowsAt = (tick: boolean) =>
        new Set(entries.flatMap(({ key, rows }) => (ticks.get(key) === tick ? rows : [])));
    return [...rowsAt(false).union(new Set(hiddenNow).difference(rowsAt(true)))];
}

// The spans the other columns' filters hide, in no order.
function othersHide(sheet: Sheet, col: number): Span[] {
    return [...sheet.records('filterColumn').values()].flatMap(({ column, rows }) => (column === col ? [] : rows));
}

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

export type FilterColor = FilterEntry & { color: string };

export const SLOW_RULE_FILTER = 'The colors of this column are still being worked out.';

// The cell and text colors a column's rows show, those of conditional formats and number formats included. A formula rule
// still waiting for answers makes the column `late`: a row with no answer would filter wrongly. `hidden` is as for values.
export function getFilterColumnColors(ctx: RuleView, col: number, startRow: number, endRow: number) {
    const bgMap = new Map<string, FilterColor>();
    const fcMap = new Map<string, FilterColor>();
    const hidden: number[] = [];

    const read: RuleRead = { late: false };
    const cfCompute = conditionalStyles(ctx, [[startRow + 1, col, endRow, col]], read);
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (sheet == null || read.late) return { bgColors: [], fcColors: [], hidden, late: read.late };

    const hiddenByOwn = ownFilterHides(sheet, col);
    for (let r = startRow + 1; r <= endRow; r += 1) {
        const look = withRuleLook(sheet.look(r, col), checkCF(r, col, cfCompute));
        const hides = hiddenByOwn(r);
        if (hides) hidden.push(r);
        addColor(bgMap, 'fill', look.bg ?? '#ffffff', r, hides);
        if (!isRealNull(scalarText(sheet, r, col))) {
            addColor(fcMap, 'text', textColor(look, sheet.value(r, col)) || DEFAULT_TEXT_COLOR, r, hides);
        }
    }
    const bgColors = [...bgMap.values()];
    const fcColors = [...fcMap.values()];
    return {
        bgColors: bgColors.length < 2 ? [] : bgColors,
        fcColors: fcColors.length < 2 ? [] : fcColors,
        hidden,
        late: false,
    };
}

function addColor(
    colors: Map<string, FilterColor>,
    kind: 'fill' | 'text',
    shown: string,
    row: number,
    hidden: boolean,
) {
    const color = toHexColor(shown);
    const entry = colors.get(color) ?? { key: `${kind} ${color}`, color, rows: [], tick: !hidden };
    colors.set(color, entry);
    addRow(entry, row, hidden);
}

// A color as six-digit hex in small letters, so one color written as rgb(), #rgb or #RRGGBB lists once.
function toHexColor(color: string) {
    const hex = rgbToHex(color).toLowerCase();
    return hex.length === 4 ? hex[0] + hex[1].repeat(2) + hex[2].repeat(2) + hex[3].repeat(2) : hex;
}
