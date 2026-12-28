// Turns a grid into what a sheet's content holds: its cells in runs down each column, its looks listed once, and per
// band of columns the runs of rows that wear each look. Every reader's grid goes through it.

import { REFERENCE_COLUMN_COUNT, REFERENCE_ROW_COUNT } from '@workspace/lib/sheets';
import type { CellAttrs, CellRun, SheetContent, Span } from '@workspace/lib/sheets/ops';
import { pushCell, runCell } from '@workspace/lib/sheets/ops';
import type { OutputBudget } from './book';
import type { Grid, GridCell, Look } from './grid';

// The grid's places in column order, its cells in runs and each look listed once per sheet, over the column looks and
// the spans that cross them. The work is each span times the column cuts under it, which are charged as cells.
export function cellsAndBands(
    grid: Grid,
    columnLooks: readonly [Span, Look][],
    plain: Look,
    charge: OutputBudget['charge'],
    texts: Map<string, number>,
): Pick<SheetContent, 'cells' | 'looks' | 'bands'> {
    const byColumn = new Map<number, GridCell[]>();
    for (const place of grid.cells) {
        const column = byColumn.get(place.column);
        if (column) column.push(place);
        else byColumn.set(place.column, [place]);
    }
    const cells: CellRun[] = [];
    const looks: CellAttrs[] = [];
    // A look is interned by its keys once per format: two formats of one look wear one id.
    const ids = new Map<Look, number>();
    const byKeys = new Map<string, number>();
    const lookId = (look: Look) => {
        let id = ids.get(look);
        if (id === undefined) {
            const keys = JSON.stringify(look.attrs);
            id = keys === '{}' ? 0 : (byKeys.get(keys) ?? looks.push(look.attrs));
            byKeys.set(keys, id);
            ids.set(look, id);
        }
        return id;
    };
    // The looks over the columns' own, neighbouring rows of one look joined.
    const spans: { top: number; bottom: number; columns: Span; id: number }[] = [];
    for (const { rows, columns, look } of grid.looks) {
        const id = lookId(look);
        const previous = spans.at(-1);
        const joins = previous?.bottom === rows[0] - 1 && previous.id === id;
        if (joins && previous.columns[0] === columns[0] && previous.columns[1] === columns[1])
            [, previous.bottom] = rows;
        else spans.push({ top: rows[0], bottom: rows[1], columns, id });
    }
    const edges = new Set([0]);
    for (const [[first, last]] of columnLooks) edges.add(first).add(last + 1);
    for (const { columns } of spans) edges.add(columns[0]).add(columns[1] + 1);
    for (const column of byColumn.keys()) edges.add(column).add(column + 1);
    const cuts = [...edges].filter((cut) => cut < REFERENCE_COLUMN_COUNT).sort((a, b) => a - b);
    // The spans over the columns from each cut to the next, in row order.
    const over = cuts.map((): typeof spans => []);
    const indexOf = new Map(cuts.map((cut, index) => [cut, index]));
    for (const span of spans) {
        for (let index = indexOf.get(span.columns[0]) ?? 0; cuts[index] <= span.columns[1]; index += 1) {
            charge(1, 0);
            over[index].push(span);
        }
    }
    const bands: number[] = [];
    // The runs of the last band, which go on until a band of other runs: the grid starts plain.
    let previous: number[] = [];
    let at = 0;
    for (const [cut, first] of cuts.entries()) {
        while (at < columnLooks.length && columnLooks[at][0][1] < first) at += 1;
        const columnId = lookId(at < columnLooks.length && columnLooks[at][0][0] <= first ? columnLooks[at][1] : plain);
        // What the column wears below its cells, from row 0: its own look, crossed by the spans'.
        const below = [0, columnId];
        const lay = (row: number, id: number) => {
            if (below[below.length - 1] !== id) below.push(row, id);
        };
        for (const [index, { top, bottom, id }] of over[cut].entries()) {
            lay(top, id);
            if (bottom + 1 < REFERENCE_ROW_COUNT && over[cut][index + 1]?.top !== bottom + 1) lay(bottom + 1, columnId);
        }
        const runs: number[] = [];
        const push = (row: number, id: number) => {
            if (runs.length === 0 ? id !== 0 : runs[runs.length - 1] !== id) runs.push(row, id);
        };
        // The runs below over the rows from `from` up to `to`.
        let b = 0;
        const fill = (from: number, to: number) => {
            if (from >= to) return;
            while (b + 2 < below.length && below[b + 2] <= from) b += 2;
            push(from, below[b + 1]);
            for (let pair = b + 2; pair < below.length && below[pair] < to; pair += 2)
                push(below[pair], below[pair + 1]);
        };
        let next = 0;
        for (const { row, look, cell } of (byColumn.get(first) ?? []).sort((x, y) => x.row - y.row)) {
            fill(next, row);
            push(row, lookId(look));
            next = row + 1;
            if (cell) pushCell(cells, row, first, runCell(cell, texts));
        }
        fill(next, REFERENCE_ROW_COUNT);
        if (runs.length === previous.length && runs.every((value, index) => value === previous[index])) continue;
        bands.push(first, runs.length / 2);
        for (const value of runs) bands.push(value);
        previous = runs;
    }
    return { cells, looks, bands };
}
