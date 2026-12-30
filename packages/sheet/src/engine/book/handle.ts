// The one way to read a workbook: what a cell holds and shows, the look it wears, its lines, merges and records,
// sheet by sheet in tab order. A reader takes a book from `cellsOf`, or from `engineBook` where the workbook lives, and
// reads through it, never through the workbook's parts. The values come from the engine where the workbook lives, and
// from a view of them on an editor's painting thread. A read hands out what the parts hold, such as the interned look
// or a stored record, and builds only what it returns, so a screen of reads stays cheap.

import type { Engine, Literal } from '@workspace/formula';
import { isDateFormat, isError, numberDisplay } from '@workspace/formula/format';
import { parseStored, printA1 } from '@workspace/formula/text';
import { compareRules } from '@workspace/lib/sheets';
import type {
    CellAttrs,
    CellContent,
    LineAttrs,
    Records,
    RecordType,
    Rect,
    Scalar,
    SheetFields,
    Span,
    ValidationRecord,
} from '@workspace/lib/sheets/ops';
import { WHOLE_GRID } from '@workspace/lib/sheets/rect';
import type { CellLink } from '@workspace/lib/sheets/types';
import type { LookSpan } from './bands';
import type { BookSheet, Dress } from './dress';
import { contentOf, textOf } from './extras';
import type { RuleKind } from './records';
import type { Workbook } from './workbook';

// What a cell holds, for a reader outside the engine's folder, which cannot import the engine.
export type { Literal };

export type Book = {
    readonly sheets: () => readonly Sheet[];
    readonly sheet: (id: string) => Sheet | undefined;
};

// The reads a book makes of its cells' values.
export type Values = Pick<
    Engine,
    'valueOf' | 'formulaOf' | 'isGiven' | 'nextCell' | 'nextInRow' | 'lastRow' | 'lastColumn'
>;

// The workbook as it is now. A book holds no copy, so it reads every later edit too, but its sheets are the ones the
// workbook held when it was made: one deleted since throws at a read, and reads again once added.
export function cellsOf(book: Dress, values: Values): Book {
    const sheets = [...book.sheets.keys()].map((id) => new Sheet(id, book, values));
    const byId = new Map(sheets.map((sheet) => [sheet.id, sheet]));
    return { sheets: () => sheets, sheet: (id) => byId.get(id) };
}

// A book read where its workbook and engine are, such as on the server, which can also ask a formula rule's key.
export type EngineBook = Book & { readonly ask: Workbook['ask'] };

export function engineBook(book: Workbook): EngineBook {
    return { ...cellsOf(book, book.engine), ask: (sheet, key) => book.ask(sheet, key) };
}

// Each sheet's id and name in tab order, as a reference to a sheet by name is looked up.
export function sheetNames(book: Book): { id: string; name: string }[] {
    return book.sheets().map(({ id, fields }) => ({ id, name: fields.name }));
}

// Whether a formula rule colors a cell given its answer there, an `ask`'s: TRUE, or a number other than 0.
export function ruleHolds(answer: unknown): boolean {
    return typeof answer === 'boolean' ? answer : !!Number(answer);
}

// The number a color scale's limit stands at given its answer at A1, an `ask`'s: a blank cell reads as 0, and an error,
// a text and a boolean give none.
export function limitNumber(answer: unknown): number | null {
    if (answer === null) return 0;
    return typeof answer === 'number' ? answer : null;
}

// What a value shows in a look, for a reader that holds the look already.
export function shown(value: Literal, look: Readonly<CellAttrs>): string {
    return numberDisplay(value, look.fa);
}

export class Sheet {
    public constructor(
        public readonly id: string,
        private readonly book: Dress,
        private readonly cells: Values,
    ) {}

    public get fields(): Readonly<SheetFields> {
        return this.book.records.fields(this.id);
    }

    // Read by id at each read, since a batch that deletes a sheet and adds it back gives it new parts.
    private get parts(): BookSheet {
        const parts = this.book.sheets.get(this.id);
        if (!parts) throw new Error(`No sheet ${this.id}`);
        return parts;
    }

    public value(row: number, column: number): Literal | null {
        return this.cells.valueOf(this.id, row, column);
    }

    // The value a rule, a filter or a sum compares, an error as its own text.
    public scalar(row: number, column: number): Scalar | null {
        const value = this.value(row, column);
        return isError(value) ? value.text : value;
    }

    // The serial of a cell that shows a date or a time: a number in the format of one.
    public date(row: number, column: number): number | null {
        const value = this.value(row, column);
        return typeof value === 'number' && isDateFormat(this.look(row, column).fa ?? 'General') ? value : null;
    }

    // What an input op would say to put the cell back.
    public content(row: number, column: number): CellContent | null {
        const { cells, id } = this;
        const formula = cells.formulaOf(id, row, column);
        const given = formula !== null && cells.isGiven(id, row, column);
        return contentOf(cells.valueOf(id, row, column), formula, given, this.parts.extras.at(row, column));
    }

    public hasFormula(row: number, column: number): boolean {
        return this.cells.formulaOf(this.id, row, column) !== null;
    }

    // The cell's formula as a person types it there, with its =, or null. Text that never parsed is as it was typed.
    public formula(row: number, column: number): string | null {
        const stored = this.cells.formulaOf(this.id, row, column);
        if (stored === null) return null;
        const tree = parseStored(stored);
        if ('reason' in tree) return stored.slice(1);
        return printA1(tree, row, column, (id) =>
            this.book.sheets.has(id) ? this.book.records.fields(id).name : undefined,
        );
    }

    // An empty cell shows nothing whatever its format, so a screen of them formats nothing.
    public display(row: number, column: number): string {
        const value = this.value(row, column);
        return value === null ? '' : shown(value, this.look(row, column));
    }

    // What a cell shows as plain text, as an export or the search index reads it: a rich cell's runs joined, which a
    // text format shows as they are, else its display.
    public text(row: number, column: number): string {
        const runs = this.parts.extras.at(row, column)?.s;
        return runs ? textOf(runs) : this.display(row, column);
    }

    public look(row: number, column: number): Readonly<CellAttrs> {
        return this.book.looks.look(this.parts.bands.look(row, column));
    }

    // The spans that tile a rectangle, plain ones included, in column order then row order.
    public lookSpans(rect: Rect): Generator<LookSpan<Readonly<CellAttrs>>> {
        const { looks } = this.book;
        return this.parts.bands.spans(rect, (look) => looks.look(look));
    }

    // The cells of a rectangle that hold a link, a cell that holds nothing else among them, in column order then row
    // order.
    public links(rect: Rect): readonly { row: number; column: number; link: CellLink }[] {
        return this.parts.extras
            .cells(rect)
            .flatMap(([row, column, { link }]) => (link ? [{ row, column, link }] : []));
    }

    // The cells that hold a value or a formula, in column order then row order.
    public *values([top, left, bottom, right]: Rect = WHOLE_GRID): Generator<{ r: number; c: number }> {
        const { cells } = this;
        const last = Math.min(right, cells.lastColumn(this.id));
        for (let c = left; c <= last; c += 1) {
            for (
                let r = cells.nextCell(this.id, c, top, bottom);
                r >= 0;
                r = cells.nextCell(this.id, c, r + 1, bottom)
            ) {
                yield { r, c };
            }
        }
    }

    // The first column from `column` toward `last`, to either side, where a row holds a value or a formula, or -1:
    // the cells `values` walks, read along a row.
    public nextInRow(row: number, column: number, last: number): number {
        return this.cells.nextInRow(this.id, row, column, last);
    }

    // The used range: the styled part joined with the last row and column that hold a value or a formula, -1 for
    // none. A cell that holds only a link or a mark shows nothing, so it is not counted.
    public extent(): { lastRow: number; lastColumn: number } {
        const styled = this.parts.bands.extent();
        return {
            lastRow: Math.max(styled.lastRow, this.cells.lastRow(this.id)),
            lastColumn: Math.max(styled.lastColumn, this.cells.lastColumn(this.id)),
        };
    }

    // A row's keys, with `filtered` while the sheet's filter leaves it out.
    public row(row: number): Readonly<LineAttrs & { filtered?: 1 }> {
        const attrs = this.parts.rows.at(row);
        for (const { rows: spans } of this.book.records.records(this.id, 'filterColumn').values()) {
            // The first span that ends at the row or past it holds the row when it starts there or before.
            let low = 0;
            let high = spans.length;
            while (low < high) {
                const middle = (low + high) >> 1;
                if (spans[middle][1] < row) low = middle + 1;
                else high = middle;
            }
            if (low < spans.length && spans[low][0] <= row) return { ...attrs, filtered: 1 };
        }
        return attrs;
    }

    // A row a person hid or the filter leaves out: neither is on screen.
    public isRowOut(row: number): boolean {
        const { hidden, filtered } = this.row(row);
        return hidden === 1 || filtered === 1;
    }

    public column(column: number): Readonly<LineAttrs> {
        return this.parts.columns.at(column);
    }

    // The runs of lines that hold a key, ascending.
    public lines(axis: 'rows' | 'columns'): readonly (readonly [Span, Readonly<LineAttrs>])[] {
        return this.parts[axis].content();
    }

    public merge(row: number, column: number): Rect | undefined {
        return this.book.records.merge(this.id, row, column);
    }

    public touchesMerge(rect: Rect): boolean {
        return this.book.records.touchesMerge(this.id, rect);
    }

    public mergesIn(rect: Rect): readonly Rect[] {
        return this.book.records.mergesIn(this.id, rect);
    }

    // The rules of a type with a range in the rectangle, in rule order, each with those ranges: read once a paint.
    public rulesIn<T extends RuleKind>(
        type: T,
        rect: Rect,
    ): readonly { id: string; rule: Readonly<Records[T]>; ranges: readonly Rect[] }[] {
        return this.book.records.rulesIn(this.id, type, rect);
    }

    // Every rule of a type with its id, first to last: the last rule over a cell wins it.
    public rules<T extends RuleKind>(type: T): readonly [string, Readonly<Records[T]>][] {
        return [...this.records(type)].sort(([idA, a], [idB, b]) => compareRules(a.order, idA, b.order, idB));
    }

    public records<T extends Exclude<RecordType, 'sheet'>>(type: T): ReadonlyMap<string, Readonly<Records[T]>> {
        return this.book.records.records(this.id, type);
    }

    public validation(row: number, column: number): Readonly<ValidationRecord> | undefined {
        return this.book.records.validation(this.id, row, column);
    }

    // The ids of the cell's comments, in order.
    public comments(row: number, column: number): readonly string[] {
        return this.book.records.comments(this.id, row, column);
    }

    // The comments on the rectangle's cells, by row, then column, then id.
    public commentsIn(rect: Rect): readonly { id: string; row: number; column: number }[] {
        return this.book.records.commentsIn(this.id, rect);
    }
}
