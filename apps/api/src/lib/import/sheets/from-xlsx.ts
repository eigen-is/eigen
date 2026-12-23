// Reads an xlsx file into the sheets of Eigen's workbook, straight from the SpreadsheetML, with the pictures and the
// warnings for what it left out. It runs in the transform process, which an xlsx import, convert or insert hands the
// file to, and the sheets it reads become a whole book or the tabs a `sheet` op adds to one.

import { FUNCTIONS, staysFixed } from '@workspace/formula';
import {
    intersect,
    MOST_TEXT,
    parseXlsx,
    resolveTables,
    sheetNameKey,
    storedKey,
    storedText,
} from '@workspace/formula/text';
import { REFERENCE_COLUMN_COUNT, REFERENCE_ROW_COUNT } from '@workspace/lib/sheets';
import { MAX_SHEETS } from '@workspace/lib/sheets/limits';
import type { CellAttrs, CellRun, SheetContent, Span } from '@workspace/lib/sheets/ops';
import { pushCell, runCell } from '@workspace/lib/sheets/ops';
import { generateKeyBetween } from '@workspace/lib/vector';
import { ApiError } from '../../core/errors';
import type { TransformWarning } from '../../document/transform/protocol';
import { lossCounter } from '../../document/transform/protocol';
import { budget } from '../../ooxml/budget';
import { drawingTheme } from '../../ooxml/drawingml';
import { optional } from '../../ooxml/opc';
import { legalSheetNames, MAX_FORMULA_LENGTH } from '../../ooxml/spreadsheetml';
import type { ImportedMedia } from '../image-types';
import { importMedia } from '../image-types';
import { IMPORT_MESSAGES, importError, TOO_MANY_CELLS, TOO_MUCH_TEXT } from '../messages';
import type { Grid, GridCell } from './cells';
import { readGrid } from './cells';
import type { Drawing } from './drawing';
import { placeDrawings, readSheetDrawing } from './drawing';
import { MAX_CELLS, MAX_INLINED_TEXT, MAX_TEXT } from './limits';
import { nameInliner } from './names';
import { readBudget, readInBatches, readXlsxPackage } from './package';
import { rowLines } from './rows';
import { readRules } from './rules';
import { readSharedStrings } from './strings';
import type { Look } from './styles';
import { defaultFontDigitWidth, NO_LOOK, normalFontSize, readDxfs, readLooks, themePalette } from './styles';
import { tableFinder } from './tables';
import { readWorksheet } from './worksheet';

type XlsxOptions = {
    maxMediaBytes: number;
    // The names of the workbook the sheets join, which none of them may take.
    reserved: readonly string[];
    // The id of the sheet read at `index`.
    sheetId(index: number): string;
};

// Every worksheet's grid and what lies past it, charged against the output budget as it is read, a shared string once
// per copy. A chart sheet is a sheet without a grid, and what was left out comes back as warnings.
export function readXlsx(
    bytes: Uint8Array,
    options: XlsxOptions,
): { sheets: SheetContent[]; formulas: string[]; media: ImportedMedia[]; warnings: TransformWarning[] } {
    try {
        const book = readXlsxPackage(bytes);
        const reads = readBudget();
        const palette = themePalette(book.theme);
        const looks = readLooks(book.styles, palette);
        // Style 0, the Normal style, is what the cells the file leaves plain wear; its font's size is what the default
        // row fits.
        const normal = looks[0] ?? NO_LOOK;
        const normalSize = normalFontSize(book.styles, palette);
        const strings = readSharedStrings(book.sharedStrings, palette, reads);
        const dxfs = readDxfs(book.styles, palette);
        const digitWidth = defaultFontDigitWidth(book.styles);
        const { google } = book;
        const { tooLarge } = IMPORT_MESSAGES.xlsx;
        const emitted = {
            cells: budget(MAX_CELLS, TOO_MANY_CELLS),
            text: budget(MAX_TEXT, tooLarge),
            inlined: budget(MAX_INLINED_TEXT, tooLarge),
            values: budget(MOST_TEXT, TOO_MUCH_TEXT),
        };
        const charge = (cells: number, text: number) => {
            emitted.cells.charge(cells);
            emitted.text.charge(text);
        };
        const losses = lossCounter();
        const filledColumns = budget(MAX_CELLS, tooLarge);
        // The stored keys whose cells keep the value they came with.
        const fixedKeys = new Set<string>();
        const inline = nameInliner(book.definedNames, losses.lost, emitted.inlined.charge);
        const read = book.sheets.filter(({ path }) => book.pkg.zip.entry(path) !== undefined);
        // No workbook holds more, and their names are repaired against each other before a sheet is weighed.
        if (read.length > MAX_SHEETS) throw new ApiError(413, tooLarge);
        const ids = read.map((_, index) => options.sheetId(index));
        const names = legalSheetNames(
            read.map(({ name }) => name),
            options.reserved,
        );
        // The file's formulas, charts, lists and links name a sheet as the file writes it, the first of two alike, so
        // a repaired sheet is found by its old name, and each stores the sheet's id.
        const byKey = new Map<string, { id: string }>();
        for (const [index, { name }] of read.entries())
            if (!byKey.has(sheetNameKey(name))) byKey.set(sheetNameKey(name), { id: ids[index] });
        const findWritten = (name: string) => byKey.get(sheetNameKey(name));
        // A damaged rels part costs the sheet's external links and tables, not the workbook.
        const relsOf = read.map(({ path }) => optional(() => book.pkg.relationships(path)) ?? new Map());
        const findTable = tableFinder(
            book.pkg,
            ids.map((id, index) => ({ id, rels: relsOf[index] })),
        );
        const sheets: SheetContent[] = [];
        // Every sheet's formulas name their texts in this one list.
        const texts = new Map<string, number>();
        const drawings: Drawing[] = [];
        let order: string | null = null;
        for (const [index, { name: written, path, hidden, chartSheet }] of read.entries()) {
            const part = book.pkg.zip.read(path);
            if (!part) continue;
            const id = ids[index];
            // No Excel writes a longer formula, and one would be inlined and parsed before its key is weighed. A plain
            // cell's formula gets the @ where an Excel without dynamic arrays read one cell of a range.
            const keyOf = (formula: string, row: number, column: number, plain: boolean) => {
                if (formula.length > MAX_FORMULA_LENGTH) return undefined;
                const typed = `=${inline(formula, written)}`;
                const parsed = parseXlsx(typed, row, column, findWritten);
                if ('reason' in parsed) {
                    const text = storedText(typed, row, column, findWritten);
                    return typeof text === 'string' ? text : undefined;
                }
                const resolved = resolveTables(parsed, id, row, findTable);
                const intersected = plain ? intersect(resolved, FUNCTIONS) : resolved;
                const tree = 'reason' in intersected ? resolved : intersected;
                const key = storedKey(tree);
                if (typeof key !== 'string') return undefined;
                if (staysFixed(tree, FUNCTIONS)) fixedKeys.add(key);
                return key;
            };
            // The rest is parsed before the rows, so the links are placed when the grid reads its cells.
            const { rest, children } = readInBatches(part, 'sheetData', 'row', reads);
            const rels = relsOf[index];
            const worksheet = readWorksheet(rest, {
                id,
                findSheet: findWritten,
                lost: losses.lost,
                digitWidth,
                google,
                normalSize,
                rels,
                palette,
                looks,
                charge,
            });
            const grid = readGrid(children, {
                looks,
                columns: worksheet.looks,
                strings,
                date1904: book.date1904,
                palette,
                charge,
                chargeValue: emitted.values.charge,
                links: worksheet.links,
                stored: keyOf,
                fixed: (key) => fixedKeys.has(key),
                lost: losses.lost,
                spendColumns: filledColumns.spend,
            });
            order = generateKeyBetween(order, null);
            const merge = Object.fromEntries(worksheet.merges.map((rect) => [`${id}/${rect[0]}_${rect[1]}`, { rect }]));
            const sheet: SheetContent = {
                id,
                fields: { name: names[index], order, ...(hidden && { hide: 1 }), ...worksheet.fields },
                ...cellsAndBands(grid, worksheet.looks, normal, charge, texts),
                rows: rowLines(grid, worksheet, normalSize),
                columns: worksheet.columns,
                records: {
                    ...(worksheet.merges.length > 0 && { merge }),
                    ...(worksheet.filter && { filter: { [id]: { rect: worksheet.filter } } }),
                    ...readRules(rest, {
                        id,
                        dxfs,
                        palette,
                        date1904: book.date1904,
                        dates: grid.dates,
                        charge,
                        chargeElements: reads.elements.charge,
                        lost: losses.lost,
                        findSheet: findWritten,
                        formula: (formula) =>
                            formula.length > MAX_FORMULA_LENGTH ? undefined : inline(formula, written),
                        key: (formula, row, column) => keyOf(formula, row, column, false),
                    }),
                },
            };
            sheets.push(sheet);
            const drawing = readSheetDrawing(book.pkg, rest, rels);
            if (drawing) drawings.push({ sheet, chartSheet, ...drawing });
        }
        // An import replaces the document's sheets: none read is a file it can't read, never an empty spreadsheet.
        if (sheets.length === 0) throw new ApiError(400, IMPORT_MESSAGES.xlsx.invalid);
        const files = importMedia('xlsx', book.pkg.readMedia, options.maxMediaBytes);
        placeDrawings(drawings, {
            pkg: book.pkg,
            theme: drawingTheme(book.theme),
            sheetId: (name) => findWritten(name)?.id,
            spend: reads.elements.spend,
            charge,
            mediaName: files.name,
            lost: losses.lost,
        });
        // Excel refuses to hide every sheet, and the editor opens on one it shows.
        if (sheets.every(({ fields }) => fields.hide === 1)) delete sheets[0].fields.hide;
        return { sheets, formulas: [...texts.keys()], media: files.media, warnings: losses.warnings() };
    } catch (error) {
        throw importError(error, 'xlsx');
    }
}

// The grid's places in column order, its cells in runs and each look listed once per sheet, over the column looks and
// the custom-format rows that cross them. The work is the column cuts times the rows' runs, which are charged as cells.
function cellsAndBands(
    grid: Grid,
    columnLooks: readonly [Span, Look][],
    plain: Look,
    charge: (cells: number, text: number) => void,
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
    // The custom-format rows as runs, [first, last, id], neighbouring rows of one look joined.
    const rowRuns: [number, number, number][] = [];
    for (const [row, look] of [...grid.looks].sort(([a], [b]) => a - b)) {
        const id = lookId(look);
        const previous = rowRuns.at(-1);
        if (previous && previous[1] === row - 1 && previous[2] === id) previous[1] = row;
        else rowRuns.push([row, row, id]);
    }
    const cuts = new Set([0]);
    for (const [[first, last]] of columnLooks) cuts.add(first).add(last + 1);
    for (const column of byColumn.keys()) cuts.add(column).add(column + 1);
    const bands: number[] = [];
    // The runs of the last band, which go on until a band of other runs: the grid starts plain.
    let previous: number[] = [];
    let at = 0;
    for (const first of [...cuts].filter((cut) => cut < REFERENCE_COLUMN_COUNT).sort((a, b) => a - b)) {
        charge(rowRuns.length, 0);
        while (at < columnLooks.length && columnLooks[at][0][1] < first) at += 1;
        const columnId = lookId(at < columnLooks.length && columnLooks[at][0][0] <= first ? columnLooks[at][1] : plain);
        // What the column wears below its cells, from row 0: its own look, crossed by the rows'.
        const below = [0, columnId];
        const lay = (row: number, id: number) => {
            if (below[below.length - 1] !== id) below.push(row, id);
        };
        for (const [index, [top, bottom, id]] of rowRuns.entries()) {
            lay(top, id);
            if (bottom + 1 < REFERENCE_ROW_COUNT && rowRuns[index + 1]?.[0] !== bottom + 1) lay(bottom + 1, columnId);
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
