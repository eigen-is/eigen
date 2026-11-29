// What a formula's stored text becomes when rows or columns are inserted or deleted, as many spans of lines at once:
// each reference keeps naming the cells it named, wherever they went. An absolute index goes through the edit's map on
// the target's sheet, and an offset becomes the distance between the mapped target and the mapped host. A formula
// depends on its host only through the host's line on the edited axis, so hostClasses cuts a span of host lines into
// stretches with one outcome each: a filled column costs its references once per stretch, not a walk per cell.

import { GRID_COLUMNS, GRID_ROWS } from '../text/a1';
import type { Ends, FormulaNode } from '../text/tree';
import { endsAt, NodeKind, RefFlag, RefKind, referenceNode } from '../text/tree';
import { broken, mapLeaves, mapReferences, sheetOf } from './leaves';
import type { Edit, Span } from './map';
import { editOf, firstPushed, GONE, keptFrom, keptTo, mapIndex, mapSpan, spanEnd, spansUpTo } from './map';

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

// `host` is the formula's own row for a row edit and its column for a column edit, before the edit. The host
// itself must survive the edit.
export function transformLines(tree: FormulaNode, edit: SheetEdit, hostSheet: string, host: number): Transformed {
    return shift(tree, null, edit, hostSheet, host).result;
}

// The outcomes for the hosts the edit keeps of one formula on the lines `from` to `to`, in order, given the tree's
// reference leaves. `shaped` says what the caller keeps of a tree, such as its text: equal neighbours are one class.
export function hostClasses<Shape>(
    tree: FormulaNode,
    references: readonly FormulaNode[],
    edit: SheetEdit,
    hostSheet: string,
    from: number,
    to: number,
    shaped: (tree: FormulaNode) => Shape,
): HostClass<Shape>[] {
    const { rows, axis } = edit;
    const { lines, at } = axis;
    const hostOnSheet = hostSheet === edit.sheet;
    // One host is one class, whatever it reads: most blocks of a workbook are one cell, so they skip the cuts.
    if (from === to) {
        if (hostOnSheet && mapIndex(axis, from) === GONE) return [];
        const { result } = shift(tree, references, edit, hostSheet, from);
        const { lossy, recompute, resized, slid } = result;
        return [{ start: from, end: from, shape: shaped(result.tree), lossy, recompute, resized, slid }];
    }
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
    const classes: HostClass<Shape>[] = [];
    for (let start = from, passed = 0, next = 0; start <= to; start = next) {
        while (passed < starts.length && starts[passed] <= start) passed += 1;
        next = passed < starts.length ? starts[passed] : to + 1;
        // The edges of a span are its first line and, on a delete, the line after it.
        for (const offset of offsets) {
            const line = start + offset;
            const spans = spansUpTo(axis, line);
            const inside = !axis.insert && spans > 0 && spanEnd(axis, spans - 1) > line;
            if (inside) next = Math.min(next, spanEnd(axis, spans - 1) - offset);
            else if (spans < at.length) next = Math.min(next, at[spans] - offset);
        }
        const last = hostOnSheet ? keptTo(axis, Math.min(to, next - 1)) : Math.min(to, next - 1);
        for (let host = hostOnSheet ? keptFrom(axis, start) : start; host <= last; ) {
            const { result, perHost } = shift(tree, references, edit, hostSheet, host);
            const { lossy, recompute, resized, slid } = result;
            const shape = shaped(result.tree);
            const end = perHost ? host : last;
            const before = classes[classes.length - 1];
            if (
                before !== undefined &&
                before.shape === shape &&
                before.lossy === lossy &&
                before.recompute === recompute &&
                before.resized === resized &&
                before.slid === slid
            ) {
                before.end = end;
            } else classes.push({ start: host, end, shape, lossy, recompute, resized, slid });
            host = end + 1;
        }
    }
    return classes;
}

// `perHost` says an end that travels with the host was cut off at a fixed line, so the next host differs. Without
// the tree's `references` the tree is walked for them.
function shift(
    tree: FormulaNode,
    references: readonly FormulaNode[] | null,
    edit: SheetEdit,
    hostSheet: string,
    host: number,
): { result: Transformed; perHost: boolean } {
    const { rows, axis } = edit;
    const { lines } = axis;
    const hostAfter = hostSheet === edit.sheet ? mapIndex(axis, host) : host;
    const ends: Ends = { first: 0, second: 0 };
    const span: Span = { start: 0, end: 0 };
    let lossy = false;
    let recompute = false;
    let resized = false;
    let slid = false;
    let perHost = false;
    const through = (node: FormulaNode): FormulaNode => {
        if (node.kind !== NodeKind.Ref) return node;
        const { op, flags, sheetKind } = node;
        const onSheet = sheetOf(node, hostSheet) === edit.sheet;
        if (op === (rows ? RefKind.Columns : RefKind.Rows)) {
            if (onSheet) slid = true;
            return node;
        }
        const absolute = flags & (rows ? RefFlag.RowAbsolute : RefFlag.ColumnAbsolute);
        const absolute2 = flags & (rows ? RefFlag.Row2Absolute : RefFlag.Column2Absolute);
        const stored = rows ? node.row : node.column;
        const stored2 = rows ? node.row2 : node.column2;
        const onGrid = endsAt(node, rows, host, lines, ends);
        const target = ends.first;
        const target2 = ends.second;
        const inOrder = target <= target2;
        const low = inOrder ? target : target2;
        const high = inOrder ? target2 : target;
        let moved = target;
        let moved2 = target2;
        // A target off the grid reads as #REF! at this host and stays where it is, so that it never comes back.
        if (onSheet && onGrid && high >= axis.at[0]) {
            if (!mapSpan(axis, low, high, span)) {
                lossy = true;
                recompute = true;
                return broken(node);
            }
            // An end on a deleted line, or one an insert pushes past the last line, stops at the edge.
            const lowCut = mapIndex(axis, low) === GONE;
            const highCut = mapIndex(axis, high) === GONE;
            const grew = span.end - span.start !== high - low;
            if (lowCut || highCut) {
                lossy = true;
                recompute = true;
                if ((lowCut && !(inOrder ? absolute : absolute2)) || (highCut && !(inOrder ? absolute2 : absolute))) {
                    perHost = true;
                }
            } else if (!axis.insert && grew) {
                recompute = true;
            }
            if (grew) resized = true;
            moved = inOrder ? span.start : span.end;
            moved2 = inOrder ? span.end : span.start;
        }
        const next = absolute ? moved : moved - hostAfter;
        const next2 = op === RefKind.Cell ? 0 : absolute2 ? moved2 : moved2 - hostAfter;
        if (next === stored && next2 === stored2) return node;
        return rows
            ? referenceNode(op, node.space, sheetKind, node.sheet, next, node.column, next2, node.column2, flags)
            : referenceNode(op, node.space, sheetKind, node.sheet, node.row, next, node.row2, next2, flags);
    };
    const mapped = references === null ? mapLeaves(tree, through) : mapReferences(tree, references, through);
    return { result: { tree: mapped, lossy, recompute, resized, slid }, perHost };
}
