import { describe, expect, spyOn, test } from 'bun:test';
import type { CellAttrs } from '@workspace/lib/sheets/ops';
import { countCalls } from '@workspace/lib/test/count-calls';
import * as xml from '../../../../lib/core/xml';
import { lookAt } from '../../../fixtures/imported-sheets';
import { cell, cellStyle, float, readParts, row, table } from '../../../fixtures/ods';

const lookOf = (automatic: string, common = '') =>
    lookAt(readParts({ body: table(row(float(1, 'table:style-name="a"'))), automatic, common }).sheets[0], 'A1');
const text = (attributes: string) => cellStyle('a', `<style:text-properties ${attributes}/>`);
const box = (attributes: string) => cellStyle('a', `<style:table-cell-properties ${attributes}/>`);
const paragraph = (attributes: string) => cellStyle('a', `<style:paragraph-properties ${attributes}/>`);

describe('a cell’s look', () => {
    test.each<[string, string, CellAttrs]>([
        ['bold', text('fo:font-weight="bold"'), { bl: 1 }],
        ['a weight that draws bold', text('fo:font-weight="700"'), { bl: 1 }],
        ['a plain weight', text('fo:font-weight="normal"'), {}],
        ['italic', text('fo:font-style="italic"'), { it: 1 }],
        ['a text color', text('fo:color="#1f4e79"'), { fc: '#1F4E79' }],
        ['the window’s text color', text('fo:color="#1f4e79" style:use-window-font-color="true"'), {}],
        ['a color that is none', text('fo:color="url(x)"'), {}],
        ['a fill', box('fo:background-color="#ffff00"'), { bg: '#FFFF00' }],
        ['underlined', text('style:text-underline-style="solid"'), { un: 1 }],
        ['struck through', text('style:text-line-through-style="solid"'), { cl: 1 }],
        ['a size', text('fo:font-size="14pt"'), { fs: 14 }],
        ['a size in centimeters', text('fo:font-size="0.5cm"'), { fs: 14.17 }],
        ['the size of a plain cell', text('fo:font-size="10pt"'), {}],
        ['a font', text('fo:font-family="Georgia"'), { ff: 'Source Serif 4' }],
        ['the font of a plain cell', text('fo:font-family="Arial"'), {}],
        ['wrapped', box('fo:wrap-option="wrap"'), { tb: '2' }],
        ['not wrapped', box('fo:wrap-option="no-wrap"'), {}],
        ['turned up', box('style:rotation-angle="90"'), { rt: 90 }],
        ['turned down', box('style:rotation-angle="270"'), { rt: -90 }],
        ['turned a little down', box('style:rotation-angle="315"'), { rt: -45 }],
        ['not turned', box('style:rotation-angle="0"'), {}],
        ['turned past upright, which keeps its slant', box('style:rotation-angle="135"'), { rt: -45 }],
        ['upside down', box('style:rotation-angle="180"'), {}],
        ['stacked', box('style:direction="ttb" style:rotation-angle="0"'), { rt: 'vertical' }],
        ['no fill', box('fo:background-color="transparent"'), {}],
        ['left', paragraph('fo:text-align="start"'), { ht: 1 }],
        ['center', paragraph('fo:text-align="center"'), { ht: 0 }],
        ['right', paragraph('fo:text-align="end"'), { ht: 2 }],
        ['top', box('style:vertical-align="top"'), { vt: 1 }],
        ['middle', box('style:vertical-align="middle"'), { vt: 0 }],
        ['bottom', box('style:vertical-align="bottom"'), { vt: 2 }],
        [
            'the side its value takes',
            cellStyle(
                'a',
                '<style:table-cell-properties style:text-align-source="value-type"/><style:paragraph-properties fo:text-align="start"/>',
            ),
            {},
        ],
    ])('%s', (_name, automatic, expected) => {
        expect(lookOf(automatic)).toEqual(expected);
    });

    const side = (style: number, color = '#C00000') => ({ style, color });
    test.each<[string, number]>([
        ['0.06pt solid', 2],
        ['0.002cm solid', 2],
        ['0.5pt solid', 1],
        ['0.74pt solid', 1],
        ['thin solid', 1],
        ['2pt solid', 8],
        ['0.088cm solid', 13],
        ['thick solid', 13],
        ['0.74pt dotted', 3],
        ['0.74pt fine-dashed', 4],
        ['thin dashed', 4],
        ['0.74pt dash-dot', 5],
        ['0.74pt dash-dot-dot', 6],
        ['thin double', 7],
        ['1.76pt double-thin', 7],
        ['1.76pt dashed', 9],
        ['1.76pt dash-dot', 10],
        ['1.76pt dash-dot-dot', 11],
        ['1.76pt fine-dashed', 12],
        ['1pt groove', 1],
    ])('a border of %s is style %d', (value, style) => {
        expect(lookOf(box(`fo:border-top="${value} #c00000"`))).toEqual({ bdt: side(style) });
    });

    test('has the sides its border names, one alone over all four', () => {
        const all = 'fo:border="thin solid #c00000"';
        expect(lookOf(box(all))).toEqual({ bdt: side(1), bdb: side(1), bdl: side(1), bdr: side(1) });
        expect(lookOf(box(`${all} fo:border-left="none" fo:border-right="2pt solid #0000ff"`))).toEqual({
            bdt: side(1),
            bdb: side(1),
            bdr: side(8, '#0000FF'),
        });
    });

    test('has the diagonal Eigen draws, from the top left', () => {
        const down = 'style:diagonal-tl-br="thin solid #c00000"';
        expect(lookOf(box(`${down} style:diagonal-bl-tr="thin solid #0000ff"`))).toEqual({ bdd: side(1) });
    });

    test('comes from its parents and from the defaults behind them', () => {
        const common =
            '<style:default-style style:family="table-cell"><style:text-properties fo:color="#111111"/></style:default-style>' +
            cellStyle('Default', '<style:table-cell-properties style:vertical-align="top"/>') +
            cellStyle('Good', '<style:text-properties fo:font-weight="bold"/>', 'style:parent-style-name="Default"');
        const automatic = cellStyle(
            'a',
            '<style:text-properties fo:font-style="italic"/>',
            'style:parent-style-name="Good"',
        );
        expect(lookOf(automatic, common)).toEqual({ fc: '#111111', vt: 1, bl: 1, it: 1 });
        const [plain] = readParts({ body: table(row(float(1))), common }).sheets;
        expect(lookAt(plain, 'A1')).toEqual({ fc: '#111111', vt: 1 });
    });

    test('comes from Default where a style names no parent, as Excel’s named ones do', () => {
        const common =
            cellStyle('Default', '<style:text-properties fo:font-size="12pt"/>') +
            cellStyle('Hyperlink', '<style:text-properties fo:color="#0000ff"/>');
        const automatic = cellStyle('a', '', 'style:parent-style-name="Hyperlink"');
        expect(lookOf(automatic, common)).toEqual({ fs: 12, fc: '#0000FF' });
    });

    test('of a style that is its own parent is what it states', () => {
        const common =
            cellStyle('a', '<style:text-properties fo:font-weight="bold"/>', 'style:parent-style-name="b"') +
            cellStyle('b', '<style:text-properties fo:font-style="italic"/>', 'style:parent-style-name="a"');
        expect(lookOf('', common)).toEqual({ bl: 1, it: 1 });
    });

    test('asks a parent that many styles share for its conditions once', async () => {
        const count = 100;
        const names = Array.from({ length: count }, (_, index) => `s${index}`);
        const parts = {
            body: table(row(names.map((name) => float(1, `table:style-name="${name}"`)).join(''))),
            automatic: names.map((name) => cellStyle(name, '', 'style:parent-style-name="Parent"')).join(''),
            common: cellStyle('Parent', '<style:map style:apply-style-name="Bad"/>'.repeat(count)),
        };
        const read = await countCalls(
            2 * count,
            (counted) => {
                counted(spyOn(xml, 'xmlChildren'), ([{ children }, , local]) =>
                    local === 'map' ? children.length : 0,
                );
            },
            () => expect(readParts(parts).warnings).toEqual([{ code: 'conditional-formats-dropped', count: 1 }]),
        );
        expect(read).toBe(count);
    });

    test('of a style the file lacks is the plain one', () => {
        expect(lookOf('')).toEqual({});
    });
});

describe('number formats', () => {
    const NUMBER =
        '<number:number-style style:name="n"><number:number number:decimal-places="2" number:min-decimal-places="2" number:min-integer-digits="1" number:grouping="true"/></number:number-style>';

    test('come from the data style the cell’s style names', () => {
        expect(lookOf(NUMBER + cellStyle('a', '', 'style:data-style-name="n"'))).toEqual({ fa: '#,##0.00' });
    });

    test('come from a parent’s in styles.xml', () => {
        const common = NUMBER + cellStyle('Money', '', 'style:data-style-name="n"');
        expect(lookOf(cellStyle('a', '', 'style:parent-style-name="Money"'), common)).toEqual({ fa: '#,##0.00' });
    });

    test('one Eigen can’t show is counted once, however many cells wear it', () => {
        const long = `<number:number-style style:name="n"><number:number number:min-integer-digits="1"/><number:text>${'x'.repeat(300)}</number:text></number:number-style>`;
        const { sheets, warnings } = readParts({
            body: table(row(float(1, 'table:style-name="a"') + float(1, 'table:style-name="b"') + cell())),
            automatic: long + ['a', 'b'].map((name) => cellStyle(name, '', 'style:data-style-name="n"')).join(''),
        });
        expect(lookAt(sheets[0], 'A1')).toEqual({});
        expect(warnings).toEqual([{ code: 'number-formats-dropped', count: 1 }]);
    });
});
