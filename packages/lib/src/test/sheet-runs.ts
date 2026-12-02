// Sheets for a test with their cells listed one by one, each formula as its text, turned into the runs and texts a
// snapshot or a `sheet` op holds, and back. Only a test lists cells one by one: the code holds a sheet's cells in runs.

import type { BookContent } from '../sheets/book-codec';
import type { CellContent, CellRun, Placed, SheetContent, SheetOp } from '../sheets/ops';
import { pushCell, runCell, textIndex } from '../sheets/ops';
import { isSheetList } from '../sheets/ops-validate';

export type ListedCell = CellContent & { spill?: 1 };
export type ListedSheet = Omit<SheetContent, 'cells'> & { cells: Placed<ListedCell>[] };
export type ListedBook = Omit<BookContent, 'formulas' | 'sheets'> & { sheets: ListedSheet[] };

// The runs of cells listed by column then row, their formulas named among `texts`.
export function runsOf(cells: readonly Placed<ListedCell>[], texts: Map<string, number>): CellRun[] {
    const runs: CellRun[] = [];
    for (const [row, column, { spill, ...cell }] of cells) {
        const { f, ...value } = cell;
        const record = { ...value, ...(f !== undefined && { f: textIndex(texts, f) }), spill };
        pushCell(runs, row, column, spill ? record : runCell(cell, texts));
    }
    return runs;
}

// Sheets listed cell by cell as runs, with the texts their formulas name.
export function sheetsOf(sheets: readonly ListedSheet[]): { texts: string[]; sheets: SheetContent[] } {
    const texts = new Map<string, number>();
    const held = sheets.map((sheet) => ({ ...sheet, cells: runsOf(sheet.cells, texts) }));
    return { texts: [...texts.keys()], sheets: held };
}

// A book whose sheets are listed cell by cell.
export function bookFrom({ sheets, ...rest }: ListedBook): BookContent {
    const { texts, sheets: held } = sheetsOf(sheets);
    return { ...rest, formulas: texts, sheets: held };
}

// The `sheet` op that adds sheets listed cell by cell, each formula text listed once among its `texts`.
export function sheetAdd(sheets: readonly ListedSheet[]): SheetOp {
    const { texts, sheets: add } = sheetsOf(sheets);
    return { kind: 'sheet', ...(texts.length > 0 && { texts }), add };
}

// A sheet's cells one by one again, each formula as its text.
export function cellsOf(sheet: SheetContent, texts: readonly string[]): Placed<ListedCell>[] {
    return sheet.cells.flatMap(([column, top, ...run]) =>
        run.map((cell, at): Placed<ListedCell> => {
            if (typeof cell !== 'object') return [top + at, column, { v: cell }];
            if (Array.isArray(cell)) {
                const [f, v, e] = cell;
                return [top + at, column, { ...(v !== undefined && { v }), ...(e && { e }), f: texts[f] }];
            }
            const { f, ...rest } = cell;
            return [top + at, column, f === undefined ? rest : { ...rest, f: texts[f] }];
        }),
    );
}

// Sheets listed cell by cell again, each formula as its text.
export function listedOf(sheets: readonly SheetContent[], texts: readonly string[]): ListedSheet[] {
    return sheets.map((sheet) => ({ ...sheet, cells: cellsOf(sheet, texts) }));
}

// Whether a sheet listed cell by cell passes the guard a snapshot and an add hold it to, read back from its text.
export function isSheetContent(sheet: ListedSheet): boolean {
    const { texts, sheets } = sheetsOf([sheet]);
    return isSheetList(JSON.parse(JSON.stringify(sheets)), new Uint8Array(texts.length));
}

// A book's sheets listed cell by cell again.
export function listedBook({ formulas, sheets, ...rest }: BookContent): ListedBook {
    return { ...rest, sheets: listedOf(sheets, formulas) };
}

// A book with sheets listed cell by cell after its own.
export function withSheets(book: BookContent, ...sheets: ListedSheet[]): BookContent {
    const listed = listedBook(book);
    return bookFrom({ ...listed, sheets: [...listed.sheets, ...sheets] });
}

// The sheets a `sheet` op adds, listed cell by cell.
export function addedSheets(op: Extract<SheetOp, { add: unknown }>): ListedSheet[] {
    return listedOf(op.add, op.texts ?? []);
}
