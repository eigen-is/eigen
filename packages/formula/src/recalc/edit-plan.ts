// What a structural edit does to the formulas of a workbook, worked out before a cell moves: per block of cells of
// one shape, or per run of such blocks a line edit treats alike, the classes of hosts the transform gives one
// outcome. A class whose text changes gets its new shape, a class undo cannot derive back is reported with the text
// it loses, and a class whose value can change is a seed of the recompute. Everything is in the places before the
// edit, but the blocks reported to the host. A rewrite too long for a cell to store refuses the whole edit, by a
// throw from here, before a cell moved.

import { sheetOf } from '../edit/leaves';
import { keptSpans } from '../edit/map';
import { moveClasses } from '../edit/move';
import { bindSheet } from '../edit/sheets';
import { hostClasses } from '../edit/transform';
import { Fact } from '../eval/facts';
import type { Sheet } from '../store/sheet';
import type { Change, Workbook } from '../store/workbook';
import { ChangeKind } from '../store/workbook';
import type { ShapeTable } from '../text/shapes';
import type { Ends, FormulaNode } from '../text/tree';
import { endsAt, RefKind, SheetKind } from '../text/tree';

// One block of cells that hold one formula after an edit, where they are after it: a formula the edit rewrote, or
// one it left as it was while undo cannot derive the old text back.
export type Rewrite = {
    readonly sheet: string;
    readonly top: number;
    readonly left: number;
    readonly bottom: number;
    readonly right: number;
    // The stored text the cells hold now.
    readonly formula: string;
    // The stored text they held, when the inverse edit does not bring it back. Else null.
    readonly lost: string | null;
};

// An edit the engine does not perform, as it would lose what no inverse edit brings back: a cell an insert pushes
// past the last line of the grid, or a formula whose rewritten text is longer than a cell stores.
export class EditRefusal extends Error {
    public readonly reason: 'grid-end' | 'too-long';

    public constructor(reason: 'grid-end' | 'too-long') {
        super(`Edit refused: ${reason}`);
        this.name = 'EditRefusal';
        this.reason = reason;
    }
}

type Block = readonly [top: number, left: number, bottom: number, right: number];

// Per block, the next block of its chain or NONE, and whether a block before it chains it.
type Chains = { readonly next: Int32Array; readonly joined: Uint8Array };

const NONE = -1;

// The cells of one shape a plan is at: the sheet's place, the shape, and whether it reads its own place.
type Held = {
    readonly place: number;
    readonly id: number;
    readonly tree: FormulaNode;
    readonly text: string;
    readonly positional: boolean;
};

type EditPlan = {
    // The blocks that get another shape: sheet, first and last column, first and last row, and shape.
    readonly fills: number[];
    // The formulas to compute again, as spans of rows: sheet, column, first and last row.
    readonly seeds: number[];
    readonly rewrites: Rewrite[];
};

// `rectangles` are the blocks of one shape the reverse index found, the facts of each shape worked out.
export function planEdit(workbook: Workbook, rectangles: readonly number[], change: Change): EditPlan {
    const { sheets, shapes } = workbook;
    const plan: EditPlan = { fills: [], seeds: [], rewrites: [] };
    const chains = chainsOf(rectangles, change, shapes.size);
    for (let r = 0; r < rectangles.length; r += 6) {
        const place = rectangles[r];
        const left = rectangles[r + 1];
        const right = rectangles[r + 2];
        const top = rectangles[r + 3];
        const bottom = rectangles[r + 4];
        const id = rectangles[r + 5];
        // A block a block before it chains is planned with that one.
        if (chains.joined[r / 6] === 1) continue;
        const shape = shapes.shape(id);
        const { tree, refs } = shape;
        // Text that did not parse is kept as it is.
        if (tree === null) continue;
        const host = sheets[place];
        const positional = (shapes.facts[id] & Fact.Positional) !== 0;
        const held: Held = { place, id, tree, text: shape.text, positional };
        switch (change.kind) {
            case ChangeKind.Lines: {
                const { edit } = change;
                const { rows, axis } = edit;
                const sized = (shapes.facts[id] & Fact.Sized) !== 0;
                const edited = workbook.known(edit.sheet);
                const firstSpan = axis.at[0];
                const first = rows ? left : top;
                const last = rows ? right : bottom;
                const shaped = (next: FormulaNode) => shapeAfter(shapes, held, next);
                // Its host lines: this block's, and those of the blocks it chained.
                const hosts = [rows ? top : left, rows ? bottom : right];
                for (let b = chains.next[r / 6]; b !== NONE; b = chains.next[b]) {
                    hosts.push(rectangles[b * 6 + (rows ? 3 : 1)], rectangles[b * 6 + (rows ? 4 : 2)]);
                }
                let h = 0;
                for (const found of hostClasses(tree, refs, edit, host.id, hosts, shaped)) {
                    const { shape: next } = found;
                    // The cells an insert moves keep their order and lose none, so a formula that only passes
                    // over the empty ones answers as before.
                    const slides =
                        found.slid &&
                        (!axis.insert || sized) &&
                        holds(edited, refs, host.id, rows, firstSpan, first, last);
                    const seeded = found.recompute || (found.resized && sized) || slides;
                    // A class reaches over the lines between the stretches: it holds the hosts of each it meets.
                    while (hosts[h + 1] < found.start) h += 2;
                    for (let at = h; at < hosts.length && hosts[at] <= found.end; at += 2) {
                        const start = Math.max(found.start, hosts[at]);
                        const end = Math.min(found.end, hosts[at + 1]);
                        // Only the hosts from the first span on change place.
                        const moves = positional && host === edited && end >= firstSpan;
                        if (next === id && !found.lossy && !seeded && !moves) continue;
                        const block: Block = rows ? [start, left, end, right] : [top, start, bottom, end];
                        reshape(plan, held, next, seeded, block, false);
                        if (host !== edited) {
                            report(plan, shapes, held, next, found.lossy, host.id, block);
                            continue;
                        }
                        if (moves) {
                            const from = Math.max(start, firstSpan);
                            seed(plan, place, rows ? [from, left, end, right] : [top, from, bottom, end]);
                        }
                        if (next === id && !found.lossy) continue;
                        for (const [from, to] of keptSpans(axis, start, end)) {
                            const kept: Block = rows ? [from, left, to, right] : [top, from, bottom, to];
                            report(plan, shapes, held, next, found.lossy, host.id, kept);
                        }
                    }
                }
                break;
            }
            case ChangeKind.Move: {
                const { move } = change;
                for (const found of moveClasses(tree, refs, move, host.id, top, bottom, left, right)) {
                    const down = found.carried ? move.toRow - move.row : 0;
                    const across = found.carried ? move.toColumn - move.column : 0;
                    const sheet = found.carried ? move.toSheet : host.id;
                    const block: Block = [found.top, found.left, found.bottom, found.right];
                    const moved = down !== 0 || across !== 0 || sheet !== host.id;
                    const shaped = shapeAfter(shapes, held, found.tree);
                    reshape(plan, held, shaped, found.recompute, block, moved);
                    report(plan, shapes, held, shaped, found.lossy, sheet, [
                        found.top + down,
                        found.left + across,
                        found.bottom + down,
                        found.right + across,
                    ]);
                }
                break;
            }
            default: {
                // A formula typed with the name of a sheet that was not there reads the sheet that now has it. One
                // that names the changed sheet by its id, or reads a span of sheets, reads other cells than it did.
                let bound = tree;
                let named = '';
                if (change.kind === ChangeKind.AddSheet) {
                    named = change.sheet.id;
                    if (shape.namesSheet) bound = bindSheet(tree, change.sheet.name, named);
                } else if (change.kind === ChangeKind.RenameSheet) {
                    if (shape.namesSheet) bound = bindSheet(tree, change.name, change.sheet);
                } else if (change.kind === ChangeKind.RemoveSheet) named = change.sheet;
                const reads = refs.some(
                    (ref) =>
                        ref.sheetKind === SheetKind.Span || (ref.sheetKind === SheetKind.Id && ref.sheet === named),
                );
                const block: Block = [top, left, bottom, right];
                const shaped = shapeAfter(shapes, held, bound);
                reshape(plan, held, shaped, reads || bound !== tree, block, false);
                report(plan, shapes, held, shaped, bound !== tree, host.id, block);
            }
        }
    }
    return plan;
}

// Under a line edit a shape is planned once with all its blocks of one sheet that span the same lines across the edit,
// such as the blocks an inserted row cut a filled column into. The blocks come sheet by sheet, so the last block of a
// shape met says whether the next one of it goes on from it. Any other change plans each block alone.
function chainsOf(rectangles: readonly number[], change: Change, shapeCount: number): Chains {
    const blocks = rectangles.length / 6;
    const chains: Chains = { next: new Int32Array(blocks).fill(NONE), joined: new Uint8Array(blocks) };
    if (change.kind !== ChangeKind.Lines) return chains;
    const { rows } = change.edit;
    // Per shape id, the last block of it met.
    const last = new Int32Array(shapeCount + 1).fill(NONE);
    // Where a block's lines across the edit stand, and its first and last host line along it.
    const across = rows ? 1 : 3;
    const along = rows ? 3 : 1;
    for (let b = 0; b < blocks; b += 1) {
        const r = b * 6;
        const id = rectangles[r + 5];
        const before = last[id];
        last[id] = b;
        if (before === NONE) continue;
        const p = before * 6;
        if (
            rectangles[p] === rectangles[r] &&
            rectangles[p + across] === rectangles[r + across] &&
            rectangles[p + across + 1] === rectangles[r + across + 1] &&
            rectangles[p + along + 1] < rectangles[r + along]
        ) {
            chains.next[before] = b;
            chains.joined[b] = 1;
        }
    }
    return chains;
}

function seed(plan: EditPlan, place: number, block: Block): void {
    for (let c = block[1]; c <= block[3]; c += 1) plan.seeds.push(place, c, block[0], block[2]);
}

// One class of hosts in the places before the edit gets its shape, and is a seed when its value can change or it
// reads its own place and `moved`.
function reshape(
    plan: EditPlan,
    { place, id, positional }: Held,
    shaped: number,
    seeded: boolean,
    block: Block,
    moved: boolean,
): void {
    const changed = shaped !== id;
    if (changed) plan.fills.push(place, block[1], block[3], block[0], block[2], shaped);
    if (seeded || (positional && (changed || moved))) seed(plan, place, block);
}

// The class where the edit puts it, reported when its text changed or undo cannot derive it back.
function report(
    plan: EditPlan,
    shapes: ShapeTable,
    { id, text }: Held,
    shaped: number,
    lossy: boolean,
    sheet: string,
    [top, left, bottom, right]: Block,
): void {
    if (shaped === id && !lossy) return;
    const formula = shapes.shape(shaped).text;
    plan.rewrites.push({ sheet, top, left, bottom, right, formula, lost: lossy ? text : null });
}

// The shape of a formula as the edit left it: its own, or the one of the tree the edit made. A text longer than a
// cell stores would not read back, so the edit is refused.
function shapeAfter(shapes: ShapeTable, { id, tree }: Held, next: FormulaNode): number {
    if (next === tree) return id;
    const shape = shapes.internTree(next);
    if (shape === 0) throw new EditRefusal('too-long');
    return shape;
}

// Whether a whole column or row that a formula names on the edited sheet holds a cell at or past `line`, for some
// host of a block on the lines `first` to `last` across the edit: those are the cells it reads that change place.
function holds(
    edited: Sheet,
    refs: readonly FormulaNode[],
    hostSheet: string,
    rows: boolean,
    line: number,
    first: number,
    last: number,
): boolean {
    const { columns } = edited;
    const ends: Ends = { first: 0, second: 0 };
    for (const ref of refs) {
        if (ref.op !== (rows ? RefKind.Columns : RefKind.Rows) || sheetOf(ref, hostSheet) !== edited.id) continue;
        // The lines it names across the edit: an end that moves with the host is lowest at the first host.
        endsAt(ref, !rows, first, 0, ends);
        const low = Math.max(0, Math.min(ends.first, ends.second));
        endsAt(ref, !rows, last, 0, ends);
        const high = Math.max(ends.first, ends.second);
        const from = rows ? low : line;
        const to = Math.min(rows ? high : columns.length - 1, columns.length - 1);
        for (let c = from; c <= to; c += 1) {
            if (columns[c].length > (rows ? line : low)) return true;
        }
    }
    return false;
}
