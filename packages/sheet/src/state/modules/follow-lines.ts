// The grid's own addresses after an edit that moved cells, by a peer or by the tab itself, such as the open cell, the
// selection and a copied range after rows were inserted. The Context names them by row and column, so without this a
// text would land on, and a paste would take, the cell that moved to the old place. The Session runs followLines in the
// version that shows the edit, before the view is laid out. A range moves as its lines do. The open cell, and the cell
// a link is written in, go with a sort or a cut-paste too. Nothing here touches the open editor's text or caret.

import type { MoveOp, Op, PlaceOp, ReorderOp, Span } from '@workspace/lib/sheets/ops';
import { covers, movedBy, shiftOf } from '@workspace/lib/sheets/rect';
import { clamp, mapValues, uniqBy } from 'es-toolkit';
import type { MovedCells } from '../../engine/book/log';
import { LineMap } from '../../engine/book/record-lines';
import type { Context } from '../context';
import type { Selection, TakenCells, TakenRange } from '../types';
import { cellSelection, focusOf } from './selection';

// Where the lines `first` to `last` of one axis stand now, or null when none is left.
type Follow = (rows: boolean, first: number, last: number) => Span | null;

// How an edit moves cells, or, for one taken back, how taking it back does.
type Places = LineMap | MoveOp | ReorderOp;

type Cell = { sheet: string; row: number; column: number };

// `asked` are the tab's own batches the worker had not answered before this message. The one exception to following
// is a place an own edit fills, a new line or the target of a cut-paste: the person asked for it where they stand, so a
// selection standing there keeps its row, or its column, from the moment the edit is sent, under a peer's lines too,
// since the edit lands on the lines it names. A cell open there stays for an asked edit only: a line a press gives back
// holds its old text.
export function followLines(ctx: Context, moved: MovedCells, asked: readonly Op[]): void {
    const takenBack = moved.takenBack.map((op) => ({ op, places: placesOf(undone(op)) }));
    const landed = moved.landed.map((op) => ({ op, places: placesOf(op) }));
    // Takes an address through all the edits, or to null when one of them leaves it no place.
    const through = <A>(address: A, by: (at: A, places: Places) => A | null): A | null => {
        let at = address;
        let from = 0;
        for (const { op, places } of takenBack) {
            const next = by(at, places);
            if (next === null) {
                // An edit that lands again does so on the places it names, so its own go on after it as they were.
                from = landed.findIndex((again) => again.op === op) + 1;
                if (from === 0) return null;
                break;
            }
            at = next;
        }
        for (const { places } of landed.slice(from)) {
            const next = by(at, places);
            if (next === null) return null;
            at = next;
        }
        return at;
    };
    const follow = (sheet: string): Follow => {
        return (rows, first, last) =>
            through<Span>([first, last], (span, places) =>
                places instanceof LineMap && places.edit.sheet === sheet && places.rows === rows
                    ? places.span(...span, 'closed')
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
    const stays = (rows: boolean) => stands !== undefined && made.some((op) => fills(op, rows, { sheet, ...stands }));
    const held: Follow = (rows, first, last) => (stays(rows) ? [first, last] : here(rows, first, last));
    // A field that picks a range takes a selection that moved for a pick. An open cell takes the selection along.
    if (isOpen || !ctx.pickingRange) ctx.selections = selectionsAfter(held, ctx.selections);
    if (isOpen) {
        const cell = through<Cell>({ sheet, row, column }, (at, places) => {
            const kept = places instanceof LineMap ? stays(places.rows) : stays(true) || stays(false);
            return kept ? at : cellAfter(at, places);
        });
        // Cut to another sheet, the cell is as gone from this one as a deleted one.
        if (cell?.sheet !== sheet) ctx.editingCellGone = true;
        else {
            ctx.editingCellPosition = [cell.row, cell.column];
            // A sort or a cut-paste takes the cell away from the selection, where its editor is drawn.
            if (held(true, row, row)?.[0] !== cell.row || held(false, column, column)?.[0] !== cell.column) {
                ctx.selections = [cellSelection(ctx, cell.row, cell.column)];
            }
        }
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
    // A drag, an open list and the link card write the cells they began on, where other cells may stand now, so they end.
    ctx.cellSelectMoving = false;
    ctx.cellSelectExtending = false;
    ctx.rowsResizing = false;
    ctx.colsResizing = false;
    ctx.validationListOpen = false;
    ctx.linkCard = undefined;
}

function placesOf(op: PlaceOp): Places {
    return op.kind === 'lines' ? new LineMap(op) : op;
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

// Whether the edit fills the cell's row, or its column: an insert of that line, or a cut-paste onto the cell.
function fills(op: Op, rows: boolean, { sheet, row, column }: Cell): boolean {
    if (op.kind === 'move') return op.toSheet === sheet && covers(movedBy(op, op.from), row, column);
    if (op.kind !== 'lines' || !op.insert || op.sheet !== sheet || op.rows !== rows) return false;
    const line = rows ? row : column;
    return op.spans.some(([first, last]) => first <= line && line <= last);
}

// Where one edit takes a cell with what it holds, or null when the cell is deleted or pasted over.
function cellAfter(cell: Cell, places: Places): Cell | null {
    const { sheet, row, column } = cell;
    if (places instanceof LineMap) {
        if (places.edit.sheet !== sheet) return cell;
        const line = places.rows ? row : column;
        const span = places.span(line, line, 'closed');
        return span && { ...cell, [places.rows ? 'row' : 'column']: span[0] };
    }
    if (places.kind === 'reorder') {
        const { rect, rows, order } = places;
        if (places.sheet !== sheet || !covers(rect, row, column)) return cell;
        return rows
            ? { ...cell, row: rect[0] + order.indexOf(row - rect[0]) }
            : { ...cell, column: rect[1] + order.indexOf(column - rect[1]) };
    }
    if (places.sheet === sheet && covers(places.from, row, column)) {
        const [down, right] = shiftOf(places);
        return { sheet: places.toSheet, row: row + down, column: column + right };
    }
    return places.toSheet === sheet && covers(movedBy(places, places.from), row, column) ? null : cell;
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
    return uniqBy(after.reverse(), ({ row, column }) => `${row}-${column}`).reverse();
}

function selectionAfter(follow: Follow, held: Selection): Selection | null {
    const range = rangeAfter(follow, held);
    if (!range) return null;
    const row_focus = lineIn(follow, true, held.row_focus ?? held.row[0], range.row);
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
