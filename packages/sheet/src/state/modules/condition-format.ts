// Conditional formats in the editor: the styles the rules give the cells of a rectangle, which a paint asks for over
// what it paints, and the counts behind them, kept until a cell they read changes. A formula rule is computed in the
// book's worker, so a paint styles by the answers held so far. The evaluation of the other rules lives in the engine,
// which the server export shares.

import type { ConditionalFormatRecord, Rect } from '@workspace/lib/sheets/ops';
import { intersect } from '@workspace/lib/sheets/rect';
import type { CellFormatStyle, ComputeMap, RangeStyler } from '../../engine/conditional-format';
import { rangeStylers, styleRange } from '../../engine/conditional-format';
import type { Context } from '../context';
import type { Changed } from '../view';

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
