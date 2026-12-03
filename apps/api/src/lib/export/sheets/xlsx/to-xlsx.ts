// The xlsx writer's entry: a workbook's book to the bytes of a workbook, its SpreadsheetML written by hand as the import
// reads it. Every part is declared before any is written, and a part's body is pulled when the zip writer reaches it,
// so the sheets come first, then the shared strings and the styles they filled. Runs in the transform process: `media`
// is the sheets' images as the main thread's media prep made them, a JPEG or PNG and an SVG beside its PNG. What
// Excel's limits cut is counted through `lost`.

import { sheetFinder } from '@workspace/formula/text';
import { SHEET_DEFAULT_FONT } from '@workspace/lib/sheets';
import { stripEigenExtension } from '@workspace/lib/types/drive';
import type { Book } from '@workspace/sheet/engine';
import type { LossCounter } from '../../../document/transform/protocol';
import { THEME_TYPE, themeXml } from '../../../ooxml/drawingml';
import type { PackagePart } from '../../../ooxml/opc';
import { partRelationships, relationshipsXml, relsPathOf, writePackage } from '../../../ooxml/opc';
import { SPREADSHEETML } from '../../../ooxml/spreadsheetml';
import type { OfficeMedia } from '../../export-image';
import { OFFICE_IMAGE_CONTENT_TYPES, officeImages } from '../../export-image';
import { CELL_METADATA_XML, holdsDynamic } from './cells';
import { drawingOf } from './drawing';
import { activeTabOf, sheetNames, workbookXml } from './package';
import { sharedStringTable } from './strings';
import { styleRegistry } from './styles';
import { worksheetPart } from './worksheet';

export function writeXlsx(
    book: Book,
    { title, media, lost }: { title: string; media: OfficeMedia[]; lost: LossCounter['lost'] },
): Uint8Array {
    const tabs = book.sheets();
    // Every text naming a sheet is written with the name the workbook writes it under: a repaired one's new name.
    const names = sheetNames(
        tabs.map(({ fields }) => fields),
        lost,
    );
    const written = new Map(tabs.map(({ id }, index) => [id, names[index]]));
    const sheetName = (id: string) => written.get(id);
    const findSheet = sheetFinder(tabs.map(({ id, fields }) => ({ id, name: fields.name })));
    const active = activeTabOf(tabs);
    const styles = styleRegistry(lost);
    const strings = sharedStringTable(lost);
    const parts: PackagePart[] = [];
    const pictures = officeImages(media, 'xl/media');
    for (const [index, sheet] of tabs.entries()) {
        const path = `xl/worksheets/sheet${index + 1}.xml`;
        const drawing = drawingOf(sheet, index + 1, { book, sheetName, pictures, lost });
        const part = worksheetPart(sheet, {
            findSheet,
            sheetName,
            name: names[index],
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
    const metadata: PackagePart[] = tabs.some(holdsDynamic)
        ? [['xl/metadata.xml', CELL_METADATA_XML, `${SPREADSHEETML}.sheetMetadata+xml`]]
        : [];
    if (metadata.length > 0) workbook.relate('sheetMetadata', 'metadata.xml');
    return writePackage({
        main: 'xl/workbook.xml',
        title: stripEigenExtension(title),
        defaults: pictures.files.length > 0 ? OFFICE_IMAGE_CONTENT_TYPES : {},
        parts: [
            ['xl/workbook.xml', workbookXml(tabs, names, ids, active), `${SPREADSHEETML}.sheet.main+xml`],
            ['xl/_rels/workbook.xml.rels', relationshipsXml(workbook.relationships)],
            ...parts,
            ['xl/sharedStrings.xml', () => strings.xml(), `${SPREADSHEETML}.sharedStrings+xml`],
            ['xl/styles.xml', () => [styles.xml()], `${SPREADSHEETML}.styles+xml`],
            ['xl/theme/theme1.xml', themeXml(SHEET_DEFAULT_FONT.name), THEME_TYPE],
            ...metadata,
        ],
        files: pictures.files,
    });
}
