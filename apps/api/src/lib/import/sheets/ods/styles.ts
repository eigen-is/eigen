// The looks of an ods file by the names its cells, columns and rows use. A look is made once per name, since a sheet
// asks for a few hundred across a million cells. A cell takes its number format from the same style, and one whose
// value needs a format its style lacks, such as a date, gets a plain one here.

import { isDateFormat, numberFormatError } from '@workspace/formula/format';
import { isHexColor } from '@workspace/lib/constants/colors';
import { ptToPx } from '@workspace/lib/docs/eigendoc';
import { MAX_LINE_SIZE } from '@workspace/lib/sheets/limits';
import type { CellAttrs, LineAttrs } from '@workspace/lib/sheets/ops';
import type { Lost } from '../../../document/transform/protocol';
import { numberFormats } from '../../../odf/data-styles';
import { odfAttr, odfChildren, readLength } from '../../../odf/odf';
import type { OdfStyle, OdfStyles, StyleChain } from '../../../odf/styles';
import { readTextColor, readTextProperties } from '../../../odf/text';
import { MAX_ROW_HEIGHT_PT } from '../../../ooxml/spreadsheetml';
import type { Look, RowLine } from '../grid';

// The kinds of value that show as something other than a bare number.
export type ShownAs = 'date' | 'time' | 'percentage';

export type OdsLooks = {
    // None is the look of Default, which every cell without a style wears.
    cell(name: string | undefined): Look;
    // The look with a format that shows the kind of value, for a style whose own format doesn't.
    showing(look: Look, kind: ShownAs): Look;
    column(name: string | undefined): LineAttrs;
    row(name: string | undefined): RowLine;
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

export function odsLooks(styles: OdfStyles, lost: Lost): OdsLooks {
    // By data style, so one a file's looks share is counted once when Eigen can't show it.
    const formats = new Map<string, string | undefined>();
    const codeOf = numberFormats(styles.dataStyle);
    const formatOf = (name: string) => {
        if (formats.has(name)) return formats.get(name);
        const style = styles.dataStyle(name);
        const code = style && codeOf(style);
        const isShown = code !== undefined && numberFormatError(0, code) === null;
        if (style && !isShown) lost('number-formats-dropped');
        const format = isShown && code !== 'General' ? code : undefined;
        formats.set(name, format);
        return format;
    };
    // Each style is asked once, however many build on it. A conditional format is on the style of each cell it covers,
    // which names the style it applies.
    const applied = new Set<string | undefined>();
    const formatNameOf = memo(({ element }: OdfStyle): { name?: string } => {
        for (const rule of odfChildren(element, 'style:map')) {
            const target = odfAttr(rule, 'style:apply-style-name');
            if (!applied.has(target)) lost('conditional-formats-dropped');
            applied.add(target);
        }
        return { name: odfAttr(element, 'style:data-style-name') };
    });
    const lookOf = (name: string): Look => {
        const chain = styles.chain('table-cell', name);
        const format = chain.styles.map(formatNameOf).find((dataStyle) => dataStyle.name !== undefined)?.name;
        const fa = format === undefined ? undefined : formatOf(format);
        return { attrs: { ...cellAttrs(chain), ...(fa && { fa }) }, isDate: fa !== undefined && isDateFormat(fa) };
    };
    const looks = memo(lookOf);
    const shown = { date: memoLook('date'), time: memoLook('time'), percentage: memoLook('percentage') };
    return {
        cell: (name = 'Default') => looks(name),
        showing: (look, kind) => {
            const isShown = kind === 'percentage' ? look.attrs.fa !== undefined : look.isDate;
            return isShown ? look : shown[kind](look);
        },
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

function cellAttrs(chain: StyleChain): CellAttrs {
    const { bold, italic } = readTextProperties(chain);
    const color = readTextColor(chain);
    const background = chain.property('style:table-cell-properties', 'fo:background-color');
    // A cell that doesn't fix its side goes by its value: a number to the right, a text to the left.
    const isFixed = chain.property('style:table-cell-properties', 'style:text-align-source') !== 'value-type';
    const ht = isFixed
        ? TEXT_ALIGN.get(chain.property('style:paragraph-properties', 'fo:text-align') ?? '')
        : undefined;
    const vt = VERTICAL_ALIGN.get(chain.property('style:table-cell-properties', 'style:vertical-align') ?? '');
    const bg = background && isHexColor(background, [6]) ? background.toUpperCase() : undefined;
    return {
        ...(bold && { bl: 1 }),
        ...(italic && { it: 1 }),
        ...(color && { fc: color }),
        ...(bg && { bg }),
        ...(ht !== undefined && { ht }),
        ...(vt !== undefined && { vt }),
    };
}
