import { describe, expect, test } from 'bun:test';
import { editOf } from '../../edit/map';
import { CellKind } from '../../store/column';
import { ChangeKind, Workbook } from '../../store/workbook';
import { GRID_COLUMNS, GRID_ROWS } from '../../text/a1';
import { DIV0, NA } from '../../values/errors';
import type { Scalar } from '../../values/value';
import { oneSpan } from '../edit/support';
import type { TestCell } from './support';
import { random, source } from './support';

function sheetOf(workbook: Workbook, id = 's1') {
    const sheet = workbook.sheet(id);
    if (!sheet) throw new Error(`no sheet ${id}`);
    return sheet;
}

function read(workbook: Workbook, row: number, column: number, id = 's1'): Scalar {
    const held = sheetOf(workbook, id).columns[column];
    return held === undefined ? null : workbook.value(held, row);
}

describe('load', () => {
    test('each column is allocated once, at its own last row', () => {
        const workbook = new Workbook(
            [
                source('s1', [
                    [0, 0, 1],
                    [99, 0, 2],
                    [4, 2, 'x'],
                    [0, 3, null, '=R1C1'],
                ]),
            ],
            false,
        );
        const { columns } = sheetOf(workbook);
        expect(columns.map((column) => column.length)).toEqual([100, 0, 5, 1]);
        for (const column of columns) {
            expect(column.kind.length).toBe(column.length);
            expect(column.num.length).toBe(column.length);
            expect(column.ref.length).toBe(column.length);
            expect(column.shape.length).toBe(column.length);
        }
    });

    test('a cell reported empty sizes nothing: the columns are those of a load without it', () => {
        const content: TestCell[] = [
            [0, 0, 1],
            [4, 2, ''],
            [0, 3, null, '=R1C1'],
        ];
        const empties: TestCell[] = [
            [1048575, 0, null],
            [9, 2, null],
            [3, 1, null],
            [0, 40, null],
        ];
        const extents = (cells: TestCell[]) =>
            sheetOf(new Workbook([source('s1', cells)], false)).columns.map((column) => [
                column.length,
                column.kind.length,
            ]);
        expect(extents([...empties, ...content, ...empties])).toEqual(extents(content));
        expect(extents(content)).toEqual([
            [1, 1],
            [0, 0],
            [5, 5],
            [1, 1],
        ]);
    });
});

describe('the tables', () => {
    test('equal text is one id, and texts that differ by case share their upper id', () => {
        const workbook = new Workbook(
            [
                source('s1', [
                    [0, 0, 'Apple'],
                    [1, 0, 'APPLE'],
                    [2, 0, 'Apple'],
                    [3, 0, 'pear'],
                ]),
            ],
            false,
        );
        const { ref } = sheetOf(workbook).columns[0];
        const { strings } = workbook;
        expect(ref[0]).toBe(ref[2]);
        expect(ref[0]).not.toBe(ref[1]);
        expect(strings.upper(ref[0])).toBe(strings.upper(ref[1]));
        expect(strings.upper(ref[1])).toBe(ref[1]);
        expect(strings.upper(ref[3])).not.toBe(strings.upper(ref[0]));
        expect(strings.text(strings.upper(ref[3]))).toBe('PEAR');
    });

    test('a formula filled down is one shape', () => {
        const workbook = new Workbook(
            [
                source(
                    's1',
                    Array.from({ length: 50 }, (_, row): TestCell => [row, 1, 0, '=RC[-1]*2']),
                ),
            ],
            false,
        );
        expect(workbook.shapes.size).toBe(1);
        expect(new Set(sheetOf(workbook).columns[1].shape)).toEqual(new Set([1]));
    });
});

describe('sheet names', () => {
    test('a typed name finds the sheet of its key, under the name it has now, while it is there', () => {
        const workbook = new Workbook(
            [
                { id: 's1', name: 'Data', cells: () => undefined },
                { id: 's2', name: 'Σοφία', cells: () => undefined },
            ],
            false,
        );
        const named = (name: string) => workbook.named(name)?.id;
        expect([named('Data'), named('data'), named('DATA'), named('Dat'), named('')]).toEqual([
            's1',
            's1',
            's1',
            undefined,
            undefined,
        ]);
        expect([named('σοφία'), named('ΣΟΦΊΑ'), named('Σοφια')]).toEqual(['s2', 's2', undefined]);
        workbook.apply({ kind: ChangeKind.RenameSheet, sheet: 's1', name: 'Later' }, []);
        expect([named('Data'), named('later')]).toEqual([undefined, 's1']);
        workbook.apply({ kind: ChangeKind.RemoveSheet, sheet: 's1' }, []);
        expect([named('Later'), named('Σοφία')]).toEqual([undefined, 's2']);
    });
});

describe('writes', () => {
    test('a write past the end grows the column to its rows and an eighth, 64 rows at least', () => {
        const workbook = new Workbook([source('s1', [[9, 0, 1]])], false);
        const sheet = sheetOf(workbook);
        workbook.setValue(sheet, 10, 0, 2);
        const column = sheet.columns[0];
        expect(column.length).toBe(11);
        expect(column.kind.length).toBe(75);
        workbook.setValue(sheet, 74, 0, 3);
        expect(column.kind.length).toBe(75);
        workbook.setValue(sheet, 999, 0, 3);
        expect(column.length).toBe(1000);
        expect(column.kind.length).toBe(1125);
        workbook.setValue(sheet, 3, 4, 'far');
        expect(sheet.columns.map((held) => held.length)).toEqual([1000, 0, 0, 0, 4]);
        expect(sheet.columns[4].kind.length).toBe(68);
    });

    test('a formula counts as to be computed until it is replaced or cleared', () => {
        const workbook = new Workbook(
            [
                source('s1', [
                    [0, 0, null, '=1+1'],
                    [1, 0, 2, '=1+1'],
                ]),
            ],
            false,
        );
        const sheet = sheetOf(workbook);
        const column = sheet.columns[0];
        expect(column.pending).toBe(2);
        workbook.setValue(sheet, 1, 0, 3);
        expect(column.pending).toBe(1);
        workbook.fillFormula(sheet, 1, 0, 1, 0, '=2+2');
        expect(column.pending).toBe(2);
        workbook.setValue(sheet, 0, 0, 'typed');
        workbook.clear(sheet, 1, 0);
        expect(column.pending).toBe(0);
        expect(Array.from(column.shape)).toEqual([0, 0]);
    });

    test('a column ends at its last cell, whatever it held before', () => {
        const workbook = new Workbook(
            [
                source('s1', [
                    [2, 0, 1],
                    [5, 0, 'x'],
                    [9, 0, 3],
                    [7, 1, null, '=R1C1'],
                    [9, 1, 4],
                ]),
            ],
            false,
        );
        const sheet = sheetOf(workbook);
        const [first, second] = sheet.columns;
        workbook.clear(sheet, 5, 0);
        expect(first.length).toBe(10);
        workbook.clear(sheet, 9, 0);
        expect(first.length).toBe(3);
        workbook.clear(sheet, 9, 1);
        expect(second.length).toBe(8);
        workbook.setValue(sheet, 20, 0, 7);
        workbook.setValue(sheet, 30, 0, 8);
        sheet.editRows(editOf(false, oneSpan(25, 10), GRID_ROWS));
        expect(first.length).toBe(21);
        sheet.editRows(editOf(false, oneSpan(3, 100), GRID_ROWS));
        expect([first.length, second.length]).toEqual([3, 0]);
        sheet.editRows(editOf(true, oneSpan(1, 1), GRID_ROWS));
        expect(first.length).toBe(4);
        expect(read(workbook, 3, 0)).toBe(1);
        workbook.clear(sheet, 500, 9);
        expect(sheet.columns.length).toBe(2);
    });

    test('a column counts its errors and bumps its version on every change', () => {
        const workbook = new Workbook(
            [
                source('s1', [
                    [0, 0, NA],
                    [1, 0, 1],
                    [2, 0, DIV0],
                    [0, 1, 1],
                ]),
            ],
            false,
        );
        const sheet = sheetOf(workbook);
        const [first, second] = sheet.columns;
        expect(first.errors).toBe(2);
        expect(second.errors).toBe(0);
        const before = first.version;
        const other = second.version;
        workbook.setValue(sheet, 0, 0, 3);
        expect(first.errors).toBe(1);
        expect(first.version).toBeGreaterThan(before);
        workbook.setValue(sheet, 1, 0, NA);
        expect(first.errors).toBe(2);
        workbook.clear(sheet, 1, 0);
        workbook.clear(sheet, 2, 0);
        expect(first.errors).toBe(0);
        const after = first.version;
        workbook.fillFormula(sheet, 1, 0, 1, 0, '=1');
        expect(first.version).toBeGreaterThan(after);
        expect(second.version).toBe(other);
    });
});

// The same edits on rows of plain values: what the planes must equal after any run of inserts and deletes.
type ModelCell = { value: Scalar; formula: string };

function modelOf(workbook: Workbook, rows: number, columns: number): ModelCell[][] {
    const sheet = sheetOf(workbook);
    return Array.from({ length: rows }, (_, row) =>
        Array.from({ length: columns }, (_, column) => {
            const held = sheet.columns[column];
            const shape = held !== undefined && row < held.length ? held.shape[row] : 0;
            return {
                value: held === undefined ? null : workbook.value(held, row),
                formula: shape === 0 ? '' : workbook.shapes.shape(shape).text,
            };
        }),
    );
}

const BLANK: ModelCell = { value: null, formula: '' };

describe('rows and columns', () => {
    test('random row and column edits leave the planes equal to a slow model', () => {
        const next = random(20261111);
        const pick = (n: number) => Math.floor(next() * n);
        const cells: TestCell[] = [];
        for (let i = 0; i < 400; i += 1) {
            const kind = pick(5);
            const value = [pick(1000) / 8, `t${pick(30)}`, pick(2) === 0, NA, pick(50)][kind];
            const row = pick(60);
            const column = pick(12);
            if (cells.some((cell) => cell[0] === row && cell[1] === column)) continue;
            cells.push([row, column, value, kind === 4 ? `=R[${pick(9)}]C+${pick(4)}` : undefined]);
        }
        const workbook = new Workbook([source('s1', cells)], false);
        const sheet = sheetOf(workbook);
        const ROWS = 140;
        const COLUMNS = 30;
        const model = modelOf(workbook, ROWS, COLUMNS);
        for (let step = 0; step < 300; step += 1) {
            const count = 1 + pick(4);
            const what = pick(5);
            if (what === 0) {
                const index = pick(70);
                sheet.editRows(editOf(true, oneSpan(index, count), GRID_ROWS));
                model.splice(
                    index,
                    0,
                    ...Array.from({ length: count }, () => Array.from({ length: COLUMNS }, () => BLANK)),
                );
            } else if (what === 1) {
                const index = pick(70);
                sheet.editRows(editOf(false, oneSpan(index, count), GRID_ROWS));
                model.splice(index, count);
            } else if (what === 2) {
                const index = pick(14);
                sheet.insertColumns(editOf(true, oneSpan(index, count), GRID_COLUMNS));
                for (const row of model) row.splice(index, 0, ...Array.from({ length: count }, () => BLANK));
            } else if (what === 3) {
                const index = pick(14);
                sheet.deleteColumns(editOf(false, oneSpan(index, count), GRID_COLUMNS));
                for (const row of model) row.splice(index, count);
            } else {
                const row = pick(60);
                const column = pick(12);
                workbook.setValue(sheet, row, column, step);
                model[row][column] = { value: step, formula: '' };
            }
            const rows = model.length + 10;
            const columns = Math.max(...model.map((row) => row.length)) + 5;
            const padded = Array.from({ length: rows }, (_, r) =>
                Array.from({ length: columns }, (_, c) => model[r]?.[c] ?? BLANK),
            );
            expect(modelOf(workbook, rows, columns)).toEqual(padded);
            for (const column of sheet.columns) {
                let errors = 0;
                let pending = 0;
                for (let row = 0; row < column.kind.length; row += 1) {
                    if ((column.kind[row] & 15) === CellKind.Error) errors += 1;
                    if (column.kind[row] > 15) pending += 1;
                    if (row >= column.length) expect(column.kind[row] + column.shape[row] + column.ref[row]).toBe(0);
                }
                expect(column.errors).toBe(errors);
                expect(column.pending).toBe(pending);
            }
        }
    });

    test('a sheet holds no column past the grid, whatever empty ones an insert pushes off', () => {
        const workbook = new Workbook([source('s1', [[0, 0, 1]])], false);
        const sheet = sheetOf(workbook);
        workbook.setValue(sheet, 5, GRID_COLUMNS - 1, 7);
        workbook.clear(sheet, 5, GRID_COLUMNS - 1);
        const lists: [number, number][][] = [
            [[0, 2]],
            [
                [1, 1],
                [5, 9],
            ],
            [[1, 16_000]],
            [[GRID_COLUMNS - 1, GRID_COLUMNS - 1]],
        ];
        for (const spans of lists) {
            sheet.insertColumns(editOf(true, spans, GRID_COLUMNS));
            expect(sheet.columns.length).toBeLessThanOrEqual(GRID_COLUMNS);
        }
        expect(read(workbook, 0, 16_004)).toBe(1);
        expect(sheet.slots).toBe(1);
    });

    test('an insert bumps the version of the columns it moves, and of no other', () => {
        const workbook = new Workbook(
            [
                source('s1', [
                    [5, 0, 1],
                    [1, 1, 1],
                ]),
            ],
            false,
        );
        const sheet = sheetOf(workbook);
        const [long, short] = sheet.columns;
        const versions = [long.version, short.version];
        sheet.editRows(editOf(true, oneSpan(3, 2), GRID_ROWS));
        expect(long.version).toBeGreaterThan(versions[0]);
        expect(short.version).toBe(versions[1]);
        expect(read(workbook, 7, 0)).toBe(1);
        expect(read(workbook, 5, 0)).toBeNull();
    });

    test('one inserted row grows a loaded column by an eighth, not to twice its rows', () => {
        const capacityAfterOneRow = (rows: number) => {
            const workbook = new Workbook([source('s1', [[rows - 1, 0, 1]])], false);
            const sheet = sheetOf(workbook);
            expect(sheet.columns[0].kind.length).toBe(rows);
            sheet.editRows(editOf(true, oneSpan(0, 1), GRID_ROWS));
            expect(sheet.columns[0].length).toBe(rows + 1);
            return sheet.columns[0].kind.length;
        };
        expect(capacityAfterOneRow(100_000)).toBe(112_501);
        expect(capacityAfterOneRow(10)).toBe(75);
        expect(capacityAfterOneRow(600_000)).toBe(665_537);
    });

    test('a column never holds more rows than the grid has', () => {
        const workbook = new Workbook(
            [
                source('s1', [
                    [999_999, 0, 1],
                    [999_999, 1, 1],
                ]),
            ],
            false,
        );
        const sheet = sheetOf(workbook);
        const [inserted, written] = sheet.columns;
        workbook.setValue(sheet, 1_000_000, 1, 2);
        expect(written.kind.length).toBe(GRID_ROWS);
        sheet.editRows(editOf(true, oneSpan(0, 1), GRID_ROWS));
        expect(inserted.length).toBe(1_000_001);
        expect(inserted.kind.length).toBe(GRID_ROWS);
    });

    test('rows inserted one by one resize a column a few dozen times, not once a row', () => {
        const workbook = new Workbook([source('s1', [[0, 0, 1]])], false);
        const sheet = sheetOf(workbook);
        const column = sheet.columns[0];
        let resizes = 0;
        for (let i = 0; i < 20_000; i += 1) {
            const capacity = column.kind.length;
            sheet.editRows(editOf(true, oneSpan(0, 1), GRID_ROWS));
            if (column.kind.length !== capacity) resizes += 1;
            expect(column.kind.length).toBeLessThanOrEqual(column.length + Math.max(64, column.length >> 3));
        }
        expect(column.length).toBe(20_001);
        expect(resizes).toBe(39);
    });
});
