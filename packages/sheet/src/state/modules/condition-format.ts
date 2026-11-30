// Conditional formats in the editor: the styles the rules give the cells of a rectangle, which a paint asks for over
// what it paints, the check and the write of the rule the dialog builds for the selection, and the color-scale and
// data-bar presets. A formula rule is computed in the book's worker, so a paint styles by the answers held so far. A
// sheet keeps its rules by id, so every write here adds or deletes one rule under its own id. The evaluation of the
// other rules lives in the engine, which the server export shares.

import { eigenColor } from '@workspace/lib/constants/colors';
import type { ConditionalFormatConditionName, ConditionalFormatRule } from '@workspace/lib/sheets';
import { MAX_CONDITIONAL_FORMATS, nextRuleOrder } from '@workspace/lib/sheets';
import type { ConditionalFormatRecord, Rect } from '@workspace/lib/sheets/ops';
import { intersect } from '@workspace/lib/sheets/rect';
import { toA1 } from '../../engine/a1-notation';
import type { RuleAsk } from '../../engine/book/book-worker';
import { oldId } from '../../engine/book/old-sheets';
import type { CellFormatStyle, ComputeMap, RangeStyler } from '../../engine/conditional-format';
import { rangeStylers, styleRange } from '../../engine/conditional-format';
import { getSheet } from '../api/common';
import type { Context } from '../context';
import type { ConditionRulesProps } from '../types';
import type { Changed } from '../view';
import { getRangeByTxt } from './cell';
import { isRealNum } from './validation';

// The rules the conditional formatting dialog makes. The others, such as a formula rule, come from a file or from a
// value that reads a cell.
export type ConditionRuleType = Exclude<
    ConditionalFormatConditionName,
    'greaterThanOrEqual' | 'lessThanOrEqual' | 'notEqual' | 'notBetween' | 'formula'
>;

const SINGLE_CELL = 'Enter a single cell, such as =A1';
const NUMBER_OR_CELL = 'Enter a number, or a cell such as =A1';
const VALUE_OR_CELL = 'Enter a value, or a cell such as =A1';

// The color scales and data bars the Format menu offers, by its preset keys, in the Eigen colors closest to Excel's
// presets. A scale's stops run from the highest value to the lowest, and a rule keeps the colors it was made with.
const RED = eigenColor('red', 400);
const YELLOW = eigenColor('yellow', 200);
const GREEN = eigenColor('emerald', 400);
const BLUE = eigenColor('blue', 400);
const WHITE = '#ffffff';

export const CF_PRESETS: Record<string, string[]> = {
    colorGradation_1: [RED, YELLOW, GREEN],
    colorGradation_2: [GREEN, YELLOW, RED],
    colorGradation_3: [RED, WHITE, GREEN],
    colorGradation_4: [GREEN, WHITE, RED],
    colorGradation_5: [RED, WHITE, BLUE],
    colorGradation_6: [BLUE, WHITE, RED],
    colorGradation_7: [RED, WHITE],
    colorGradation_8: [WHITE, RED],
    colorGradation_9: [WHITE, GREEN],
    colorGradation_10: [GREEN, WHITE],
    colorGradation_11: [YELLOW, GREEN],
    colorGradation_12: [GREEN, YELLOW],
    // A data bar has one color. A negative value's bar is always red.
    solidColorDataBar_1: [BLUE],
    solidColorDataBar_2: [GREEN],
    solidColorDataBar_3: [RED],
    solidColorDataBar_4: [eigenColor('amber', 400)],
    solidColorDataBar_5: [eigenColor('blue', 300)],
    solidColorDataBar_6: [eigenColor('violet', 400)],
};

// The formulas Excel writes for a rule whose value reads a cell, with the rule's top-left cell and its typed values.
// Like the xlsx import, the editor stores such a rule as a formula rule, so it reads the cell each time it paints.
const REFERENCE_FORMULAS: Partial<Record<ConditionRuleType, (cell: string, values: string[]) => string>> = {
    greaterThan: (cell, [value]) => `${cell}>${value}`,
    lessThan: (cell, [value]) => `${cell}<${value}`,
    equal: (cell, [value]) => `${cell}=${value}`,
    textContains: (cell, [value]) => `NOT(ISERROR(SEARCH(${value},${cell})))`,
    between: (cell, [lower, upper]) => `AND(${cell}>=${lower},${cell}<=${upper})`,
};

// Why the dialog's rule can't be saved, or undefined when it can. The dialog shows the reason under its fields and
// stays open, so the check runs before addConditionRule.
export function conditionRuleError(ctx: Context, rules: ConditionRulesProps): string | undefined {
    const values = readRuleValues(ctx, rules);
    return typeof values === 'string' ? values : undefined;
}

// Adds the dialog's rule over the selection, unless conditionRuleError refuses it.
export function addConditionRule(ctx: Context, rules: ConditionRulesProps) {
    const values = readRuleValues(ctx, rules);
    const ranges = ctx.selections ?? [];
    const [anchor] = ranges;
    if (typeof values === 'string' || !anchor) return;

    const formula = REFERENCE_FORMULAS[rules.rulesType];
    const readsCell = formula && values.some(isCellReference);
    const topLeft = toA1(anchor.row[0], anchor.column[0]);
    const operands = values.map((value) => value.replace(/^=/, ''));
    addRule(ctx, {
        type: 'default',
        ranges,
        order: lastOrder(ctx),
        format: {
            textColor: rules.textColor.check ? rules.textColor.color : null,
            cellColor: rules.cellColor.check ? rules.cellColor.color : null,
        },
        conditionName: readsCell ? 'formula' : rules.rulesType,
        conditionRange: [],
        conditionValue: readsCell ? [`=${formula(topLeft, operands)}`] : values,
    });
}

// The rule's values as the dialog typed them, or the message that refuses them.
function readRuleValues(ctx: Context, rules: ConditionRulesProps): string[] | string {
    switch (rules.rulesType) {
        case 'greaterThan':
        case 'lessThan':
            return checkTypedValues(ctx, [rules.rulesValue], isRealNum, NUMBER_OR_CELL);
        // These also compare text, so only an empty value is refused.
        case 'equal':
        case 'textContains':
            return checkTypedValues(ctx, [rules.rulesValue], (v) => v !== '', VALUE_OR_CELL);
        case 'between':
            return checkTypedValues(
                ctx,
                [rules.betweenValue.value1, rules.betweenValue.value2],
                isRealNum,
                NUMBER_OR_CELL,
            );
        case 'occurrenceDate':
            if (!rules.dateValue) return 'Select a date';
            return [rules.dateValue];
        case 'duplicateValue':
            return [rules.repeatValue];
        case 'top10':
        case 'top10_percent':
        case 'last10':
        case 'last10_percent': {
            const n = parseInt(rules.projectValue, 10);
            if (n.toString() !== rules.projectValue || n < 1 || n > 1000) {
                return 'Enter a whole number from 1 to 1000';
            }
            return [rules.projectValue];
        }
        default:
            return [];
    }
}

// As in Excel and Google Sheets, a value that starts with = names one cell, such as =A1 or =Data!A1. Any other value,
// FY2024 included, is the value itself, and `accepts` decides whether the rule takes it.
function checkTypedValues(
    ctx: Context,
    typed: string[],
    accepts: (value: string) => boolean,
    refusal: string,
): string[] | string {
    for (const value of typed) {
        if (!isCellReference(value)) {
            if (!accepts(value)) return refusal;
            continue;
        }
        const ranges = getRangeByTxt(ctx, value.slice(1));
        const [range] = ranges;
        if (ranges.length !== 1 || !range || range.row[0] !== range.row[1] || range.column[0] !== range.column[1]) {
            return SINGLE_CELL;
        }
    }
    return typed;
}

function isCellReference(value: string): boolean {
    return value.startsWith('=');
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
                // A formula rule's styler names its formula and its anchor cell to whoever evaluates it.
                const typed: Pick<RuleAsk, 'formula' | 'row' | 'column'>[] = [];
                styler.style(sheet, part[0], part[1], null, (formula, row, column) =>
                    typed.push({ formula, row, column }),
                );
                for (const { bytes, top, left, width, cells } of ctx.rules.blocks(
                    sheet.id,
                    rule,
                    at,
                    part,
                    typed[0],
                    read,
                )) {
                    styleRange(map, sheet, styler, cells, (_formula, _anchorRow, _anchorColumn, r, c) => {
                        return bytes[(r - top) * width + c - left] !== 0;
                    });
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

// Each rule goes under its own id, so a rule a peer added at the same time stays.
export function clearSheetRules(ctx: Context) {
    const rules = getSheet(ctx).conditionalFormats ?? {};
    for (const id of Object.keys(rules)) delete rules[id];
}

// The id the book lists the rule under, which the old state keeps as its old id.
export function deleteSheetRule(ctx: Context, id: string) {
    delete getSheet(ctx).conditionalFormats?.[oldId(id)];
}

export function applyColorScalePreset(ctx: Context, presetKey: string) {
    const format = CF_PRESETS[presetKey];
    if (!format) return;
    addRule(ctx, { type: 'colorGradation', ranges: ctx.selections ?? [], order: lastOrder(ctx), format });
}

export function applyDataBarPreset(ctx: Context, presetKey: string) {
    const format = CF_PRESETS[presetKey];
    if (!format) return;
    addRule(ctx, { type: 'dataBar', ranges: ctx.selections ?? [], order: lastOrder(ctx), format });
}

// A new rule goes last, so it wins the cells it shares with the rules before it.
function lastOrder(ctx: Context): string {
    return nextRuleOrder(getSheet(ctx).conditionalFormats);
}

// Every peer, the server and a reload drop a rule past the cap or over no range, so none is written.
function addRule(ctx: Context, rule: ConditionalFormatRule) {
    const rules = (getSheet(ctx).conditionalFormats ??= {});
    if (rule.ranges.length === 0 || Object.keys(rules).length >= MAX_CONDITIONAL_FORMATS) return;
    rules[crypto.randomUUID()] = rule;
}
