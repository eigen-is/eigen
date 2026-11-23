import type { Column } from '../../store/column';
import { SETTLED } from '../../store/column';
import type { Literal, SheetSource } from '../../store/workbook';

export type TestCell = readonly [row: number, column: number, value: Literal | null, formula?: string];

export function source(id: string, cells: readonly TestCell[]): SheetSource {
    return {
        id,
        name: id,
        cells: (cell) => {
            for (const [row, column, value, formula] of cells) cell(row, column, value, formula ?? null);
        },
    };
}

// A small seeded generator, so a failing run can be repeated.
export function random(seed: number): () => number {
    let state = seed;
    return () => {
        state = (state * 1664525 + 1013904223) >>> 0;
        return state / 4294967296;
    };
}

// What is wrong with the spans a column keeps its pending rows in, or null: each span holds a row, they stand in row
// order with a row between two, and every pending row is in one.
export function spanFault(column: Column): string | null {
    const flagged = column['flagged'];
    const { kind, length } = column;
    for (let i = 0; i < flagged.length; i += 2) {
        if (flagged[i] >= flagged[i + 1] || (i > 0 && flagged[i] <= flagged[i - 1])) return `the spans ${flagged}`;
    }
    let at = 0;
    for (let row = 0; row < length; row += 1) {
        if (kind[row] <= SETTLED) continue;
        while (at < flagged.length && flagged[at + 1] <= row) at += 2;
        if (at === flagged.length || flagged[at] > row) return `row ${row} is pending outside the spans ${flagged}`;
    }
    return null;
}
