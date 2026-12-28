// The xlsx writer's styles: the book's looks, each interned once as the sheets are written, then written as styles.xml
// after them. A look carries its cell's borders, so one look is one cell format.

import { EIGEN_FONTS } from '@workspace/lib/constants/fonts';
import type { BorderSide, CellBorderSides, RuleLook } from '@workspace/lib/sheets';
import {
    BORDER_STYLES,
    cellFontName,
    cellFontSize,
    lookBorderSides,
    SHEET_DEFAULT_FONT,
    SHEET_DEFAULT_FONT_SIZE,
} from '@workspace/lib/sheets';
import { MAX_NUMBER_FORMAT_LENGTH } from '@workspace/lib/sheets/limits';
import type { CellAttrs, RunStyle } from '@workspace/lib/sheets/ops';
import { escapeXml } from '@workspace/lib/xml';
import { cssColorToHex } from '../../../document/colors';
import type { Lost } from '../../../document/transform/protocol';
import { SML_NS } from '../../../ooxml/ooxml';
import {
    BUILTIN_NUMBER_FORMATS,
    FONT_FAMILY_NUMBER,
    MAX_CELL_FORMATS,
    NUMBER_FORMAT_LITERAL,
} from '../../../ooxml/spreadsheetml';
import { HORIZONTAL_ALIGN, isNumericRotation, VERTICAL_ALIGN } from '../cell-style';

// The rules of a sheet take their dxfs through it.
export type StyleRegistry = {
    // The cellXfs index of a cell's look: 0, the workbook's default, for the plain look.
    xf(look: Readonly<CellAttrs>): number;
    dxf(look: Readonly<RuleLook>): number;
    xml(): string;
};

// The cell's hex colors and the rgb(…) strings of the editor's CSS pipeline alike; undefined for one Office can't
// hold, which the caller leaves out.
export function argbOf(color: string | null | undefined): string | undefined {
    const hex = color ? cssColorToHex(color) : undefined;
    return hex && `FF${hex}`;
}

// A run's font, whole, so no reader fills a gap from its own default.
export function runPropertiesXml(style: Readonly<RunStyle>): string {
    return `<rPr>${fontXml(style, 'rFont')}</rPr>`;
}

// The family lets a reader without the face substitute one of its category.
function fontXml(style: Readonly<RunStyle>, face: 'name' | 'rFont'): string {
    const name = cellFontName(style.ff) ?? SHEET_DEFAULT_FONT.name;
    const category = EIGEN_FONTS.find((font) => font.name === name)?.category;
    const argb = argbOf(style.fc);
    return [
        style.bl === 1 ? '<b/>' : '',
        style.it === 1 ? '<i/>' : '',
        style.cl === 1 ? '<strike/>' : '',
        style.un === 1 ? '<u/>' : '',
        `<sz val="${cellFontSize(style.fs)}"/>`,
        argb ? `<color rgb="${argb}"/>` : '',
        `<${face} val="${escapeXml(name)}"/>`,
        category ? `<family val="${FONT_FAMILY_NUMBER[category]}"/>` : '',
    ].join('');
}

// The workbook's default font, the one a column width counts the digit of. No color, so automatic: the import gives a
// cell of any other format its font whole, and a color would read as one the cell picked.
const DEFAULT_FONT = `<font><sz val="${SHEET_DEFAULT_FONT_SIZE}"/><name val="${escapeXml(SHEET_DEFAULT_FONT.name)}"/><family val="${FONT_FAMILY_NUMBER[SHEET_DEFAULT_FONT.category]}"/></font>`;
const DEFAULT_FILLS = [
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>',
];
const NO_BORDER = '<border><left/><right/><top/><bottom/><diagonal/></border>';

// Ids 14 to 22 show dates and times in the reader's locale, so only the others are written by id.
const BUILTIN_FORMAT_IDS = new Map(
    [...BUILTIN_NUMBER_FORMATS].filter(([id]) => id > 0 && (id < 14 || id > 22)).map(([id, code]) => [code, id]),
);
const FIRST_CUSTOM_FORMAT = 164;

// Google's `M` for month is Excel's `m`, which Excel tells from a minute by what sits beside it. A literal keeps its
// case.
const FORMAT_TOKENS = new RegExp(`${NUMBER_FORMAT_LITERAL.source}|M`, 'g');

// The ids of a look's parts in their lists, and its alignment.
type Parts = { numFmt: number; font: number; fill: number; border: number; alignment: string };

export function styleRegistry(lost: Lost): StyleRegistry {
    const intern = (map: Map<string, number>, xml: string) => {
        let id = map.get(xml);
        if (id === undefined) {
            id = map.size;
            map.set(xml, id);
        }
        return id;
    };
    const fonts = new Map([[DEFAULT_FONT, 0]]);
    const fills = new Map(DEFAULT_FILLS.map((fill, id) => [fill, id]));
    const borders = new Map([[NO_BORDER, 0]]);
    const formats = new Map<string, number>();
    const xfs = new Map([['0,0,0,0,', 0]]);
    const cellXfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'];
    const dxfs = new Map<string, number>();
    // Resolved once a look, as a workbook repeats a few hundred across all its cells.
    const looks = new Map<Readonly<CellAttrs>, Parts>();

    const numFmtOf = (fa: string | undefined): number => {
        const code =
            fa === 'General' ? undefined : fa?.replace(FORMAT_TOKENS, (token) => (token === 'M' ? 'm' : token));
        if (code === undefined) return 0;
        if (code.length > MAX_NUMBER_FORMAT_LENGTH) {
            lost('number-formats-dropped');
            return 0;
        }
        return BUILTIN_FORMAT_IDS.get(code) ?? FIRST_CUSTOM_FORMAT + intern(formats, code);
    };
    const partsOf = (look: Readonly<CellAttrs>): Parts => {
        const fc = argbOf(look.fc);
        const hasFont =
            look.bl === 1 ||
            look.it === 1 ||
            look.un === 1 ||
            look.cl === 1 ||
            look.fs !== undefined ||
            fc !== undefined ||
            cellFontName(look.ff) !== undefined;
        const bg = argbOf(look.bg);
        const sides = lookBorderSides(look);
        const horizontal = look.ht === undefined ? undefined : HORIZONTAL_ALIGN[look.ht];
        const vertical = look.vt === undefined ? undefined : VERTICAL_ALIGN[look.vt];
        // Whole degrees only, as Excel repairs a file with a fraction. 255 stacks the characters; 91 to 180 turn down by
        // the excess over 90.
        const degrees = isNumericRotation(look) ? Math.round(look.rt) : 0;
        const rotation = look.rt === 'vertical' ? 255 : degrees < 0 ? 90 - degrees : degrees;
        const alignment = [
            horizontal ? ` horizontal="${horizontal}"` : '',
            vertical ? ` vertical="${vertical === 'middle' ? 'center' : vertical}"` : '',
            rotation ? ` textRotation="${rotation}"` : '',
            look.tb === '2' ? ' wrapText="1"' : '',
        ].join('');
        return {
            numFmt: numFmtOf(look.fa),
            font: hasFont ? intern(fonts, `<font>${fontXml(look, 'name')}</font>`) : 0,
            fill: bg
                ? intern(
                      fills,
                      `<fill><patternFill patternType="solid"><fgColor rgb="${bg}"/><bgColor indexed="64"/></patternFill></fill>`,
                  )
                : 0,
            border: sides ? intern(borders, borderXml(sides)) : 0,
            alignment: alignment && `<alignment${alignment}/>`,
        };
    };

    return {
        xf(look) {
            let parts = looks.get(look);
            if (!parts) {
                parts = partsOf(look);
                looks.set(look, parts);
            }
            const { numFmt, font, fill, border: borderId, alignment } = parts;
            const key = `${numFmt},${font},${fill},${borderId},${alignment}`;
            const id = xfs.get(key);
            if (id !== undefined) return id;
            if (xfs.size >= MAX_CELL_FORMATS) {
                lost('cell-formats-dropped');
                return 0;
            }
            const applied = [
                numFmt ? ' applyNumberFormat="1"' : '',
                font ? ' applyFont="1"' : '',
                fill ? ' applyFill="1"' : '',
                borderId ? ' applyBorder="1"' : '',
                alignment ? ' applyAlignment="1"' : '',
            ].join('');
            const attributes = `numFmtId="${numFmt}" fontId="${font}" fillId="${fill}" borderId="${borderId}" xfId="0"${applied}`;
            cellXfs.push(alignment ? `<xf ${attributes}>${alignment}</xf>` : `<xf ${attributes}/>`);
            xfs.set(key, xfs.size);
            return xfs.size - 1;
        },
        dxf(look) {
            const text = argbOf(look.fc);
            const cell = argbOf(look.bg);
            const font = [
                look.bl === 1 ? '<b/>' : '',
                look.it === 1 ? '<i/>' : '',
                look.cl === 1 ? '<strike/>' : '',
                look.un === 1 ? '<u/>' : '',
                text ? `<color rgb="${text}"/>` : '',
            ].join('');
            // Excel reads a dxf's solid fill from bgColor, the import from fgColor: both hold it.
            return intern(
                dxfs,
                [
                    font && `<font>${font}</font>`,
                    cell
                        ? `<fill><patternFill patternType="solid"><fgColor rgb="${cell}"/><bgColor rgb="${cell}"/></patternFill></fill>`
                        : '',
                ].join(''),
            );
        },
        xml() {
            const list = (name: string, items: Iterable<string>, size: number) =>
                `<${name} count="${size}">${[...items].join('')}</${name}>`;
            const numFmts = [...formats.keys()].map(
                (code, index) => `<numFmt numFmtId="${FIRST_CUSTOM_FORMAT + index}" formatCode="${escapeXml(code)}"/>`,
            );
            return [
                `<styleSheet xmlns="${SML_NS}">`,
                numFmts.length > 0 ? list('numFmts', numFmts, numFmts.length) : '',
                list('fonts', fonts.keys(), fonts.size),
                list('fills', fills.keys(), fills.size),
                list('borders', borders.keys(), borders.size),
                '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>',
                list('cellXfs', cellXfs, cellXfs.length),
                '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>',
                list(
                    'dxfs',
                    [...dxfs.keys()].map((dxf) => `<dxf>${dxf}</dxf>`),
                    dxfs.size,
                ),
                '</styleSheet>',
            ].join('');
        },
    };
}

// Each side as stored. The diagonal is painted top-left to bottom-right, xlsx's diagonalDown.
function borderXml({ l, r, t, b, s }: CellBorderSides): string {
    const side = (name: string, stored: Readonly<BorderSide> | undefined) => {
        if (!stored) return `<${name}/>`;
        const argb = argbOf(stored.color);
        const style = BORDER_STYLES[stored.style]?.name ?? 'thin';
        return argb ? `<${name} style="${style}"><color rgb="${argb}"/></${name}>` : `<${name} style="${style}"/>`;
    };
    const xml = [side('left', l), side('right', r), side('top', t), side('bottom', b), side('diagonal', s)].join('');
    return `<border${s ? ' diagonalDown="1"' : ''}>${xml}</border>`;
}
