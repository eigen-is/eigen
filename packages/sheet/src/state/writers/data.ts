// The writers of a sheet's data tools: a sort of the selection or of a range by its keys, the filter made, cleared and
// set on a column, data-validation rules and the tick box, and conditional-format rules added and deleted. A sort
// orders by computed values, so it hands the worker an intent; every other writer reads what the screen shows and
// applies one batch, such as the records of a rule with the cells a tick box seeds.

import { sheetFinder, storedText } from '@workspace/formula/text';
import type { DataValidationRule } from '@workspace/lib/sheets';
import { MAX_RULE_RANGES, nextRuleOrder } from '@workspace/lib/sheets';
import type { FilterColumnRecord, InputContent, Op, Rect, Span } from '@workspace/lib/sheets/ops';
import { intersect, meets, outsideOf } from '@workspace/lib/sheets/rect';
import { toA1 } from '../../engine/a1-notation';
import { runsOutside } from '../../engine/book/block-ops';
import type { SortKey } from '../../engine/book/derive';
import type { Sheet } from '../../engine/book/handle';
import { parseCellInput } from '../../engine/format';
import { regionAround } from '../../engine/region';
import type { Context } from '../context';
import type { ConditionRuleType } from '../modules/condition-format';
import { CF_PRESETS } from '../modules/condition-format';
import { CHECKBOX_CHECKED_VALUE, CHECKBOX_UNCHECKED_VALUE } from '../modules/data-validation';
import { normalizeSelection } from '../modules/selection';
import type { Apply, Derive } from '../session';
import type { ConditionRulesProps } from '../types';
import { clipToUsedExtent } from '../utils';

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
    if (!sheet || !ctx.allowEdit) return;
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

// Filters the one selected range grown to its data, as Google Sheets does: a single cell takes the table around it,
// and one row is a header that keeps its columns and takes the rows of its table below it. A filter replaces the one
// the sheet had, and becomes the selection.
export function createFilter(ctx: Context, apply: Apply): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    const last = ctx.selections?.length === 1 ? ctx.selections[0] : undefined;
    if (!sheet || !last || !ctx.allowEdit) return;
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
    // Named by the filter and the column, so two tabs that filter one column at once write one record.
    const id = held ?? `${filter}:${column}`;
    apply([{ kind: 'record', sheet: sheet.id, type: 'filterColumn', id, set, whole: 1 }]);
}

// Puts one rule on `rect` in place of the rules its cells had, last in order, so it wins them. A tick box seeds its
// unchecked value into the empty cells within the sheet's used range, as an empty cell already paints an unchecked
// box, so TRUE and FALSE the cells held stay.
export function setValidation(ctx: Context, apply: Apply, rect: Rect, rule: DataValidationRule): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet || !ctx.allowEdit) return;
    const ops = ruleCut(ctx, sheet, rect);
    if (!ops) return;
    const order = nextRuleOrder(Object.fromEntries(sheet.records('validation')));
    const id = crypto.randomUUID();
    ops.push({
        kind: 'record',
        sheet: sheet.id,
        type: 'validation',
        id,
        set: { ranges: [rect], order, rule },
        whole: 1,
    });
    const { lastRow, lastColumn } = sheet.extent();
    const used = intersect(rect, [0, 0, lastRow, lastColumn]);
    if (rule.type === 'checkbox' && rule.value2 !== '' && used) {
        const runs = seeded(sheet, used, rule.value2);
        if (runs.length > 0) ops.push({ kind: 'input', sheet: sheet.id, runs });
    }
    apply(ops);
}

// Takes `rect` out of every validation rule.
export function removeValidation(ctx: Context, apply: Apply, rect: Rect): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet || !ctx.allowEdit) return;
    const ops = ruleCut(ctx, sheet, rect);
    if (ops && ops.length > 0) apply(ops);
}

// Insert › Tick box has no dialog to check the range in, so a whole column or row stops where the sheet's cells stop,
// as a tick box past them marks nothing. A dragged range is ruled as dragged.
export function insertTickBox(ctx: Context, apply: Apply): void {
    const last = ctx.selections?.at(-1);
    if (!last) return;
    const [{ row, column }] = clipToUsedExtent(ctx, [last]);
    setValidation(ctx, apply, [row[0], column[0], row[1], column[1]], {
        type: 'checkbox',
        type2: '',
        value1: CHECKBOX_CHECKED_VALUE,
        value2: CHECKBOX_UNCHECKED_VALUE,
    });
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
    if (!sheet || ranges.length === 0 || !ctx.allowEdit) return;
    const values = ruleValues(rules);
    const formula = REFERENCE_FORMULAS[rules.rulesType];
    const [top, left] = ranges[0];
    let conditionValue = values;
    if (formula && values.some((value) => value.startsWith('='))) {
        const operands = values.map((value) => value.replace(/^=/, ''));
        const names = ctx.book.sheets().map(({ id, fields }) => ({ id, name: fields.name }));
        const key = storedText(`=${formula(toA1(top, left), operands)}`, top, left, sheetFinder(names));
        if (typeof key !== 'string') {
            ctx.warning = 'This formula is too long.';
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
    if (!sheet || !format || ranges.length === 0 || !ctx.allowEdit) return;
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

// Deletes the current sheet's conditional-format rules of these ids, as one step.
export function deleteRules(ctx: Context, apply: Apply, ids: readonly string[]): void {
    if (ids.length === 0) return;
    apply(ids.map((id) => ({ kind: 'record', sheet: ctx.currentSheetId, type: 'conditionalFormat', id })));
}

// The ops that take `rect` out of every validation rule, a rule left with no cell going whole. A cut that would split
// a rule past the ranges a rule may hold is refused with a notice, and none come.
function ruleCut(ctx: Context, sheet: Sheet, rect: Rect): Op[] | undefined {
    const ops: Op[] = [];
    for (const [id, { ranges }] of sheet.records('validation')) {
        if (!ranges.some((range) => meets(range, rect))) continue;
        const kept = ranges.flatMap((range) => outsideOf(range, rect));
        if (kept.length > MAX_RULE_RANGES) {
            ctx.warning = 'This would split a validation rule into too many ranges.';
            return undefined;
        }
        const op = { kind: 'record', sheet: sheet.id, type: 'validation', id } as const;
        ops.push(kept.length > 0 ? { ...op, set: { ranges: kept } } : op);
    }
    return ops;
}

// The runs that write `text`, read as a person typing it, into the empty cells of `rect` no merge covers.
function seeded(sheet: Sheet, rect: Rect, text: string): [Rect, InputContent][] {
    const [, , value] = parseCellInput(text);
    const content = { v: typeof value === 'string' ? text : value };
    const [top, left, bottom, right] = rect;
    const merges = sheet.mergesIn(rect);
    const runs: [Rect, InputContent][] = [];
    for (let column = left; column <= right; column += 1) {
        const held = [...sheet.values([top, column, bottom, column])].map(({ r }): Span => [r, r]);
        for (const [r1, c1, r2, c2] of merges) {
            if (column >= c1 && column <= c2) held.push([column === c1 ? r1 + 1 : r1, r2]);
        }
        for (const [first, last] of runsOutside(top, bottom, held)) runs.push([[first, column, last, column], content]);
    }
    return runs;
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
