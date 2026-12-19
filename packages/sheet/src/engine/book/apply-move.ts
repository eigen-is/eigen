// The applier of a `move` op, which the frame calls for each op of a batch: a block of cells moved, as a cut and
// paste or a drag does it, on one sheet or to another. Its content, looks and extras go along, with its comments, the
// merges wholly in it and the cells of its rules; formulas, charts and links that read it follow. What it lands on is
// replaced, comments and rules included. Its inverse moves the block back, then writes back the looks and links and
// what the cells it landed on outside it held, the records the move removed or changed, and the formulas it made lossy.

import type { FormatOp, InputOp, MoveOp, RecordOp, Rect, Span } from '@workspace/lib/sheets/ops';
import { covers, intersect, outsideOf, within } from '@workspace/lib/sheets/rect';
import { Refusal } from '@workspace/lib/sheets/refusal';
import { planLinks, wornLooks } from './apply-format';
import type { Gathered } from './apply-input';
import { inputOf, inputOfBlocks, lostInputs, named } from './apply-input';
import { moveOf, refMoved } from './records';
import type { Workbook } from './workbook';

// `checked`, it throws before a write when the block could leave the workbook over a limit inside a batch where it
// lands: each column grows to the block's last cell, the looks by what a write of each of its bands can add at most.
export function applyMove(book: Workbook, op: MoveOp, checked: boolean): (MoveOp | FormatOp | InputOp | RecordOp)[] {
    const source = book.sheets.get(op.sheet);
    const landing = book.sheets.get(op.toSheet);
    // A peer may have deleted either sheet after the op was written: every reader skips the op alone.
    if (!source || !landing) return [];
    const [top, left, bottom, right] = op.from;
    const rowShift = op.toRow - top;
    const columnShift = op.toColumn - left;
    const oneSheet = op.sheet === op.toSheet;
    if (oneSheet && rowShift === 0 && columnShift === 0) return [];
    const target: Rect = [op.toRow, op.toColumn, bottom + rowShift, right + columnShift];

    // Rule formulas and charts on any sheet may read the block, so the records plan before anything is written.
    const plan = book.records.planMove(op);
    if (typeof plan === 'string') throw new Refusal(plan);
    const links = planLinks(
        book,
        (link) => {
            const { moved, landed } = refMoved(op, link.ref.sheet, link.ref.rect);
            return [moved ? { type: 'range', ref: moved } : link, !landed];
        },
        (sheet, here, row, column) => {
            if (sheet === op.sheet && covers(op.from, row, column)) {
                return [landing.extras, row + rowShift, column + columnShift];
            }
            return sheet === op.toSheet && covers(target, row, column) ? null : [here, row, column];
        },
    );
    if (checked) {
        const { engine } = book;
        let slots = 0;
        for (let column = Math.min(right, engine.lastColumn(op.sheet)); column >= left; column -= 1) {
            const last = engine.lastCell(op.sheet, column, bottom, top);
            if (last < 0) continue;
            slots += Math.max(0, last + rowShift + 1 - engine.columnLength(op.toSheet, column + columnShift));
        }
        // The block lands band by band: the first row's spans are its bands.
        const writes = [...source.bands.spans([top, left, top, right])];
        const growth = landing.bands.growth(writes.map(({ c0, c1 }): Span => [c0 + columnShift, c1 + columnShift]));
        // An upper bound: a move with the book at a limit at both ends can be refused though it would fit.
        const over = book.over({ slots, runs: growth.runs + source.bands.tiles(op.from), bands: growth.bands });
        if (over) throw new Refusal(over);
    }
    // The move back leaves the landed-on cells outside the block plain and empty, so only those are written back.
    const outside = oneSheet ? outsideOf(target, op.from) : [target];
    const held = inputOfBlocks(book, op.toSheet, landing.extras, outside);

    const result = book.engine.moveCells(moveOf(op));
    const covered = landing.bands.move(op, source.bands);
    landing.extras.move(op, source.extras);
    plan.commit();

    const inverse: (MoveOp | FormatOp | InputOp | RecordOp)[] = [
        { kind: 'move', sheet: op.toSheet, from: target, toSheet: op.sheet, toRow: top, toColumn: left },
    ];
    // Each look the landed-on cells wore, put back whole over the cells that wore it.
    const worn: [look: number, rect: Rect][] = [];
    for (const { c0, c1, r0, r1, look } of covered) {
        if (look === 0) continue;
        for (const rect of outside) {
            const both = intersect([r0, c0, r1, c1], rect);
            if (both) worn.push([look, both]);
        }
    }
    inverse.push(...wornLooks(book, op.toSheet, worn), ...links.restore);
    if (held) inverse.push(held);
    inverse.push(...plan.restore);
    // Lossy formulas are read with the links their cells held, as undo writes those cells back whole once the move
    // back has put the links back.
    inverse.push(...movedBack(lostInputs(book, result), op, target));
    links.commit();
    return inverse;
}

// The lossy formulas are read where the move left them, and written back after the move back: those in the block go
// back to where it came from, on its own sheet.
function movedBack(ops: readonly InputOp[], op: MoveOp, target: Rect): InputOp[] {
    const rowShift = op.toRow - op.from[0];
    const columnShift = op.toColumn - op.from[1];
    const bySheet = new Map<string, Gathered>();
    const of = (sheet: string) => {
        let gathered = bySheet.get(sheet);
        if (!gathered) {
            gathered = { texts: new Map(), runs: [], cells: [] };
            bySheet.set(sheet, gathered);
        }
        return gathered;
    };
    for (const lost of ops) {
        const { sheet, runs = [], cells = [] } = lost;
        for (const [rect, content] of runs) {
            const [t, l, b, r] = rect;
            const stays = sheet !== op.toSheet || !within(rect, target);
            const into = of(stays ? sheet : op.sheet);
            const at: Rect = stays ? rect : [t - rowShift, l - columnShift, b - rowShift, r - columnShift];
            into.runs.push([at, named(into.texts, lost, content)]);
        }
        for (const [row, column, content] of cells) {
            const stays = sheet !== op.toSheet || !covers(target, row, column);
            const into = of(stays ? sheet : op.sheet);
            const written = named(into.texts, lost, content);
            into.cells.push(stays ? [row, column, written] : [row - rowShift, column - columnShift, written]);
        }
    }
    return [...bySheet].flatMap(([sheet, gathered]) => inputOf(sheet, gathered) ?? []);
}
