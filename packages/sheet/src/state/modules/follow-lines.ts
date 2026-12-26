// The grid's own addresses after rows or columns were inserted or deleted, by a peer or by the tab itself, such as the
// open cell, the selection and a copied range. The Context names them by row and column, so without this a text would
// land on, and a paste would take, the cell that moved to the old place. The Session runs followLines in the version
// that shows the moved lines, before the view is laid out. A range moves as its lines do, and nothing here touches the
// open editor's text or caret.

import type { LinesOp, Op, Span } from '@workspace/lib/sheets/ops';
import { clamp, mapValues, uniqBy } from 'es-toolkit';
import type { MovedLines } from '../../engine/book/log';
import { LineMap } from '../../engine/book/record-lines';
import type { Context } from '../context';
import type { Selection, TakenCells, TakenRange } from '../types';
import { activeCell } from './selection';

// Where the lines `first` to `last` of one axis stand now, or null when none is left.
type Follow = (rows: boolean, first: number, last: number) => Span | null;

// `asked` are the tab's own batches the worker had not answered before this message. The one exception to following
// is the line an own insert makes: the person asked for it where they stand, so a selection standing there keeps its
// row, or its column, from the moment the insert is sent, under a peer's lines too, since the insert lands on the lines
// it names. A cell open there stays for an asked insert only, whose line is empty: one a press gives back holds its old
// text.
export function followLines(ctx: Context, lines: MovedLines, asked: readonly Op[]): void {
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
    const open = ctx.editingCellPosition;
    const isOpen = open.length > 0;
    const stands = isOpen ? { row: open[0], column: open[1] } : activeCell(ctx.selections);
    const made = isOpen || !lines.own ? asked : [...asked, ...lines.landed];
    const held: Follow = (rows, first, last) =>
        onNewLine(ctx, made, rows, rows ? stands?.row : stands?.column) ? [first, last] : here(rows, first, last);
    if (isOpen) {
        const cell = cellAfter(held, open);
        if (cell) ctx.editingCellPosition = cell;
        else ctx.editingCellGone = true;
    }
    // A field that picks a range takes a selection that moved for a pick. An open cell takes the selection along, as its
    // editor is drawn there.
    if (isOpen || !ctx.pickingRange) ctx.selections = selectionsAfter(held, ctx.selections);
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
    // A drag, an open list and the link card write the cells they began on, where other cells may stand now, so they end.
    ctx.cellSelectMoving = false;
    ctx.cellSelectExtending = false;
    ctx.rowsResizing = false;
    ctx.colsResizing = false;
    ctx.validationListOpen = false;
    ctx.linkCard = undefined;
}

// Whether one of these ops inserts this row or column of the sheet on screen.
function onNewLine(ctx: Context, ops: readonly Op[], rows: boolean, line: number | undefined): boolean {
    const makes = (op: Op): op is LinesOp =>
        op.kind === 'lines' && op.insert && op.sheet === ctx.currentSheetId && op.rows === rows;
    return (
        line !== undefined &&
        ops.filter(makes).some(({ spans }) => spans.some(([first, last]) => first <= line && line <= last))
    );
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
