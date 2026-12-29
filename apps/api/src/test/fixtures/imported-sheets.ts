// Reads of what a spreadsheet reader made, for the import's tests and the export's round trips: the sheets of a file, and a
// cell, its look, its formula as the formula bar shows it and a line's keys, read straight from a sheet's content.

import { columnLabel, parseStored, printA1 } from '@workspace/formula/text';
import type { CellLink, DataValidationRule } from '@workspace/lib/sheets';
import type { CellAttrs, ConditionalFormatRecord, LineAttrs, ValidationRecord } from '@workspace/lib/sheets/ops';
import type { ListedCell, ListedSheet } from '@workspace/lib/test/sheet-runs';
import { listedOf } from '@workspace/lib/test/sheet-runs';
import { MAX_DECOMPRESSED_BYTES } from '../../lib/core/zip';
import type { TransformWarning } from '../../lib/document/transform/protocol';
import { readXlsx } from '../../lib/import/sheets/xlsx/from-xlsx';

export function importedSheets(bytes: Uint8Array, read = readXlsx): ListedSheet[] {
    return importedBook(bytes, read).sheets;
}

// What the reader made of a file, its sheets listed cell by cell.
export function importedBook(
    bytes: Uint8Array,
    read = readXlsx,
): { sheets: ListedSheet[]; warnings: TransformWarning[] } {
    const { sheets, formulas, warnings } = read(bytes, {
        maxMediaBytes: MAX_DECOMPRESSED_BYTES,
        reserved: [],
        sheetId: (index) => `sheet-${index}`,
    });
    return { sheets: listedOf(sheets, formulas), warnings };
}

// The place of an A1 reference, row and column from 0.
export function placeOf(ref: string): [row: number, column: number] {
    const [, letters, digits] = /^([A-Z]+)(\d+)$/.exec(ref) ?? ['', 'A', '1'];
    let column = 0;
    for (const letter of letters) column = column * 26 + letter.charCodeAt(0) - 64;
    return [Number(digits) - 1, column - 1];
}

export function cellAt(sheet: ListedSheet, ref: string): ListedCell | undefined {
    const [row, column] = placeOf(ref);
    return sheet.cells.find((cell) => cell[0] === row && cell[1] === column)?.[2];
}

// Each band covers its columns up to the next band's first, and each run its rows up to the next run's start.
export function lookAt(sheet: ListedSheet, ref: string): CellAttrs {
    const [row, column] = placeOf(ref);
    let id = 0;
    for (let at = 0; at < sheet.bands.length; ) {
        const [first, count] = [sheet.bands[at], sheet.bands[at + 1]];
        if (first > column) break;
        id = 0;
        for (let pair = at + 2; pair < at + 2 + 2 * count && sheet.bands[pair] <= row; pair += 2)
            id = sheet.bands[pair + 1];
        at += 2 + 2 * count;
    }
    return id === 0 ? {} : sheet.looks[id - 1];
}

// Other sheets a formula names are read by their names in `book`.
export function formulaAt(sheet: ListedSheet, ref: string, book: readonly ListedSheet[] = [sheet]): string | undefined {
    const [row, column] = placeOf(ref);
    const stored = cellAt(sheet, ref)?.f;
    const tree = stored === undefined ? undefined : parseStored(stored);
    if (!tree || 'reason' in tree) return stored;
    const names = new Map(book.map(({ id, fields }) => [id, fields.name]));
    return printA1(tree, row, column, (id) => names.get(id) ?? id);
}

export function lineAt(lines: ListedSheet['rows'], line: number): LineAttrs | undefined {
    return lines.find(([[first, last]]) => line >= first && line <= last)?.[1];
}

type Unordered<R> = R extends unknown ? Omit<R, 'order'> : never;

// A sheet's rules of one kind, first to last by their order keys, each without its key.
export function ruleList(
    rules: Readonly<Record<string, ConditionalFormatRecord>> | undefined,
): Unordered<ConditionalFormatRecord>[];
export function ruleList(rules: Readonly<Record<string, ValidationRecord>> | undefined): Unordered<ValidationRecord>[];
export function ruleList(rules: Readonly<Record<string, ConditionalFormatRecord | ValidationRecord>> | undefined) {
    return Object.entries(rules ?? {})
        .sort(([a, x], [b, y]) => (x.order === y.order ? (a < b ? -1 : 1) : x.order < y.order ? -1 : 1))
        .map(([, { order: _, ...rule }]) => rule);
}

// The validation rule over each cell a sheet's rules cover, the last in order winning, keyed "r_c" in row order.
export function rulesByCell(
    rules: Readonly<Record<string, ValidationRecord>> | undefined,
): Record<string, DataValidationRule> {
    const cells: [number, number, DataValidationRule][] = [];
    for (const { ranges, rule } of ruleList(rules)) {
        for (const [top, left, bottom, right] of ranges) {
            for (let row = top; row <= bottom; row += 1) {
                for (let column = left; column <= right; column += 1) cells.push([row, column, rule]);
            }
        }
    }
    cells.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    return Object.fromEntries(cells.map(([row, column, rule]) => [`${row}_${column}`, rule]));
}

// Each place a sheet holds, a cell or a look alone, as its look's keys and its content's, keyed "r:c".
export function placesOf(sheet: ListedSheet): Map<string, CellAttrs & ListedCell> {
    const places = new Map(sheet.cells.map(([row, column, cell]): [string, ListedCell] => [`${row}:${column}`, cell]));
    for (let at = 0; at < sheet.bands.length; at += 2 + 2 * sheet.bands[at + 1])
        for (let pair = 0; pair < sheet.bands[at + 1]; pair += 1) {
            const key = `${sheet.bands[at + 2 + 2 * pair]}:${sheet.bands[at]}`;
            if (sheet.bands[at + 3 + 2 * pair] !== 0 && !places.has(key)) places.set(key, {});
        }
    return new Map(
        [...places].map(([key, cell]) => {
            const [row, column] = key.split(':').map(Number);
            return [key, { ...lookAt(sheet, `${columnLabel(column)}${row + 1}`), ...cell }];
        }),
    );
}

// A sheet's links, keyed "r_c".
export function linksOf(sheet: ListedSheet): Record<string, CellLink> {
    return Object.fromEntries(
        sheet.cells.flatMap(([row, column, { link }]) => (link ? [[`${row}_${column}`, link]] : [])),
    );
}
