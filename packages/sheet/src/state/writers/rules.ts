// The writers of a sheet's rules: a data-validation rule put on cells or taken off them, the tick box, a conditional
// format saved or moved among the others, and rules of either kind deleted. Each reads the book the screen shows and applies one batch, such as a rule's record with the
// cells a tick box seeds. The menus and the dialogs call them.

import type { DataValidationRule } from '@workspace/lib/sheets';
import { MAX_RULE_RANGES, nextRuleOrder } from '@workspace/lib/sheets';
import type { ConditionalFormatRecord, InputContent, Op, Rect, Span } from '@workspace/lib/sheets/ops';
import { intersect, meets, outsideOf } from '@workspace/lib/sheets/rect';
import { generateNKeysBetween } from '@workspace/lib/vector';
import { runsOutside } from '../../engine/book/block-ops';
import type { Sheet } from '../../engine/book/handle';
import type { RuleKind } from '../../engine/book/records';
import { parseCellInput } from '../../engine/format';
import type { Context } from '../context';
import { CHECKBOX_CHECKED_VALUE, CHECKBOX_UNCHECKED_VALUE } from '../modules/data-validation';
import type { Apply } from '../session';
import { clipToUsedExtent } from '../utils';

// Puts one rule on `rect` in place of its cells' rules, last in order, so it wins. A tick box seeds its unchecked
// value into the empty cells within the used range, so TRUE and FALSE the cells held stay.
export function setValidation(ctx: Context, apply: Apply, rect: Rect, rule: DataValidationRule): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet) return;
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
        // The unchecked value read as a person typing it, into the empty cells no merge covers but its top-left.
        const [, , value] = parseCellInput(rule.value2);
        const content = { v: typeof value === 'string' ? rule.value2 : value };
        const [top, left, bottom, right] = used;
        const merges = sheet.mergesIn(used);
        const runs: [Rect, InputContent][] = [];
        for (let column = left; column <= right; column += 1) {
            const held = [...sheet.values([top, column, bottom, column])].map(({ r }): Span => [r, r]);
            for (const [r1, c1, r2, c2] of merges) {
                if (column >= c1 && column <= c2) held.push([column === c1 ? r1 + 1 : r1, r2]);
            }
            for (const [first, last] of runsOutside(top, bottom, held))
                runs.push([[first, column, last, column], content]);
        }
        if (runs.length > 0) ops.push({ kind: 'input', sheet: sheet.id, runs });
    }
    apply(ops);
}

// Takes `rect` out of every validation rule.
export function removeValidation(ctx: Context, apply: Apply, rect: Rect): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet) return;
    const ops = ruleCut(ctx, sheet, rect);
    if (ops && ops.length > 0) apply(ops);
}

// Insert › Tick box has no dialog to check the range in, so a whole column or row stops where the sheet's cells stop,
// as a tick box past them marks nothing. A dragged range keeps its size.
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
