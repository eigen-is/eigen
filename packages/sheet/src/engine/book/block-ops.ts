// The builders a writer shares to land blocks of cells, pure over a sheet's handle: what each cell of a landing holds,
// the look it wears and the rules it lies under, the looks apart so a writer can take them alone; the tiling a fill
// and a paste share; the rows every writer skips, those the filter leaves out, while a row hidden by hand is written,
// as in Excel; and the merges a block would cut, the batch that lands a block in place of the merges it covers, or
// one merge made over cells, with what it covers emptied.

import { MAX_RULE_RANGES, nextRuleOrder, rangesAfter } from '@workspace/lib/sheets';
import { MAX_BATCH_JSON } from '@workspace/lib/sheets/limits';
import type {
    CellAttrs,
    CellContent,
    FormatOp,
    InputContent,
    InputOp,
    Op,
    Placed,
    RecordOp,
    Records,
    Rect,
    Span,
} from '@workspace/lib/sheets/ops';
import { LOOK_KEYS, textIndex } from '@workspace/lib/sheets/ops';
import { sameRect, within } from '@workspace/lib/sheets/rect';
import type { Sheet } from './handle';
import type { RuleKind } from './records';

type Cell = readonly [row: number, column: number];

// A rectangle of cells that all take what the cell at `from` holds and wears, and the rules it lies under, or what
// `content` holds where they take another, null for none.
export type Landing = { rect: Rect; from: Cell; content?: CellContent | null };

// The most cells a batch can list, each at the fewest characters it takes: an emptied one in the first row and column.
export const MAX_LISTED_CELLS = MAX_BATCH_JSON / '[0,0,null],'.length;

const TOO_MANY_RANGES = 'This would split a rule into too many ranges.';

const RULE_KINDS = ['conditionalFormat', 'validation'] as const;
// A rule put whole, or deleted with none.
const RULE_OP: { readonly [T in RuleKind]: (sheet: string, id: string, set?: Readonly<Records[T]>) => RecordOp } = {
    conditionalFormat: (sheet, id, set) =>
        set
            ? { kind: 'record', sheet, type: 'conditionalFormat', id, set, whole: 1 }
            : { kind: 'record', sheet, type: 'conditionalFormat', id },
    validation: (sheet, id, set) =>
        set
            ? { kind: 'record', sheet, type: 'validation', id, set, whole: 1 }
            : { kind: 'record', sheet, type: 'validation', id },
};

// One format for each look the landings wear, set whole, which a batch lists before its input.
export function blockLooks(sheet: Sheet, landings: readonly Landing[]): FormatOp[] {
    const worn = new Map<Readonly<CellAttrs>, Rect[]>();
    for (const { rect, from } of landings) {
        const look = sheet.look(from[0], from[1]);
        const ranges = worn.get(look);
        if (ranges) ranges.push(rect);
        else worn.set(look, [rect]);
    }
    return [...worn].map(([look, ranges]): FormatOp => {
        const clear = LOOK_KEYS.filter((key) => look[key] === undefined);
        return { kind: 'format', sheet: sheet.id, ranges, set: { ...look }, clear };
    });
}

// The input that writes what the landings hold: rectangles as runs, single cells listed in column order.
export function blockInput(sheet: Sheet, landings: readonly Landing[]): InputOp {
    const texts = new Map<string, number>();
    const input: InputOp = { kind: 'input', sheet: sheet.id };
    const runs: [Rect, InputContent | null][] = [];
    const cells: Placed<InputContent | null>[] = [];
    for (const landing of landings) {
        const { rect, from } = landing;
        const held = landing.content === undefined ? sheet.content(from[0], from[1]) : landing.content;
        let content: InputContent | null = null;
        if (held) {
            const { f, ...rest } = held;
            content = f === undefined ? rest : { ...rest, f: textIndex(texts, f) };
        }
        if (rect[0] === rect[2] && rect[1] === rect[3]) cells.push([rect[0], rect[1], content]);
        else runs.push([rect, content]);
    }
    if (texts.size > 0) input.texts = [...texts.keys()];
    if (runs.length > 0) input.runs = runs;
    if (cells.length > 0) input.cells = cells.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    return input;
}

// The kinds of rule with a range over `source` on `from` or `target` on `to`: a writer compares and carries only
// those, so a block no rule meets walks no rule, as most paste and fill.
export function ruleKindsNear(from: Sheet, source: Rect, to: Sheet, target: Rect): RuleKind[] {
    return RULE_KINDS.filter((type) => from.rulesIn(type, source).length + to.rulesIn(type, target).length > 0);
}

// The ops that carry the rules of `kinds` over each landing's source cell on `from` to where it lands on `to`, as
// Excel's paste does: the landed cells leave every rule of `to` and join, on one sheet, the rules of their source,
// and on another make a new rule of each, last in order. A rule a landing would leave over MAX_RULE_RANGES refuses
// with a notice.
export function blockRules(
    from: Sheet,
    to: Sheet,
    landings: readonly Landing[],
    kinds: readonly RuleKind[],
): RecordOp[] | string {
    const ops: RecordOp[] = [];
    const rects = kinds.length > 0 ? landings.map(({ rect }) => rect) : [];
    const area = rangesAfter([], [], rects);
    for (const type of kinds) {
        const made = kindRules(type, from, to, landings, area);
        if (typeof made === 'string') return made;
        ops.push(...made);
    }
    return ops;
}

function kindRules<T extends RuleKind>(
    type: T,
    from: Sheet,
    to: Sheet,
    landings: readonly Landing[],
    area: readonly Rect[],
): RecordOp[] | string {
    const landed = new Map<string, Rect[]>();
    for (const { rect, from: cell } of landings) {
        for (const { id } of from.rulesIn(type, [cell[0], cell[1], cell[0], cell[1]])) {
            const rects = landed.get(id);
            if (rects) rects.push(rect);
            else landed.set(id, [rect]);
        }
    }
    const oneSheet = from.id === to.id;
    const touched = new Set(oneSheet ? landed.keys() : []);
    for (const rect of area) for (const { id } of to.rulesIn(type, rect)) touched.add(id);
    const ops: RecordOp[] = [];
    for (const id of [...touched].sort()) {
        const rule = to.records(type).get(id);
        if (!rule) continue;
        const ranges = rangesAfter(rule.ranges, area, (oneSheet && landed.get(id)) || []);
        if (ranges.length > MAX_RULE_RANGES) return TOO_MANY_RANGES;
        const same =
            ranges.length === rule.ranges.length && ranges.every((range, at) => sameRect(range, rule.ranges[at]));
        if (!same) ops.push(RULE_OP[type](to.id, id, ranges.length > 0 ? { ...rule, ranges } : undefined));
    }
    if (oneSheet) return ops;
    // Each new rule goes after the one before it, so they keep the order of the rules they came from.
    let order = nextRuleOrder(Object.fromEntries(to.records(type)));
    for (const [id, rule] of from.rules(type)) {
        const rects = landed.get(id);
        if (!rects) continue;
        const ranges = rangesAfter([], [], rects);
        if (ranges.length > MAX_RULE_RANGES) return TOO_MANY_RANGES;
        ops.push(RULE_OP[type](to.id, crypto.randomUUID(), { ...rule, ranges, order }));
        order = nextRuleOrder({ [id]: { order } });
    }
    return ops;
}

// Whether two cells lie under the same rules of `kinds`, which a landing joined over both must, as it lands the rules
// of one.
export function sameRules(
    sheet: Sheet,
    kinds: readonly RuleKind[],
    [row, column]: Cell,
    [otherRow, otherColumn]: Cell,
): boolean {
    return kinds.every((type) => {
        const here = sheet.rulesIn(type, [row, column, row, column]);
        const there = sheet.rulesIn(type, [otherRow, otherColumn, otherRow, otherColumn]);
        return here.length === there.length && here.every(({ id }, at) => id === there[at].id);
    });
}

// Whether the rectangle holds part of a merge, which an edit over it would cut in two.
export function cutsMerge(sheet: Sheet, rect: Rect): boolean {
    return sheet.mergesIn(rect).some((merge) => !within(merge, rect));
}

// The rows a writer skips: those the filter leaves out, in no order, and possibly overlapping.
export function filteredRows(sheet: Sheet): Span[] {
    return [...sheet.records('filterColumn').values()].flatMap(({ rows }) => rows);
}

// The runs of the lines from `first` to `last` outside the spans `out`, ascending.
export function runsOutside(first: number, last: number, out: readonly Span[]): Span[] {
    const runs: Span[] = [];
    let next = first;
    for (const [start, end] of [...out].sort((a, b) => a[0] - b[0])) {
        if (start > last) break;
        if (start > next) runs.push([next, start - 1]);
        next = Math.max(next, end + 1);
    }
    if (next <= last) runs.push([next, last]);
    return runs;
}

// One lane of a tiling from `origin`: each line of `runs` takes the source cell of its place, and joins the landing
// before it where its source cell repeats the one before. A landing is its first and last line and that cell's index.
export function tileLane(
    origin: number,
    repeats: readonly boolean[],
    runs: readonly Span[],
): [first: number, last: number, index: number][] {
    const thick = repeats.length;
    // How many lines on from each source cell the next one is that does not repeat, Infinity when all do.
    const gap = new Array<number>(thick).fill(Number.POSITIVE_INFINITY);
    for (let index = 2 * thick - 1, next = Number.POSITIVE_INFINITY; index >= 0; index -= 1) {
        next = repeats[index % thick] ? next + 1 : 0;
        gap[index % thick] = next;
    }
    const tile = (at: number) => (((at - origin) % thick) + thick) % thick;
    const landings: [number, number, number][] = [];
    for (const [start, end] of runs) {
        for (let from = start, to = start; from <= end; from = to + 1) {
            to = Math.min(end, from + gap[tile(from + 1)]);
            landings.push([from, to, tile(from)]);
        }
    }
    return landings;
}

// The batch that lands `ops` over `target` with the merges it covers deleted first, but those inside `source`, and
// the merges in `made` made last, so no two overlap on the way.
export function replacingMerges(
    sheet: Sheet,
    target: Rect,
    ops: readonly Op[],
    made: readonly Rect[],
    source?: Rect,
): Op[] {
    const batch: Op[] = [];
    for (const [id, { rect }] of sheet.records('merge')) {
        if (within(rect, target) && !(source && within(rect, source))) {
            batch.push({ kind: 'record', sheet: sheet.id, type: 'merge', id });
        }
    }
    batch.push(...ops);
    for (const rect of made) {
        batch.push({
            kind: 'record',
            sheet: sheet.id,
            type: 'merge',
            id: crypto.randomUUID(),
            set: { rect },
            whole: 1,
        });
    }
    return batch;
}

// A merge `id` made over `rect`: the merges wholly inside it go first, and every cell it covers but its corner is
// emptied, as Excel keeps only the top-left value. A merge that reaches outside is left for the store to refuse.
export function mergeOps(sheet: Sheet, id: string, rect: Rect): Op[] {
    const [top, left, bottom, right] = rect;
    const ops: Op[] = [];
    for (const [other, { rect: merge }] of sheet.records('merge')) {
        if (within(merge, rect)) ops.push({ kind: 'record', sheet: sheet.id, type: 'merge', id: other });
    }
    ops.push({ kind: 'record', sheet: sheet.id, type: 'merge', id, set: { rect }, whole: 1 });
    const covered: [Rect, null][] = [];
    if (right > left) covered.push([[top, left + 1, top, right], null]);
    if (bottom > top) covered.push([[top + 1, left, bottom, right], null]);
    if (covered.length > 0) ops.push({ kind: 'input', sheet: sheet.id, runs: covered });
    return ops;
}
