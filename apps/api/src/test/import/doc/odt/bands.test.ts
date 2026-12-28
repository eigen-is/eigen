import { describe, expect, test } from 'bun:test';
import type { JSONContent } from '@tiptap/core';
import type { OdtParts } from '../../../fixtures/odf';
import { readParts, shapeOf } from '../../../fixtures/odf';

// What an odt's headers and footers hold, read as the body is, by the styles that stand beside them in styles.xml.

const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
);
const files = [{ name: 'Pictures/a.png', data: PNG }];

const LAYOUT =
    '<style:page-layout style:name="A"><style:page-layout-properties fo:page-width="21cm" fo:page-height="29.7cm" fo:margin="2cm"/></style:page-layout>';
const bold = (family: string) =>
    `<style:style style:name="X" style:family="${family}"><style:text-properties fo:font-weight="bold"/></style:style>`;
const p = (content: string, style = '') => `<text:p text:style-name="${style}">${content}</text:p>`;

function readHeader(header: string, { layouts = '', ...parts }: OdtParts = {}) {
    const read = readParts({
        files,
        body: p('a'),
        layouts: LAYOUT + layouts,
        masters: `<style:master-page style:name="Standard" style:page-layout-name="A"><style:header>${header}</style:header></style:master-page>`,
        ...parts,
    });
    const band: JSONContent = read.bands.header?.toJSON() ?? {};
    return { ...read, shape: shapeOf(band), band };
}

describe('the text', () => {
    test('takes the styles beside it, which share their names with the ones of the body', () => {
        const parts = { layouts: bold('text'), body: p('<text:span text:style-name="X">a</text:span>') };
        const { shape, doc } = readHeader(p('<text:span text:style-name="X">a</text:span>'), parts);
        expect([shape, shapeOf(doc.toJSON())]).toEqual(['p[b{a}]', 'p[a]']);
    });

    test('numbers its lists on its own', () => {
        const style =
            '<text:list-style style:name="L"><text:list-level-style-number text:level="1" style:num-format="1"/></text:list-style>';
        const list = `<text:list xml:id="one" text:style-name="L"><text:list-item>${p('a')}</text:list-item></text:list>`;
        const more = `<text:list text:continue-numbering="true" text:style-name="L"><text:list-item>${p('b')}</text:list-item></text:list>`;
        const { shape, doc } = readHeader(more, { body: list, automatic: style, layouts: style });
        expect([shape, shapeOf(doc.toJSON())]).toEqual(['ol[li[p[b]]]', 'ol[li[p[a]]]']);
    });

    test('has no space after its last paragraph', () => {
        const spaced =
            '<style:style style:name="S" style:family="paragraph"><style:paragraph-properties fo:margin-bottom="30pt"/></style:style>';
        const { band } = readHeader(p('a', 'S') + p('b', 'S'), { layouts: spaced });
        expect(band.content?.map(({ attrs }) => attrs?.['spaceAfter'] ?? null)).toEqual([30, null]);
    });

    test('holds no note, whose text goes and is counted', () => {
        const note = `<text:note><text:note-body>${p('b')}</text:note-body></text:note>`;
        const { shape, warnings } = readHeader(p(`a${note}`));
        expect([shape, warnings]).toEqual(['p[a]', [{ code: 'band-content-dropped', count: 1 }]]);
    });

    test('that shows nothing makes no header', () => {
        expect(readHeader(p('') + p(' ')).bands).toEqual({});
    });

    test('holds no title, and its table keeps to the page', () => {
        const table = `<table:table><table:table-column/><table:table-row><table:table-cell>${p('b')}</table:table-cell></table:table-row></table:table>`;
        const { shape, warnings } = readHeader(p('a', 'Title') + table, {
            common: '<style:style style:name="Title" style:family="paragraph"/>',
        });
        expect(shape).toBe('p[a] table[tr[td[p[b]]]]');
        expect(warnings).toEqual([{ code: 'blocks-flattened', count: 1 }]);
    });
});

test('page numbers and page counts are fields, here and in the body, in the looks of their text', () => {
    const fields = p(
        'Page <text:page-number text:select-page="current">3</text:page-number> of <text:span text:style-name="X"><text:page-count>9</text:page-count></text:span>',
    );
    const { band, doc } = readHeader(fields, { layouts: bold('text'), body: fields });
    const numbers = (node: JSONContent): JSONContent[] =>
        node.type === 'pageNumber' ? [node] : (node.content ?? []).flatMap(numbers);
    const expected = ['page', 'pages'].map((kind) => ({ type: 'pageNumber', attrs: { kind } }));
    expect([numbers(band), numbers(doc.toJSON())]).toEqual([expected, expected]);
    expect(shapeOf(band)).toBe('p[Page pageNumber[] of pageNumber[]]');
});

describe('pictures', () => {
    const placed = (properties: string) =>
        `<style:style style:name="G" style:family="graphic"><style:graphic-properties ${properties}/></style:style>`;
    const frame = (attributes: string) =>
        `<draw:frame draw:style-name="G" svg:width="1in" svg:height="0.5in" ${attributes}><draw:image xlink:href="Pictures/a.png"/></draw:frame>`;

    test.each([
        ['at the right', 'style:horizontal-pos="right"', '', 'p[<right 96x48>Acme]'],
        ['centered', 'style:horizontal-pos="center"', '', 'p[<center 96x48>Acme]'],
        ['over the text', 'style:wrap="run-through" style:horizontal-pos="right"', '', 'p[<right 96x48>Acme]'],
        ['with text beside it', 'style:wrap="left" style:horizontal-pos="right"', '', 'p[<right 96x48>Acme]'],
        ['by a length, in the left half', 'style:horizontal-pos="from-left"', 'svg:x="7cm"', 'p[<left 96x48>Acme]'],
        ['by a length, in the right half', 'style:horizontal-pos="from-left"', 'svg:x="8cm"', 'p[<right 96x48>Acme]'],
        [
            "by a length from the paper's edge",
            'style:horizontal-pos="from-left" style:horizontal-rel="page"',
            'svg:x="8cm"',
            'p[<left 96x48>Acme]',
        ],
    ])('one beside the text stands in it, %s', (_name, properties, place, shape) => {
        const read = readHeader(p(`${frame(`text:anchor-type="paragraph" ${place}`)}Acme`), {
            layouts: placed(properties),
        });
        expect(read.shape).toBe(shape);
        expect(read.media).toHaveLength(1);
        expect(read.warnings).toEqual([{ code: 'band-images-unanchored', count: 1 }]);
    });

    test('a text box is its text, after the line', () => {
        const box = `<draw:frame svg:width="1in"><draw:text-box>${p('b')}</draw:text-box></draw:frame>`;
        expect(readHeader(p(`a${box}`)).shape).toBe('p[a] p[b]');
    });

    test('one in the line stays, and one behind the text goes', () => {
        const inLine = readHeader(p(frame('text:anchor-type="as-char"')));
        expect([inLine.shape, inLine.warnings]).toEqual(['p[<left 96x48>]', []]);
        const behind = readHeader(p(`${frame('text:anchor-type="char"')}Acme`), {
            layouts: placed('style:run-through="background"'),
        });
        expect([behind.shape, behind.media]).toEqual(['p[Acme]', []]);
        expect(behind.warnings).toEqual([{ code: 'band-content-dropped', count: 1 }]);
    });
});
