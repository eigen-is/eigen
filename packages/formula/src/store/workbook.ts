// The cell store of one workbook: its sheets in tab order, by id and by name, the string table and the shape table.
// It is built by one load from a description of the sheets and holds nothing a second load would not rebuild; a
// sheet's texts and formulas are interned as its source reports them. A host writes a literal, a formula in its
// stored text, or a clear; the recalc writes each result into the same planes, so a reader never sees where a value
// came from. `apply` is the one way cells move and sheets come and go.

import type { Move } from '../edit/move';
import type { SheetNamed } from '../edit/sheets';
import type { SheetEdit } from '../edit/transform';
import { GRID_COLUMNS, GRID_ROWS, isLine } from '../text/a1';
import { ShapeTable } from '../text/shapes';
import { sheetNameKey } from '../text/sheet-name';
import type { FormulaError } from '../values/errors';
import { ERRORS, errorOf } from '../values/errors';
import type { Scalar } from '../values/value';
import type { Column, TextWeight } from './column';
import { CellKind, KIND_MASK } from './column';
import { Sheet } from './sheet';
import { StringTable } from './strings';

export type Literal = number | string | boolean | FormulaError;

// A formula comes as its stored text with its value, or null for a blank result or one that was never computed.
export type CellSink = (row: number, column: number, value: Literal | null, formula: string | null) => void;

// One sheet as a load takes it. `cells` walks every cell that holds something, in any order, twice: to size the
// columns, then to fill them. It is trusted to report the same cells both times and to call no engine.
export type SheetSource = {
    readonly id: string;
    readonly name: string;
    readonly cells: (cell: CellSink) => void;
    // The rows hidden by hand and the rows a filter left out, as `Engine.setRowsOut` takes them: the rows the
    // values of a computed load were computed with. A sheet that hides and filters none leaves them out.
    readonly hidden?: readonly number[];
    readonly filtered?: readonly number[];
};

// A structural edit. Sheets are added as `read` made them, at places among the tabs from `place` on, and a sheet is
// moved to one; both count from 0.
export const ChangeKind = { Lines: 0, Move: 1, AddSheet: 2, RemoveSheet: 3, RenameSheet: 4, MoveSheet: 5 } as const;

export type Change =
    | { readonly kind: typeof ChangeKind.Lines; readonly edit: SheetEdit }
    | { readonly kind: typeof ChangeKind.Move; readonly move: Move }
    | { readonly kind: typeof ChangeKind.AddSheet; readonly sheets: readonly Sheet[]; readonly place: number }
    | { readonly kind: typeof ChangeKind.RemoveSheet; readonly sheet: string }
    | { readonly kind: typeof ChangeKind.RenameSheet; readonly sheet: string; readonly name: string }
    | { readonly kind: typeof ChangeKind.MoveSheet; readonly sheet: string; readonly place: number };

// The store's door for a cell a host hands it, in a write or in a load: throws unless the cell is on the grid and
// its value, when a number, is one a cell can hold.
export function admit(row: number, column: number, value: Literal | null): void {
    if (!isLine(row, GRID_ROWS) || !isLine(column, GRID_COLUMNS)) throw new RangeError(`No cell ${row},${column}`);
    if (typeof value === 'number' && !Number.isFinite(value)) throw new RangeError(`No number ${value}`);
}

// The store's door for the rows a host says a sheet hides or filters, in a call or in a load: throws unless they are
// pairs of a first and a last row of the grid, in order, that share no row. Half a pair has no last row.
export function admitRows(rows: readonly number[]): void {
    let free = 0;
    for (let at = 0; at < rows.length; at += 2) {
        const first = rows[at];
        const last = rows[at + 1];
        if (!isLine(first, GRID_ROWS) || !isLine(last, GRID_ROWS) || first < free || last < first) {
            throw new RangeError(`No rows ${first} to ${last}`);
        }
        free = last + 1;
    }
}

// The code of the first error only a file knows: their codes go on where the engine's own list ends.
const CARRIED = ERRORS.length + 1;

// The most characters of text a workbook's cells hold, counted per cell: a host refuses a batch that takes its own
// text past it, and the recalc stores #CALC! for a formula that takes all the text past it.
export const MOST_TEXT = 2 ** 26;

// A string table that weighs less, in characters, is not swept: the texts no cell holds then cost a few megabytes
// at most, and a sweep reads every cell.
const SWEEP_FLOOR = 2 ** 22;

export class Workbook {
    private readonly held: Sheet[] = [];
    public readonly strings = new StringTable();
    public readonly shapes = new ShapeTable();
    private readonly byId = new Map<string, Sheet>();
    // The sheets by the key of their name, which no two share.
    private readonly byName = new Map<string, Sheet>();
    // The errors only a file knows, by their text.
    private readonly carried: FormulaError[] = [];
    private readonly carriedCodes = new Map<string, number>();
    // The characters of text the cells of its sheets hold, each counted per cell: a column adds to it as it writes.
    private readonly totals: TextWeight = { host: 0, computed: 0 };
    // The weight of the string table past which the next pass sweeps it: twice what it was after the last sweep or
    // load and the floor at least, and 0 once a sheet was removed.
    private limit: number;

    // A load. With `computed` every value is what a full pass computed, so a formula with no value is a blank
    // result; else no formula's value is trusted and every formula is to be computed.
    public constructor(sources: readonly SheetSource[], computed: boolean) {
        // Every sheet has its place before a formula is read, so one may name a sheet that comes after its own.
        const sheets = sources.map((source) => {
            this.checkId(source.id);
            this.checkName(source.name, null);
            const sheet = sized(source, this.strings, this.shapes, this.totals);
            this.insert(sheet, this.held.length);
            return sheet;
        });
        const named = (name: string) => this.named(name)?.id;
        for (let s = 0; s < sources.length; s += 1) this.fill(sheets[s], sources[s], computed, named);
        this.limit = Math.max(SWEEP_FLOOR, 2 * this.strings.weight);
    }

    // The sheets in tab order: each one's `place` is where it sits here.
    public get sheets(): readonly Sheet[] {
        return this.held;
    }

    // What the cells cost, whatever room a column has: the sum of the counts the sheets keep.
    public get slots(): number {
        let slots = 0;
        for (const sheet of this.held) slots += sheet.slots;
        return slots;
    }

    // The characters of the host's text, typed or a kept formula's value, the same on every reader.
    public get hostText(): number {
        return this.totals.host;
    }

    // The characters of all the text the cells hold, the host's and the computed.
    public get text(): number {
        return this.totals.host + this.totals.computed;
    }

    public sheet(id: string): Sheet | undefined {
        return this.byId.get(id);
    }

    // The sheet a host names by its id, which must exist.
    public known(sheet: string): Sheet {
        const found = this.byId.get(sheet);
        if (found === undefined) throw new Error(`No sheet ${sheet}`);
        return found;
    }

    // The sheet a name typed in a formula reads, in any case.
    public named(name: string): Sheet | undefined {
        return this.byName.get(sheetNameKey(name));
    }

    // Throws when a sheet has the id: a host names a sheet by it.
    public checkId(id: string): void {
        if (this.byId.has(id)) throw new Error(`Sheet ${id} exists`);
    }

    // Throws when a sheet other than `holder` has the name, as two sheet names are compared: a name a formula is
    // typed with would read either of them.
    public checkName(name: string, holder: Sheet | null): void {
        const named = this.named(name);
        if (named !== undefined && named !== holder) throw new Error(`Sheet name ${name} is in use`);
    }

    // Reads sheets to add from their descriptions, their texts and formulas interned and their formulas to compute,
    // a name of one of them bound as a load binds it. Nothing may forget a text or a shape before `apply` adds the
    // sheets, as no cell of the workbook holds them yet.
    public read(sources: readonly SheetSource[]): Sheet[] {
        const sheets = sources.map((source) => sized(source, this.strings, this.shapes, { host: 0, computed: 0 }));
        const added = new Map(sheets.map((sheet) => [sheetNameKey(sheet.name), sheet.id]));
        const named = (name: string) => added.get(sheetNameKey(name)) ?? this.named(name)?.id;
        for (let s = 0; s < sources.length; s += 1) this.fill(sheets[s], sources[s], false, named);
        return sheets;
    }

    // Writes the new shape of each block of formulas an edit rewrites, in the places before the edit, then performs
    // the edit, so the shapes travel with their cells.
    public apply(change: Change, fills: readonly number[]): void {
        for (let f = 0; f < fills.length; f += 6) {
            const { columns } = this.held[fills[f]];
            for (let c = fills[f + 1]; c <= fills[f + 2]; c += 1) {
                columns[c].fillShape(fills[f + 3], fills[f + 4], fills[f + 5]);
            }
        }
        switch (change.kind) {
            case ChangeKind.Lines: {
                const { rows, axis } = change.edit;
                const sheet = this.known(change.edit.sheet);
                if (rows) sheet.editRows(axis);
                else if (axis.insert) sheet.insertColumns(axis);
                else sheet.deleteColumns(axis);
                return;
            }
            case ChangeKind.Move:
                this.known(change.move.toSheet).moveFrom(this.known(change.move.fromSheet), change.move);
                return;
            case ChangeKind.AddSheet: {
                for (const [at, sheet] of change.sheets.entries()) {
                    this.totals.host += sheet.totals.host;
                    this.totals.computed += sheet.totals.computed;
                    sheet.totals = this.totals;
                    this.insert(sheet, change.place + at);
                }
                return;
            }
            case ChangeKind.RemoveSheet: {
                const sheet = this.known(change.sheet);
                this.held.splice(sheet.place, 1);
                this.byId.delete(sheet.id);
                this.byName.delete(sheetNameKey(sheet.name));
                const { host, computed } = sheet.text;
                this.totals.host -= host;
                this.totals.computed -= computed;
                this.limit = 0;
                for (let s = sheet.place; s < this.held.length; s += 1) this.held[s].place = s;
                return;
            }
            case ChangeKind.RenameSheet: {
                const sheet = this.known(change.sheet);
                this.byName.delete(sheetNameKey(sheet.name));
                sheet.name = change.name;
                this.byName.set(sheetNameKey(sheet.name), sheet);
                return;
            }
            default: {
                const sheet = this.known(change.sheet);
                this.held.splice(sheet.place, 1);
                this.insert(sheet, change.place);
            }
        }
    }

    // Has the string table forget the texts no cell holds, once it is past its limit. For the start of a pass: no
    // formula is running, and every sheet that holds a text is in the workbook.
    public sweep(): void {
        const { strings } = this;
        if (strings.weight <= this.limit) return;
        const held = new Uint8Array(strings.size);
        for (const sheet of this.held) {
            for (const { kind, ref, length } of sheet.columns) {
                for (let row = 0; row < length; row += 1) {
                    if ((kind[row] & KIND_MASK) === CellKind.Text) held[ref[row]] = 1;
                }
            }
        }
        strings.keep(held);
        this.limit = Math.max(SWEEP_FLOOR, 2 * strings.weight);
    }

    public value(column: Column, row: number): Scalar {
        if (row >= column.length) return null;
        switch (column.kind[row] & KIND_MASK) {
            case CellKind.Number:
                return column.num[row];
            case CellKind.Boolean:
                return column.ref[row] !== 0;
            case CellKind.Text:
                return this.strings.text(column.ref[row]);
            case CellKind.Error:
                return this.error(column.ref[row]);
            default:
                return null;
        }
    }

    public error(code: number): FormulaError {
        return code < CARRIED ? ERRORS[code - 1] : this.carried[code - CARRIED];
    }

    // Writes a value into a row the column already has. False when the cell already held it.
    public put(column: Column, row: number, value: Scalar): boolean {
        switch (typeof value) {
            case 'number':
                return column.put(row, CellKind.Number, value, 0);
            case 'boolean':
                return column.put(row, CellKind.Boolean, 0, value ? 1 : 0);
            case 'string':
                return column.put(row, CellKind.Text, 0, this.strings.intern(value));
            default:
                if (value === null) return column.put(row, CellKind.Empty, 0, 0);
                return column.put(row, CellKind.Error, 0, value.code || this.carry(value));
        }
    }

    public setValue(sheet: Sheet, row: number, column: number, value: Literal): void {
        sheet.reach(column, row);
        const held = sheet.columns[column];
        held.settle(row);
        held.setShape(row, 0);
        this.put(held, row, value);
    }

    // One formula in its stored text in every cell of a block. It is to be computed: it holds no value until then.
    public fillFormula(sheet: Sheet, top: number, left: number, bottom: number, right: number, text: string): void {
        const shape = this.shapes.intern(text, (name) => this.named(name)?.id);
        for (let c = left; c <= right; c += 1) {
            sheet.reach(c, bottom);
            const held = sheet.columns[c];
            for (let row = top; row <= bottom; row += 1) {
                held.setShape(row, shape);
                this.put(held, row, null);
            }
            held.flagRows(top, bottom);
        }
    }

    public clear(sheet: Sheet, row: number, column: number): void {
        const held = sheet.columns[column];
        if (held === undefined || row >= held.length) return;
        held.settle(row);
        held.setShape(row, 0);
        this.put(held, row, null);
        sheet.trim(column);
    }

    // Fills a sheet that was sized from the same source, each name a formula is typed with bound to the id `named`
    // gives it.
    private fill(sheet: Sheet, source: SheetSource, computed: boolean, named: SheetNamed): void {
        walk(source, (row, column, value, formula) => {
            const held = sheet.columns[column];
            if (formula !== null) held.setShape(row, this.shapes.intern(formula, named));
            // An error only a file knows is carried from here on, even for an added sheet the edit then refuses: the
            // list has no sweep, a small leak accepted for that one path.
            if (typeof value === 'object' && value !== null) {
                held.put(row, CellKind.Error, 0, value.code || this.carry(errorOf(value.text)));
            } else if (value !== null) this.put(held, row, value);
            if (formula !== null && !computed) held.flagRows(row, row);
        });
    }

    // Puts a sheet at a place among the tabs, the last one when the place is past it.
    private insert(sheet: Sheet, place: number): void {
        this.held.splice(Math.max(0, Math.min(place, this.held.length)), 0, sheet);
        this.byId.set(sheet.id, sheet);
        this.byName.set(sheetNameKey(sheet.name), sheet);
        for (let s = 0; s < this.held.length; s += 1) this.held[s].place = s;
    }

    private carry(error: FormulaError): number {
        let code = this.carriedCodes.get(error.text);
        if (code === undefined) {
            code = CARRIED + this.carried.length;
            this.carried.push(error);
            this.carriedCodes.set(error.text, code);
        }
        return code;
    }
}

// A sheet with columns of the rows its source reports, and the rows it leaves out.
function sized(source: SheetSource, strings: StringTable, shapes: ShapeTable, totals: TextWeight): Sheet {
    const lengths: number[] = [];
    walk(source, (row, column) => {
        while (lengths.length <= column) lengths.push(0);
        if (row >= lengths[column]) lengths[column] = row + 1;
    });
    const sheet = new Sheet(source.id, source.name, lengths, strings, shapes, totals);
    const { hidden = [], filtered = [] } = source;
    admitRows(hidden);
    admitRows(filtered);
    sheet.leaveOut(hidden, filtered);
    return sheet;
}

// Reports the cells of a source that hold something, each through the store's door.
function walk(source: SheetSource, cell: CellSink): void {
    source.cells((row, column, value, formula) => {
        if (value === null && formula === null) return;
        admit(row, column, value);
        cell(row, column, value, formula);
    });
}
