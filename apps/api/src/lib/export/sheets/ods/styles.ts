// The automatic styles of an ods: one for each look its cells wear, each width and height, and each number format. A
// look is resolved once, since a workbook repeats a few hundred across all its cells. The styles stand before the
// sheets in the file, so to-ods.ts asks for every one before the first row is written.

import { pxToPt } from '@workspace/lib/docs/eigendoc';
import { SHEET_DEFAULT_FONT, SHEET_DEFAULT_FONT_SIZE } from '@workspace/lib/sheets';
import type { CellAttrs } from '@workspace/lib/sheets/ops';
import { cssColorToHex } from '../../../document/colors';
import type { Lost } from '../../../document/transform/protocol';
import { dataStyle } from '../../../odf/data-styles';
import { plainFrameStyle } from '../../../odf/drawing';
import { pt } from '../../../odf/odf';
import { stylePool } from '../../../odf/style-pool';
import { textPropertiesXml } from '../../../odf/text';
import { HORIZONTAL_ALIGN, VERTICAL_ALIGN } from '../cell-style';

// The style every cell without one of its own wears.
export const PLAIN = 'Default';

// OpenDocument names the sides by the direction of the text.
const TEXT_ALIGN = { left: 'start', center: 'center', right: 'end' };

export type OdsStyles = {
    // One that `wraps` shows a line break in its text, which Excel leaves out of any other.
    cell(look: Readonly<CellAttrs>, wraps?: boolean): string;
    column(px: number): string;
    // One that `fits` its text is measured again by a program that opens the file.
    row(px: number, fits: boolean): string;
    table(isShown: boolean): string;
    // The frame of a chart.
    frame(): string;
    xml(): string;
};

export function odsStyles(lost: Lost): OdsStyles {
    const pool = stylePool();
    const looks = new Map<Readonly<CellAttrs>, string>();
    const wrapped = new Map<Readonly<CellAttrs>, string>();
    const formats = new Map<string, string | undefined>();

    const formatOf = (code: string): string | undefined => {
        if (code === '' || code === 'General') return undefined;
        if (formats.has(code)) return formats.get(code);
        const write = dataStyle(code);
        if (!write) lost('number-formats-dropped');
        const name = write && pool.use('N', write);
        formats.set(code, name);
        return name;
    };
    const cellOf = (look: Readonly<CellAttrs>, wraps: boolean): string => {
        const format = look.fa === undefined ? undefined : formatOf(look.fa);
        const [bg, fc] = [look.bg, look.fc].map((color) => (color ? cssColorToHex(color) : undefined));
        const horizontal = look.ht === undefined ? undefined : HORIZONTAL_ALIGN[look.ht];
        const vertical = look.vt === undefined ? undefined : VERTICAL_ALIGN[look.vt];
        const box = [
            bg && ` fo:background-color="#${bg}"`,
            horizontal && ' style:text-align-source="fix"',
            vertical && ` style:vertical-align="${vertical}"`,
            wraps && ' fo:wrap-option="wrap"',
        ]
            .filter(Boolean)
            .join('');
        const text = textPropertiesXml({
            color: fc && `#${fc}`,
            bold: look.bl === 1 || undefined,
            italic: look.it === 1 || undefined,
        });
        const properties = [
            box && `<style:table-cell-properties${box}/>`,
            horizontal && `<style:paragraph-properties fo:text-align="${TEXT_ALIGN[horizontal]}"/>`,
            text,
        ]
            .filter(Boolean)
            .join('');
        if (!properties && !format) return PLAIN;
        const attributes = `style:family="table-cell" style:parent-style-name="${PLAIN}"${format ? ` style:data-style-name="${format}"` : ''}`;
        return pool.use('ce', (name) => `<style:style style:name="${name}" ${attributes}>${properties}</style:style>`);
    };
    const lineStyle = (prefix: string, family: string, properties: string) =>
        pool.use(
            prefix,
            (name) =>
                `<style:style style:name="${name}" style:family="${family}"><style:${family}-properties ${properties}/></style:style>`,
        );

    return {
        cell: (look, wraps = false) => {
            const names = wraps ? wrapped : looks;
            const name = names.get(look) ?? cellOf(look, wraps);
            names.set(look, name);
            return name;
        },
        column: (px) => lineStyle('co', 'table-column', `style:column-width="${pt(pxToPt(px))}"`),
        row: (px, fits) =>
            lineStyle('ro', 'table-row', `style:row-height="${pt(pxToPt(px))}" style:use-optimal-row-height="${fits}"`),
        table: (isShown) =>
            pool.use(
                'ta',
                (name) =>
                    `<style:style style:name="${name}" style:family="table" style:master-page-name="${PLAIN}"><style:table-properties table:display="${isShown}"/></style:style>`,
            ),
        frame: () => plainFrameStyle(pool),
        xml: pool.xml,
    };
}

// The style every other one builds on, in the workbook's own font, and a page without the name and number LibreOffice
// prints around a sheet that states none.
export function commonStylesXml(): string {
    const text = textPropertiesXml({ font: SHEET_DEFAULT_FONT.name, sizePt: SHEET_DEFAULT_FONT_SIZE });
    return [
        `<office:styles><style:style style:name="${PLAIN}" style:family="table-cell">${text}</style:style></office:styles>`,
        `<office:automatic-styles><style:page-layout style:name="Page"/></office:automatic-styles>`,
        `<office:master-styles><style:master-page style:name="${PLAIN}" style:page-layout-name="Page"/></office:master-styles>`,
    ].join('');
}
