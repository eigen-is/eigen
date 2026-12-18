// The writers of a sheet's data tools: a sort of the selection or of a range by its keys, the filter made, cleared and
// set on a column, and the conditional-format rules the Format menu and its dialog add. A sort orders by computed
// values, so it hands the worker an intent; every other writer reads what the screen shows and applies one batch, such
// as the one record of a filter.

import { sheetFinder, storedText, toA1 } from '@workspace/formula/text';
import { nextRuleOrder } from '@workspace/lib/sheets';
import type { FilterColumnRecord, Rect, Span } from '@workspace/lib/sheets/ops';
import { intersect } from '@workspace/lib/sheets/rect';
import type { SortKey } from '../../engine/book/derive';
import { regionAround } from '../../engine/region';
import type { Context } from '../context';
import type { ConditionRuleType } from '../modules/condition-format';
import { CF_PRESETS } from '../modules/condition-format';
import { normalizeSelection } from '../modules/selection';
import type { Apply, Derive } from '../session';
import type { ConditionRulesProps } from '../types';
import { TOO_LONG } from './typing';

// The menus' Ascending and Descending: the one selected range, by its first column.
export function sortSelection(ctx: Context, derive: Derive, ascending: boolean): void {
    if (ctx.selections?.length !== 1) return;
    const { row, column } = ctx.selections[0];
    sortRange(ctx, derive, [row[0], column[0], row[1], column[1]], [{ column: column[0], ascending }]);
}

// Sorts the rows of `range` by its keys, below its first row when that row is a header. The rows past the last the
// sheet uses hold nothing to sort, so a whole column sorts its data alone.
export function sortRange(ctx: Context, derive: Derive, range: Rect, keys: readonly SortKey[], header = false): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet) return;
    const { lastRow, lastColumn } = sheet.extent();
    const rect = intersect([range[0] + (header ? 1 : 0), range[1], range[2], range[3]], [0, 0, lastRow, lastColumn]);
    if (!rect || rect[0] === rect[2]) return;
    // A merged cell cannot move with its row, as in Excel.
    if (sheet.touchesMerge(rect)) {
        ctx.warning = "A range with merged cells can't be sorted.";
        return;
    }
    derive({ kind: 'sort', sheet: sheet.id, rect, keys });
}

// Filters the selected range grown to its data, as Google Sheets does: a cell takes its table, and one row is a header
// over the rows of its table below. A filter replaces the sheet's one and becomes the selection.
export function createFilter(ctx: Context, apply: Apply): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    const last = ctx.selections?.length === 1 ? ctx.selections[0] : undefined;
    if (!sheet || !last) return;
    const [r1, r2] = last.row;
    const [c1, c2] = last.column;
    let rect: Rect = [r1, c1, r2, c2];
    if (r1 === r2) {
        const [top, left, bottom, right] = regionAround(sheet, rect);
        rect = c1 === c2 ? [top, left, bottom, right] : [r1, c1, bottom, c2];
    }
    const id = crypto.randomUUID();
    if (!apply([{ kind: 'record', sheet: sheet.id, type: 'filter', id, set: { rect }, whole: 1 }])) return;
    ctx.selections = normalizeSelection(ctx, [{ ...last, row: [rect[0], rect[2]], column: [rect[1], rect[3]] }]);
}

// Takes the sheet's filter away, its columns with it, so every row it hid shows again.
export function clearFilter(ctx: Context, apply: Apply): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    const [id] = sheet?.records('filter').keys() ?? [];
    if (!sheet || id === undefined) return;
    apply([{ kind: 'record', sheet: sheet.id, type: 'filter', id }]);
    ctx.filterContextMenu = undefined;
}

// Sets what the filter hides on one column: the rows `hidden`, and the condition that chose them, if one did. A column
// that hides nothing by no condition holds no filter.
export function filterColumn(
    ctx: Context,
    apply: Apply,
    column: number,
    hidden: readonly number[],
    condition?: FilterColumnRecord['condition'],
): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    const [filter] = sheet?.records('filter').keys() ?? [];
    if (!sheet || filter === undefined) return;
    const held = [...sheet.records('filterColumn')].find(([, record]) => record.column === column)?.[0];
    if (hidden.length === 0 && !condition) {
        if (held !== undefined) apply([{ kind: 'record', sheet: sheet.id, type: 'filterColumn', id: held }]);
        return;
    }
    const rows: Span[] = [];
    for (const row of [...new Set(hidden)].sort((a, b) => a - b)) {
        const run = rows.at(-1);
        if (run && run[1] === row - 1) rows[rows.length - 1] = [run[0], row];
        else rows.push([row, row]);
    }
    const set: FilterColumnRecord = { filter, column, rows, ...(condition && { condition }) };
    const id = held ?? crypto.randomUUID();
    apply([{ kind: 'record', sheet: sheet.id, type: 'filterColumn', id, set, whole: 1 }]);
}

// The formulas Excel writes for a rule whose value reads a cell, with the rule's top-left cell and its typed values.
// The engine's comparisons hold literals only, so such a rule is a formula rule, which reads the cell as it paints.
const REFERENCE_FORMULAS: Partial<Record<ConditionRuleType, (cell: string, values: string[]) => string>> = {
    greaterThan: (cell, [value]) => `${cell}>${value}`,
    lessThan: (cell, [value]) => `${cell}<${value}`,
    equal: (cell, [value]) => `${cell}=${value}`,
    textContains: (cell, [value]) => `NOT(ISERROR(SEARCH(${value},${cell})))`,
    between: (cell, [lower, upper]) => `AND(${cell}>=${lower},${cell}<=${upper})`,
};

// Adds the dialog's rule over the selection, last, once `conditionRuleError` has passed it. A formula Excel's rule
// reads from the top-left of the first range is stored as its key there.
export function addConditionRule(ctx: Context, apply: Apply, rules: ConditionRulesProps): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    const ranges = selectedRects(ctx);
    if (!sheet || ranges.length === 0) return;
    const values = ruleValues(rules);
    const formula = REFERENCE_FORMULAS[rules.rulesType];
    const [top, left] = ranges[0];
    let conditionValue = values;
    if (formula && values.some((value) => value.startsWith('='))) {
        const operands = values.map((value) => value.replace(/^=/, ''));
        const names = ctx.book.sheets().map(({ id, fields }) => ({ id, name: fields.name }));
        const key = storedText(`=${formula(toA1(top, left), operands)}`, top, left, sheetFinder(names));
        if (typeof key !== 'string') {
            ctx.warning = TOO_LONG.formula;
            return;
        }
        conditionValue = [key];
    }
    apply([
        {
            kind: 'record',
            sheet: sheet.id,
            type: 'conditionalFormat',
            id: crypto.randomUUID(),
            set: {
                type: 'default',
                ranges,
                order: nextRuleOrder(Object.fromEntries(sheet.records('conditionalFormat'))),
                format: {
                    textColor: rules.textColor.check ? rules.textColor.color : null,
                    cellColor: rules.cellColor.check ? rules.cellColor.color : null,
                },
                conditionName: conditionValue === values ? rules.rulesType : 'formula',
                conditionValue,
            },
            whole: 1,
        },
    ]);
}

// Adds a color scale or a data bar of the Format menu's presets over the selection, last.
export function addPresetRule(ctx: Context, apply: Apply, preset: string): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    const format = CF_PRESETS[preset];
    const ranges = selectedRects(ctx);
    if (!sheet || !format || ranges.length === 0) return;
    const type = preset.startsWith('colorGradation') ? 'colorGradation' : 'dataBar';
    const order = nextRuleOrder(Object.fromEntries(sheet.records('conditionalFormat')));
    const id = crypto.randomUUID();
    apply([
        {
            kind: 'record',
            sheet: sheet.id,
            type: 'conditionalFormat',
            id,
            set: { type, ranges, order, format },
            whole: 1,
        },
    ]);
}

function selectedRects(ctx: Context): Rect[] {
    return (ctx.selections ?? []).map(({ row, column }) => [row[0], column[0], row[1], column[1]]);
}

// The values the dialog's rule compares against, as typed.
function ruleValues(rules: ConditionRulesProps): string[] {
    switch (rules.rulesType) {
        case 'greaterThan':
        case 'lessThan':
        case 'equal':
        case 'textContains':
            return [rules.rulesValue];
        case 'between':
            return [rules.betweenValue.value1, rules.betweenValue.value2];
        case 'occurrenceDate':
            return [rules.dateValue];
        case 'duplicateValue':
            return [rules.repeatValue];
        case 'top10':
        case 'top10_percent':
        case 'last10':
        case 'last10_percent':
            return [rules.projectValue];
        default:
            return [];
    }
}
