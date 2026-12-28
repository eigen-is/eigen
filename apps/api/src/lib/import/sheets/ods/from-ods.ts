// The ods reader's entry: a file's bytes to the content of its sheets. A formula is stored by its key, as the workbook
// holds it, and one Eigen can't store leaves its cell the value the file saved.

import { FUNCTIONS, staysFixed } from '@workspace/formula';
import type { SheetFinder } from '@workspace/formula/text';
import {
    intersect,
    MAX_STORED_LENGTH,
    openFormulaText,
    parseOpenRange,
    parseXlsx,
    storedKey,
} from '@workspace/formula/text';
import { ODS_MIME } from '@workspace/lib/constants/mime';
import type { SheetContent } from '@workspace/lib/sheets/ops';
import { generateKeyBetween } from '@workspace/lib/vector';
import { budget } from '../../../core/budget';
import { ApiError } from '../../../core/errors';
import type { XmlElement } from '../../../core/xml';
import { optional } from '../../../core/xml-package';
import { lossCounter } from '../../../document/transform/protocol';
import { odfAttr, odfChild, odfChildren, odfWork } from '../../../odf/odf';
import { openPackage } from '../../../odf/package';
import { odfStyles } from '../../../odf/styles';
import { importMedia } from '../../media';
import { IMPORT_MESSAGES, importError } from '../../messages';
import { odfPictures } from '../../odf-media';
import { LAST_MARK } from '../../upright-jpeg';
import { cellsAndBands } from '../bands';
import { readBudget } from '../batches';
import type { ReadOptions, ReadSheets } from '../book';
import { identifySheets, outputBudget, requireSheets } from '../book';
import type { Grid } from '../grid';
import { cellKey } from '../grid';
import { MAX_INLINED_TEXT } from '../limits';
import { placeLink } from '../links';
import { nameInliner } from '../names';
import { rowLines } from '../rows';
import { FORMULA_CHAR_WORK, readGrid } from './cells';
import type { ObjectFrame, SheetObjects } from './drawing';
import { placeDrawings, readFrames } from './drawing';
import { definedNames } from './names';
import { readContent } from './package';
import { formatLists, namedValidations, readRules } from './rules';
import { keepResults, readSettings } from './settings';
import { PLAIN, readLooks } from './styles';
import { sheetViews } from './views';
import { readColumns, readFilters, readRowDefaults, readTab, rowsOf } from './worksheet';

// The largest of 939 real files, whose content.xml is 167 MB, takes half of it. A crafted file spends it in 7 seconds.
const MAX_ODS_WORK = 160_000_000;

// OpenFormula spells a reference and a newer function's name longer than Excel does, so its text may pass Excel's limit
// where the formula doesn't. Its key is weighed after.
const MAX_OPEN_FORMULA_LENGTH = 4 * MAX_STORED_LENGTH;

// The cells that show a date, by cellKey.
function datesOf({ cells }: Grid): Set<number> {
    return new Set(cells.flatMap(({ row, column, look }) => (look.isDate ? [cellKey(row, column)] : [])));
}

// The size a cell without one of its own shows its text in.
const NORMAL_SIZE_PT = 10;

export function readOds(bytes: Uint8Array, options: ReadOptions): ReadSheets {
    try {
        const { tooLarge, invalid } = IMPORT_MESSAGES.ods;
        const pkg = openPackage(bytes, ODS_MIME, IMPORT_MESSAGES.ods, MAX_ODS_WORK);
        const part = pkg.zip.read('content.xml');
        if (!part) throw new ApiError(400, invalid);
        const reads = readBudget(tooLarge);
        const content = readContent(part, reads);
        const { root } = content;
        const body = root && odfChild(root, 'office:body');
        const spreadsheet = body && odfChild(body, 'office:spreadsheet');
        if (!root || !spreadsheet) throw new ApiError(400, invalid);
        // A damaged styles part costs the looks, not the workbook.
        const styles = odfStyles(
            root,
            optional(() => pkg.part('styles.xml')),
            { 'table-cell': PLAIN },
        );
        const losses = lossCounter();
        const looks = readLooks(styles, losses.lost);
        const { charge, chargeValue } = outputBudget(tooLarge);
        const tables = odfChildren(spreadsheet, 'table:table').filter((table) => !isOtherFile(table));
        const written = tables.map((table) => odfAttr(table, 'table:name') ?? '');
        const { ids, names, findSheet } = identifySheets(written, options, tooLarge);
        const settings = readSettings(
            spreadsheet,
            optional(() => pkg.part('meta.xml')),
        );
        const inlined = budget(MAX_INLINED_TEXT, tooLarge);
        const inlineOn = nameInliner(definedNames(spreadsheet, tables), losses.lost, inlined.charge);
        // A damaged settings part costs the frozen panes and the grid's flag alone.
        const views = sheetViews(optional(() => pkg.part('settings.xml')));
        const filters = readFilters(spreadsheet, findSheet);
        const validations = namedValidations(spreadsheet);
        // Every sheet's formulas name their texts in this one list.
        const texts = new Map<string, number>();
        let order: string | null = null;
        const sheets: SheetContent[] = [];
        const objects: SheetObjects[] = [];
        for (const [index, table] of tables.entries()) {
            const id = ids[index];
            const columns = readColumns(table, looks);
            const frames: ObjectFrame[] = [];
            const shapes = odfChild(table, 'table:shapes');
            if (shapes)
                readFrames(shapes, { styles, lost: losses.lost }, (frame) => frames.push({ frame, row: 0, column: 0 }));
            const { formula, key, ...keys } = formulaKeys(findSheet, inlineOn(written[index]));
            const isListed = formatLists(table).length > 0;
            const grid = readGrid(rowsOf(table, content), {
                styles,
                looks,
                columns: columns.looks,
                charge,
                chargeValue,
                ...keys,
                maps: isListed ? new Map() : looks.maps,
                isValidated: validations.size > 0,
                place: (location) => placeLink(location, parseOpenRange(location, findSheet), { id, findSheet }),
                epoch: settings.epoch,
                onObject: (placed) => frames.push(placed),
                lost: losses.lost,
            });
            const { defaultRowHeight, rows } = readRowDefaults(grid.rows);
            const fields = { defaultColWidth: columns.defaultColWidth, defaultRowHeight };
            order = generateKeyBetween(order, null);
            const merge = Object.fromEntries(grid.merges.map((rect) => [`${id}/${rect[0]}_${rect[1]}`, { rect }]));
            const filter = filters.get(id);
            const sheet: SheetContent = {
                id,
                fields: {
                    name: names[index],
                    order,
                    ...readTab(table, styles),
                    ...views.get(odfAttr(table, 'table:name') ?? ''),
                    ...fields,
                },
                ...cellsAndBands(grid, columns.looks, looks.cell(undefined), charge, texts),
                rows: rowLines(
                    { ...grid, rows },
                    { fields, columns: columns.columns, merges: grid.merges },
                    NORMAL_SIZE_PT,
                ),
                columns: columns.columns,
                records: {
                    ...(grid.merges.length > 0 && { merge }),
                    ...(filter && { filter: { [id]: { rect: filter } } }),
                    ...readRules(table, grid.rules, {
                        id,
                        styles,
                        maps: looks.maps,
                        validations,
                        charge,
                        lost: losses.lost,
                        findSheet,
                        epoch: settings.epoch,
                        dates: settings.epoch === 0 ? new Set() : datesOf(grid),
                        formula,
                        key,
                    }),
                },
            };
            sheets.push(sheet);
            objects.push({ sheet, fields, frames });
        }
        requireSheets(sheets, invalid);
        const formulas = [...keepResults(sheets, texts, settings, losses.lost).keys()];
        const files = importMedia('ods', pkg.readMedia, options.maxMediaBytes, LAST_MARK.quarterTurn);
        placeDrawings(objects, {
            styles,
            object: pkg.object,
            picture: odfPictures(pkg.zip, files),
            data: { ranges: (name) => findSheet(name)?.id },
            charge,
            lost: losses.lost,
        });
        return { sheets, formulas, media: files.media, warnings: losses.warnings() };
    } catch (error) {
        throw importError(error, 'ods');
    }
}

// The sheets of other files LibreOffice keeps a copy of, for the formulas that read them.
function isOtherFile(table: XmlElement): boolean {
    return /^'.*'#/s.test(odfAttr(table, 'table:name') ?? '');
}

// How a sheet's formulas are stored, its names written into them.
function formulaKeys(findSheet: SheetFinder, inline: (formula: string) => string) {
    // The stored keys whose cells keep the value they came with.
    const fixedKeys = new Set<string>();
    const textOf = (formula: string): string | undefined => {
        if (formula.length > MAX_OPEN_FORMULA_LENGTH) return undefined;
        const a1 = openFormulaText(formula);
        if (a1 === null) return undefined;
        const text = inline(a1);
        odfWork.charge(Math.max(0, text.length - a1.length) * FORMULA_CHAR_WORK);
        return text;
    };
    const keyOf = (text: string, row: number, column: number, plain: boolean): string | undefined => {
        const parsed = parseXlsx(text, row, column, findSheet);
        if ('reason' in parsed) return undefined;
        const intersected = plain ? intersect(parsed, FUNCTIONS) : parsed;
        const tree = 'reason' in intersected ? parsed : intersected;
        const key = storedKey(tree);
        if (typeof key !== 'string') return undefined;
        if (staysFixed(tree, FUNCTIONS)) fixedKeys.add(key);
        return key;
    };
    return {
        formula: textOf,
        // A rule's formula is no cell's, so it is read as an array's is.
        key: (text: string, row: number, column: number) => {
            odfWork.charge(text.length * FORMULA_CHAR_WORK);
            return keyOf(text, row, column, false);
        },
        stored: (formula: string, row: number, column: number, plain: boolean): string | undefined => {
            const text = textOf(formula);
            return text === undefined ? undefined : keyOf(text, row, column, plain);
        },
        fixed: (key: string) => fixedKeys.has(key),
    };
}
