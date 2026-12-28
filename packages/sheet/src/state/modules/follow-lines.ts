// The grid's own addresses after an edit that moved cells, by a peer or by the tab itself, such as the open cell, the
// selection and a copied range after rows were inserted. The Context names them by row and column, so without this a
// text would land on, and a paste would take, the cell that moved to the old place. The Session runs followLines in the
// version that shows the edit, before the view is laid out. A range moves as its lines do. The open cell, and the cell
// a link is written in, go with a sort or a cut-paste too. Nothing here touches the open editor's text or caret.

import type { Op, PlaceOp, Span } from '@workspace/lib/sheets/ops';
import { covers, movedBy, sameRect, shiftOf } from '@workspace/lib/sheets/rect';
import { clamp, mapValues, uniqBy } from 'es-toolkit';
import type { MovedCells } from '../../engine/book/log';
import { LineMap } from '../../engine/book/record-lines';
import type { Context } from '../context';
import type { Selection, TakenCells, TakenRange } from '../types';
import { endCellDrags, reachView } from '../view';
import { grownOverMerges, rectOf } from './cell';
import { activeCell, cellSelection, focusOf, normalizeSelection } from './selection';

// Where the lines `first` to `last` of one axis stand now, or null when none is left.
type Follow = (rows: boolean, first: number, last: number) => Span | null;

type Cell = { sheet: string; row: number; column: number };

// `asked` are the tab's own batches the worker had not answered before this message. It lands them on the places
// they name, so an address on such a place stays there instead of following.
export function followLines(ctx: Context, moved: MovedCells, asked: readonly Op[]): void {
    const takenBack = moved.takenBack.map((op) => ({ op, back: undone(op) }));
    // Takes an address through all the edits, or to null when one of them leaves it no place.
    const through = <A>(address: A, by: (at: A, op: PlaceOp) => A | null): A | null => {
        let at = address;
        let from = 0;
        for (const { op, back } of takenBack) {
            const next = by(at, back);
            if (next === null) {
                // An edit that lands again does so on the places it names, so its own go on after it as they were.
                from = moved.landed.indexOf(op) + 1;
                if (from === 0) return null;
                break;
            }
            at = next;
        }
        for (const op of moved.landed.slice(from)) {
            const next = by(at, op);
            if (next === null) return null;
            at = next;
        }
        return at;
    };
    const follow = (sheet: string): Follow => {
        return (rows, first, last) =>
            through<Span>([first, last], (span, op) =>
                op.kind === 'lines' && op.sheet === sheet && op.rows === rows
                    ? new LineMap(op).span(...span, 'closed')
                    : span,
            );
    };
    const sheet = ctx.currentSheetId;
    const here = follow(sheet);
    const isOpen = ctx.editingCellPosition.length > 0;
    const [row, column] = ctx.editingCellPosition;
    const last = ctx.selections?.at(-1);
    const stands = isOpen ? { row, column } : last && focusOf(last);
    const made = isOpen || !moved.own ? asked : [...asked, ...moved.landed];
    const staysOn = (rows: boolean) => stands !== undefined && made.some((op) => names(op, rows, { sheet, ...stands }));
    const [rowStays, columnStays] = [staysOn(true), staysOn(false)];
    const held: Follow = (rows, first, last) =>
        (rows ? rowStays : columnStays) ? [first, last] : here(rows, first, last);
    // A field that picks a range takes a selection that moved for a pick. An open cell takes the selection along.
    if (isOpen || !ctx.pickingRange) ctx.selections = selectionsAfter(held, ctx.selections);
    if (isOpen) {
        const cell = through<Cell>({ sheet, row, column }, (at, op) => {
            const kept = op.kind === 'move' ? rowStays || columnStays : op.rows ? rowStays : columnStays;
            return kept ? at : cellAfter(at, op);
        });
        // Cut to another sheet, the cell is as gone from this one as a deleted one.
        if (cell?.sheet !== sheet) ctx.editingCellGone = true;
        else ctx.editingCellPosition = [cell.row, cell.column];
    }
    if (!moved.own) {
        ctx.sheetViewRecord = mapValues(ctx.sheetViewRecord, (record, id) => ({
            ...record,
            selections: selectionsAfter(follow(id), record.selections),
        }));
    }
    // The dashed frame is of the sheet on screen, whichever sheet the copy or the painter took.
    ctx.formulaRangeSelections = rangesAfter(here, ctx.formulaRangeSelections);
    const { copyState, linkTarget } = ctx;
    if (copyState) {
        const copyRange = rangesAfter(follow(copyState.dataSheetId), copyState.copyRange);
        // With no cell left to copy, a paste lands the clipboard's own table.
        if (copyRange.length === 0) ctx.copyState = undefined;
        else ctx.copyState = { ...copyState, copyRange };
    }
    ctx.painterSource = takenAfter(follow, ctx.painterSource);
    if (linkTarget) {
        const { sheetId, range } = linkTarget;
        const cell = through({ sheet: sheetId, row: range.row[0], column: range.column[0] }, cellAfter);
        ctx.linkTarget = cell
            ? { sheetId: cell.sheet, range: { row: [cell.row, cell.row], column: [cell.column, cell.column] } }
            : undefined;
    }
    const onScreen = (op: PlaceOp) => op.sheet === sheet || (op.kind === 'move' && op.toSheet === sheet);
    if (![...moved.takenBack, ...moved.landed].some(onScreen)) return;
    endCellDrags(ctx);
    ctx.linkCard = undefined;
}

// Brings the selection in line with the book as a version shows it. The open cell's editor is drawn at the selection,
// which a sort, a cut-paste or a merge taken back parts from the cell. With none open a merge that came over a part of
// a range takes the range along, or a key would work under it; whole lines grow over no merge.
export function settleSelection(ctx: Context): void {
    const [row, column] = ctx.editingCellPosition;
    if (row === undefined) {
        // A field that picks a range would take the grown one for a pick.
        if (ctx.pickingRange) return;
        const ranges = ctx.selections;
        const grown = ranges?.map((held) => {
            if (held.row_select || held.column_select) return held;
            const over = grownOverMerges(ctx, held);
            return sameRect(rectOf(held), rectOf(over)) ? held : { ...held, ...over };
        });
        if (grown?.some((range, at) => range !== ranges?.[at]))
            ctx.selections = normalizeSelection(ctx, distinct(grown));
        return;
    }
    const drawn = activeCell(ctx);
    if (drawn?.row === row && drawn.column === column) return;
    reachView(ctx, row, column);
    ctx.selections = [cellSelection(ctx, row, column)];
}

// The edit that puts every cell back where `op` took it from.
function undone(op: PlaceOp): PlaceOp {
    if (op.kind === 'lines') return { ...op, insert: !op.insert };
    if (op.kind === 'reorder') {
        const order: number[] = [];
        for (const [at, from] of op.order.entries()) order[from] = at;
        return { ...op, order };
    }
    const [toRow, toColumn] = op.from;
    return { kind: 'move', sheet: op.toSheet, from: movedBy(op, op.from), toSheet: op.sheet, toRow, toColumn };
}

// Whether the edit names the cell's row, or its column, as the place it changes: an insert of that line, or a cut-paste
// from or onto the cell.
function names(op: Op, rows: boolean, { sheet, row, column }: Cell): boolean {
    if (op.kind === 'move') {
        const onto = op.toSheet === sheet && covers(movedBy(op, op.from), row, column);
        return onto || (op.sheet === sheet && covers(op.from, row, column));
    }
    if (op.kind !== 'lines' || !op.insert || op.sheet !== sheet || op.rows !== rows) return false;
    const line = rows ? row : column;
    return op.spans.some(([first, last]) => first <= line && line <= last);
}

// Where one edit takes a cell with what it holds, or null when the cell is deleted or pasted over.
function cellAfter(cell: Cell, op: PlaceOp): Cell | null {
    const { sheet, row, column } = cell;
    if (op.kind === 'lines') {
        const rect = op.sheet === sheet ? new LineMap(op).rect([row, column, row, column], 'closed') : [row, column];
        return rect && { sheet, row: rect[0], column: rect[1] };
    }
    if (op.kind === 'reorder') {
        const { rect, rows, order } = op;
        if (op.sheet !== sheet || !covers(rect, row, column)) return cell;
        return rows
            ? { ...cell, row: rect[0] + order.indexOf(row - rect[0]) }
            : { ...cell, column: rect[1] + order.indexOf(column - rect[1]) };
    }
    if (op.sheet === sheet && covers(op.from, row, column)) {
        const [down, right] = shiftOf(op);
        return { sheet: op.toSheet, row: row + down, column: column + right };
    }
    return op.toSheet === sheet && covers(movedBy(op, op.from), row, column) ? null : cell;
}

function takenAfter(follow: (sheet: string) => Follow, held: TakenCells | undefined): TakenCells | undefined {
    const range = held && rangeAfter(follow(held.sheetId), held.range);
    return range ? { ...held, range } : undefined;
}

// With all its cells deleted the selection stays on its address, as a key needs a cursor. Of two ranges a delete left
// on the same cells the later one stays, as the last range holds the active cell.
function selectionsAfter(follow: Follow, held: Selection[] | undefined): Selection[] | undefined {
    const after = held?.flatMap((selection) => selectionAfter(follow, selection) ?? []);
    if (!after?.length) return held;
    return distinct(after);
}

// Two ranges that came on the same cells are one, or a sum counts them twice. The last keeps its focus.
function distinct(ranges: Selection[]): Selection[] {
    return uniqBy(ranges.toReversed(), (range) => rectOf(range).join()).reverse();
}

function selectionAfter(follow: Follow, held: Selection): Selection | null {
    const range = rangeAfter(follow, held);
    if (!range) return null;
    const row_focus = lineIn(follow, true, focusOf(held).row, range.row);
    const column_focus = lineIn(follow, false, held.column_focus ?? held.column[0], range.column);
    return { ...range, row_focus, column_focus };
}

function rangesAfter(follow: Follow, held: TakenRange[]): TakenRange[] {
    return held.flatMap((range) => rangeAfter(follow, range) ?? []);
}

function rangeAfter<R extends TakenRange>(follow: Follow, held: R): R | null {
    const row = linesAfter(follow, true, held.row, held.column_select);
    const column = linesAfter(follow, false, held.column, held.row_select);
    return row && column && { ...held, row, column };
}

// Whole columns keep their first row under a row edit, and never end before the row that was their last, so no value
// falls out at the end. Whole rows do the same under a column edit.
function linesAfter(follow: Follow, rows: boolean, [first, last]: number[], whole = false): number[] | null {
    const after = follow(rows, first, last);
    return whole ? [first, Math.max(last, after?.[1] ?? 0)] : after && [...after];
}

// A line that stands in `range`, or the nearest one left there when it is gone.
function lineIn(follow: Follow, rows: boolean, line: number, range: number[]): number {
    return clamp(follow(rows, line, line)?.[0] ?? line, range[0], range[1]);
}
