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

    test('of a style that is its own parent is what it states', () => {
        const common =
            cellStyle('a', '<style:text-properties fo:font-weight="bold"/>', 'style:parent-style-name="b"') +
            cellStyle('b', '<style:text-properties fo:font-style="italic"/>', 'style:parent-style-name="a"');
        expect(lookOf('', common)).toEqual({ bl: 1, it: 1 });
    });

    test('asks a parent that many styles share for its conditions and its format once', async () => {
        const count = 100;
        const names = Array.from({ length: count }, (_, index) => `s${index}`);
        const parts = {
            body: table(row(names.map((name) => float(1, `table:style-name="${name}"`)).join(''))),
            automatic: names.map((name) => cellStyle(name, '', 'style:parent-style-name="Parent"')).join(''),
            common: cellStyle('Parent', '<style:map style:apply-style-name="Bad"/>'.repeat(count)),
        };
        const read = await countCalls(
            4 * count,
            (counted) => {
                counted(spyOn(xml, 'xmlChildren'), ([{ children }, , local]) =>
                    local === 'map' ? children.length : 0,
                );
                counted(spyOn(xml, 'xmlAttr'), ([, , local]) => (local === 'data-style-name' ? 1 : 0));
            },
            () => expect(readParts(parts).warnings).toEqual([{ code: 'conditional-formats-dropped', count: 1 }]),
        );
        // The parent's maps once, and the format of each style and of the parent.
        expect(read).toBe(count + count + 1);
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
