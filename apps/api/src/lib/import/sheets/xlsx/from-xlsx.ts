// Reads an xlsx file into the sheets of Eigen's workbook, straight from the SpreadsheetML, with the pictures and the
// warnings for what it left out. It runs in the transform process, which an xlsx import, convert or insert hands the
// file to, and the sheets it reads become a whole book or the tabs a `sheet` op adds to one.

import { FUNCTIONS, staysFixed } from '@workspace/formula';
import { intersect, parseXlsx, resolveTables, storedKey, storedText } from '@workspace/formula/text';
import type { SheetContent } from '@workspace/lib/sheets/ops';
import { generateKeyBetween } from '@workspace/lib/vector';
import { budget } from '../../../core/budget';
import { optional } from '../../../core/xml-package';
import { lossCounter } from '../../../document/transform/protocol';
import { drawingTheme } from '../../../ooxml/drawingml';
import { MAX_FORMULA_LENGTH } from '../../../ooxml/spreadsheetml';
import { importMedia } from '../../media';
import { IMPORT_MESSAGES, importError } from '../../messages';
import { LAST_MARK } from '../../upright-jpeg';
import { cellsAndBands } from '../bands';
import { readBudget } from '../batches';
import type { ReadOptions, ReadSheets } from '../book';
import { identifySheets, outputBudget, requireSheets } from '../book';
import { MAX_INLINED_TEXT } from '../limits';
import { nameInliner } from '../names';
import { rowLines } from '../rows';
import { readGrid } from './cells';
import type { Drawing } from './drawing';
import { drawingPath, placeDrawings } from './drawing';
import { readInBatches, readXlsxPackage } from './package';
import { readRules } from './rules';
import { readSharedStrings } from './strings';
import { defaultFontDigitWidth, NO_LOOK, normalFontSize, readDxfs, readLooks, themePalette } from './styles';
import { tableFinder } from './tables';
import { readWorksheet } from './worksheet';

// Every worksheet's grid and what lies past it, charged against the output budget as it is read, a shared string once
// per copy. A chart sheet is a sheet without a grid, and what was left out comes back as warnings.
export function readXlsx(bytes: Uint8Array, options: ReadOptions): ReadSheets {
    try {
        const book = readXlsxPackage(bytes);
        const reads = readBudget(IMPORT_MESSAGES.xlsx.tooLarge);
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
        const { charge, chargeValue } = outputBudget(tooLarge);
        const inlined = budget(MAX_INLINED_TEXT, tooLarge);
        const losses = lossCounter();
        // The stored keys whose cells keep the value they came with.
        const fixedKeys = new Set<string>();
        const inlineOn = nameInliner(book.definedNames, losses.lost, inlined.charge);
        const read = book.sheets.filter(({ path }) => book.pkg.zip.entry(path) !== undefined);
        const { ids, names, findSheet } = identifySheets(
            read.map(({ name }) => name),
            options,
            tooLarge,
        );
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
            const inline = inlineOn(written);
            // No Excel writes a longer formula, and one would be inlined and parsed before its key is weighed. A plain
            // cell's formula gets the @ where an Excel without dynamic arrays read one cell of a range.
            const keyOf = (formula: string, row: number, column: number, plain: boolean) => {
                if (formula.length > MAX_FORMULA_LENGTH) return undefined;
                const typed = `=${inline(formula)}`;
                const parsed = parseXlsx(typed, row, column, findSheet);
                if ('reason' in parsed) {
                    const text = storedText(typed, row, column, findSheet);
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
                findSheet,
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
                chargeValue,
                links: worksheet.links,
                stored: keyOf,
                fixed: (key) => fixedKeys.has(key),
                lost: losses.lost,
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
                        findSheet,
                        formula: (formula) => (formula.length > MAX_FORMULA_LENGTH ? undefined : inline(formula)),
                        key: (formula, row, column) => keyOf(formula, row, column, false),
                    }),
                },
            };
            sheets.push(sheet);
            const drawing = drawingPath(rest, rels);
            if (drawing) drawings.push({ sheet, chartSheet, path: drawing });
        }
        requireSheets(sheets, IMPORT_MESSAGES.xlsx.invalid);
        const files = importMedia('xlsx', book.pkg.readMedia, options.maxMediaBytes, LAST_MARK.quarterTurn);
        placeDrawings(drawings, {
            pkg: book.pkg,
            theme: drawingTheme(book.theme),
            sheetId: (name) => findSheet(name)?.id,
            spend: reads.elements.spend,
            charge,
            mediaName: files.name,
            lost: losses.lost,
        });
        return { sheets, formulas: [...texts.keys()], media: files.media, warnings: losses.warnings() };
    } catch (error) {
        throw importError(error, 'xlsx');
    }
}
