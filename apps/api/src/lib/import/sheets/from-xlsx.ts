// Reads an xlsx file into the sheets of Eigen's workbook, straight from the SpreadsheetML, with the pictures and the
// warnings for what it left out. It runs in the transform process, which an xlsx import, convert or insert hands the
// file to, and the sheets it reads become a whole book or the tabs a `sheet` op adds to one.

import { FUNCTIONS } from '@workspace/formula';
import {
    intersect,
    MOST_TEXT,
    parseA1,
    parseXlsx,
    printA1,
    resolveTables,
    sheetNameKey,
    storedKey,
    storedText,
} from '@workspace/formula/text';
import { ptToPx } from '@workspace/lib/docs/eigendoc';
import {
    cellFontName,
    cellFontSize,
    fittedRowHeight,
    REFERENCE_COLUMN_COUNT,
    REFERENCE_ROW_COUNT,
    SHEET_DEFAULT_FONT,
} from '@workspace/lib/sheets';
import { MAX_SHEETS } from '@workspace/lib/sheets/limits';
import type { CellAttrs, CellContent, CellRun, LineAttrs, Rect, SheetContent, Span } from '@workspace/lib/sheets/ops';
import { pushCell, runCell } from '@workspace/lib/sheets/ops';
import { advanceOf, generateKeyBetween, textFace } from '@workspace/lib/vector';
import { breaksLineAfter } from '@workspace/sheet/engine';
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
import { cellKey, readGrid, spanAt } from './cells';
import type { Drawing } from './drawing';
import { placeDrawings, readSheetDrawing } from './drawing';
import { MAX_CELLS, MAX_INLINED_TEXT, MAX_TEXT } from './limits';
import { nameInliner } from './names';
import { readBudget, readInBatches, readXlsxPackage } from './package';
import { readRules } from './rules';
import { readSharedStrings } from './strings';
import type { Look } from './styles';
import { defaultFontDigitWidth, NO_LOOK, normalFontSize, readDxfs, readLooks, themePalette } from './styles';
import { tableFinder } from './tables';
import type { Worksheet } from './worksheet';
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
        const inline = nameInliner(book.definedNames, losses.lost, emitted.inlined.charge);
        const read = book.sheets.filter(({ path }) => book.pkg.zip.entry(path) !== undefined);
        // No workbook holds more, and their names are repaired against each other before a sheet is weighed.
        if (read.length > MAX_SHEETS) throw new ApiError(413, tooLarge);
        const ids = read.map((_, index) => options.sheetId(index));
        const names = legalSheetNames(
            read.map(({ name }) => name),
            options.reserved,
        );
        // The file's formulas and charts name a sheet as the file writes it, the first of two alike, so a repaired
        // sheet is found by its old name. A stored key names a sheet by its id, and a list or a link by its name.
        const byKey = new Map<string, { id: string }>();
        for (const [index, { name }] of read.entries())
            if (!byKey.has(sheetNameKey(name))) byKey.set(sheetNameKey(name), { id: ids[index] });
        const findWritten = (name: string) => byKey.get(sheetNameKey(name));
        const nameOf = new Map(ids.map((id, index) => [id, names[index]]));
        const repaired = read.some(({ name }, index) => name !== names[index]);
        const rename = (typed: string) => {
            if (!repaired) return typed;
            const tree = parseA1(typed, 0, 0, findWritten);
            return 'reason' in tree ? typed : printA1(tree, 0, 0, (id) => nameOf.get(id));
        };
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
            // No Excel writes a longer formula, and one would be inlined and parsed before its key is weighed. A
            // plain cell's formula gets the @ where an Excel without dynamic arrays read one cell of a range, once its
            // tables are the ranges they are; at Excel's deepest nesting the @ is one level too deep, and it goes.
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
                const key = storedKey('reason' in intersected ? resolved : intersected);
                return typeof key === 'string' ? key : undefined;
            };
            // The rest is parsed before the rows, so the links are placed when the grid reads its cells.
            const { rest, children } = readInBatches(part, 'sheetData', 'row', reads);
            const rels = relsOf[index];
            const worksheet = readWorksheet(rest, { digitWidth, normalSize, rels, palette, looks, charge });
            for (const [key, link] of repaired ? worksheet.links : []) {
                const target = link.type === 'sheet' ? findWritten(link.address) : undefined;
                if (target) worksheet.links.set(key, { ...link, address: nameOf.get(target.id) ?? link.address });
                else if (link.type === 'cellrange')
                    worksheet.links.set(key, { ...link, address: rename(`=${link.address}`).slice(1) });
            }
            const grid = readGrid(children, {
                looks,
                columns: worksheet.looks,
                strings,
                date1904: book.date1904,
                palette,
                charge,
                chargeValue: emitted.values.charge,
                links: worksheet.links,
                stored: (formula, row, column, plain) => {
                    const key = keyOf(formula, row, column, plain);
                    if (key === undefined) losses.lost('formulas-dropped');
                    return key;
                },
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
                        formula: (formula) =>
                            formula.length > MAX_FORMULA_LENGTH
                                ? undefined
                                : rename(`=${inline(formula, written)}`).slice(1),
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

// The rows' sizes, custom and hidden flags, as spans of equal rows. A row the file sizes keeps its size, and any other
// is as tall as its tallest text, when that is taller than the default. An empty cell counts for nothing, as in the editor's
// row fit, where Google Sheets grows a row to an empty cell's font.
// A merge one row tall is measured across its columns; one over several rows, and a cell a merge covers, count for
// nothing, as the editor's row fit counts them.
function rowLines(grid: Grid, { fields, columns, merges }: Worksheet, normalSize: number): [Span, LineAttrs][] {
    const { defaultRowHeight, defaultColWidth } = fields;
    const widthOf = (column: number) => spanAt(columns, column)?.size ?? defaultColWidth;
    // Each merged cell's merge, charged from the merge's area when the worksheet was read.
    const mergeOf = new Map<number, Rect>();
    for (const rect of merges) {
        for (let row = rect[0]; row <= rect[2]; row++)
            for (let column = rect[1]; column <= rect[3]; column++) mergeOf.set(cellKey(row, column), rect);
    }
    const sizes = new Map<number, number>();
    for (const { row, column, look, cell } of grid.cells) {
        // A height without customHeight is the one Excel fitted the row to when it saved: only a row without one fits.
        if (!cell || grid.heights.has(row)) continue;
        const merge = mergeOf.get(cellKey(row, column));
        if (merge && (merge[0] !== merge[2] || merge[1] !== column)) continue;
        let width = 0;
        for (let at = column; at <= (merge?.[3] ?? column); at++) width += widthOf(at);
        // A line is as tall as its largest rich run, as the writer's refitsOnOpen counts it.
        const size = cellFontSize(
            (cell?.s ?? []).reduce((largest, run) => Math.max(largest, run.fs ?? 0), look.attrs.fs ?? normalSize),
        );
        const lines = look.attrs.tb === '2' ? wrappedLines(cell, look.attrs, width - TEXT_INSET) : 1;
        const height = fittedRowHeight(lines, size);
        if (height > Math.max(defaultRowHeight, sizes.get(row) ?? 0)) sizes.set(row, height);
    }
    // A row at the sheet's default height has none of its own.
    for (const [row, points] of grid.heights) {
        const pixels = Math.round(ptToPx(points));
        if (pixels !== defaultRowHeight) sizes.set(row, pixels);
    }
    const lines: [Span, LineAttrs][] = [];
    for (const row of [...new Set([...sizes.keys(), ...grid.custom, ...grid.hidden])].sort((a, b) => a - b)) {
        const attrs: LineAttrs = {};
        const size = sizes.get(row);
        if (size !== undefined) attrs.size = size;
        if (grid.custom.has(row)) attrs.custom = 1;
        if (grid.hidden.has(row)) attrs.hidden = 1;
        const previous = lines.at(-1);
        if (
            previous?.[0][1] === row - 1 &&
            previous[1].size === size &&
            previous[1].custom === attrs.custom &&
            previous[1].hidden === attrs.hidden
        ) {
            previous[0] = [previous[0][0], row];
        } else lines.push([[row, row], attrs]);
    }
    return lines;
}

// The grid's canvas lays a cell's text out 2 px in from each side.
const TEXT_INSET = 4;

// The lines a wrapped cell's text takes in `room` px, broken as the grid's canvas breaks it, in the advances of the face
// each run paints in. A line of spaces alone draws nothing and counts none, unless a line break opened it. A
// number, a date or a boolean never wraps, and an empty cell draws one line.
function wrappedLines(cell: CellContent | undefined, look: CellAttrs, room: number): number {
    const runs = cell?.s ?? (typeof cell?.v === 'string' ? [{ ...look, v: cell.v }] : []);
    let lines = 0;
    // The line being filled: its px, those after its last break, whether it holds a glyph, before that break too, and
    // whether the text's start or a line break opened it.
    let width = 0;
    let tail = 0;
    let ink = false;
    let inkBeforeBreak = false;
    let opened = true;
    for (const run of runs) {
        const face = textFace(cellFontName(run.ff) ?? SHEET_DEFAULT_FONT.name, run.bl === 1);
        const pxPerUnit = ptToPx(cellFontSize(run.fs)) / 1000;
        const text = run.v;
        for (let at = 0; at < text.length; at++) {
            const code = text.charCodeAt(at);
            if (code === 10 || code === 13) {
                if (code === 13 && text.charCodeAt(at + 1) === 10) at++;
                if (ink || opened) lines++;
                width = tail = 0;
                ink = inkBeforeBreak = false;
                opened = true;
                continue;
            }
            const advance = advanceOf(face, code) * pxPerUnit;
            const breaks = breaksLineAfter(code);
            if (width > 0 && width + advance > room) {
                opened = false;
                if (!breaks && tail < width) {
                    // The word after the break moves down, and breaks before this character when it still passes.
                    if (inkBeforeBreak) lines++;
                    width = tail;
                    ink = tail > 0;
                    if (ink && width + advance > room) {
                        lines++;
                        width = 0;
                        ink = false;
                    }
                } else {
                    if (ink) lines++;
                    width = 0;
                    ink = false;
                }
                tail = width;
                inkBeforeBreak = false;
            }
            width += advance;
            tail += advance;
            if (code !== 32) ink = true;
            if (breaks) {
                tail = 0;
                inkBeforeBreak = ink;
            }
        }
    }
    return lines + (ink || opened ? 1 : 0);
}
