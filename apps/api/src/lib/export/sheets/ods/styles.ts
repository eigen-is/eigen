// The automatic styles of an ods: one for each look its cells wear, each width and height, and each number format. A
// look is resolved once, since a workbook repeats a few hundred across all its cells. The styles stand before the
// sheets in the file, so to-ods.ts asks for every one before the first row is written.

import { pxToPt } from '@workspace/lib/docs/eigendoc';
import type { BorderSide, CellBorderSides, RuleLook } from '@workspace/lib/sheets';
import {
    cellFontName,
    cellFontSize,
    lookBorderSides,
    SHEET_DEFAULT_FONT,
    SHEET_DEFAULT_FONT_SIZE,
} from '@workspace/lib/sheets';
import type { CellAttrs, RunStyle } from '@workspace/lib/sheets/ops';
import { cssColorToHex } from '../../../document/colors';
import type { Lost } from '../../../document/transform/protocol';
import { dataStyle } from '../../../odf/data-styles';
import { plainFrameStyle } from '../../../odf/drawing';
import { pt } from '../../../odf/odf';
import { stylePool } from '../../../odf/style-pool';
import type { TextProperties } from '../../../odf/text';
import { AUTO_COLOR, textPropertiesXml } from '../../../odf/text';
import { HORIZONTAL_ALIGN, isNumericRotation, VERTICAL_ALIGN } from '../cell-style';

// The style every cell without one of its own wears.
export const PLAIN = 'Default';

// What a run states to wear none of its cell's.
const PLAIN_TEXT = {
    font: SHEET_DEFAULT_FONT.name,
    sizePt: SHEET_DEFAULT_FONT_SIZE,
    color: AUTO_COLOR,
    bold: false,
    italic: false,
    underline: false,
    strike: false,
};

// OpenDocument names the sides by the direction of the text.
const TEXT_ALIGN = { left: 'start', center: 'center', right: 'end' };

export type StyleRegistry = {
    // One that `wraps` shows a line break in its text, which Excel leaves out of any other. `maps` are the conditional
    // formats it holds.
    cell(look: Readonly<CellAttrs>, wraps?: boolean, maps?: string): string;
    // The look a conditional format gives its cells, which names no parent, as Excel's don't.
    conditional(look: RuleLook): string;
    column(px: number): string;
    // One that `fits` its text is measured again by a program that opens the file.
    row(px: number, fits: boolean): string;
    // A sheet, with its tab's color.
    table(isShown: boolean, color: string | undefined): string;
    // What a run of a cell's text wears otherwise than the cell, empty for nothing.
    run(run: Readonly<RunStyle>, look: Readonly<CellAttrs>): string;
    // The frame of a chart or a picture, with what the picture's look adds.
    frame(properties?: string): string;
    // The fonts the styles name, which the file must declare.
    fonts(): string[];
    xml(): string;
    // The styles a conditional format names, which are no automatic ones.
    commonXml(): string;
};

export function styleRegistry(lost: Lost): StyleRegistry {
    const pool = stylePool();
    const common = stylePool();
    // By what each holds beside its look.
    const cells = new Map<string, Map<Readonly<CellAttrs>, string>>();
    const formats = new Map<string, string | undefined>();
    const fonts = new Set([SHEET_DEFAULT_FONT.name]);

    const formatOf = (code: string): string | undefined => {
        if (code === '' || code === 'General') return undefined;
        if (formats.has(code)) return formats.get(code);
        const write = dataStyle(code);
        if (!write) lost('number-formats-dropped');
        const name = write && pool.use('N', write);
        formats.set(code, name);
        return name;
    };
    const textOf = (look: Readonly<RunStyle>): TextProperties => {
        const font = cellFontName(look.ff);
        if (font) fonts.add(font);
        const color = look.fc ? cssColorToHex(look.fc) : undefined;
        return {
            font,
            sizePt: look.fs === undefined ? undefined : cellFontSize(look.fs),
            color: color && `#${color}`,
            bold: look.bl === 1 || undefined,
            italic: look.it === 1 || undefined,
            underline: look.un === 1 || undefined,
            strike: look.cl === 1 || undefined,
        };
    };
    const cellOf = (look: Readonly<CellAttrs>, wraps: boolean, maps: string): string => {
        const format = look.fa === undefined ? undefined : formatOf(look.fa);
        const bg = look.bg ? cssColorToHex(look.bg) : undefined;
        const horizontal = look.ht === undefined ? undefined : HORIZONTAL_ALIGN[look.ht];
        const vertical = look.vt === undefined ? undefined : VERTICAL_ALIGN[look.vt];
        const box = [
            bg && ` fo:background-color="#${bg}"`,
            horizontal && ' style:text-align-source="fix"',
            vertical && ` style:vertical-align="${vertical}"`,
            (wraps || look.tb === '2') && ' fo:wrap-option="wrap"',
            look.rt === 'vertical' && ' style:direction="ttb"',
            // LibreOffice slants the borders of a turned cell unless it is told not to.
            isNumericRotation(look) &&
                ` style:rotation-angle="${(Math.round(look.rt) + 360) % 360}" style:rotation-align="none"`,
            bordersXml(lookBorderSides(look) ?? {}),
        ]
            .filter(Boolean)
            .join('');
        const text = textPropertiesXml(textOf(look));
        const properties = [
            box && `<style:table-cell-properties${box}/>`,
            horizontal && `<style:paragraph-properties fo:text-align="${TEXT_ALIGN[horizontal]}"/>`,
            text,
        ]
            .filter(Boolean)
            .join('');
        if (!properties && !format && !maps) return PLAIN;
        const attributes = `style:family="table-cell" style:parent-style-name="${PLAIN}"${format ? ` style:data-style-name="${format}"` : ''}`;
        return pool.use(
            'ce',
            (name) => `<style:style style:name="${name}" ${attributes}>${properties}${maps}</style:style>`,
        );
    };
    const lineStyle = (prefix: string, family: string, properties: string) =>
        pool.use(
            prefix,
            (name) =>
                `<style:style style:name="${name}" style:family="${family}"><style:${family}-properties ${properties}/></style:style>`,
        );

    return {
        cell: (look, wraps = false, maps = '') => {
            const beside = `${wraps}${maps}`;
            const names = cells.get(beside) ?? new Map<Readonly<CellAttrs>, string>();
            cells.set(beside, names);
            const name = names.get(look) ?? cellOf(look, wraps, maps);
            names.set(look, name);
            return name;
        },
        conditional: (look) => {
            const bg = look.bg ? cssColorToHex(look.bg) : undefined;
            const box = bg ? `<style:table-cell-properties fo:background-color="#${bg}"/>` : '';
            const properties = `${box}${textPropertiesXml(textOf(look))}`;
            return common.use(
                'cf',
                (name) => `<style:style style:name="${name}" style:family="table-cell">${properties}</style:style>`,
            );
        },
        column: (px) => lineStyle('co', 'table-column', `style:column-width="${pt(pxToPt(px))}"`),
        row: (px, fits) =>
            lineStyle('ro', 'table-row', `style:row-height="${pt(pxToPt(px))}" style:use-optimal-row-height="${fits}"`),
        table: (isShown, color) => {
            const hex = color && cssColorToHex(color);
            const properties = `table:display="${isShown}"${hex ? ` table:tab-color="#${hex}"` : ''}`;
            return pool.use(
                'ta',
                (name) =>
                    `<style:style style:name="${name}" style:family="table" style:master-page-name="${PLAIN}"><style:table-properties ${properties}/></style:style>`,
            );
        },
        run: (run, look) => {
            const [own, under] = [textOf(run), textOf(look)];
            const stated = <K extends keyof typeof PLAIN_TEXT>(key: K) =>
                own[key] === under[key] ? undefined : (own[key] ?? PLAIN_TEXT[key]);
            const text = textPropertiesXml({
                font: stated('font'),
                sizePt: stated('sizePt'),
                color: stated('color'),
                bold: stated('bold'),
                italic: stated('italic'),
                underline: stated('underline'),
                strike: stated('strike'),
            });
            return (
                text &&
                pool.use('T', (name) => `<style:style style:name="${name}" style:family="text">${text}</style:style>`)
            );
        },
        frame: (properties) => plainFrameStyle(pool, properties),
        fonts: () => [...fonts],
        xml: pool.xml,
        commonXml: common.xml,
    };
}

// Each of BORDER_STYLES as LibreOffice spells it, but for its double-thin, which Excel draws black.
const BORDERS: Record<number, string> = {
    1: '0.74pt solid',
    2: '0.06pt solid',
    3: '0.74pt dotted',
    4: '0.74pt fine-dashed',
    5: '0.74pt dash-dot',
    6: '0.74pt dash-dot-dot',
    7: '1.76pt double',
    8: '1.76pt solid',
    9: '1.76pt dashed',
    10: '1.76pt dash-dot',
    11: '1.76pt dash-dot-dot',
    12: '1.76pt fine-dashed',
    13: '2.49pt solid',
};
const DOUBLE = BORDERS[7];
// The lines of a double border and the room between them.
const DOUBLE_WIDTHS = '0.51pt 0.74pt 0.51pt';

function bordersXml({ t, b, l, r, s }: CellBorderSides): string {
    const side = (stored: Readonly<BorderSide> | undefined, name: string, widths: string) => {
        if (!stored) return '';
        const line = BORDERS[stored.style] ?? BORDERS[1];
        const value = ` ${name}="${line} #${cssColorToHex(stored.color) ?? '000000'}"`;
        return line === DOUBLE ? `${value} ${widths}="${DOUBLE_WIDTHS}"` : value;
    };
    return [
        side(t, 'fo:border-top', 'style:border-line-width-top'),
        side(b, 'fo:border-bottom', 'style:border-line-width-bottom'),
        side(l, 'fo:border-left', 'style:border-line-width-left'),
        side(r, 'fo:border-right', 'style:border-line-width-right'),
        side(s, 'style:diagonal-tl-br', 'style:diagonal-tl-br-widths'),
    ].join('');
}

// The style every other one builds on, in the workbook's own font, and a page without the name and number LibreOffice
// prints around a sheet that states none.
export function commonStylesXml(styles: StyleRegistry): string {
    const text = textPropertiesXml({ font: SHEET_DEFAULT_FONT.name, sizePt: SHEET_DEFAULT_FONT_SIZE });
    return [
        `<office:styles><style:style style:name="${PLAIN}" style:family="table-cell">${text}</style:style>${styles.commonXml()}</office:styles>`,
        `<office:automatic-styles><style:page-layout style:name="Page"/></office:automatic-styles>`,
        `<office:master-styles><style:master-page style:name="${PLAIN}" style:page-layout-name="Page"/></office:master-styles>`,
    ].join('');
}
