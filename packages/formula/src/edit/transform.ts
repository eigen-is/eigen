// What a formula's stored text becomes when rows or columns are inserted or deleted, as many spans of lines at once:
// each reference keeps naming the cells it named, wherever they went. An absolute index goes through the edit's map on
// the target's sheet, and an offset becomes the distance between the mapped target and the mapped host. A formula
// depends on its host only through the host's line on the edited axis, so hostClasses cuts its host lines into
// stretches with one outcome each, and works an outcome out as numbers: a tree and a text are made once per distinct
// outcome, not per cell.

import { GRID_COLUMNS, GRID_ROWS } from '../text/a1';
import { referencesOf } from '../text/shapes';
import type { Ends, FormulaNode } from '../text/tree';
import { endsAt, RefFlag, RefKind, referenceNode } from '../text/tree';
import { broken, mapReferences, sheetOf } from './leaves';
import type { Edit, Span } from './map';
import {
    editOf,
    firstPushed,
    GONE,
    keptFrom,
    keptTo,
    mapIndex,
    mapIndexAt,
    mapSpanAt,
    spanEnd,
    spansFrom,
} from './map';

// Spans of rows or columns of the sheet of this id, first and last line each, ascending with no two touching: the
// lines a delete takes, or the lines that are new after an insert.
export type LineEdit = {
    readonly insert: boolean;
    readonly spans: readonly (readonly [first: number, last: number])[];
    readonly sheet: string;
    readonly rows: boolean;
};

// A line edit as the transforms read it, with its spans as the maps take them: made once per edit.
export type SheetEdit = { readonly sheet: string; readonly rows: boolean; readonly axis: Edit };

type Outcome = {
    // The old text cannot be derived back from the new: undo must keep it.
    readonly lossy: boolean;
    // A cell a reference named is gone: the value can change whatever the formula computes, so it is a seed of the
    // recompute.
    readonly recompute: boolean;
    // A range that is still a range spans another number of lines than it did, and every cell it reads kept its
    // value: a seed only for a formula that depends on the size of a range, which its shape's facts say.
    readonly resized: boolean;
    // A whole column or row a reference names lies along the edited lines of the edited sheet: the value changes
    // only when a cell of it sat at or past the edit, which the store knows and the tree does not.
    readonly slid: boolean;
};

// The tree is the one that went in when the stored text stays as it is.
export type Transformed = Outcome & { readonly tree: FormulaNode };

// The hosts the edit keeps on the lines `start` to `end`, counted before the edit, which all get this outcome and
// this shape. Both ends are kept; the lines between them that hold no host of the class are deleted ones.
type HostClass<Shape> = Outcome & { readonly start: number; end: number; readonly shape: Shape };

export function sheetEdit({ sheet, rows, insert, spans }: LineEdit): SheetEdit {
    return { sheet, rows, axis: editOf(insert, spans, rows ? GRID_ROWS : GRID_COLUMNS) };
}

// What the edit makes of a formula at one host, as bits beside the numbers `outcomes` writes.
const LOSSY = 1;
const RECOMPUTE = 2;
const RESIZED = 4;
const SLID = 8;
// The bits a class's flags say.
const FLAGS = LOSSY | RECOMPUTE | RESIZED | SLID;
// An end that travels with the host was cut off at a fixed line, so the next host differs.
const PER_HOST = 16;
// A reference got other numbers, or broke: the stored text changes.
const CHANGED = 32;
// In place of a reference's first number when its cells are all gone. No offset and no line is this.
const BROKEN = -(2 ** 31);

// `host` is the formula's own row for a row edit and its column for a column edit, before the edit. The host
// itself must survive the edit.
export function transformLines(tree: FormulaNode, edit: SheetEdit, hostSheet: string, host: number): Transformed {
    const references = referencesOf(tree);
    const numbers = new Int32Array(references.length * 2);
    const hints = new Int32Array(references.length * 2);
    const read = readOf(references, edit, hostSheet);
    const bits = outcomes(read, edit, hostSheet, host, numbers, hints, { start: 0, end: 0 });
    const next = bits & CHANGED ? made(tree, references, edit.rows, numbers) : tree;
    const { lossy, recompute, resized, slid } = classOf(0, 0, next, bits);
    return { tree: next, lossy, recompute, resized, slid };
}

// The outcomes for the hosts the edit keeps of one formula on a sheet, in order, given the tree's reference leaves.
// `hosts` lists stretches of host lines, a first and a last line each, ascending and apart, such as the blocks an
// inserted row cut a filled column into: a class reaches over the lines between two stretches as it does over deleted
// ones. An outcome is worked out as numbers, two per reference, and a host whose numbers are those of the host before
// it joins its class: so a tree is made, and `shaped` asked what the caller keeps of it, such as its text, once per
// class and not per host.
export function hostClasses<Shape>(
    tree: FormulaNode,
    references: readonly FormulaNode[],
    edit: SheetEdit,
    hostSheet: string,
    hosts: readonly number[],
    shaped: (tree: FormulaNode) => Shape,
): HostClass<Shape>[] {
    const from = hosts[0];
    const to = hosts[hosts.length - 1];
    const { rows, axis } = edit;
    const { lines, at } = axis;
    const hostOnSheet = hostSheet === edit.sheet;
    let numbers = new Int32Array(references.length * 2);
    const hints = new Int32Array(references.length * 2);
    const read = readOf(references, edit, hostSheet);
    const span: Span = { start: 0, end: 0 };
    // One host is one class, whatever it reads: most blocks of a workbook are one cell, so they skip the cuts.
    if (from === to) {
        if (hostOnSheet && mapIndex(axis, from) === GONE) return [];
        const bits = outcomes(read, edit, hostSheet, from, numbers, hints, span);
        const next = bits & CHANGED ? made(tree, references, rows, numbers) : tree;
        return [classOf(from, from, shaped(next), bits)];
    }
    let last = new Int32Array(references.length * 2);
    const absolute = rows ? RefFlag.RowAbsolute : RefFlag.ColumnAbsolute;
    const absolute2 = rows ? RefFlag.Row2Absolute : RefFlag.Column2Absolute;
    // A class starts where the host, or a target that travels with it, crosses a line the edit treats differently:
    // on one of a few lines, or where a line so many `offsets` from the host meets an edge of a span.
    const starts: number[] = [];
    const offsets: number[] = [];
    // Whether a host's own place among the spans can change its outcome. It cannot where every reference names
    // fixed lines or the host's own line, so there one class reaches over the spans.
    let hostCuts = false;
    const ends: Ends = { first: 0, second: 0 };
    for (const reference of references) {
        const { op, flags } = reference;
        if (op === (rows ? RefKind.Columns : RefKind.Rows)) continue;
        const fixed = (flags & absolute) !== 0;
        const fixed2 = op === RefKind.Cell ? fixed : (flags & absolute2) !== 0;
        if (fixed && fixed2) continue;
        const onSheet = sheetOf(reference, hostSheet) === edit.sheet;
        const offset = rows ? reference.row : reference.column;
        const offset2 = op === RefKind.Cell ? offset : rows ? reference.row2 : reference.column2;
        const ownLine = hostOnSheet && onSheet && !fixed && !fixed2 && offset === 0 && offset2 === 0;
        if (hostOnSheet && !ownLine) hostCuts = true;
        if (!onSheet || ownLine) continue;
        for (let end = 0; end < 2; end += 1) {
            if (end === 0 ? fixed : fixed2 || op === RefKind.Cell) continue;
            const moving = end === 0 ? offset : offset2;
            starts.push(lines - moving);
            // The host's own crossings are cut once below.
            if (moving !== 0 || !hostOnSheet) offsets.push(moving);
            // Off the grid's start and before the edit a reference stays as it is alike, so where it comes onto
            // the grid is a start only when it then reaches the edit.
            const enters = 0 - moving;
            if (endsAt(reference, rows, enters, lines, ends) && Math.max(ends.first, ends.second) >= at[0]) {
                starts.push(enters);
            }
        }
    }
    if (hostCuts) offsets.push(0);
    // An insert treats the lines it pushes off the grid differently too.
    if (axis.insert) for (const offset of offsets) starts.push(firstPushed(axis) - offset);
    starts.sort((a, b) => a - b);
    // Per offset, the spans up to its line at the class before: the lines ascend.
    const near = new Int32Array(offsets.length);
    const classes: HostClass<Shape>[] = [];
    let lastBits = -1;
    // The bits of the last class.
    let classBits = 0;
    for (let s = 0, start = from, fixed = 0; s < hosts.length; ) {
        if (start < hosts[s]) start = hosts[s];
        while (fixed < starts.length && starts[fixed] <= start) fixed += 1;
        let next = fixed < starts.length ? starts[fixed] : lines;
        // The edges of a span are its first line and, on a delete, the line after it.
        for (let o = 0; o < offsets.length; o += 1) {
            const offset = offsets[o];
            const line = start + offset;
            const spans = spansFrom(axis, line, near[o]);
            near[o] = spans;
            const inside = !axis.insert && spans > 0 && spanEnd(axis, spans - 1) > line;
            if (inside) next = Math.min(next, spanEnd(axis, spans - 1) - offset);
            else if (spans < at.length) next = Math.min(next, at[spans] - offset);
        }
        // Every stretch that starts before the next cut has this outcome: it is read at the first host, and at each
        // one whose end is cut off at a fixed line.
        let joins = false;
        for (; s < hosts.length && hosts[s] < next; s += 2) {
            const first = Math.max(start, hosts[s]);
            const until = hostOnSheet
                ? keptTo(axis, Math.min(hosts[s + 1], next - 1))
                : Math.min(hosts[s + 1], next - 1);
            for (let host = hostOnSheet ? keptFrom(axis, first) : first; host <= until; ) {
                if (joins) {
                    classes[classes.length - 1].end = until;
                    break;
                }
                const bits = outcomes(read, edit, hostSheet, host, numbers, hints, span);
                const end = bits & PER_HOST ? host : until;
                const before = classes[classes.length - 1];
                if (before !== undefined && bits === lastBits && same(numbers, last)) {
                    before.end = end;
                } else {
                    const shape = shaped(bits & CHANGED ? made(tree, references, rows, numbers) : tree);
                    if (before !== undefined && before.shape === shape && ((bits ^ classBits) & FLAGS) === 0) {
                        before.end = end;
                    } else {
                        classes.push(classOf(host, end, shape, bits));
                        classBits = bits;
                    }
                    const spare = last;
                    last = numbers;
                    numbers = spare;
                    lastBits = bits;
                }
                joins = (bits & PER_HOST) === 0;
                host = end + 1;
            }
            // A stretch that reaches the cut goes on after it.
            if (hosts[s + 1] >= next) break;
        }
        start = next;
    }
    return classes;
}

function classOf<Shape>(start: number, end: number, shape: Shape, bits: number): HostClass<Shape> {
    return {
        start,
        end,
        shape,
        lossy: (bits & LOSSY) !== 0,
        recompute: (bits & RECOMPUTE) !== 0,
        resized: (bits & RESIZED) !== 0,
        slid: (bits & SLID) !== 0,
    };
}

function same(a: Int32Array, b: Int32Array): boolean {
    for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
    return true;
}

// What `outcomes` reads of each reference, worked out once per formula: per reference its two stored numbers on the
// edited axis and the bits below, so the walk from host to host reads numbers and no node.
const FIXED = 1;
const FIXED2 = 2;
const CELL = 4;
// It reads the edited sheet.
const EDITED = 8;
// A whole column under a row edit, or a whole row under a column edit: it lies along the edited lines.
const ALONG = 16;

function readOf(references: readonly FormulaNode[], edit: SheetEdit, hostSheet: string): Int32Array {
    const { rows } = edit;
    const read = new Int32Array(references.length * 3);
    for (let r = 0; r < references.length; r += 1) {
        const node = references[r];
        const { op, flags } = node;
        read[r * 3] = rows ? node.row : node.column;
        read[r * 3 + 1] = rows ? node.row2 : node.column2;
        read[r * 3 + 2] =
            (flags & (rows ? RefFlag.RowAbsolute : RefFlag.ColumnAbsolute) ? FIXED : 0) |
            (flags & (rows ? RefFlag.Row2Absolute : RefFlag.Column2Absolute) ? FIXED2 : 0) |
            (op === RefKind.Cell ? CELL : 0) |
            (sheetOf(node, hostSheet) === edit.sheet ? EDITED : 0) |
            (op === (rows ? RefKind.Columns : RefKind.Rows) ? ALONG : 0);
    }
    return read;
}

// Writes what the edit makes of each reference of a formula at `host` into `numbers`, two per reference: its two
// stored numbers on the edited axis after the edit, or BROKEN. Returns the bits of the outcome. `read` is `readOf`
// the references, `hints` holds, two per reference, the spans up to its ends at the host asked before, and `span` is
// the caller's own, so that a host allocates nothing.
function outcomes(
    read: Int32Array,
    edit: SheetEdit,
    hostSheet: string,
    host: number,
    numbers: Int32Array,
    hints: Int32Array,
    span: Span,
): number {
    const { axis } = edit;
    const { lines, insert } = axis;
    const firstSpan = axis.at[0];
    const hostAfter = hostSheet === edit.sheet ? mapIndex(axis, host) : host;
    let bits = 0;
    for (let r = 0, at = 0; at < read.length; r += 2, at += 3) {
        const stored = read[at];
        const stored2 = read[at + 1];
        const kind = read[at + 2];
        numbers[r] = stored;
        numbers[r + 1] = stored2;
        if (kind & ALONG) {
            if (kind & EDITED) bits |= SLID;
            continue;
        }
        const absolute = kind & FIXED;
        const absolute2 = kind & FIXED2;
        const target = absolute ? stored : stored + host;
        const target2 = kind & CELL ? target : absolute2 ? stored2 : stored2 + host;
        const inOrder = target <= target2;
        const low = inOrder ? target : target2;
        const high = inOrder ? target2 : target;
        let moved = target;
        let moved2 = target2;
        // A target off the grid reads as #REF! at this host and stays where it is, so that it never comes back.
        if (kind & EDITED && low >= 0 && high < lines && high >= firstSpan) {
            const first = spansFrom(axis, low, hints[r]);
            const last = spansFrom(axis, high, hints[r + 1]);
            hints[r] = first;
            hints[r + 1] = last;
            if (!mapSpanAt(axis, low, high, first, last, span)) {
                bits |= LOSSY | RECOMPUTE | CHANGED;
                numbers[r] = BROKEN;
                continue;
            }
            // An end on a deleted line, or one an insert pushes past the last line, stops at the edge.
            const lowCut = mapIndexAt(axis, low, first) === GONE;
            const highCut = mapIndexAt(axis, high, last) === GONE;
            const grew = span.end - span.start !== high - low;
            if (lowCut || highCut) {
                bits |= LOSSY | RECOMPUTE;
                if ((lowCut && !(inOrder ? absolute : absolute2)) || (highCut && !(inOrder ? absolute2 : absolute))) {
                    bits |= PER_HOST;
                }
            } else if (!insert && grew) {
                bits |= RECOMPUTE;
            }
            if (grew) bits |= RESIZED;
            moved = inOrder ? span.start : span.end;
            moved2 = inOrder ? span.end : span.start;
        }
        const next = absolute ? moved : moved - hostAfter;
        const next2 = kind & CELL ? 0 : absolute2 ? moved2 : moved2 - hostAfter;
        if (next === stored && next2 === stored2) continue;
        bits |= CHANGED;
        numbers[r] = next;
        numbers[r + 1] = next2;
    }
    return bits;
}

// The tree with each reference as `numbers` say, two per reference in the order of `references`: the same node where
// they are its own.
function made(tree: FormulaNode, references: readonly FormulaNode[], rows: boolean, numbers: Int32Array): FormulaNode {
    let met = 0;
    return mapReferences(tree, references, (node) => {
        const next = numbers[met];
        const next2 = numbers[met + 1];
        met += 2;
        if (next === BROKEN) return broken(node);
        if (next === (rows ? node.row : node.column) && next2 === (rows ? node.row2 : node.column2)) return node;
        const { op, space, sheetKind, sheet, flags } = node;
        return rows
            ? referenceNode(op, space, sheetKind, sheet, next, node.column, next2, node.column2, flags)
            : referenceNode(op, space, sheetKind, sheet, node.row, next, node.row2, next2, flags);
    });
}
