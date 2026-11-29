import { describe, expect, test } from 'bun:test';
import { FUNCTIONS } from '../../functions/library';
import { Recalc } from '../../recalc/recalc';
import { Column } from '../../store/column';
import type { CellSink, Literal } from '../../store/workbook';
import { Workbook } from '../../store/workbook';

// What a pending cell near the rows a formula reads costs, as a count: how often a recalc reads a flag of one column,
// counted by a stand-in for the column's `kind` plane. A clock would not tell a walk of the rows from none.

const ROWS = 2000;
const LOOKUPS = 50;
// Ten times the largest bound below: a walk that keeps reading fails here at once, not at the test's timeout.
const MOST_READS = 10 * 24 * ROWS;

// The flag reads of column `counted` in the passes of `cap` after C5 is written, which every formula reads. The
// first pass counts against the most reads too.
function flagReads(cells: (cell: CellSink) => void, counted: number, cap: number, expected: Literal): number {
    const workbook = new Workbook([{ id: 's1', name: 's1', cells }], false);
    const recalc = new Recalc(workbook, FUNCTIONS, 0, 0, false);
    const sheet = workbook.sheets[0];
    const column = sheet.columns[counted];
    const real = column.kind;
    let reads = 0;
    column.kind = new Proxy(real, {
        get(target, key) {
            if (typeof key === 'string' && key.charCodeAt(0) < 58) reads += 1;
            if (reads > MOST_READS) throw new Error(`more than ${MOST_READS} flag reads`);
            const value = Reflect.get(target, key, target);
            return typeof value === 'function' ? value.bind(target) : value;
        },
        set: (target, key, value) => Reflect.set(target, key, value, target),
    });
    // A walk that keeps going round the spans reads no flag: the reads of the spans have the same most.
    let spanReads = 0;
    Reflect.set(
        column,
        'flagged',
        new Proxy(column['flagged'], {
            get(target, key) {
                spanReads += 1;
                if (spanReads > MOST_READS) throw new Error(`more than ${MOST_READS} span reads`);
                return Reflect.get(target, key, target);
            },
        }),
    );
    recalc.pass(Number.POSITIVE_INFINITY, null);
    reads = 0;
    recalc.setValue(sheet, 4, 2, 2);
    while (recalc.pass(cap, null).stopped) {}
    column.kind = real;
    expect(workbook.value(sheet.columns[1], 0)).toBe(expected);
    return reads;
}

// Keys in A2 down, lookups into them in B that read C5, and a total of the lookups in row 1 of `totalColumn`.
function keysUnderTotal(totalColumn: number, below: boolean): (cell: CellSink) => void {
    return (cell) => {
        for (let row = 1; row <= ROWS; row += 1) cell(row, 0, row, null);
        for (let row = 0; row < LOOKUPS; row += 1) {
            cell(row, 1, null, `=MATCH(ROW()*7,R2C1:R${ROWS + 1}C1,0)+R5C3`);
        }
        cell(0, totalColumn, null, `=SUM(R1C2:R${LOOKUPS}C2)`);
        if (below) cell(ROWS + 1, 0, null, '=R5C3*2');
        cell(4, 2, 1, null);
    };
}

// Formulas in D2 down that read C5, lookups into them in B, and a total of the lookups under the formulas.
function formulasOverTotal(cell: CellSink): void {
    for (let row = 1; row <= ROWS; row += 1) cell(row, 3, null, '=R5C3+ROW()');
    for (let row = 0; row < LOOKUPS; row += 1) cell(row, 1, null, `=MATCH(ROW()*7+2,R2C4:R${ROWS + 1}C4,0)+R5C3`);
    cell(ROWS + 1, 3, null, `=SUM(R1C2:R${LOOKUPS}C2)`);
    cell(4, 2, 1, null);
}

test('a formula above the rows another reads is on no loop with a cell that reads it', () => {
    const cells = (cell: CellSink) => {
        for (let row = 1; row < 10; row += 1) cell(row, 1, row, null);
        cell(0, 0, null, '=SUM(R2C2:R10C2)');
        cell(0, 1, null, '=RC[-1]+1');
    };
    const workbook = new Workbook([{ id: 's1', name: 's1', cells }], false);
    const { loops } = new Recalc(workbook, FUNCTIONS, 0, 0, false).pass(Number.POSITIVE_INFINITY, null);
    const [total, reader] = workbook.sheets[0].columns;
    expect([loops, workbook.value(total, 0), workbook.value(reader, 0)]).toEqual([[], 45, 46]);
});

describe('a pending cell near the rows a formula reads costs no walk of those rows', () => {
    const beside = flagReads(keysUnderTotal(4, false), 0, Number.POSITIVE_INFINITY, 9);

    test('a total above its data', () => {
        const above = flagReads(keysUnderTotal(0, false), 0, Number.POSITIVE_INFINITY, 9);
        console.log(JSON.stringify({ beside, above }));
        expect(above).toBeLessThan(beside + ROWS + 8 * LOOKUPS);
    });

    test('a total above its data and a formula under it, the pass going from the one to the other', () => {
        const ends = flagReads(keysUnderTotal(0, true), 0, Number.POSITIVE_INFINITY, 9);
        expect(ends).toBeLessThan(beside + ROWS + 8 * LOOKUPS);
    });

    test('a column of pending formulas over a pending total, in one pass and in passes of 16 and of 1', () => {
        const reads = [Number.POSITIVE_INFINITY, 16, 1].map((cap) => flagReads(formulasOverTotal, 3, cap, 8));
        console.log(JSON.stringify({ reads }));
        expect(reads[0]).toBeLessThan(16 * ROWS);
        expect(reads[1]).toBeLessThan(reads[0] + 2 * ROWS);
        expect(reads[2]).toBeLessThan(reads[0] + 8 * ROWS);
    });
});

test('a pass through a column whose every other row is pending asks for the next pending row once a span', () => {
    const cells = (cell: CellSink) => {
        cell(4, 2, 1, null);
        for (let row = 0; row < ROWS; row += 2) cell(row, 1, null, '=R5C3*2');
    };
    const workbook = new Workbook([{ id: 's1', name: 's1', cells }], false);
    const recalc = new Recalc(workbook, FUNCTIONS, 0, 0, false);
    const sheet = workbook.sheets[0];
    recalc.pass(Number.POSITIVE_INFINITY, null);
    recalc.setValue(sheet, 4, 2, 2);
    const pendingFrom = Column.prototype.pendingFrom;
    let asks = 0;
    Column.prototype.pendingFrom = function counting(this: Column, from: number, end: number) {
        asks += 1;
        return pendingFrom.call(this, from, end);
    };
    try {
        recalc.pass(Number.POSITIVE_INFINITY, null);
    } finally {
        Column.prototype.pendingFrom = pendingFrom;
    }
    expect(workbook.value(sheet.columns[1], ROWS - 2)).toBe(4);
    expect(asks).toBeLessThan(ROWS / 8);
});
