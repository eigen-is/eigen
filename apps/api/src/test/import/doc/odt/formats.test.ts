import { describe, expect, test } from 'bun:test';
import type { JSONContent } from '@tiptap/core';
import type { OdtParts } from '../../../fixtures/odf';
import { readParts } from '../../../fixtures/odf';

const common = (name: string, attributes: string, properties = '') =>
    `<style:style style:name="${name}" style:family="paragraph" ${attributes}>${properties}</style:style>`;
const textStyle = (name: string, attributes: string, parent = '') =>
    `<style:style style:name="${name}" style:family="text"${parent && ` style:parent-style-name="${parent}"`}><style:text-properties ${attributes}/></style:style>`;
const looks = (attributes: string) => `<style:text-properties ${attributes}/>`;
const format = (attributes: string) => `<style:paragraph-properties ${attributes}/>`;
const p = (name: string, content: string) => `<text:p text:style-name="${name}">${content}</text:p>`;
const h = (name: string, content: string) =>
    `<text:h text:style-name="${name}" text:outline-level="1">${content}</text:h>`;
const span = (name: string, content: string) => `<text:span text:style-name="${name}">${content}</text:span>`;

const COMMON = [
    common('Standard', '', format('fo:margin-bottom="8pt" fo:line-height="115%"') + looks('fo:font-size="10pt"')),
    common(
        'Heading_20_1',
        'style:parent-style-name="Standard" style:default-outline-level="1"',
        looks('fo:font-size="20pt" fo:font-weight="bold" fo:color="#224466"'),
    ),
    common('Title', 'style:parent-style-name="Standard"', looks('fo:font-size="28pt"')),
    common('Quotations', 'style:parent-style-name="Standard"', looks('fo:color="#777777" fo:font-style="italic"')),
    textStyle('Source_20_Text', 'style:font-name="Liberation Mono"'),
    textStyle('Link', 'fo:color="#000080" style:text-underline-style="solid"'),
].join('');

const read = (body: string, automatic = '', more = '') => readParts({ body, automatic, common: COMMON + more });
const blocksOf = (parts: ReturnType<typeof read>): JSONContent[] => parts.doc.toJSON().content;

// The marks of the first text, each its name or its attributes that are set.
function marksOf(body: string, automatic = '', more = ''): unknown[] {
    const [block] = blocksOf(read(body, automatic, more));
    return (block?.content?.[0]?.marks ?? []).map(({ type, attrs }) =>
        attrs && type !== 'link'
            ? { [type]: Object.fromEntries(Object.entries(attrs).filter(([, value]) => value !== null)) }
            : type,
    );
}

// The attributes of the first block that are set.
function attrsOf(body: string, automatic = '', more = ''): Record<string, unknown> {
    const [block] = blocksOf(read(body, automatic, more));
    return Object.fromEntries(Object.entries(block?.attrs ?? {}).filter(([, value]) => value !== null));
}

describe("the doc's Normal", () => {
    const body = `${p('Standaard', 'a')}${p('P1', 'b')}${p('Standard', 'c')}`;
    const parts: OdtParts = {
        body,
        automatic: common('P1', 'style:parent-style-name="Standaard"'),
        common: `${COMMON}${common(
            'Standaard',
            '',
            format('fo:margin-top="2pt" fo:margin-bottom="0.1in" fo:line-height="150%"') +
                looks('fo:font-family="Georgia" fo:font-size="9pt" fo:color="#112233"'),
        )}`,
    };

    test('is the style most of the body goes back to, whatever its name', () => {
        expect(readParts(parts).style).toEqual({
            font: 'Source Serif 4',
            size: 9,
            lineSpacing: 1.5,
            spaceBefore: 2,
            spaceAfter: 7.2,
            color: '#112233',
        });
    });

    test('takes what its style leaves out from the defaults, and single lines where the file sets them in points', () => {
        const defaults = `<style:default-style style:family="paragraph">${looks('fo:font-size="12pt" style:font-name="Courier New"')}</style:default-style>`;
        const own = common('Body', '', format('fo:margin="6pt" fo:line-height="14pt"'));
        expect(readParts({ body: p('Body', 'a'), common: defaults + own }).style).toMatchObject({
            font: 'JetBrains Mono',
            size: 12,
            lineSpacing: 1,
            spaceBefore: 6,
            spaceAfter: 6,
        });
    });

    test('of a file with no text is the program its own standard style', () => {
        expect(readParts({ body: '', common: COMMON }).style.size).toBe(10);
    });
});

describe('what text sets apart from the Normal is a mark', () => {
    test.each<[string, unknown[]]>([
        ['style:text-underline-style="solid"', ['underline']],
        ['style:text-line-through-style="solid"', ['strike']],
        ['style:text-position="super 58%"', ['superscript']],
        ['style:text-position="sub 58%"', ['subscript']],
        ['fo:font-variant="small-caps"', [{ textStyle: { caps: 'small' } }]],
        ['fo:font-variant="small-caps" fo:text-transform="uppercase"', [{ textStyle: { caps: 'all' } }]],
        ['fo:font-size="14pt" fo:color="#c00000"', [{ textStyle: { fontSize: 14, color: '#c00000' } }]],
        ['fo:font-size="10pt" fo:color="#000000"', []],
        ['fo:font-family="Georgia"', [{ textStyle: { fontFamily: 'Source Serif 4' } }]],
        ['fo:font-family="Zapfino"', []],
        ['fo:background-color="#ffff00"', [{ highlight: {} }]],
        ['fo:background-color="#ffffff"', []],
        ['fo:background-color="transparent"', []],
        // The program's own text is white on a dark fill.
        ['fo:background-color="#000080"', [{ textStyle: { color: '#ffffff' } }, { highlight: { color: '#000080' } }]],
    ])('%s', (attributes, marks) => {
        expect(marksOf(p('Standard', span('T', 'a')), textStyle('T', attributes))).toEqual(marks);
        // The same on the paragraph's own style.
        const own = common('P1', 'style:parent-style-name="Standard"', looks(attributes));
        expect(marksOf(p('P1', 'a'), own)).toEqual(marks);
    });

    test('a span that takes back what its paragraph gives has no mark', () => {
        const automatic =
            common(
                'P1',
                'style:parent-style-name="Standard"',
                looks('fo:background-color="#ffff00" style:text-position="super 58%"'),
            ) + textStyle('T', 'fo:background-color="transparent" style:text-position="0% 100%"');
        expect(marksOf(p('P1', span('T', 'a')), automatic)).toEqual([]);
    });

    test('light text on the fill of a paragraph, which the doc drops, is not left on white paper', () => {
        const own = common('P1', '', format('fo:background-color="#000000"') + looks('fo:color="#eeeeee"'));
        expect(marksOf(p('P1', 'a'), own)).toEqual([]);
    });
});

describe('code', () => {
    const mono = 'fo:font-family="Courier New"';
    test.each<[string, string, unknown[]]>([
        ['in a style of code', span('Source_20_Text', 'a'), ['code']],
        ['in a style of code under a look of its own', span('Source_20_Text', span('B', 'a')), ['code']],
        ['on a light gray', span('Gray', 'a'), ['code']],
        ['in a monospace font alone is a font', span('Mono', 'a'), [{ textStyle: { fontFamily: 'JetBrains Mono' } }]],
        [
            'in a style of code but another font is text',
            span('Prose', 'a'),
            [{ textStyle: { fontFamily: 'Source Serif 4' } }],
        ],
    ])('%s', (_name, content, marks) => {
        const automatic = [
            textStyle('B', 'fo:font-weight="bold"'),
            textStyle('Gray', `${mono} fo:background-color="#eeeeee"`),
            textStyle('Mono', mono),
            textStyle('Prose', 'fo:font-family="Georgia"', 'Source_20_Text'),
        ].join('');
        const face = textStyle('Source_20_Text', mono);
        expect(marksOf(p('Standard', content), automatic + face)).toEqual(marks);
    });
});

describe('a link draws its own look', () => {
    const link = (content: string, href = 'https://eigen.is') => `<text:a xlink:href="${href}">${content}</text:a>`;
    const automatic = [
        textStyle('Red', 'fo:color="#ff0000" style:text-underline-style="solid"'),
        textStyle('Word', 'fo:color="#0563c1" style:text-underline-style="solid"'),
        textStyle('Navy', 'fo:color="#000080"'),
    ].join('');
    test.each<[string, string, unknown[]]>([
        ['in the color of a link style', link(span('Link', 'a')), ['link']],
        [
            'in another color, underlined by hand',
            link(span('Red', 'a')),
            ['link', { textStyle: { color: '#ff0000' } }, 'underline'],
        ],
        ['in the color of a link set by hand', link(span('Word', 'a')), ['link']],
        [
            'in a link style, colored by hand',
            link(span('Link', span('Navy', 'a'))),
            ['link', { textStyle: { color: '#000080' } }],
        ],
        [
            'and to a place in the file it is text in that look',
            link(span('Link', 'a'), '#x'),
            [{ textStyle: { color: '#000080' } }, 'underline'],
        ],
    ])('%s', (_name, content, marks) => {
        expect(marksOf(p('Standard', content), automatic).toSorted()).toEqual(marks.toSorted());
    });
});

describe('headings and titles', () => {
    const direct = (parent: string, attributes: string) =>
        common('P1', `style:parent-style-name="${parent}"`, looks(attributes));
    const typeOf = (body: string, automatic = '') => blocksOf(read(body, automatic))[0]?.type;

    test("the style's size and bold are the node's, its color is a mark", () => {
        expect(marksOf(h('Heading_20_1', 'a'))).toEqual([{ textStyle: { color: '#224466' } }]);
        expect(marksOf(h('P1', 'a'), direct('Heading_20_1', 'fo:font-size="16pt"'))).toEqual([
            { textStyle: { color: '#224466', fontSize: 16 } },
        ]);
        expect(marksOf(p('Title', 'a'))).toEqual([]);
    });

    test('one that somebody set at the size of the body is text', () => {
        expect(typeOf(h('P1', 'a'), direct('Heading_20_1', 'fo:font-size="10pt"'))).toBe('paragraph');
        const half = h('Heading_20_1', `${span('T', 'a')}b`);
        expect(typeOf(half, textStyle('T', 'fo:font-size="10pt"'))).toBe('heading');
        expect(typeOf(h('Heading_20_1', span('T', 'a')), textStyle('T', 'fo:font-size="10pt"'))).toBe('paragraph');
    });

    test('text that only has a place in the outline is text', () => {
        expect(typeOf(h('Standard', 'a'))).toBe('paragraph');
    });

    test.each(['Title', 'Titel', 'Titre'])('%s is the title, a heading element or not', (name) => {
        const style = common(name, '', looks('fo:font-size="28pt"'));
        const parts = { common: style, body: h(name, 'a') + p(name, 'b') + p(name, '') };
        const { doc } = readParts(parts);
        expect(doc.content.content.map(({ type }) => type.name)).toEqual(['title', 'title', 'title']);
    });
});

describe("a paragraph's format", () => {
    const own = (attributes: string, parent = 'Standard') =>
        common('P1', `style:parent-style-name="${parent}"`, format(attributes));
    test.each<[string, Record<string, unknown>]>([
        ['fo:text-align="center"', { textAlign: 'center' }],
        ['fo:text-align="end"', { textAlign: 'right' }],
        ['fo:text-align="start"', {}],
        ['fo:text-align="start" style:writing-mode="rl-tb"', { textAlign: 'right' }],
        ['fo:text-align="end" style:writing-mode="rl-tb"', {}],
        ['fo:line-height="200%"', { lineSpacing: 2 }],
        ['fo:line-height="115%"', {}],
        ['fo:line-height="normal"', { lineSpacing: 1 }],
        ['fo:line-height="20pt"', {}],
        ['style:line-height-at-least="20pt"', {}],
        ['fo:margin-top="6pt" fo:margin-bottom="0pt"', { spaceBefore: 6, spaceAfter: 0 }],
        ['fo:margin-bottom="8pt"', {}],
        [
            'fo:margin-left="1in" fo:margin-right="0.5in" fo:text-indent="-0.25in"',
            { indentLeft: 72, indentRight: 36, indentFirstLine: -18 },
        ],
        ['fo:margin-left="2pt" fo:margin-right="-9pt"', {}],
        ['fo:line-height="90000%" fo:margin-top="1e9pt"', { lineSpacing: 5 }],
    ])('%s', (attributes, attrs) => {
        expect(attrsOf(p('P1', 'a'), own(attributes))).toEqual(attrs);
    });

    test('a heading is compared to its style', () => {
        const heading = common(
            'Kop',
            'style:default-outline-level="2"',
            format('fo:margin-top="18pt" fo:line-height="100%"'),
        );
        expect(attrsOf(p('Kop', 'a'), '', heading)).toEqual({ level: 2 });
        expect(attrsOf(p('P1', 'a'), own('fo:margin-top="3pt"', 'Kop'), heading)).toEqual({ level: 2, spaceBefore: 3 });
    });

    test('what a list item, a quote or a cell holds takes its spacing from it', () => {
        const automatic = own('fo:margin-top="6pt" fo:margin-left="1in"');
        const [list, table, quote] = blocksOf(
            read(
                `<text:list><text:list-item>${p('P1', 'a')}</text:list-item></text:list><table:table><table:table-column/><table:table-row><table:table-cell>${p('P1', 'b')}</table:table-cell></table:table-row></table:table>${p('P2', 'c')}`,
                automatic +
                    common(
                        'P2',
                        'style:parent-style-name="Quotations"',
                        format('fo:margin-top="6pt" fo:margin-left="1in"'),
                    ),
            ),
        );
        const inner = (block: JSONContent | undefined): JSONContent | undefined =>
            block?.type === 'paragraph' ? block : inner(block?.content?.[0]);
        expect(inner(list)?.attrs).toMatchObject({ spaceBefore: null, indentLeft: null });
        expect(inner(table)?.attrs).toMatchObject({ spaceBefore: null, indentLeft: 72 });
        expect(inner(quote)?.attrs).toMatchObject({ spaceBefore: null, indentLeft: null });
    });
});
