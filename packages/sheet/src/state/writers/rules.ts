// The writers of a sheet's rules: a data-validation rule saved, the tick box, a conditional format saved or moved among
// the others, and rules of either kind deleted. Each reads the book the screen shows and applies one batch, such as a
// rule's record with the cells a tick box seeds. The menus and the rules panel call them.

import type { DataValidationRule } from '@workspace/lib/sheets';
import { MAX_RULE_RANGES, nextRuleOrder } from '@workspace/lib/sheets';
import type { ConditionalFormatRecord, InputContent, Op, Rect, Span } from '@workspace/lib/sheets/ops';
import { apart, intersect, meets, outsideOf } from '@workspace/lib/sheets/rect';
import { generateNKeysBetween } from '@workspace/lib/vector';
import { runsOutside } from '../../engine/book/block-ops';
import type { Sheet } from '../../engine/book/handle';
import type { RuleKind } from '../../engine/book/records';
import { parseCellInput } from '../../engine/format';
import type { Context } from '../context';
import { CHECKBOX_CHECKED_VALUE, CHECKBOX_UNCHECKED_VALUE } from '../modules/data-validation';
import type { Apply } from '../session';
import { clipToUsedExtent } from '../utils';

// Puts a validation rule under its id on `ranges`, in place of the other rules of their cells, and says whether it
// landed. A rule that was there keeps its place in the order, and a new one goes last, so it wins.
export function saveValidation(
    ctx: Context,
    apply: Apply,
    sheetId: string,
    id: string,
    ranges: readonly Rect[],
    rule: DataValidationRule,
): boolean {
    const sheet = ctx.book.sheet(sheetId);
    if (!sheet) return false;
    const ops = ruleCut(ctx, sheet, ranges, id);
    if (!ops) return false;
    const held = sheet.records('validation');
    const before = held.get(id);
    const order = before?.order ?? nextRuleOrder(Object.fromEntries(held));
    ops.push({
        kind: 'record',
        sheet: sheetId,
        type: 'validation',
        id,
        set: { ranges: [...ranges], order, rule },
        whole: 1,
    });
    // Only as it becomes a tick box: a later edit leaves the cells somebody cleared empty.
    if (rule.type === 'tickBox' && before?.rule.type !== 'tickBox' && rule.unchecked !== '') {
        const runs = uncheckedRuns(sheet, ranges, rule.unchecked);
        if (runs.length > 0) ops.push({ kind: 'input', sheet: sheetId, runs });
    }
    return apply(ops);
}

// Insert › Tick box shows no range to check first, so a whole column or row stops where the sheet's cells stop,
// as a tick box past them marks nothing. A dragged range keeps its size.
export function insertTickBox(ctx: Context, apply: Apply): void {
    const last = ctx.selections?.at(-1);
    if (!last) return;
    const [{ row, column }] = clipToUsedExtent(ctx, [last]);
    const rect: Rect = [row[0], column[0], row[1], column[1]];
    saveValidation(ctx, apply, ctx.currentSheetId, crypto.randomUUID(), [rect], {
        type: 'tickBox',
        checked: CHECKBOX_CHECKED_VALUE,
        unchecked: CHECKBOX_UNCHECKED_VALUE,
    });
}

// Puts a conditional format under its id, a new one or in place of the one there, and says whether it landed.
export function saveConditionRule(
    ctx: Context,
    apply: Apply,
    sheetId: string,
    id: string,
    rule: ConditionalFormatRecord,
): boolean {
    if (!ctx.book.sheet(sheetId)) return false;
    return apply([{ kind: 'record', sheet: sheetId, type: 'conditionalFormat', id, set: rule, whole: 1 }]);
}

// Moves a conditional format past the next one, towards the rule that wins a cell or away from it.
export function moveRule(ctx: Context, apply: Apply, sheetId: string, id: string, towards: 'winner' | 'loser'): void {
    const rules = ctx.book.sheet(sheetId)?.rules('conditionalFormat') ?? [];
    const at = rules.findIndex(([held]) => held === id);
    const to = towards === 'winner' ? at + 1 : at - 1;
    if (at < 0 || to < 0 || to >= rules.length) return;
    const others = rules.toSpliced(at, 1);
    const before = others[to - 1]?.[1].order;
    // Rules two peers added at once share a key, and no key lies between those: the ones after it get new keys too.
    let end = to;
    while (others[end]?.[1].order === before) end += 1;
    const run = [rules[at], ...others.slice(to, end)];
    const orders = generateNKeysBetween(before, others[end]?.[1].order, run.length);
    apply(
        run.map(([id, rule], i) => ({
            kind: 'record',
            sheet: sheetId,
            type: 'conditionalFormat',
            id,
            set: { ...rule, order: orders[i] },
            whole: 1,
        })),
    );
}

// Deletes a sheet's rules of one kind by their ids, as one step.
export function deleteRules(ctx: Context, apply: Apply, sheetId: string, type: RuleKind, ids: readonly string[]): void {
    if (ids.length === 0 || !ctx.book.sheet(sheetId)) return;
    apply(ids.map((id) => ({ kind: 'record', sheet: sheetId, type, id, whole: undefined })));
}

// The ops that take `rects` out of every validation rule but `saved`, a rule left with no cell going whole. A cut that
// would split a rule past the ranges a rule may hold is refused with a notice, and none come.
function ruleCut(ctx: Context, sheet: Sheet, rects: readonly Rect[], saved: string): Op[] | undefined {
    const ops: Op[] = [];
    for (const [id, { ranges }] of sheet.records('validation')) {
        if (id === saved || apart(ranges, rects)) continue;
        let kept = ranges;
        for (const rect of rects) kept = kept.flatMap((range) => outsideOf(range, rect));
        if (kept.length > MAX_RULE_RANGES) {
            ctx.warning = 'This would split a validation rule into too many ranges.';
            return undefined;
        }
        const op = { kind: 'record', sheet: sheet.id, type: 'validation', id } as const;
        ops.push(kept.length > 0 ? { ...op, set: { ranges: kept } } : op);
    }
    return ops;
}

// A tick box's unchecked value, read as a person typing it, into the empty cells of `ranges` within the used range that
// no merge covers but its top-left, so TRUE and FALSE the cells held stay.
function uncheckedRuns(sheet: Sheet, ranges: readonly Rect[], unchecked: string): [Rect, InputContent][] {
    const { value } = parseCellInput(unchecked);
    // The box compares its cell with this text, so a value that reads as another one, such as €0 as 0, is kept as text.
    const content = { v: String(value).toUpperCase() === unchecked.toUpperCase() ? value : unchecked };
    const { lastRow, lastColumn } = sheet.extent();
    const runs: [Rect, InputContent][] = [];
    for (const [at, range] of ranges.entries()) {
        const used = intersect(range, [0, 0, lastRow, lastColumn]);
        if (!used) continue;
        const [top, left, bottom, right] = used;
        const merges = sheet.mergesIn(used);
        // An op's runs share no cell, where a rule's ranges may.
        const seeded = ranges.slice(0, at).filter((earlier) => meets(earlier, used));
        for (let column = left; column <= right; column += 1) {
            const held = [...sheet.values([top, column, bottom, column])].map(({ r }): Span => [r, r]);
            for (const [r1, c1, r2, c2] of merges) {
                if (column >= c1 && column <= c2) held.push([column === c1 ? r1 + 1 : r1, r2]);
            }
            for (const [r1, c1, r2, c2] of seeded) if (column >= c1 && column <= c2) held.push([r1, r2]);
            for (const [first, last] of runsOutside(top, bottom, held))
                runs.push([[first, column, last, column], content]);
        }
    }
    return runs;
}
