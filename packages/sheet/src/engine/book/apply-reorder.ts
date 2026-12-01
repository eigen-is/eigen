// The applier of a `reorder` op: the rows or columns of a rectangle put in a new order, as a sort does. Each cell's
// content, extras and look go along, a formula as its stored key, which names cells by distance and so reads from
// where it lands; the borders stay with the place, and so do line keys, rule ranges and the filter. A comment moves
// with its cell. Formulas outside that read the rectangle keep their addresses. Its inverse is the inverse order.

import type { Literal } from '@workspace/formula';
import { GRID_COLUMNS } from '@workspace/formula/text';
import type { CellAttrs, ReorderOp } from '@workspace/lib/sheets/ops';
import { Refusal } from '@workspace/lib/sheets/refusal';
import type { Stretch } from './bands';
import type { Extra } from './extras';
import { ColumnSweep } from './rect-index';
import type { Workbook } from './workbook';

// The keys of a look that belong to the place, not to what a cell holds.
const BORDER_KEYS = ['bdt', 'bdb', 'bdl', 'bdr', 'bdd'] as const;
// A look id is below 2^24, as a look table holds no more looks than runs: a pair of ids is one number.
const PAIR = 2 ** 24;

type Moved = {
    row: number;
    column: number;
    value: Literal | null;
    formula: string | null;
    given: boolean;
    extra: Extra | undefined;
};

// `checked`, it throws before a write when the cells or looks could leave the workbook over a limit inside a batch.
// A rectangle a merge touches is refused, as a merged cell cannot move with one of its lines.
export function applyReorder(book: Workbook, op: ReorderOp, checked: boolean): ReorderOp[] {
    const part = book.sheets.get(op.sheet);
    // A peer may have deleted the sheet after the op was written: every reader skips the op alone.
    if (!part) return [];
    const { sheet, rect, rows, order } = op;
    if (book.records.touchesMerge(sheet, rect)) throw new Refusal('merge-cut');
    const [top, left] = rect;
    const first = rows ? top : left;
    // Where the line at each offset lands, and the runs of lines that land together.
    const lands = new Int32Array(order.length);
    for (const [at, from] of order.entries()) lands[from] = at;
    const stretches: Stretch[] = [];
    for (const [at, from] of order.entries()) {
        const last = stretches.at(-1);
        if (last && last.from + last.length === first + from) last.length += 1;
        else stretches.push({ to: first + at, from: first + from, length: 1 });
    }
    const place = (row: number, column: number): [number, number] =>
        rows ? [top + lands[row - top], column] : [row, left + lands[column - left]];

    const { engine } = book;
    const { extras, bands } = part;
    const moved: Moved[] = [];
    book.cellsIn(sheet, extras, new ColumnSweep([rect]), (row, column, value, formula, extra) => {
        const given = formula !== null && engine.isGiven(sheet, row, column);
        moved.push({ row, column, value, formula, given, extra });
    });
    if (checked) {
        // Each column may come to hold its lowest landing.
        const lowest = new Map<number, number>();
        for (const { row, column, value, formula } of moved) {
            if (value === null && formula === null) continue;
            const [to, at] = place(row, column);
            lowest.set(at, Math.max(lowest.get(at) ?? 0, to + 1));
        }
        let slots = 0;
        for (const [column, length] of lowest) slots += Math.max(0, length - engine.columnLength(sheet, column));
        const over = book.over({ slots, ...bands.reorderGrowth(rect, rows, stretches) });
        if (over) throw new Refusal(over);
    }

    // The cells nothing lands on are emptied, then every cell read is written whole where it lands.
    const landed = new Set(moved.map(({ row, column }) => keyOf(...place(row, column))));
    for (const { row, column } of moved) {
        if (landed.has(keyOf(row, column))) continue;
        engine.clear(sheet, row, column);
        extras.write(row, column, {});
    }
    for (const { row, column, value, formula, given, extra } of moved) {
        const [to, at] = place(row, column);
        if (formula !== null) engine.setFormula(sheet, to, at, formula, given ? value : null);
        else if (value !== null) engine.setValue(sheet, to, at, value);
        else engine.clear(sheet, to, at);
        extras.write(to, at, extra ?? {});
    }

    const wearing = new Map<number, number>();
    bands.reorder(rect, rows, stretches, (look, kept) => {
        if (look === kept) return look;
        let worn = wearing.get(look * PAIR + kept);
        if (worn === undefined) {
            const borders = book.looks.look(kept);
            const next: CellAttrs = { ...book.looks.look(look) };
            for (const key of BORDER_KEYS) {
                if (borders[key] === undefined) delete next[key];
                else next[key] = borders[key];
            }
            worn = book.looks.intern(next);
            wearing.set(look * PAIR + kept, worn);
        }
        return worn;
    });
    for (const { id, row, column } of book.records.commentsIn(sheet, rect)) {
        const [to, at] = place(row, column);
        if (to !== row || at !== column) {
            book.records.write({ kind: 'record', sheet, type: 'comment', id, set: { row: to, column: at } });
        }
    }
    return [{ kind: 'reorder', sheet, rect, rows, order: Array.from(lands) }];
}

function keyOf(row: number, column: number): number {
    return row * GRID_COLUMNS + column;
}
