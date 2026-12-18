// Conditional formats in the editor: the styles the rules give the cells of a rectangle, which a paint asks for over
// what it paints, and the check of the rule the dialog builds for the selection. A formula rule is computed in the
// book's worker, so a paint styles by the answers held so far. The evaluation of the other rules lives in the engine,
// which the server export shares.

import type { ConditionalFormatConditionName } from '@workspace/lib/sheets';
import type { ConditionalFormatRecord, Rect } from '@workspace/lib/sheets/ops';
import { intersect } from '@workspace/lib/sheets/rect';
import type { CellFormatStyle, ComputeMap, RangeStyler } from '../../engine/conditional-format';
import { rangeStylers, styleRange } from '../../engine/conditional-format';
import { isRealNum } from '../../engine/validation';
import type { Context } from '../context';
import type { ConditionRulesProps } from '../types';
import type { Changed } from '../view';
import { getRangeByTxt } from './cell';

// The rules the conditional formatting dialog makes. The others, such as a formula rule, come from a file or from a
// value that reads a cell.
export type ConditionRuleType = Exclude<
    ConditionalFormatConditionName,
    'greaterThanOrEqual' | 'lessThanOrEqual' | 'notEqual' | 'notBetween' | 'formula'
>;

// Why a rule's value is refused, as a form shows it under the field.
export const VALUE_REFUSALS = {
    cell: 'Enter a single cell, such as =A1',
    number: 'Enter a number, or a cell such as =A1',
    value: 'Enter a value, or a cell such as =A1',
    date: 'Select a date',
    count: 'Enter a whole number from 1 to 1000',
    formula: 'Enter a formula, such as =$A1>10',
} as const;

// Why the dialog's rule can't be saved, or undefined when it can. The dialog shows the reason under its fields and
// stays open, so the check runs before the rule is written.
export function conditionRuleError(ctx: Context, rules: ConditionRulesProps): string | undefined {
    switch (rules.rulesType) {
        case 'greaterThan':
        case 'lessThan':
            return typedValueError(ctx, [rules.rulesValue], isRealNum, VALUE_REFUSALS.number);
        // These also compare text, so only an empty value is refused.
        case 'equal':
        case 'textContains':
            return typedValueError(ctx, [rules.rulesValue], (v) => v !== '', VALUE_REFUSALS.value);
        case 'between':
            return typedValueError(
                ctx,
                [rules.betweenValue.value1, rules.betweenValue.value2],
                isRealNum,
                VALUE_REFUSALS.number,
            );
        case 'occurrenceDate':
            return rules.dateValue ? undefined : VALUE_REFUSALS.date;
        case 'top10':
        case 'top10_percent':
        case 'last10':
        case 'last10_percent': {
            const n = parseInt(rules.projectValue, 10);
            return n.toString() !== rules.projectValue || n < 1 || n > 1000 ? VALUE_REFUSALS.count : undefined;
        }
        default:
            return undefined;
    }
}

// As in Excel and Google Sheets, a value that starts with = names one cell, such as =A1 or =Data!A1. Any other value,
// FY2024 included, is the value itself, and `accepts` decides whether the rule takes it.
function typedValueError(
    ctx: Context,
    typed: string[],
    accepts: (value: string) => boolean,
    refusal: string,
): string | undefined {
    for (const value of typed) {
        if (!value.startsWith('=')) {
            if (!accepts(value)) return refusal;
            continue;
        }
        const ranges = getRangeByTxt(ctx, value.slice(1));
        const [range] = ranges;
        if (ranges.length !== 1 || !range || range.row[0] !== range.row[1] || range.column[0] !== range.column[1]) {
            return VALUE_REFUSALS.cell;
        }
    }
    return undefined;
}

// What each rule counted over its ranges, such as the largest number, kept by its record, which stays the same object
// from version to version while nobody changes the rule.
const counts = new WeakMap<Readonly<ConditionalFormatRecord>, readonly (RangeStyler | null)[]>();

// A read of the styles, which `late` tells that a formula rule's answer for the values of now is still on its way.
export type RuleRead = { late: boolean };

// The styles the current sheet's rules give the cells of `rects`, the rules applied first to last. A formula rule
// styles a cell by what the worker last answered there, and asks the worker for the cells it has no answer for.
export function conditionalStyles(ctx: Context, rects: readonly Rect[], read?: RuleRead): ComputeMap {
    const map: ComputeMap = {};
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet) return map;
    for (const rect of rects) {
        for (const { rule, ranges } of sheet.rulesIn('conditionalFormat', rect)) {
            const stylers = counts.get(rule) ?? rangeStylers(sheet, rule);
            counts.set(rule, stylers);
            for (const range of ranges) {
                const at = rule.ranges.indexOf(range);
                const styler = stylers[at];
                const part = intersect(range, rect);
                if (!styler || !part) continue;
                if (!styler.everyCell) {
                    styleRange(map, sheet, styler, part);
                    continue;
                }
                // A formula rule's styler names its stored key to whoever evaluates it.
                let formula = '';
                styler.style(sheet, part[0], part[1], null, (key) => {
                    formula = key;
                });
                for (const { bytes, top, left, width, cells } of ctx.rules.blocks(
                    sheet.id,
                    rule,
                    at,
                    part,
                    formula,
                    read,
                )) {
                    styleRange(map, sheet, styler, cells, (_key, r, c) => bytes[(r - top) * width + c - left] !== 0);
                }
            }
        }
    }
    return map;
}

// A version drops the counts of the rules over the cells it changed, and tells the answers of the formula rules.
export function forgetRules(ctx: Context, changed: Changed): void {
    ctx.rules.forget(changed);
    const { book } = ctx;
    if (changed === 'all') {
        for (const sheet of book.sheets()) {
            for (const rule of sheet.records('conditionalFormat').values()) counts.delete(rule);
        }
        return;
    }
    for (const [id, rect] of changed) {
        for (const { rule } of book.sheet(id)?.rulesIn('conditionalFormat', rect) ?? []) counts.delete(rule);
    }
}

export function checkCF(r: number, c: number, computeMap: ComputeMap | null): CellFormatStyle | null {
    return computeMap?.[`${r}_${c}`] ?? null;
}
