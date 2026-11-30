// Reads an xlsx file into the sheets of Eigen's workbook, straight from the SpreadsheetML, with the pictures and the
// warnings for what it left out. It runs in the transform process, which an xlsx import, convert or insert hands the
// file to, and the sheets it reads become a whole book or the tabs a `sheet` op adds to one.

import { parseA1, printA1, sheetNameKey, storedText } from '@workspace/formula/text';
import { ptToPx } from '@workspace/lib/docs/eigendoc';
import { REFERENCE_COLUMN_COUNT, REFERENCE_ROW_COUNT } from '@workspace/lib/sheets';
import type { CellAttrs, CellRecord, LineAttrs, Placed, Rect, SheetContent, Span } from '@workspace/lib/sheets/ops';
import { generateKeyBetween } from '@workspace/lib/vector';
import { legalSheetNames } from '@workspace/sheet/engine';
import { ApiError } from '../../core/errors';
import type { TransformWarning } from '../../document/transform/protocol';
import { lossCounter } from '../../document/transform/protocol';
import { budget } from '../../ooxml/budget';
import { drawingTheme } from '../../ooxml/drawingml';
import { optional } from '../../ooxml/opc';
import { DEFAULT_FONT_SIZE_PT } from '../../ooxml/spreadsheetml';
import type { ImportedMedia } from '../image-types';
import { importMedia } from '../image-types';
import { IMPORT_MESSAGES, importError, TOO_MANY_CELLS } from '../messages';
import type { Grid, GridCell } from './cells';
import { cellKey, readGrid } from './cells';
import type { Drawing } from './drawing';
import { placeDrawings, readSheetDrawing } from './drawing';
import { MAX_CELLS, MAX_INLINED_TEXT, MAX_TEXT } from './limits';
import { nameInliner } from './names';
import { readBudget, readInBatches, readXlsxPackage } from './package';
import { readRules } from './rules';
import { readSharedStrings } from './strings';
import type { Look } from './styles';
import { defaultFontDigitWidth, readDxfs, readLooks, themePalette } from './styles';
import type { Worksheet } from './worksheet';
import { readWorksheet } from './worksheet';

export type XlsxOptions = {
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
): { sheets: SheetContent[]; media: ImportedMedia[]; warnings: TransformWarning[] } {
    try {
        const book = readXlsxPackage(bytes);
        const reads = readBudget();
        const palette = themePalette(book.theme);
        const looks = readLooks(book.styles, palette);
        const strings = readSharedStrings(book.sharedStrings, palette, reads);
        const dxfs = readDxfs(book.styles, palette);
        const digitWidth = defaultFontDigitWidth(book.styles);
        const { tooLarge } = IMPORT_MESSAGES.xlsx;
        const emitted = {
            cells: budget(MAX_CELLS, TOO_MANY_CELLS),
            text: budget(MAX_TEXT, tooLarge),
            inlined: budget(MAX_INLINED_TEXT, tooLarge),
        };
        const charge = (cells: number, text: number) => {
            emitted.cells.charge(cells);
            emitted.text.charge(text);
        };
        const losses = lossCounter();
        const inline = nameInliner(book.definedNames, losses.lost, emitted.inlined.charge);
        const read = book.sheets.filter(({ path }) => book.pkg.zip.entry(path) !== undefined);
        const ids = read.map((_, index) => options.sheetId(index));
        const names = legalSheetNames(
            read.map(({ name }) => name),
            options.reserved,
        );
        // The file's formulas and a chart's refs name sheets as the file writes them, so a repaired name is read under
        // the name it had, and two of one name mean the first. A cell's stored key names a sheet by its id; a rule's
        // formula, a list and a link by its name.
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
        const sheets: SheetContent[] = [];
        const drawings: Drawing[] = [];
        let order: string | null = null;
        for (const [index, { name: written, path, hidden, chartSheet }] of read.entries()) {
            const part = book.pkg.zip.read(path);
            if (!part) continue;
            const id = ids[index];
            // The rest is parsed before the rows, so the links are placed when the grid reads its cells.
            const { rest, children } = readInBatches(part, 'sheetData', 'row', reads);
            // A damaged rels part costs the external links, not the workbook.
            const rels = optional(() => book.pkg.relationships(path)) ?? new Map();
            const worksheet = readWorksheet(rest, { digitWidth, rels, palette, charge });
            for (const [key, link] of repaired ? worksheet.links : []) {
                const target = link.type === 'sheet' ? findWritten(link.address) : undefined;
                if (target) worksheet.links.set(key, { ...link, address: nameOf.get(target.id) ?? link.address });
                else if (link.type === 'cellrange')
                    worksheet.links.set(key, { ...link, address: rename(`=${link.address}`).slice(1) });
            }
            const grid = readGrid(children, {
                looks,
                strings,
                date1904: book.date1904,
                palette,
                charge,
                links: worksheet.links,
                stored: (formula, row, column) => {
                    const key = storedText(`=${inline(formula, written)}`, row, column, findWritten);
                    if (typeof key === 'string') return key;
                    losses.lost('formulas-dropped');
                    return undefined;
                },
            });
            order = generateKeyBetween(order, null);
            const merge = Object.fromEntries(worksheet.merges.map((rect) => [`${id}/${rect[0]}_${rect[1]}`, { rect }]));
            const sheet: SheetContent = {
                id,
                fields: { name: names[index], order, ...(hidden && { hide: 1 }), ...worksheet.fields },
                ...cellsAndBands(grid.cells),
                rows: rowLines(grid, worksheet),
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
                        formula: (formula) => rename(`=${inline(formula, written)}`).slice(1),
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
        return { sheets, media: files.media, warnings: losses.warnings() };
    } catch (error) {
        throw importError(error, 'xlsx');
    }
}

// The grid's places in column order, each wearing its look: a look is listed once per sheet, and a column's bands
// cover the rows it holds, plain between them.
function cellsAndBands(places: readonly GridCell[]): Pick<SheetContent, 'cells' | 'looks' | 'bands'> {
    const byColumn = new Map<number, GridCell[]>();
    for (const place of places) {
        const column = byColumn.get(place.column);
        if (column) column.push(place);
        else byColumn.set(place.column, [place]);
    }
    const cells: Placed<CellRecord>[] = [];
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
    const bands: number[] = [];
    // The last column a band styles, so the column after it is plain again.
    let styled = -1;
    for (const column of [...byColumn.keys()].sort((a, b) => a - b)) {
        const runs: number[] = [];
        let last = 0;
        let next = 0;
        for (const { row, look, cell } of (byColumn.get(column) ?? []).sort((a, b) => a.row - b.row)) {
            if (row > next && last !== 0) {
                runs.push(next, 0);
                last = 0;
            }
            next = row + 1;
            const id = lookId(look);
            if (id !== last) runs.push(row, id);
            last = id;
            if (cell) cells.push([row, column, cell]);
        }
        if (last !== 0 && next < REFERENCE_ROW_COUNT) runs.push(next, 0);
        if (runs.length === 0) continue;
        if (styled + 1 < column) bands.push(styled + 1, 0);
        bands.push(column, runs.length / 2, ...runs);
        styled = column;
    }
    if (styled >= 0 && styled + 1 < REFERENCE_COLUMN_COUNT) bands.push(styled + 1, 0);
    return { cells, looks, bands };
}

// The rows' sizes and hidden flags, as spans of equal rows. A row the file sizes keeps its size, and any other is as
// tall as the tallest text Excel would fit it to, when that is taller than the sheet's default.
function rowLines(grid: Grid, { fields, columns, merges }: Worksheet): [Span, LineAttrs][] {
    const { defaultRowHeight, defaultColWidth } = fields;
    const widthOf = (column: number) => {
        const span = columns.find(([[first, last]]) => column >= first && column <= last);
        return span?.[1].size ?? defaultColWidth;
    };
    const mergeAt = new Map(merges.map((rect) => [cellKey(rect[0], rect[1]), rect]));
    const sizes = new Map<number, number>();
    for (const { row, column, look, cell } of grid.cells) {
        // Excel fits a row to its content only when the row's height is not custom.
        if (grid.custom.has(row) || !cell) continue;
        const height = Math.round(estimateCellHeight(look, cell, mergeAt.get(cellKey(row, column)), column, widthOf));
        if (height > Math.max(defaultRowHeight, sizes.get(row) ?? 0)) sizes.set(row, height);
    }
    // A row at the sheet's default height has none of its own.
    for (const [row, points] of grid.heights) {
        const pixels = Math.round(ptToPx(points));
        if (pixels !== defaultRowHeight) sizes.set(row, pixels);
    }
    const lines: [Span, LineAttrs][] = [];
    for (const row of [...new Set([...sizes.keys(), ...grid.hidden])].sort((a, b) => a - b)) {
        const attrs: LineAttrs = {};
        const size = sizes.get(row);
        if (size !== undefined) attrs.size = size;
        if (grid.hidden.has(row)) attrs.hidden = 1;
        const previous = lines.at(-1);
        if (previous?.[0][1] === row - 1 && previous[1].size === size && previous[1].hidden === attrs.hidden) {
            previous[0] = [previous[0][0], row];
        } else lines.push([[row, row], attrs]);
    }
    return lines;
}

const LINE_HEIGHT_FACTOR = 1.35;
// The padding a cell draws above and below its text, in px.
const CELL_PADDING = 6;
// An average glyph's width, as a share of the font size.
const GLYPH_WIDTH = 0.6;

function estimateCellHeight(
    look: Look,
    cell: CellRecord,
    merge: Rect | undefined,
    column: number,
    widthOf: (column: number) => number,
): number {
    // Excel's default font size for a cell whose look names none. A line is as tall as its largest rich run, as the
    // writer's refitsOnOpen counts it.
    const fontSize = (cell.s ?? []).reduce(
        (largest, run) => Math.max(largest, run.fs ?? 0),
        look.attrs.fs ?? DEFAULT_FONT_SIZE_PT,
    );
    const lineHeightPx = ptToPx(fontSize) * LINE_HEIGHT_FACTOR;
    // A number or a date never wraps, as Excel draws it on one line; an empty wrapped cell draws one line too.
    const wrapped = look.attrs.tb === '2' ? (cell.s?.map((run) => run.v).join('') ?? cell.v) : undefined;
    const text =
        typeof wrapped === 'boolean' ? (wrapped ? 'TRUE' : 'FALSE') : typeof wrapped === 'string' ? wrapped : '';
    if (!text) return fontSize > DEFAULT_FONT_SIZE_PT ? lineHeightPx + CELL_PADDING : 0;

    let cellWidth = 0;
    for (let at = column; at <= (merge?.[3] ?? column); at++) cellWidth += widthOf(at);
    const charsPerLine = Math.max(1, cellWidth / (fontSize * GLYPH_WIDTH));
    let totalLines = 0;
    for (const line of text.split('\n')) {
        totalLines += Math.max(1, Math.ceil(line.length / charsPerLine));
    }
    return totalLines * lineHeightPx + CELL_PADDING;
}
