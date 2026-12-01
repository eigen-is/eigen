// The engine as a host holds it: one workbook loaded from a description of its sheets, which the host writes,
// edits, clocks and recalcs, and reads, such as a cell's value, a walk of a sheet or a formula compiled to be asked
// at cells it is not in. A sheet is named by its id and a cell by its row and column from 0. It changes the store
// only through the recalc. What a host can get wrong, such as a cell off the grid, is checked here once, so a call
// that throws leaves the workbook as it was, but for an add of several sheets, which hands back the ones it took.

import type { Move } from '../edit/move';
import type { LineEdit } from '../edit/transform';
import { sheetEdit } from '../edit/transform';
import { Fact } from '../eval/facts';
import { FUNCTIONS } from '../functions/library';
import { CellKind, KIND_MASK, SETTLED } from '../store/column';
import type { Sheet } from '../store/sheet';
import type { CellSink, Literal, SheetSource } from '../store/workbook';
import { admit, admitRows, ChangeKind, Workbook } from '../store/workbook';
import { GRID_COLUMNS, GRID_ROWS, isLine } from '../text/a1';
import { sheetNameKey } from '../text/sheet-name';
import type { Scalar } from '../values/value';
import { EditRefusal } from './edit-plan';
import type { EditResult, RecalcResult } from './recalc';
import { Recalc } from './recalc';
import type { Telling } from './telling';

// Copies of some rows of a column, which a host may hand to another thread: `num` holds a number, and in its place a
// text's id, an error's code or 1 for TRUE. `length` is the rows the column holds, whatever rows were copied.
export type Given = { kind: Uint8Array; num: Float64Array; shape: Int32Array; length: number };

export class Engine {
    private readonly workbook: Pick<
        Workbook,
        'known' | 'value' | 'shapes' | 'strings' | 'error' | 'checkId' | 'checkName' | 'slots' | 'hostText'
    >;
    private readonly calc: Recalc;

    // A load, with the clock its values were computed with and whether a full pass computed them all, as `settled`
    // says of a walk: then a formula with no value is a blank result, and else every formula is to be computed.
    public constructor(sheets: readonly SheetSource[], now: number, seed: number, computed: boolean) {
        clocked(now, seed);
        const workbook = new Workbook(sheets, computed);
        this.workbook = workbook;
        this.calc = new Recalc(workbook, FUNCTIONS, now, seed, computed);
    }

    // The clock of a batch of edits, once per batch: its author's time as a serial and a whole number its draws are
    // made of. The next recalc computes every formula that reads the clock or draws again, whatever was written.
    public setClock(now: number, seed: number): void {
        clocked(now, seed);
        this.calc.setClock(now, seed);
    }

    // The rows SUBTOTAL and AGGREGATE leave out: those hidden by hand and those a filter left out, each list whole,
    // as sorted pairs of a first and a last row. No edit moves one, so a host says them again before the next recalc.
    public setRowsOut(sheet: string, hidden: readonly number[], filtered: readonly number[]): void {
        const found = this.workbook.known(sheet);
        admitRows(hidden);
        admitRows(filtered);
        this.calc.setRowsOut(found, hidden, filtered);
    }

    public setValue(sheet: string, row: number, column: number, value: Literal): void {
        this.calc.setValue(this.cell(sheet, row, column, value), row, column, value);
    }

    // The formula in its stored text, with no value until a recalc computes it. One this build cannot evaluate holds
    // `given` at once, as an import or a paste brings it, and #REF! with none; any other ignores `given`.
    public setFormula(sheet: string, row: number, column: number, text: string, given: Literal | null = null): void {
        this.calc.fillFormula(this.cell(sheet, row, column, given), row, column, row, column, text, given);
    }

    // One stored text in every cell of a block, as a fill writes it and as undo puts a rewritten block back.
    public fillFormula(
        sheet: string,
        top: number,
        left: number,
        bottom: number,
        right: number,
        text: string,
        given: Literal | null = null,
    ): void {
        this.cell(sheet, bottom, right, given);
        if (top > bottom || left > right) throw new RangeError(`No block from ${top},${left} to ${bottom},${right}`);
        this.calc.fillFormula(this.cell(sheet, top, left), top, left, bottom, right, text, given);
    }

    public clear(sheet: string, row: number, column: number): void {
        this.calc.clear(this.cell(sheet, row, column), row, column);
    }

    // Inserts or deletes rows or columns: every formula keeps naming the cells it named. An insert that would
    // push a cell that holds a value or a formula past the last line of the grid is refused.
    public editLines(edit: LineEdit): EditResult {
        const sheet = this.workbook.known(edit.sheet);
        const lines = edit.rows ? GRID_ROWS : GRID_COLUMNS;
        // A span starts past the line after the one before it, so the spans ascend and no two touch.
        let free = 0;
        for (const [first, last] of edit.spans) {
            if (!isLine(first, lines) || !isLine(last, lines) || first < free || last < first)
                throw new RangeError(`No lines ${first}:${last}`);
            free = last + 2;
        }
        if (free === 0) throw new RangeError('No lines');
        const lined = sheetEdit(edit);
        if (edit.insert && sheet.pushesOff(lined)) throw new EditRefusal('grid-end');
        return this.calc.edit({ kind: ChangeKind.Lines, edit: lined });
    }

    // Moves a block of cells, as a cut and paste does, over whatever it lands on. The whole block lies on the
    // grid, where it is and where it goes.
    public moveCells(move: Move): EditResult {
        const { row, column, rows, columns, toRow, toColumn } = move;
        counted(rows);
        counted(columns);
        this.cell(move.fromSheet, row, column);
        this.cell(move.fromSheet, row + rows - 1, column + columns - 1);
        this.cell(move.toSheet, toRow, toColumn);
        this.cell(move.toSheet, toRow + rows - 1, toColumn + columns - 1);
        return this.calc.edit({ kind: ChangeKind.Move, move });
    }

    // Adds sheets at places among the tabs from `place`, from 0, read and held as a load that is not computed takes
    // them, so a formula of one that reads another keeps the value it came with. Each sheet's result, the formulas
    // typed with its name, is pushed to `results` as it lands: a refusal of a later sheet leaves the ones before it,
    // which the host takes back with their results.
    public addSheets(sources: readonly SheetSource[], place: number, results: EditResult[]): void {
        const ids = new Set<string>();
        const names = new Set<string>();
        for (const { id, name } of sources) {
            this.workbook.checkId(id);
            this.workbook.checkName(name, null);
            if (ids.has(id) || names.has(sheetNameKey(name))) throw new Error(`Sheet ${id} is listed twice`);
            ids.add(id);
            names.add(sheetNameKey(name));
        }
        this.calc.addSheets(sources, place, results);
    }

    // A formula that names the sheet keeps naming it, reads #REF!, and reads it again when the id comes back.
    public removeSheet(sheet: string): void {
        this.workbook.known(sheet);
        this.calc.edit({ kind: ChangeKind.RemoveSheet, sheet });
    }

    public renameSheet(sheet: string, name: string): EditResult {
        this.workbook.checkName(name, this.workbook.known(sheet));
        return this.calc.edit({ kind: ChangeKind.RenameSheet, sheet, name });
    }

    public moveSheet(sheet: string, place: number): void {
        this.workbook.known(sheet);
        this.calc.edit({ kind: ChangeKind.MoveSheet, sheet, place });
    }

    // Computes the formulas the writes and edits since the last recalc reach, and what a load left to compute. Once
    // `halt` says so the pass stops, inside a formula too, and the next one goes on: `settled` tells whether it did.
    public recalc(halt: (() => boolean) | null = null): RecalcResult {
        return this.calc.pass(halt);
    }

    // The rows `top` to `bottom` of a column as copies, cut at the column's end, for a copy of the values kept
    // elsewhere. `telling` takes the text behind each text id, shape id and error code the copies name.
    public give(sheet: string, column: number, top: number, bottom: number, telling: Telling): Given {
        const cells = this.workbook.known(sheet).columns[column];
        const length = cells?.length ?? 0;
        const end = Math.max(top, Math.min(bottom + 1, length));
        if (cells === undefined || end === top) {
            return { kind: new Uint8Array(0), num: new Float64Array(0), shape: new Int32Array(0), length };
        }
        const kind = cells.kind.slice(top, end);
        const num = cells.num.slice(top, end);
        const shape = cells.shape.slice(top, end);
        const { ref } = cells;
        const { strings, shapes } = this.workbook;
        // Most rows of a column share the shape of the row before.
        let last = 0;
        for (let at = 0; at < kind.length; at += 1) {
            const held = kind[at] & KIND_MASK;
            if (held > CellKind.Number) {
                const id = ref[top + at];
                num[at] = id;
                if (held === CellKind.Text) telling.text(id, strings.text(id));
                else if (held === CellKind.Error) telling.error(id, this.workbook.error(id).text);
            }
            const id = shape[at];
            if (id > 0 && id !== last) {
                last = id;
                telling.shape(id, shapes.shape(id).text, (this.calc.factsOf(id) & Fact.Kept) !== 0);
            }
        }
        return { kind, num, shape, length };
    }

    // Whether every value is what a full pass computed: nothing written, edited, clocked or hidden since the last
    // pass, and nothing it left. Only then may a walk be loaded as computed, with the rows the sheets then left out.
    public settled(): boolean {
        return this.calc.settled();
    }

    // The value a cell holds. For a formula that is the last one a recalc computed.
    public valueOf(sheet: string, row: number, column: number): Scalar {
        const cells = this.workbook.known(sheet).columns[column];
        return cells === undefined ? null : this.workbook.value(cells, row);
    }

    // A formula's stored text compiled once to be asked at cells of a sheet: an ask is its value as if it sat in the
    // cell, against the values held now, and stores nothing. A name no sheet had reads the sheet that has it then.
    public compile(sheet: string, text: string): (row: number, column: number) => Scalar {
        this.workbook.known(sheet);
        const asked = this.calc.compile(text);
        return (row, column) => asked(this.cell(sheet, row, column), row, column);
    }

    // The stored text of the formula a cell holds, or null.
    public formulaOf(sheet: string, row: number, column: number): string | null {
        const shape = this.shapeAt(sheet, row, column);
        return shape > 0 ? this.workbook.shapes.shape(shape).text : null;
    }

    // Whether a cell holds a formula this build cannot evaluate, whose value is therefore given with it.
    public isGiven(sheet: string, row: number, column: number): boolean {
        const shape = this.shapeAt(sheet, row, column);
        return shape > 0 && (this.calc.factsOf(shape) & Fact.Kept) !== 0;
    }

    // Reports the cells of a block that hold a value or a formula, a column at a time and down its rows, as a load
    // takes them. The sink must not write to the engine: after a write, what the walk reports is not defined. A formula
    // that uses a function or a name this build lacks and is still to compute comes with no value, so a load does not
    // keep the old.
    public cells(
        sheet: string,
        cell: CellSink,
        top = 0,
        left = 0,
        bottom = GRID_ROWS - 1,
        right = GRID_COLUMNS - 1,
    ): void {
        const { workbook } = this;
        const { columns } = workbook.known(sheet);
        if (!isLine(top, GRID_ROWS) || !isLine(left, GRID_COLUMNS)) return;
        const last = Math.min(right, columns.length - 1);
        for (let c = left; c <= last; c += 1) {
            const column = columns[c];
            const { kind, shape, pending } = column;
            const end = Math.min(bottom + 1, column.length);
            for (let row = top; row < end; row += 1) {
                const id = shape[row];
                if (kind[row] === 0 && id === 0) continue;
                const stale = pending > 0 && kind[row] > SETTLED && (this.calc.factsOf(id) & Fact.Lacking) !== 0;
                const text = id > 0 ? workbook.shapes.shape(id).text : null;
                cell(row, c, stale ? null : workbook.value(column, row), text);
            }
        }
    }

    // The first row from `row` to `last` where a column holds a value or a formula, or -1.
    public nextCell(sheet: string, column: number, row: number, last: number): number {
        const cells = this.workbook.known(sheet).columns[column];
        if (cells === undefined || !isLine(row, GRID_ROWS)) return -1;
        const { kind, shape, length } = cells;
        const end = Math.min(last + 1, length);
        for (let at = row; at < end; at += 1) {
            if (kind[at] !== 0 || shape[at] !== 0) return at;
        }
        return -1;
    }

    // The last row from `first` up to `row` where a column holds a value or a formula, or -1.
    public lastCell(sheet: string, column: number, row: number, first: number): number {
        const cells = this.workbook.known(sheet).columns[column];
        if (cells === undefined) return -1;
        const { kind, shape, length } = cells;
        const end = Math.max(first, 0);
        for (let at = Math.min(row, length - 1); at >= end; at -= 1) {
            if (kind[at] !== 0 || shape[at] !== 0) return at;
        }
        return -1;
    }

    // The first column from `column` toward `last`, to either side, where a row holds a value or a formula, or -1:
    // nextCell's walk along a row, or lastCell's when `last` lies before `column`.
    public nextInRow(sheet: string, row: number, column: number, last: number): number {
        const { columns } = this.workbook.known(sheet);
        if (!isLine(row, GRID_ROWS)) return -1;
        const step = last < column ? -1 : 1;
        const from = step > 0 ? Math.max(column, 0) : Math.min(column, columns.length - 1);
        const end = step > 0 ? Math.min(last, columns.length - 1) : Math.max(last, 0);
        for (let at = from; (end - at) * step >= 0; at += step) {
            const cells = columns[at];
            if (row < cells.length && (cells.kind[row] !== 0 || cells.shape[row] !== 0)) return at;
        }
        return -1;
    }

    // The rows a column holds: one past its last cell that holds a value or a formula.
    public columnLength(sheet: string, column: number): number {
        return this.workbook.known(sheet).columns[column]?.length ?? 0;
    }

    // The last row and the last column that hold a value or a formula, or -1 on an empty sheet.
    public lastRow(sheet: string): number {
        let rows = 0;
        for (const column of this.workbook.known(sheet).columns) rows = Math.max(rows, column.length);
        return rows - 1;
    }

    public lastColumn(sheet: string): number {
        const { columns } = this.workbook.known(sheet);
        let last = columns.length - 1;
        while (last >= 0 && columns[last].length === 0) last -= 1;
        return last;
    }

    // The rows every column of the workbook holds, together: what the cells cost, whatever room a column has.
    public slots(): number {
        return this.workbook.slots;
    }

    // The characters of the text the host wrote, typed or a kept formula's value, each counted per cell: the same on
    // every reader whatever it computed, so a host weighs a batch with it against `MOST_TEXT`.
    public hostText(): number {
        return this.workbook.hostText;
    }

    // The shape id a cell holds, 0 for none. A row that is no row, such as -1, reads nothing, as its value does.
    private shapeAt(sheet: string, row: number, column: number): number {
        const cells = this.workbook.known(sheet).columns[column];
        return cells === undefined || row >= cells.length ? 0 : cells.shape[row];
    }

    // The sheet of a cell a host names: it must exist, as the cell must on the grid, and its value be one to hold.
    private cell(sheet: string, row: number, column: number, value: Literal | null = null): Sheet {
        const found = this.workbook.known(sheet);
        admit(row, column, value);
        return found;
    }
}

// Throws unless it is a clock: a time, and a whole number to draw from.
function clocked(now: number, seed: number): void {
    if (!Number.isFinite(now) || !Number.isInteger(seed)) throw new RangeError(`No clock ${now}, ${seed}`);
}

// Throws unless it counts lines: a whole number of them, and at least one.
function counted(count: number): void {
    if (!Number.isInteger(count) || count < 1) throw new RangeError(`No count ${count}`);
}
