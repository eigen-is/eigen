// The grid's own addresses after rows or columns were inserted or deleted, by a peer or by the tab itself, such as the
// open cell, the selection and a copied range. The Context names them by row and column, so without this a text would
// land on, and a paste would take, the cell that moved to the old place. The Session runs followLines in the version
// that shows the moved lines, before the view is laid out. A range moves as its lines do, and nothing here touches the
// open editor's text or caret.

import type { Span } from '@workspace/lib/sheets/ops';
import { clamp, mapValues, uniqBy } from 'es-toolkit';
import type { MovedLines } from '../../engine/book/log';
import { LineMap } from '../../engine/book/record-lines';
import type { Context } from '../context';
import type { Selection, TakenCells, TakenRange } from '../types';

// Where the lines `first` to `last` of one axis stand now, or null when none is left.
type Follow = (rows: boolean, first: number, last: number) => Span | null;

// `stays` says that the person still stands on the cell an own edit or press was sent from, such as on the row it
// inserted: the selection then keeps its address, and so does a cell opened on it since, if it holds nothing now.
export function followLines(ctx: Context, lines: MovedLines, stays: boolean): void {
    const takenBack = lines.takenBack.map((op) => ({ op, map: new LineMap({ ...op, insert: !op.insert }) }));
    const landed = lines.landed.map((op) => ({ op, map: new LineMap(op) }));
    const follow = (sheet: string): Follow => {
        return (rows, first, last) => {
            let span: Span = [first, last];
            const moves = ({ map }: { map: LineMap }) => map.edit.sheet === sheet && map.rows === rows;
            let from = 0;
            for (const { op, map } of takenBack.filter(moves)) {
                const next = map.span(...span, 'closed');
                if (!next) {
                    // An insert that lands again does so on the rows it names, so its lines go on after it as they were.
                    from = landed.findIndex((again) => again.op === op) + 1;
                    if (from === 0) return null;
                    break;
                }
                span = next;
            }
            for (const { map } of landed.slice(from).filter(moves)) {
                const next = map.span(...span, 'closed');
                if (!next) return null;
                span = next;
            }
            return span;
        };
    };
    const here = follow(ctx.currentSheetId);
    // A field that picks a range takes a selection that moved for a pick. An open cell takes the selection along, as its
    // editor is drawn there.
    const open = ctx.editingCellPosition;
    const [row, column] = open;
    const cellMoves = open.length > 0 && (!stays || !!ctx.book.sheet(ctx.currentSheetId)?.content(row, column));
    const selectionMoves = cellMoves || (!stays && !ctx.pickingRange);
    if (cellMoves) {
        const cell = cellAfter(here, open);
        if (cell) ctx.editingCellPosition = cell;
        else ctx.editingCellGone = true;
    }
    if (selectionMoves) ctx.selections = selectionsAfter(here, ctx.selections);
    if (!lines.own) {
        ctx.sheetViewRecord = mapValues(ctx.sheetViewRecord, (record, sheet) => ({
            ...record,
            selections: selectionsAfter(follow(sheet), record.selections),
        }));
    }
    // The dashed frame is of the sheet on screen, whichever sheet the copy or the painter took.
    ctx.formulaRangeSelections = rangesAfter(here, ctx.formulaRangeSelections);
    const { copyState } = ctx;
    if (copyState) {
        const copyRange = rangesAfter(follow(copyState.dataSheetId), copyState.copyRange);
        // With no cell left to copy, a paste lands the clipboard's own table.
        if (copyRange.length === 0) ctx.copyState = undefined;
        else ctx.copyState = { ...copyState, copyRange };
    }
    ctx.painterSource = takenAfter(follow, ctx.painterSource);
    ctx.linkTarget = takenAfter(follow, ctx.linkTarget);
    if (![...lines.takenBack, ...lines.landed].some(({ sheet }) => sheet === ctx.currentSheetId)) return;
    // A drag, an open list and the link card hold a line of their own, so they end, as over other cells they would
    // write there.
    ctx.cellSelectMoving = false;
    ctx.cellSelectExtending = false;
    ctx.rowsResizing = false;
    ctx.colsResizing = false;
    ctx.validationListOpen = false;
    ctx.linkCard = undefined;
}

// The cell where it stands now, or null when it is deleted.
function cellAfter(follow: Follow, [row, column]: number[]): number[] | null {
    const rows = follow(true, row, row);
    const columns = follow(false, column, column);
    return rows && columns && [rows[0], columns[0]];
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
