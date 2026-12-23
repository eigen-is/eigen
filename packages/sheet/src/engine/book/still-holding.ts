// What is left of an undo when peers wrote after the edit it undoes: the part of the inverse whose targets still hold
// what the edit left. A cell's content, its runs and a formula a rename bound go back while the cell holds what the
// edit left there, a look or line key per cell or line while it has the value the edit gave it, a record's field while
// it has the value the edit set; where a peer wrote since, the peer's write stays and the inverse is cut around it.

import { bindSheet, parseStored, printStored } from '@workspace/formula/text';
import type {
    CellContent,
    CellFormatOp,
    FormatOp,
    InputOp,
    LineFormatOp,
    Op,
    RecordOp,
    Rect,
    Span,
} from '@workspace/lib/sheets/ops';
import { isStructural, LOOK_KEYS, RUN_KEYS } from '@workspace/lib/sheets/ops';
import { covers, intersect, outsideOf } from '@workspace/lib/sheets/rect';
import { Areas, keyOf, names, restyled } from './apply-format';
import type { Gathered } from './apply-input';
import { inputOf, named, readBlocks, sameJson, textContent } from './apply-input';
import type { BookSheet } from './dress';
import { contentOf } from './extras';
import { joinedSpans, LINE_KEYS } from './line-runs';
import { ColumnSweep, RectIndex } from './rect-index';
import type { Workbook } from './workbook';

// The parts of each of disjoint rectangles of a sheet whose cells hold what the edit left.
type Holds = (rects: readonly Rect[]) => Rect[][];
// A rectangle an input of the step writes, with what it writes there, or one a format of the edit covers.
type Mark = { op: Op; rect: Rect; content: CellContent | null };

// `apply` is the inverse of `written`, both as the peers' line edits shifted them. An inverse that renumbers places
// comes back whole: the stack keeps such an entry only while no peer's batch landed.
export function stillHolding(book: Workbook, apply: readonly Op[], written: readonly Op[]): Op[] {
    const held: Op[] = [];
    const tests = new Map<string, Holds>();
    for (const op of apply) {
        if (isStructural(op)) return [...apply];
        const part = book.sheets.get(op.sheet);
        // An op on a sheet that is gone would be skipped.
        if (!part) continue;
        let holds = tests.get(op.sheet);
        if (!holds) {
            holds = asLeft(book, part, op.sheet, apply, written);
            tests.set(op.sheet, holds);
        }
        if (op.kind === 'input') {
            const next = inputHolding(op, holds);
            if (next) held.push(next);
        } else if (op.kind === 'record') {
            const next = recordHolding(book, op, written);
            if (next) held.push(next);
        } else if ('lines' in op) held.push(...linesHolding(part, op, written));
        else held.push(...cellsHolding(book, part, op, written, holds));
    }
    return held;
}

// Whether cells hold what the edit left, folded from the inverse's last word on them, or what they hold now, through
// each written op; the inverse writes, restyles or rebinds a cell only then. What they hold now is read in rectangles
// of equal content, and each is cut only by the rectangles the step's ops write over it, so an empty area costs one
// comparison per rectangle.
function asLeft(book: Workbook, part: BookSheet, sheet: string, apply: readonly Op[], written: readonly Op[]): Holds {
    const marks: Mark[] = [];
    const index = new RectIndex();
    const mark = (op: Op, rect: Rect, content: CellContent | null) => {
        index.set(String(marks.length), undefined, [rect]);
        marks.push({ op, rect, content });
    };
    // A listed cell is marked after the runs of its op, as it is written after them.
    const markInput = (op: InputOp) => {
        for (const [rect, content] of op.runs ?? []) mark(op, rect, content && textContent(op, content));
        for (const [row, column, content] of op.cells ?? []) {
            mark(op, [row, column, row, column], content && textContent(op, content));
        }
    };
    for (const op of apply) if (op.kind === 'input' && op.sheet === sheet) markInput(op);
    // The marks before this one are the inverse's, the start of what the edit left.
    const edit = marks.length;
    for (const op of written) {
        if (op.kind === 'input' && op.sheet === sheet) markInput(op);
        if (op.kind !== 'format' || op.sheet !== sheet || !('ranges' in op)) continue;
        if (names(op, 'link') || RUN_KEYS.some((key) => names(op, key)))
            for (const rect of op.ranges) mark(op, rect, null);
    }
    // `over` are the places of the marks over all of the cells `now` is read in, in order.
    const holds = (now: CellContent | null, over: readonly number[]) => {
        let left = now;
        let at = 0;
        for (; at < over.length && over[at] < edit; at += 1) left = marks[over[at]].content;
        let wrote = false;
        for (const op of written) {
            if (op.kind === 'record') {
                if (op.type !== 'sheet' || !op.set.name || left?.f === undefined) continue;
                const tree = parseStored(left.f);
                if ('reason' in tree) continue;
                const bound = bindSheet(tree, op.set.name, op.sheet);
                if (bound === tree) continue;
                // A formula a rename bound goes back only while the sheet has that name, or it would bind elsewhere.
                if (!book.sheets.has(op.sheet) || book.records.fields(op.sheet).name !== op.set.name) return false;
                left = { ...left, f: printStored(bound) };
                wrote = true;
            }
            if (at === over.length || marks[over[at]].op !== op) continue;
            if (op.kind === 'input') {
                for (; at < over.length && marks[over[at]].op === op; at += 1) left = marks[over[at]].content;
                wrote = true;
                continue;
            }
            if (op.kind !== 'format' || !('ranges' in op)) continue;
            // The ranges of a format share no cell, so one mark of it lies over the cells.
            at += 1;
            const keys = RUN_KEYS.filter((key) => names(op, key));
            if (left?.s && keys.length > 0) {
                left = { ...left, s: restyled(left.s, keys, op.set ?? {}) };
                wrote = true;
            }
            if (names(op, 'link')) {
                const { link: _, ...rest } = left ?? {};
                left = op.set?.link ? { ...rest, link: op.set.link } : rest;
                wrote = true;
            }
        }
        if (!wrote) return true;
        const a = left ?? {};
        const b = now ?? {};
        if (a.f !== b.f || a.qp !== b.qp || !sameJson(a.link, b.link) || !sameJson(a.s, b.s)) return false;
        if (a.f !== undefined && b.v === undefined) return true;
        // A kept formula with no value reads #REF!.
        const value = ({ v, e, f }: CellContent) =>
            v === undefined || (f !== undefined && e && v === '#REF!') ? null : [v, e];
        return sameJson(value(a), value(b));
    };
    return (rects) => {
        const held: Rect[][] = rects.map(() => []);
        readBlocks(book, sheet, part.extras, new ColumnSweep(rects), ({ top, left, bottom, right, held: cell }, at) => {
            const now = contentOf(cell.value, cell.formula, cell.given, cell.extra);
            const read: Rect = [top, left, bottom, right];
            const near = index
                .meeting(read)
                .map(([id]) => Number(id))
                .sort((a, b) => a - b);
            // Cut by every mark over it, each piece lies inside a mark or outside it.
            let pieces = [read];
            for (const id of near) {
                const { rect } = marks[id];
                pieces = pieces.flatMap((piece) => {
                    const both = intersect(piece, rect);
                    return both ? [both, ...outsideOf(piece, rect)] : [piece];
                });
            }
            for (const piece of pieces) {
                const over = near.filter((id) => covers(marks[id].rect, piece[0], piece[1]));
                if (holds(now, over)) held[at].push(piece);
            }
        });
        return held.map(joined);
    };
}

// Disjoint rectangles as runs down each stretch of columns, joined into rectangles across the stretches that hold the
// same runs.
function joined(rects: readonly Rect[]): Rect[] {
    const areas = new Areas();
    const sweep = new ColumnSweep(rects);
    sweep.pass((left, right) => {
        for (const at of sweep.live) areas.add(rects[at][0], left, rects[at][2], right);
    });
    return areas.joined();
}

function inputHolding(op: InputOp, holds: Holds): InputOp | undefined {
    const gathered: Gathered = { texts: new Map(), runs: [], cells: [] };
    const runs = op.runs ?? [];
    const cells = op.cells ?? [];
    for (const [at, parts] of holds(runs.map(([rect]) => rect)).entries()) {
        for (const piece of parts) gathered.runs.push([piece, named(gathered.texts, op, runs[at][1])]);
    }
    for (const [at, parts] of holds(cells.map(([row, column]): Rect => [row, column, row, column])).entries()) {
        const [row, column, before] = cells[at];
        if (parts.length > 0) gathered.cells.push([row, column, named(gathered.texts, op, before)]);
    }
    return inputOf(op.sheet, gathered);
}

// What still holds of the ranges of one key, undefined when all does. Of each part a write of the edit covers, newest
// first, `check` gives what holds the value written, null for all of it; what no write covers stays.
function heldOf<V>(
    ranges: readonly Rect[],
    writes: readonly { ranges: readonly Rect[]; value: V }[],
    check: (rect: Rect, value: V) => Rect[] | null,
): Rect[] | undefined {
    const held: Rect[] = [];
    let cut = false;
    let open = [...ranges];
    for (const { ranges: over, value } of writes) {
        for (const rect of over) {
            open = open.flatMap((piece) => {
                const both = intersect(piece, rect);
                if (!both) return [piece];
                const parts = check(both, value);
                if (parts) cut = true;
                held.push(...(parts ?? [both]));
                return outsideOf(piece, rect);
            });
        }
    }
    return cut ? [...held, ...open] : undefined;
}

// A cell format is cut per key: a look key over the spans of the bands, a link over what the cells hold.
// A run-style key restyles every rich cell it covers, so it leaves out each one that does not hold what the edit left.
function cellsHolding(
    book: Workbook,
    part: BookSheet,
    op: CellFormatOp,
    written: readonly Op[],
    holds: Holds,
): FormatOp[] {
    const { sheet } = op;
    const formats = written
        .filter((other): other is CellFormatOp => other.kind === 'format' && other.sheet === sheet && 'ranges' in other)
        .toReversed();
    const rich = RUN_KEYS.some((key) => names(op, key))
        ? op.ranges.flatMap((rect) => part.extras.cells(rect).filter(([, , { s }]) => s))
        : [];
    const richHeld = holds(rich.map(([row, column]): Rect => [row, column, row, column]));
    const changed = rich.filter((_, at) => richHeld[at].length === 0);
    const parts: FormatOp[] = [];
    let whole = true;
    for (const key of LOOK_KEYS.filter((name) => names(op, name))) {
        const writes = formats
            .filter((other) => names(other, key))
            .map((other) => ({ ranges: other.ranges, value: other.set?.[key] }));
        let ranges = heldOf(op.ranges, writes, (rect, value) => {
            const areas = new Areas();
            let all = true;
            for (const { c0, c1, r0, r1, look } of part.bands.spans(rect)) {
                if (keyOf(book.looks.look(look)[key]) === keyOf(value)) areas.add(r0, c0, r1, c1);
                else all = false;
            }
            return all ? null : areas.joined();
        });
        if (changed.length > 0 && RUN_KEYS.some((name) => name === key)) {
            for (const [row, column] of changed) {
                ranges = (ranges ?? op.ranges).flatMap((rect) => outsideOf(rect, [row, column, row, column]));
            }
        }
        if (ranges) whole = false;
        const set = op.set?.[key] === undefined ? { clear: [key] } : { set: { [key]: op.set[key] } };
        if ((ranges ?? op.ranges).length > 0)
            parts.push({ kind: 'format', sheet, ranges: ranges ?? op.ranges, ...set });
    }
    if (names(op, 'link')) {
        const ranges = holds(op.ranges).flat();
        if (!sameJson(ranges, op.ranges)) whole = false;
        const set = op.set?.link ? { set: { link: op.set.link } } : { clear: ['link' as const] };
        if (ranges.length > 0) parts.push({ kind: 'format', sheet, ranges, ...set });
    }
    return whole ? [op] : parts;
}

function linesHolding(part: BookSheet, op: LineFormatOp, written: readonly Op[]): FormatOp[] {
    const { sheet, lines } = op;
    const runs = lines === 'rows' ? part.rows : part.columns;
    const formats = written
        .filter(
            (other): other is LineFormatOp =>
                other.kind === 'format' && other.sheet === sheet && 'lines' in other && other.lines === lines,
        )
        .toReversed();
    const across = ([first, last]: Span): Rect => [first, 0, last, 0];
    const parts: FormatOp[] = [];
    let whole = true;
    for (const key of LINE_KEYS.filter((name) => names(op, name))) {
        const writes = formats
            .filter((other) => names(other, key))
            .map((other) => ({ ranges: other.spans.map(across), value: other.set?.[key] }));
        const ranges = heldOf(op.spans.map(across), writes, ([first, , last], value) => {
            const held: Rect[] = [];
            let all = true;
            for (const [span, attrs] of runs.tiles(first, last)) {
                if (attrs[key] === value) held.push(across(span));
                else all = false;
            }
            return all ? null : held;
        });
        if (ranges) whole = false;
        const spans = ranges ? joinedSpans(ranges.map(([first, , last]): Span => [first, last])) : op.spans;
        const set = op.set?.[key] === undefined ? { clear: [key] } : { set: { [key]: op.set[key] } };
        if (spans.length > 0) parts.push({ kind: 'format', sheet, lines, spans, ...set });
    }
    return whole ? [op] : parts;
}

// A record holds field by field where the inverse sets fields, and whole where it makes or deletes the record: then
// the record must be as the edit left it, or the peer's record stays. A sheet has one filter, whatever its id.
function recordHolding(book: Workbook, op: RecordOp, written: readonly Op[]): RecordOp | undefined {
    let id = op.id;
    // A make of any filter takes the place of the live one; a change or delete writes only the record of its id.
    const slot = (other: RecordOp) => other.id === id || (other.type === 'filter' && other.whole === 1);
    const ofSheet = written.filter((other): other is RecordOp => other.kind === 'record' && other.sheet === op.sheet);
    // A filter's columns go and come with it, whatever the edit's own ops on them say.
    if (op.type === 'filterColumn' && ofSheet.some((other) => other.type === 'filter')) return op;
    let known: { [field: string]: unknown } = {};
    // What the edit said of the record last: that it is gone, every field of it, or only the fields in `known`.
    let state: 'gone' | 'whole' | 'fields' | undefined;
    for (const other of ofSheet) {
        if (other.type !== op.type || !slot(other)) continue;
        if (!other.set) state = 'gone';
        else if (other.whole) state = 'whole';
        else state ??= 'fields';
        known = other.set && !other.whole ? { ...known, ...other.set } : { ...other.set };
        id = other.id;
    }
    if (!state) return op;
    const { records } = book;
    const [filter] = records.records(op.sheet, 'filter');
    const live =
        op.type === 'sheet'
            ? records.fields(op.sheet)
            : op.type !== 'filter'
              ? records.records(op.sheet, op.type).get(id)
              : filter && (state === 'gone' || filter[0] === id)
                ? filter[1]
                : undefined;
    const fields = new Map(Object.entries(live ?? {}));
    const holds = (field: string) =>
        !(state === 'whole' || field in known) || sameJson(fields.get(field), known[field]);
    // The inverse makes the record again before it changes it back, so the two go together.
    if (state === 'gone') return live ? undefined : op;
    if (op.set && !op.whole) return live ? heldFields(op, op.set, holds) : undefined;
    const kept = live && Object.keys(known).every(holds) && (state !== 'whole' || [...fields.keys()].every(holds));
    return kept ? op : undefined;
}

// The op with the fields of its `set` that hold: the op itself with all of them, none with no field.
function heldFields<O extends RecordOp, S extends NonNullable<O['set']>>(
    op: O,
    set: S,
    holds: (field: string) => boolean,
): O | undefined {
    const kept = { ...set };
    for (const field in kept) if (!holds(field)) delete kept[field];
    const count = Object.keys(kept).length;
    if (count === Object.keys(set).length) return op;
    return count > 0 ? { ...op, set: kept } : undefined;
}
