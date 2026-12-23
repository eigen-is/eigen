// Conditional formats in the editor: the styles the rules give the cells of a rectangle, which a paint asks for over
// what it paints, and the counts behind them, kept until a cell they read changes. The book's worker computes a formula
// rule and a color scale's limit that is a formula, so a paint styles by the answers held so far. The canvas also
// passes the rule an editor still holds, so the grid shows it before it is stored. The evaluation of the other rules
// lives in the engine, which the server export shares.

import { compareRules } from '@workspace/lib/sheets';
import type { ConditionalFormatRecord, Rect } from '@workspace/lib/sheets/ops';
import { intersect, meets } from '@workspace/lib/sheets/rect';
import { isEqual } from 'es-toolkit';
import type { Sheet } from '../../engine/book/handle';
import type { CellFormatStyle, ComputeMap, NumberedRule, RangeStyler } from '../../engine/conditional-format';
import { rangeStylers, styleRange, withLimits } from '../../engine/conditional-format';
import type { Context, RuleView } from '../context';
import type { Changed } from '../view';

// What each rule counted over its ranges, such as the largest number, kept by its record, which stays the same object
// from version to version while nobody changes the rule, with the limits of a scale it was counted at.
type Counted = { rule: Readonly<NumberedRule>; stylers: readonly (RangeStyler | null)[] };
const counts = new WeakMap<Readonly<ConditionalFormatRecord>, Counted>();

// A read of the styles, which `late` tells that the answer of a formula rule or of a scale's limit for the values of
// now is still on its way.
export type RuleRead = { late: boolean };

// The styles the current sheet's rules give the cells of `rects`, the rules applied first to last. What the worker has
// not answered is asked for: until then a formula rule leaves its cell alone, and a scale all of its cells.
export function conditionalStyles(
    ctx: RuleView,
    rects: readonly Rect[],
    read?: RuleRead,
    draft?: Context['draftRule'],
): ComputeMap {
    const map: ComputeMap = {};
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet) return map;
    for (const rect of rects) {
        for (const { rule, ranges } of rulesOver(sheet, rect, draft)) {
            const numbered = withLimits(rule, (key) => ctx.rules.limit(sheet.id, key, read));
            if (!numbered) continue;
            const held = counts.get(rule);
            const counted =
                held && isEqual(held.rule, numbered)
                    ? held
                    : { rule: numbered, stylers: rangeStylers(sheet, numbered) };
            counts.set(rule, counted);
            for (const range of ranges) {
                const styler = counted.stylers[rule.ranges.indexOf(range)];
                const part = intersect(range, rect);
                if (!styler || !part) continue;
                if (styler.formula === undefined) {
                    styleRange(map, sheet, styler, part);
                    continue;
                }
                const blocks = ctx.rules.blocks(sheet.id, range, part, styler.formula, read);
                for (const { bytes, top, left, width, cells } of blocks) {
                    styleRange(map, sheet, styler, cells, (_key, r, c) => bytes[(r - top) * width + c - left] !== 0);
                }
            }
        }
    }
    return map;
}

// Asks the worker for each answer the stored rules over the rectangle lack for the values of now, as a paint of all of
// it would: a paint after an edit draws a few rows, and a rule of any other row may read the edited cell.
export function askRules(ctx: RuleView, rect: Rect): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    for (const { rule, ranges } of sheet?.rulesIn('conditionalFormat', rect) ?? []) {
        withLimits(rule, (key) => ctx.rules.limit(ctx.currentSheetId, key, undefined));
        if (rule.type !== 'default' || rule.conditionName !== 'formula') continue;
        for (const range of ranges) {
            const part = intersect(range, rect);
            const formula = String(rule.conditionValue[0]);
            if (part) ctx.rules.blocks(ctx.currentSheetId, range, part, formula, undefined);
        }
    }
}

// The rules with a range in the rectangle, first to last, with a draft of the sheet's in place of the rule it edits.
function rulesOver(sheet: Sheet, rect: Rect, draft: Context['draftRule']) {
    const stored = sheet.rulesIn('conditionalFormat', rect);
    if (draft?.sheetId !== sheet.id) return stored;
    const { id, rule } = draft;
    const ranges = rule.ranges.filter((range) => meets(range, rect));
    const others = stored.filter((each) => each.id !== id);
    if (ranges.length === 0) return others;
    return [...others, { id, rule, ranges }].sort((a, b) => compareRules(a.rule.order, a.id, b.rule.order, b.id));
}

// A version drops the counts of the rules over the cells it changed, and tells the answers of the rules' formulas.
export function forgetRules(ctx: Context, changed: Changed): void {
    ctx.rules = ctx.rules.forget(changed);
    const { book, draftRule } = ctx;
    if (changed === 'all') {
        for (const sheet of book.sheets()) {
            for (const rule of sheet.records('conditionalFormat').values()) counts.delete(rule);
        }
        if (draftRule) counts.delete(draftRule.rule);
        return;
    }
    for (const [id, rect] of changed) {
        for (const { rule } of book.sheet(id)?.rulesIn('conditionalFormat', rect) ?? []) counts.delete(rule);
        if (draftRule?.sheetId === id && draftRule.rule.ranges.some((range) => meets(range, rect))) {
            counts.delete(draftRule.rule);
        }
    }
}

export function checkCF(r: number, c: number, computeMap: ComputeMap | null): CellFormatStyle | null {
    return computeMap?.[`${r}_${c}`] ?? null;
}
