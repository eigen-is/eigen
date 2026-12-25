// The grid's own addresses after rows or columns were inserted or deleted, by a peer or by the tab itself, such as the
// open cell, the selection and a copied range. The Context names them by row and column, so without this a text would
// land on, and a paste would take, the cell that moved to the old place. The Session runs followLines in the version
// that shows the moved lines, before the view is laid out. A range moves as its lines do, and nothing here touches the
// open editor's text or caret.

import type { Span } from '@workspace/lib/sheets/ops';
import { clamp } from 'es-toolkit';
import type { MovedLines } from '../../engine/book/log';
import { LineMap } from '../../engine/book/record-lines';
import type { Context } from '../context';
import type { Selection, TakenCells, TakenRange } from '../types';

// Where the lines `first` to `last` of one axis stand now, or null when none is left.
type Follow = (rows: boolean, first: number, last: number) => Span | null;

export function followLines(ctx: Context, lines: MovedLines): void {
    const steps = lines.steps.map(({ op, again }) => ({ map: new LineMap(op), again }));
    const follow = (sheet: string): Follow => {
        return (rows, first, last) => {
            let span: Span = [first, last];
            for (let at = 0; at < steps.length; at += 1) {
                const { map, again } = steps[at];
                if (map.edit.sheet !== sheet || map.rows !== rows) continue;
                const next = map.span(...span, 'closed');
                if (next) span = next;
                // An insert taken back lands again on the rows it names, so its lines go on from there as they were.
                else if (again !== undefined) at = again;
                else return null;
            }
            return span;
        };
    };
    const here = follow(ctx.currentSheetId);
    // After an own line edit the selection stays, such as on the new row, and so does a cell opened on it since. After
    // an undo it stays too, unless a cell is open, whose editor is drawn at the selection. A field that picks a range
    // takes a selection that moved for a pick.
    const peers = lines.by === 'peer';
    const cellMoves = ctx.editingCellPosition.length > 0 && lines.by !== 'edit';
    const selectionMoves = cellMoves || (peers && !ctx.pickingRange);
    if (cellMoves) {
        const cell = cellAfter(here, ctx.editingCellPosition);
        if (cell) ctx.editingCellPosition = cell;
        else ctx.editingCellGone = true;
    }
    if (selectionMoves) ctx.selections = selectionsAfter(here, ctx.selections);
    for (const [sheet, record] of peers ? Object.entries(ctx.sheetViewRecord) : []) {
        const selections = selectionsAfter(follow(sheet), record.selections);
        if (selections === record.selections) continue;
        ctx.sheetViewRecord = { ...ctx.sheetViewRecord, [sheet]: { ...record, selections } };
    }
    // The dashed frame is of the sheet on screen, whichever sheet the copy or the painter took.
    ctx.formulaRangeSelections = rangesAfter(here, ctx.formulaRangeSelections);
    const { copyState, linkCard } = ctx;
    if (copyState) {
        const copyRange = rangesAfter(follow(copyState.dataSheetId), copyState.copyRange);
        // With no cell left to copy, a paste lands the clipboard's own table.
        if (copyRange.length === 0) ctx.copyState = undefined;
        else if (copyRange !== copyState.copyRange) ctx.copyState = { ...copyState, copyRange };
    }
    ctx.painterSource = takenAfter(follow, ctx.painterSource);
    ctx.linkTarget = takenAfter(follow, ctx.linkTarget);
    if (linkCard) {
        const cell = [linkCard.r, linkCard.c];
        // The card shows what its cell held, so it closes, and the next hover shows it where the cell stands.
        if (cellAfter(follow(linkCard.sheetId), cell) !== cell) ctx.linkCard = undefined;
    }
    const dragged = ctx.selections?.at(-1);
    if (ctx.cellSelectMoving && selectionMoves && dragged) {
        const [row, column] = ctx.cellSelectMoveIndex;
        ctx.cellSelectMoveIndex = [lineIn(here, true, row, dragged.row), lineIn(here, false, column, dragged.column)];
    }
    const [y, row] = ctx.rowsResizeStart;
    if (ctx.rowsResizing) ctx.rowsResizeStart = [y, here(true, row, row)?.[0] ?? row];
    const [x, column] = ctx.colsResizeStart;
    if (ctx.colsResizing) ctx.colsResizeStart = [x, here(false, column, column)?.[0] ?? column];
}

// The cell itself where it stays, or null when it is deleted.
function cellAfter(follow: Follow, held: number[]): number[] | null {
    const [row, column] = held;
    const [atRow, atColumn] = [follow(true, row, row), follow(false, column, column)];
    if (!atRow || !atColumn) return null;
    return atRow[0] === row && atColumn[0] === column ? held : [atRow[0], atColumn[0]];
}

function takenAfter(follow: (sheet: string) => Follow, held: TakenCells | undefined): TakenCells | undefined {
    const range = held && rangeAfter(follow(held.sheetId), held.range);
    if (!range) return undefined;
    return range === held.range ? held : { ...held, range };
}

// With all its cells deleted the selection stays on its address, as a key needs a cursor.
function selectionsAfter(follow: Follow, held: Selection[] | undefined): Selection[] | undefined {
    const after = held?.flatMap((selection) => selectionAfter(follow, selection) ?? []);
    const same = !after?.length || (after.length === held?.length && after.every((next, at) => next === held[at]));
    return same ? held : after;
}

function selectionAfter(follow: Follow, held: Selection): Selection | null {
    const range = rangeAfter(follow, held);
    if (!range) return null;
    const row_focus = lineIn(follow, true, held.row_focus ?? held.row[0], range.row);
    const column_focus = lineIn(follow, false, held.column_focus ?? held.column[0], range.column);
    const same = range === held && row_focus === held.row_focus && column_focus === held.column_focus;
    return same ? held : { ...range, row_focus, column_focus };
}

function rangesAfter(follow: Follow, held: TakenRange[]): TakenRange[] {
    const after = held.flatMap((range) => rangeAfter(follow, range) ?? []);
    return after.length === held.length && after.every((next, at) => next === held[at]) ? held : after;
}

function rangeAfter<R extends TakenRange>(follow: Follow, held: R): R | null {
    const row = (held.column_select ? wholeAfter : linesAfter)(follow, true, held.row);
    const column = (held.row_select ? wholeAfter : linesAfter)(follow, false, held.column);
    if (!row || !column) return null;
    return row === held.row && column === held.column ? held : { ...held, row, column };
}

// Whole columns keep their first row under a row edit, and never end before the row that was their last, so no value
// falls out at the end. Whole rows do the same under a column edit.
function wholeAfter(follow: Follow, rows: boolean, held: number[]): number[] {
    const end = Math.max(held[1], linesAfter(follow, rows, held)?.[1] ?? 0);
    return end === held[1] ? held : [held[0], end];
}

// Each end follows its own line, as a replay can move the one and not the other; with an end gone, what is left.
function linesAfter(follow: Follow, rows: boolean, held: number[]): number[] | null {
    const [first, last] = held;
    const from = follow(rows, first, first);
    const to = follow(rows, last, last);
    const after = from && to && from[0] <= to[0] ? [from[0], to[0]] : follow(rows, first, last);
    if (!after) return null;
    const [start, end] = after;
    return start === first && end === last ? held : [start, end];
}

// A line that stands in `range`, or the nearest one left there when it is gone.
function lineIn(follow: Follow, rows: boolean, line: number, range: number[]): number {
    return clamp(follow(rows, line, line)?.[0] ?? line, range[0], range[1]);
}
