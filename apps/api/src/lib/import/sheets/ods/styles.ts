// The looks of an ods file by the names its cells, columns and rows use. A look is made once per name, since a sheet
// asks for a few hundred across a million cells. A cell takes its number format from the same style, and one whose
// value needs a format its style lacks, such as a date, gets a plain one here.

import { isDateFormat, numberFormatError } from '@workspace/formula/format';
import { isHexColor } from '@workspace/lib/constants/colors';
import { ptToPx } from '@workspace/lib/docs/eigendoc';
import type { BorderSide } from '@workspace/lib/sheets';
import { SHEET_DEFAULT_FONT, SHEET_DEFAULT_FONT_SIZE } from '@workspace/lib/sheets';
import { MAX_LINE_SIZE, MAX_ROW_HEIGHT_PT } from '@workspace/lib/sheets/limits';
import type { CellAttrs, LineAttrs, RunStyle } from '@workspace/lib/sheets/ops';
import type { XmlElement } from '../../../core/xml';
import type { Lost } from '../../../document/transform/protocol';
import { numberFormat } from '../../../odf/data-styles';
import type { OdfName } from '../../../odf/odf';
import { odfAttr, odfChildren, readBorder, readLength } from '../../../odf/odf';
import type { OdfStyle, OdfStyles, StyleChain } from '../../../odf/styles';
import type { TextProperties } from '../../../odf/text';
import { AUTO_COLOR, readTextProperties } from '../../../odf/text';
import type { Look, RowLine } from '../grid';

// The style every cell style without a parent builds on, as the ones Excel names do.
export const PLAIN = 'Default';

// The kinds of value that show as something other than a bare number.
export type ShownAs = 'date' | 'time' | 'percentage';

export type OdsLooks = {
    // None is the look of Default, which every cell without a style wears.
    cell(name: string | undefined): Look;
    // The look with a format that shows the kind of value, for a style whose own format doesn't.
    showing(look: Look, kind: ShownAs): Look;
    // The look that shows a text's line breaks, which OpenDocument shows in any cell and Eigen in one that wraps.
    wrapped(look: Look): Look;
    column(name: string | undefined): LineAttrs;
    row(name: string | undefined): RowLine;
    // The looks asked for whose style holds conditional formats, with those.
    maps: ReadonlyMap<Look, readonly XmlElement[]>;
};

const FORMATS: Record<ShownAs, string> = { date: 'M/d/yyyy', time: '[h]:mm:ss', percentage: '0.00%' };

const TEXT_ALIGN = new Map<string, 0 | 1 | 2>([
    ['start', 1],
    ['left', 1],
    ['justify', 1],
    ['center', 0],
    ['end', 2],
    ['right', 2],
]);

const VERTICAL_ALIGN = new Map<string, 0 | 1 | 2>([
    ['top', 1],
    ['middle', 0],
    ['bottom', 2],
]);

export function readLooks(styles: OdfStyles, lost: Lost): OdsLooks {
    // By data style, so one a file's looks share is counted once when Eigen can't show it.
    const formatOf = memo((style: XmlElement): { code?: string } => {
        const code = numberFormat(style, styles.dataStyle);
        const isShown = code !== undefined && numberFormatError(0, code) === null;
        if (!isShown) lost('number-formats-dropped');
        return isShown && code !== 'General' ? { code } : {};
    });
    // Each style is asked once, however many build on it.
    const formatNameOf = memo(({ element }: OdfStyle) => ({ name: odfAttr(element, 'style:data-style-name') }));
    const maps = new Map<Look, readonly XmlElement[]>();
    const lookOf = (name: string): Look => {
        const chain = styles.chain('table-cell', name);
        const format = chain.styles.map(formatNameOf).find((dataStyle) => dataStyle.name !== undefined)?.name;
        const dataStyle = format === undefined ? undefined : styles.dataStyle(format);
        const fa = dataStyle && formatOf(dataStyle).code;
        const look = {
            attrs: { ...cellAttrs(chain, styles), ...(fa && { fa }) },
            isDate: fa !== undefined && isDateFormat(fa),
        };
        const rules = chain.styles.flatMap(({ element }) => odfChildren(element, 'style:map'));
        if (rules.length > 0) maps.set(look, rules);
        return look;
    };
    const looks = memo(lookOf);
    const shown = { date: memoLook('date'), time: memoLook('time'), percentage: memoLook('percentage') };
    return {
        cell: (name = PLAIN) => looks(name),
        showing: (look, kind) => {
            const isShown = kind === 'percentage' ? look.attrs.fa !== undefined : look.isDate;
            return isShown ? look : shown[kind](look);
        },
        wrapped: memo((look) => (look.attrs.tb === '2' ? look : { ...look, attrs: { ...look.attrs, tb: '2' } })),
        column: memo((name) => {
            const chain = styles.chain('table-column', name);
            const points = readLength(chain.property('style:table-column-properties', 'style:column-width'));
            return points === undefined || points <= 0
                ? {}
                : { size: Math.min(Math.round(ptToPx(points)), MAX_LINE_SIZE.column) };
        }),
        row: memo((name) => {
            const chain = styles.chain('table-row', name);
            const height = readLength(chain.property('style:table-row-properties', 'style:row-height'));
            if (height === undefined) return {};
            const fits = chain.property('style:table-row-properties', 'style:use-optimal-row-height') === 'true';
            return { height: Math.min(height, MAX_ROW_HEIGHT_PT), ...(!fits && { custom: true }) };
        }),
        maps,
    };
}

// One look for each look it is asked for, so the cells of one style still wear one.
function memoLook(kind: ShownAs): (look: Look) => Look {
    return memo((look) => ({ attrs: { ...look.attrs, fa: FORMATS[kind] }, isDate: kind !== 'percentage' }));
}

function memo<K, V extends object>(make: (key: K) => V): (key: K) => V {
    const made = new Map<K, V>();
    return (key) => {
        const value = made.get(key) ?? make(key);
        made.set(key, value);
        return value;
    };
}

function cellAttrs(chain: StyleChain, styles: OdfStyles): CellAttrs {
    const box = (...names: OdfName[]) => chain.property('style:table-cell-properties', ...names);
    const background = box('fo:background-color');
    // A cell that doesn't fix its side goes by its value: a number to the right, a text to the left.
    const isFixed = box('style:text-align-source') !== 'value-type';
    const ht = isFixed
        ? TEXT_ALIGN.get(chain.property('style:paragraph-properties', 'fo:text-align') ?? '')
        : undefined;
    const vt = VERTICAL_ALIGN.get(box('style:vertical-align') ?? '');
    const bg = background && isHexColor(background, [6]) ? background.toUpperCase() : undefined;
    const rt = box('style:direction') === 'ttb' ? 'vertical' : turnOf(box('style:rotation-angle'));
    const bdt = borderSide(box('fo:border-top', 'fo:border'));
    const bdb = borderSide(box('fo:border-bottom', 'fo:border'));
    const bdl = borderSide(box('fo:border-left', 'fo:border'));
    const bdr = borderSide(box('fo:border-right', 'fo:border'));
    // Eigen's one diagonal runs from the top left, so another is left out, as an xlsx's is.
    const bdd = borderSide(box('style:diagonal-tl-br'));
    return {
        ...fontLook(readTextProperties(chain), styles),
        ...(bg && { bg }),
        ...(ht !== undefined && { ht }),
        ...(vt !== undefined && { vt }),
        ...(box('fo:wrap-option') === 'wrap' && { tb: '2' }),
        ...(rt && { rt }),
        ...(bdt && { bdt }),
        ...(bdb && { bdb }),
        ...(bdl && { bdl }),
        ...(bdr && { bdr }),
        ...(bdd && { bdd }),
    };
}

// What a cell's or a run's text wears past the font Eigen draws a plain cell in. A run wears what it doesn't state as
// the cell `under` it does.
export function fontLook(properties: TextProperties, styles: OdfStyles, under: RunStyle = {}): RunStyle {
    const { bold, italic, underline, strike, font, sizePt, color } = properties;
    const flag = (stated: boolean | undefined, worn: 1 | undefined) => stated ?? worn === 1;
    const ff = (font && styles.bundledFont(font)) ?? under.ff;
    // A length in centimeters is no whole number of points.
    const fs = sizePt === undefined ? under.fs : Math.round(sizePt * 100) / 100;
    const fc = color === undefined ? under.fc : color === AUTO_COLOR ? undefined : color.toUpperCase();
    return {
        ...(flag(bold, under.bl) && { bl: 1 }),
        ...(flag(italic, under.it) && { it: 1 }),
        ...(flag(underline, under.un) && { un: 1 }),
        ...(flag(strike, under.cl) && { cl: 1 }),
        ...(ff && ff !== SHEET_DEFAULT_FONT.name && { ff }),
        ...(fs && fs !== SHEET_DEFAULT_FONT_SIZE && { fs }),
        ...(fc && { fc }),
    };
}

// Eigen turns a text by up to 90 degrees either way, so one turned further keeps its slant and stands the right way up.
function turnOf(angle: string | undefined): number | undefined {
    const degrees = ((Number.parseInt(angle ?? '', 10) % 360) + 360) % 360;
    if (Number.isNaN(degrees)) return undefined;
    if (degrees <= 90) return degrees;
    return degrees < 270 ? degrees - 180 : degrees - 360;
}

// The widths in points from which a solid line is no hairline, and from which any line is medium and thick, about
// halfway between the ones LibreOffice writes. A hairline is dotted in Eigen, so only the thinnest is one.
const THIN_PT = 0.2;
const MEDIUM_PT = 1.7;
const THICK_PT = 2.4;

// The ordinals of BORDER_STYLES for a thin and a medium line of each style.
const DASHED_STYLES = new Map<string, readonly [thin: number, medium: number]>([
    ['dotted', [3, 9]],
    ['dashed', [4, 9]],
    ['fine-dashed', [4, 12]],
    ['dash-dot', [5, 10]],
    ['dash-dot-dot', [6, 11]],
    ['double', [7, 7]],
    ['double-thin', [7, 7]],
]);

function borderSide(value: string | undefined): BorderSide | undefined {
    const side = readBorder(value);
    if (!side) return undefined;
    const { width } = side;
    const [thin, medium] = DASHED_STYLES.get(side.style) ?? [width < THIN_PT ? 2 : 1, width < THICK_PT ? 8 : 13];
    return { style: width < MEDIUM_PT ? thin : medium, color: side.color.toUpperCase() };
}
