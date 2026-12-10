// The values of a workbook as an editor's painting thread holds them, while the workbook and its engine live in a
// worker: per sheet and column a kind byte, a number or an id, and a formula's shape id, with the texts those ids name
// in a few long strings. It answers a book's reads of its values, so a paint never waits for the worker; a post lands
// as a whole column, taken as it is, or as rows copied in. What the tab wrote itself shows here ahead of the worker's
// post, its texts under ids below zero, and the view counts what the limits count, for the door to weigh an edit.

import type { FormulaError, Given, Literal, News, Tell } from '@workspace/formula';
import { CellKind, errorOf, KIND_MASK } from '@workspace/formula';
import type { WorkbookWeight } from '@workspace/lib/sheets/limits';
import type { Rect } from '@workspace/lib/sheets/ops';

// Rows of one column as the engine gave them, from `top` down.
export type Run = Given & { sheet: string; column: number; top: number };

// `all` names every sheet when the runs are every column whole: the view then holds those alone. `text` is the
// characters of text the book's cells hold, as its engine counts them for the limit.
export type ValuePost = { all?: string[]; runs: Run[]; news: News; text: number };

type Column = Given;

// The texts under their ids, each cut out of its string when read. The engine reuses a forgotten text's id, so the
// strings are joined into one again, of each id's last text, once they hold twice what the last join left.
class Texts {
    private strings: string[] = [];
    // Per id: the string that holds its text, and where the text starts and ends in it.
    private held = new Int32Array(0);
    private starts = new Int32Array(0);
    private ends = new Int32Array(0);
    // The characters of the strings, and the count past which they are joined. An id counts as a character there, so
    // texts that are mostly empty don't join at every post.
    private characters = 0;
    private bound = 0;

    public land({ ids, ends, text }: Tell): void {
        let most = this.held.length;
        for (const id of ids) most = Math.max(most, id + 1);
        if (most > this.held.length) {
            const room = most + (most >> 1);
            for (const plane of ['held', 'starts', 'ends'] as const) {
                const grown = new Int32Array(room);
                grown.set(this[plane]);
                this[plane] = grown;
            }
        }
        const string = this.strings.push(text) - 1;
        for (let at = 0; at < ids.length; at += 1) {
            this.held[ids[at]] = string;
            this.starts[ids[at]] = at === 0 ? 0 : ends[at - 1];
            this.ends[ids[at]] = ends[at];
        }
        this.characters += text.length;
        if (this.characters > this.bound) this.join();
    }

    public at(id: number): string {
        return this.strings[this.held[id]].slice(this.starts[id], this.ends[id]);
    }

    private join(): void {
        const parts: string[] = [];
        let end = 0;
        for (let id = 0; id < this.held.length; id += 1) {
            const text = this.at(id);
            parts.push(text);
            this.starts[id] = end;
            end += text.length;
            this.ends[id] = end;
        }
        this.held.fill(0);
        this.strings = [parts.join('')];
        this.characters = end;
        this.bound = 2 * (end + this.held.length);
    }
}

export class ValueView {
    private sheets = new Map<string, (Column | undefined)[]>();
    private readonly texts = new Texts();
    private readonly shapes = new Texts();
    // The shapes this build cannot evaluate, whose value was given with them.
    private readonly kept = new Set<number>();
    private readonly errors: FormulaError[] = [];
    // The texts, errors and formulas the tab wrote ahead of the worker: the one at index i is named by the id -1 - i.
    private ahead: (string | FormulaError)[] = [];
    // The rows of every column, counted as each changes, and the text of the last post with what was written ahead.
    private slots = 0;
    private text = 0;

    // A post forgets what was written ahead, so what the worker has yet to take must be written again after it.
    public land({ all, runs, news, text }: ValuePost): void {
        this.ahead = [];
        this.text = text;
        for (const tell of news.texts) this.texts.land(tell);
        for (const tell of news.shapes) {
            for (const id of tell.ids) this.kept.delete(id);
            this.shapes.land(tell);
        }
        for (const id of news.kept) this.kept.add(id);
        for (const [code, text] of news.errors) this.errors[code] = errorOf(text);
        if (all) {
            this.sheets = new Map(all.map((id) => [id, []]));
            this.slots = 0;
        }
        for (const { sheet, column, top, kind, num, shape, length } of runs) {
            const columns = this.sheets.get(sheet);
            if (!columns) continue;
            this.slots += length - (columns[column]?.length ?? 0);
            if (top === 0 && kind.length === length) {
                columns[column] = { kind, num, shape, length };
                continue;
            }
            const cells = roomFor(columns, column, length);
            // The rows past the column's end hold zeros, as the rows it grows into must.
            cells.kind.fill(0, length, cells.length);
            cells.num.fill(0, length, cells.length);
            cells.shape.fill(0, length, cells.length);
            cells.length = length;
            // A run below the column's end holds no row, and names a row the arrays may not reach.
            if (kind.length === 0) continue;
            cells.kind.set(kind, top);
            cells.num.set(num, top);
            cells.shape.set(shape, top);
        }
    }

    // A sheet the tab added ahead of the worker, which holds no cell yet, for the tab's writes on it to show.
    public addSheet(sheet: string): void {
        if (!this.sheets.has(sheet)) this.sheets.set(sheet, []);
    }

    // The tab's own write of a rectangle of cells, shown until the worker's post of it lands: a value, or a formula's
    // stored text with no value yet, or neither for cells emptied, which grows no column.
    public write(sheet: string, [top, left, bottom, right]: Rect, value: Literal | null, formula: string | null): void {
        const columns = this.sheets.get(sheet);
        if (!columns) return;
        let kind: number = CellKind.Empty;
        let num = 0;
        if (typeof value === 'number') {
            kind = CellKind.Number;
            num = value;
        } else if (typeof value === 'boolean') {
            kind = CellKind.Boolean;
            num = value ? 1 : 0;
        } else if (value !== null) {
            kind = typeof value === 'string' ? CellKind.Text : CellKind.Error;
            num = -this.ahead.push(value);
        }
        if (typeof value === 'string') this.text += value.length * (bottom - top + 1) * (right - left + 1);
        const shape = formula === null ? 0 : -this.ahead.push(formula);
        const empties = kind === CellKind.Empty && shape === 0;
        for (let column = left; column <= right; column += 1) {
            const held = columns[column]?.length ?? 0;
            if (empties && top >= held) continue;
            const cells = roomFor(columns, column, empties ? held : Math.max(held, bottom + 1));
            if (!empties) cells.length = Math.max(held, bottom + 1);
            this.slots += cells.length - held;
            const end = Math.min(bottom + 1, cells.length);
            cells.kind.fill(formula === null ? kind : CellKind.Empty, top, end);
            cells.num.fill(formula === null ? num : 0, top, end);
            cells.shape.fill(shape, top, end);
        }
    }

    public valueOf(sheet: string, row: number, column: number): Literal | null {
        const cells = this.sheets.get(sheet)?.[column];
        if (cells === undefined || row >= cells.length) return null;
        switch (cells.kind[row] & KIND_MASK) {
            case CellKind.Number:
                return cells.num[row];
            case CellKind.Boolean:
                return cells.num[row] !== 0;
            case CellKind.Text:
                return cells.num[row] < 0 ? this.ahead[-1 - cells.num[row]] : this.texts.at(cells.num[row]);
            case CellKind.Error:
                return cells.num[row] < 0 ? this.ahead[-1 - cells.num[row]] : this.errors[cells.num[row]];
            default:
                return null;
        }
    }

    public formulaOf(sheet: string, row: number, column: number): string | null {
        const shape = this.shapeAt(sheet, row, column);
        if (shape < 0) return String(this.ahead[-1 - shape]);
        return shape > 0 ? this.shapes.at(shape) : null;
    }

    public isGiven(sheet: string, row: number, column: number): boolean {
        return this.kept.has(this.shapeAt(sheet, row, column));
    }

    public nextCell(sheet: string, column: number, row: number, last: number): number {
        const cells = this.sheets.get(sheet)?.[column];
        if (cells === undefined || row < 0) return -1;
        const { kind, shape, length } = cells;
        const end = Math.min(last + 1, length);
        for (let at = row; at < end; at += 1) {
            if (kind[at] !== 0 || shape[at] !== 0) return at;
        }
        return -1;
    }

    public nextInRow(sheet: string, row: number, column: number, last: number): number {
        const columns = this.sheets.get(sheet) ?? [];
        if (row < 0) return -1;
        const step = last < column ? -1 : 1;
        const from = step > 0 ? Math.max(column, 0) : Math.min(column, columns.length - 1);
        const end = step > 0 ? Math.min(last, columns.length - 1) : Math.max(last, 0);
        for (let at = from; (end - at) * step >= 0; at += step) {
            const cells = columns[at];
            if (cells && row < cells.length && (cells.kind[row] !== 0 || cells.shape[row] !== 0)) return at;
        }
        return -1;
    }

    // What the limits count of the values held: the slots as the engine counts them, a column's rows.
    public weight(): Pick<WorkbookWeight, 'slots' | 'text'> {
        return { slots: this.slots, text: this.text };
    }

    // The rows a column holds, as the engine counts its slots, with what the tab wrote ahead.
    public columnLength(sheet: string, column: number): number {
        return this.sheets.get(sheet)?.[column]?.length ?? 0;
    }

    public lastRow(sheet: string): number {
        let rows = 0;
        for (const column of this.sheets.get(sheet) ?? []) rows = Math.max(rows, column?.length ?? 0);
        return rows - 1;
    }

    public lastColumn(sheet: string): number {
        const columns = this.sheets.get(sheet) ?? [];
        let last = columns.length - 1;
        while (last >= 0 && (columns[last]?.length ?? 0) === 0) last -= 1;
        return last;
    }

    private shapeAt(sheet: string, row: number, column: number): number {
        const cells = this.sheets.get(sheet)?.[column];
        return cells === undefined || row >= cells.length || row < 0 ? 0 : cells.shape[row];
    }
}

// A column with room for `length` rows, in place in its sheet's list, the rows it held kept: an eighth more than it
// needs, as the engine's column grows, so rows added one by one seldom move it.
function roomFor(columns: (Column | undefined)[], column: number, length: number): Column {
    let cells = columns[column] ?? {
        kind: new Uint8Array(0),
        num: new Float64Array(0),
        shape: new Int32Array(0),
        length: 0,
    };
    if (length > cells.kind.length) {
        const room = length + (length >> 3) + 64;
        const grown = { kind: new Uint8Array(room), num: new Float64Array(room), shape: new Int32Array(room) };
        grown.kind.set(cells.kind);
        grown.num.set(cells.num);
        grown.shape.set(cells.shape);
        cells = { ...grown, length: cells.length };
    }
    columns[column] = cells;
    return cells;
}
