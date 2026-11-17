// The xlsx writer's entry: an export's sheets to the bytes of a workbook, its SpreadsheetML written by hand as the
// import reads it, from one book made of the replayed sheets. Every part is declared before any is written, and a
// part's body is pulled when the zip writer reaches it, so the sheets come first, then the shared strings and the
// styles they filled. Runs in the transform process: `media` is the sheets' images as the main thread's media prep
// made them, a JPEG or PNG and an SVG beside its PNG. What Excel's limits cut is counted through `lost`.

import type { Sheet } from '@workspace/lib/sheets';
import { SHEET_DEFAULT_FONT } from '@workspace/lib/sheets';
import { stripEigenExtension } from '@workspace/lib/types/drive';
import {
    bookContentOf,
    cellsOf,
    renameSheetTexts,
    sheetFinder,
    Workbook,
    withMaterializedData,
} from '@workspace/sheet/engine';
import { misreadBare } from '@workspace/sheet/engine/a1-notation';
import type { LossCounter } from '../../../document/transform/protocol';
import { THEME_TYPE, themeXml } from '../../../ooxml/drawingml';
import type { PackagePart } from '../../../ooxml/opc';
import { partRelationships, relationshipsXml, relsPathOf, writePackage } from '../../../ooxml/opc';
import { SPREADSHEETML } from '../../../ooxml/spreadsheetml';
import type { OfficeMedia } from '../../export-image';
import { OFFICE_IMAGE_CONTENT_TYPES, officeImages } from '../../export-image';
import { drawingOf } from './drawing';
import { activeTabOf, sheetNames, workbookXml } from './package';
import { sharedStringTable } from './strings';
import { styleRegistry } from './styles';
import { worksheetPart } from './worksheet';

export function writeXlsx(
    sheets: Sheet[],
    { title, media, lost }: { title: string; media: OfficeMedia[]; lost: LossCounter['lost'] },
): Uint8Array {
    const names = sheetNames(sheets, lost);
    // A repaired sheet's new name, and a name a person may have typed bare that Excel refuses so, such as Q1!A1.
    const respelled = new Map(
        sheets.flatMap(({ name }, index) => (name !== names[index] || misreadBare(name) ? [[name, names[index]]] : [])),
    );
    const findSheet = sheetFinder(sheets);
    // Every text naming a sheet names it as the workbook writes it, so the book holds the names it is written under.
    // The book is made from the dense matrix, which a sheet stored as a list of cells, such as a chart's own, lacks.
    const renamed = sheets.map((sheet, index) =>
        withMaterializedData({ ...renameSheetTexts(sheet, findSheet, respelled), name: names[index] }),
    );
    const book = cellsOf(new Workbook(bookContentOf(renamed)));
    const tabs = book.sheets();
    const active = activeTabOf(tabs);
    const written = sheetFinder(tabs.map(({ fields }) => fields));
    const sheetName = (id: string) => book.sheet(id)?.fields.name;
    const styles = styleRegistry(lost);
    const strings = sharedStringTable(lost);
    const parts: PackagePart[] = [];
    const pictures = officeImages(media, 'xl/media');
    for (const [index, sheet] of tabs.entries()) {
        const path = `xl/worksheets/sheet${index + 1}.xml`;
        const drawing = drawingOf(sheet, index + 1, book, pictures, lost);
        const part = worksheetPart(sheet, {
            writtenName: (name) => written(name)?.name,
            sheetName,
            selected: index === active,
            // The drawing's part name, as the sheet's relationship targets it from xl/worksheets/.
            drawing: drawing?.path.replace(/^xl\//, '../'),
            styles,
            strings,
            lost,
        });
        parts.push([path, part.xml, `${SPREADSHEETML}.worksheet+xml`]);
        if (part.relationships.length > 0) parts.push([relsPathOf(path), relationshipsXml(part.relationships)]);
        if (drawing) parts.push(...drawing.parts);
    }
    const workbook = partRelationships();
    const ids = tabs.map((_, index) => workbook.relate('worksheet', `worksheets/sheet${index + 1}.xml`));
    for (const type of ['sharedStrings', 'styles']) workbook.relate(type, `${type}.xml`);
    workbook.relate('theme', 'theme/theme1.xml');
    return writePackage({
        main: 'xl/workbook.xml',
        title: stripEigenExtension(title),
        defaults: pictures.files.length > 0 ? OFFICE_IMAGE_CONTENT_TYPES : {},
        parts: [
            ['xl/workbook.xml', workbookXml(tabs, ids, active), `${SPREADSHEETML}.sheet.main+xml`],
            ['xl/_rels/workbook.xml.rels', relationshipsXml(workbook.relationships)],
            ...parts,
            ['xl/sharedStrings.xml', () => strings.xml(), `${SPREADSHEETML}.sharedStrings+xml`],
            ['xl/styles.xml', () => [styles.xml()], `${SPREADSHEETML}.styles+xml`],
            ['xl/theme/theme1.xml', themeXml(SHEET_DEFAULT_FONT.name), THEME_TYPE],
        ],
        files: pictures.files,
    });
}
