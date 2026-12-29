// The ods writer's entry: a workbook's book to the bytes of an OpenDocument spreadsheet, run in the transform process.
// The sheets are written as the zip takes them, so a book of millions of cells is never held as text. Its automatic
// styles stand before them in the file, so they are collected first. `media` is the sheets' images as the main thread's
// media prep made them, an SVG beside its PNG. What the file can't hold, or this writer doesn't write as yet, is counted
// through `lost`.

import { ODS_MIME } from '@workspace/lib/constants/mime';
import { stripEigenExtension } from '@workspace/lib/types/drive';
import type { Book } from '@workspace/sheet/engine';
import type { OdfPrefix } from '../../../odf/odf';
import type { OdfPackageFile } from '../../../odf/package';
import { odfRoot, odfRootStart, writePackage } from '../../../odf/package';
import { fontFacesXml } from '../../../odf/text';
import type { WriteOptions } from '../../export-image';
import { packageImages } from '../../export-image';
import { activeTabOf, sheetNames } from '../book';
import { anchorLooks, textCells } from './cells';
import { framesXml } from './drawing';
import { sheetRules, validationsXml } from './rules';
import { commonStylesXml, PLAIN, styleRegistry } from './styles';
import type { WorksheetContext } from './worksheet';
import { collectStyles, filtersXml, linkTargets, viewSettings, worksheetXml } from './worksheet';

const PREFIXES: OdfPrefix[] = [
    'calcext',
    'draw',
    'fo',
    'loext',
    'number',
    'of',
    'office',
    'style',
    'svg',
    'table',
    'text',
    'xlink',
];

// How Excel and Google Sheets match a criterion, as the engine does: `*` and `?` stand for characters, a pattern is no
// regular expression, and the whole cell counts.
const CALCULATION =
    '<table:calculation-settings table:case-sensitive="false" table:automatic-find-labels="false" table:use-regular-expressions="false" table:use-wildcards="true"/>';

// Without the name and number LibreOffice prints around a sheet whose page states none.
const PAGE = `<office:automatic-styles><style:page-layout style:name="Page"/></office:automatic-styles><office:master-styles><style:master-page style:name="${PLAIN}" style:page-layout-name="Page"/></office:master-styles>`;

export function writeOds(book: Book, { title, media, lost }: WriteOptions): Uint8Array {
    const tabs = book.sheets();
    const names = sheetNames(
        tabs.map(({ fields }) => fields),
        lost,
    );
    const written = new Map(tabs.map(({ id }, index) => [id, names[index]]));
    const active = activeTabOf(tabs);
    const styles = styleRegistry(lost);
    const sheetName = (id: string) => written.get(id);
    const charts: OdfPackageFile[] = [];
    const pictures = packageImages(media, 'Pictures');
    const validations: string[] = [];
    const contexts = tabs.map((sheet, index): WorksheetContext => {
        const { formats, rows } = sheetRules(sheet, { name: names[index], sheetName, styles, validations, lost });
        return {
            name: names[index],
            isShown: sheet.fields.hide !== 1 || index === active,
            sheetName,
            frames: framesXml(sheet, { book, sheetName, frameStyle: styles.frame, charts, pictures, lost }),
            links: linkTargets(sheet, { sheetName, lost }),
            ...textCells(sheet),
            anchors: anchorLooks(sheet),
            formats,
            rules: rows,
            styles,
            lost,
        };
    });
    for (const [index, sheet] of tabs.entries()) collectStyles(sheet, contexts[index]);
    const fonts = fontFacesXml(styles.fonts());
    function* content(): Generator<string> {
        yield `${odfRootStart('document-content', PREFIXES)}${fonts}<office:automatic-styles>${styles.xml()}</office:automatic-styles><office:body><office:spreadsheet>${CALCULATION}${validationsXml(validations)}`;
        for (const [index, sheet] of tabs.entries()) yield* worksheetXml(sheet, contexts[index]);
        yield `${filtersXml(tabs, names)}</office:spreadsheet></office:body></office:document-content>`;
    }
    return writePackage({
        mimetype: ODS_MIME,
        title: stripEigenExtension(title),
        content,
        styles: odfRoot(
            'document-styles',
            PREFIXES,
            `${fonts}<office:styles>${commonStylesXml(styles)}</office:styles>${PAGE}`,
        ),
        settings: {},
        view: {
            Views: [
                {
                    ViewId: 'view1',
                    Tables: new Map(tabs.map((sheet, index) => [names[index], viewSettings(sheet)])),
                    ActiveTable: names[active],
                },
            ],
        },
        files: [...pictures.files, ...charts],
    });
}
