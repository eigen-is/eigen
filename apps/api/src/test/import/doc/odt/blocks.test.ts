import { describe, expect, test } from 'bun:test';
import type { OdtParts } from '../../../fixtures/odf';
import { readParts, shapeOfParts } from '../../../fixtures/odf';

const style = (name: string, parent: string, format = '', text = '', attributes = '') =>
    `<style:style style:name="${name}" style:family="paragraph" style:parent-style-name="${parent}" ${attributes}><style:paragraph-properties ${format}/><style:text-properties ${text}/></style:style>`;
const p = (content: string, name = 'Standard') => `<text:p text:style-name="${name}">${content}</text:p>`;
const h = (level: number, content: string, attributes = '') =>
    `<text:h text:style-name="Heading_20_${level}" text:outline-level="${level}" ${attributes}>${content}</text:h>`;

const MONO = 'fo:font-family="Courier New"';
const GRAY = 'fo:background-color="#eeeeee"';
const COMMON = [
    style('Standard', ''),
    ...[1, 2, 3].map((level) =>
        style(`Heading_20_${level}`, 'Standard', '', 'fo:font-size="20pt"', `style:default-outline-level="${level}"`),
    ),
    style('Preformatted_20_Text', 'Standard', '', MONO),
    style('Code_20_Block', 'Standard', '', MONO),
    `<style:style style:name="CB1" style:display-name="Code Block (css)" style:family="paragraph" style:parent-style-name="Code_20_Block"/>`,
    `<style:style style:name="CB2" style:display-name="Code Block (klingon)" style:family="paragraph" style:parent-style-name="Code_20_Block"/>`,
].join('');

const parts = (body: string, automatic = '', common = ''): OdtParts => ({ body, automatic, common: COMMON + common });
const shape = (body: string, automatic?: string, common?: string) => shapeOfParts(parts(body, automatic, common));

describe('code', () => {
    const LOOKS = [
        style('Prose', 'Preformatted_20_Text', '', 'fo:font-family="Georgia"'),
        style('Gray', 'Standard', GRAY, MONO),
        style('GrayProse', 'Standard', GRAY),
        style('Yellow', 'Standard', 'fo:background-color="#ffff00"', MONO),
        style('Apart', 'Preformatted_20_Text', 'style:join-border="false"'),
        '<style:style style:name="Serif" style:family="text"><style:text-properties fo:font-family="Georgia"/></style:style>',
    ].join('');
    test.each<[string, string, string]>([
        [
            'lines in a style of code are one block',
            p('a', 'Preformatted_20_Text') + p('', 'Preformatted_20_Text') + p('b', 'Preformatted_20_Text'),
            'codeBlock[a\n\nb]',
        ],
        [
            'a break and a tab are text',
            p('a<text:line-break/><text:tab/>b', 'Preformatted_20_Text'),
            'codeBlock[a\n\tb]',
        ],
        ['a style of code in another font is text', p('a', 'Prose'), 'p[t{a}]'],
        [
            'so is one word in another font',
            p('a<text:span text:style-name="Serif">b</text:span>', 'Preformatted_20_Text'),
            'p[t{a}t{b}]',
        ],
        ['a monospace line on a light gray', p('a', 'Gray'), 'codeBlock[a]'],
        ['not on another color', p('a', 'Yellow'), 'p[t{a}]'],
        ['nor in another font', p('a', 'GrayProse'), 'p[a]'],
        ['a block that says it stands apart', p('a', 'Apart') + p('b', 'Apart'), 'codeBlock[a] codeBlock[b]'],
        [
            'a picture keeps it text',
            p(
                'a<draw:frame svg:width="1in" svg:height="1in"><draw:text-box><text:p>b</text:p></draw:text-box></draw:frame>',
                'Preformatted_20_Text',
            ),
            'p[t{a}textBox[p[b]]]',
        ],
    ])('%s', (_name, body, expected) => {
        expect(shape(body, LOOKS)).toBe(expected);
    });

    test('its style names the language, if it is one', () => {
        const { doc } = readParts(parts(p('a', 'CB1') + p('b', 'CB1') + p('c', 'CB2')));
        expect(doc.toJSON().content).toMatchObject([
            { type: 'codeBlock', attrs: { language: 'css' }, content: [{ text: 'a\nb' }] },
            { type: 'codeBlock', attrs: { language: null }, content: [{ text: 'c' }] },
        ]);
    });
});

describe('tasks', () => {
    const LISTS = ['', '1']
        .map(
            (format, index) =>
                `<text:list-style style:name="L${index}"><text:list-level-style-number text:level="1" style:num-format="${format}"/></text:list-style>`,
        )
        .join('');
    const list = (name: string, ...items: string[]) =>
        `<text:list text:style-name="${name}">${items.map((item) => `<text:list-item>${item}</text:list-item>`).join('')}</text:list>`;
    const control = (glyph: string) =>
        `<loext:content-control loext:checkbox="true" loext:checked="${glyph === '☒'}">${glyph}</loext:content-control>`;
    test.each<[string, string, string]>([
        ["LibreOffice's checkboxes", p(`${control('☒')} a`) + p(`${control('☐')}b`), 'taskList[done[p[a]]] p[☐b]'],
        [
            'glyphs that follow each other',
            p('☐ a') + p(' ☑<text:tab/>b') + p('☒'),
            'taskList[open[p[a]] done[p[b]] done[p[]]]',
        ],
        ['a glyph that is part of the text', p('☐a') + p('a ☐'), 'p[☐a] p[a ☐]'],
        [
            'the items of a list with no label',
            list('L0', p('☐ a') + p('b'), p('☒ c')),
            'taskList[open[p[a] p[b]] done[p[c]]]',
        ],
        [
            'an item of a numbered list among others',
            list('L1', p('a'), p('☐ b'), p('c')),
            'ol[li[p[a]]] taskList[open[p[b]]] ol3[li[p[c]]]',
        ],
        ['a second paragraph of an item', list('L1', p('a') + p('☐ b')), 'ol[li[p[a] taskList[open[p[b]]]]]'],
        ['a heading is a paragraph there', h(1, '☐ a'), 'taskList[open[p[a]]]'],
    ])('%s', (_name, body, expected) => {
        expect(shape(body, LISTS)).toBe(expected);
    });

    test('the strike of a done task is its own, that of an open one a mark', () => {
        const struck = style('Struck', 'Standard', '', 'style:text-line-through-style="solid"');
        expect(shape(p('☒ a', 'Struck') + p('☐ b', 'Struck'), struck)).toBe('taskList[done[p[a]] open[p[s{b}]]]');
    });
});

describe('page breaks', () => {
    const LOOKS = [
        style('Before', 'Standard', 'fo:break-before="page"'),
        style('Column', 'Standard', 'fo:break-before="column"'),
        style('After', 'Standard', 'fo:break-after="page"'),
        style('First', 'Standard', '', '', 'style:master-page-name="Landscape"'),
        '<style:style style:name="Both" style:family="table"><style:table-properties fo:break-before="page" fo:break-after="page"/></style:style>',
        '<style:style style:name="Paged" style:family="table" style:master-page-name="Landscape"/>',
        style('Same', 'First', '', '', 'style:master-page-name=""'),
    ].join('');
    const item = (...content: string[]) => `<text:list-item>${content.join('')}</text:list-item>`;
    const row = (...cells: string[]) =>
        `<table:table-row>${cells.map((content) => `<table:table-cell>${content}</table:table-cell>`).join('')}</table:table-row>`;
    const table = (name: string, ...rows: string[]) =>
        `<table:table table:style-name="${name}">${rows.join('')}</table:table>`;
    test.each<[string, string, string]>([
        ['before a paragraph', p('a') + p('b', 'Before'), 'p[a] pageBreak[] p[b]'],
        ['none before the first, which opens a page anyhow', p('a', 'Before') + p('b'), 'p[a] p[b]'],
        ['after one', p('a', 'After') + p('b'), 'p[a] pageBreak[] p[b]'],
        ['after one and before the next is one', p('a', 'After') + p('b', 'Before'), 'p[a] pageBreak[] p[b]'],
        ['a column break is none', p('a') + p('b', 'Column'), 'p[a] p[b]'],
        ['a new page style starts a page', p('a') + p('b', 'First') + p('c', 'Same'), 'p[a] pageBreak[] p[b] p[c]'],
        ['an empty paragraph that ends the doc is the break alone', p('a') + p('', 'Before'), 'p[a] pageBreak[]'],
        [
            'before a table and after it',
            `${p('a')}<table:table table:style-name="Both"><table:table-column/><table:table-row><table:table-cell>${p('b')}</table:table-cell></table:table-row></table:table>${p('c', 'Before')}`,
            'p[a] pageBreak[] table[tr[td[p[b]]]] pageBreak[] p[c]',
        ],
        [
            'before an item it ends the one above',
            `<text:list>${item(p('a')) + item(p('b', 'Before'))}</text:list>`,
            'ul[li[p[a] pageBreak[]] li[p[b]]]',
        ],
        [
            'before a list it stands before all of it',
            `${p('a')}<text:list>${item(`<text:list>${item(p('b', 'Before'))}</text:list>`)}</text:list>`,
            'p[a] pageBreak[] ul[li[p[b]]]',
        ],
        [
            'none in a table whose page style opens the doc',
            table('Paged', row(p('a', 'Before'), p('b'))),
            'table[tr[td[p[a]] td[p[b]]]]',
        ],
        [
            'one before a table whose page style starts a page further down',
            p('a') + table('Paged', row(p('b', 'Before'))),
            'p[a] pageBreak[] table[tr[td[p[b]]]]',
        ],
        [
            'a table that only its page style starts keeps its first paragraph',
            table('Paged', row(p('a') + p('b'))),
            'table[tr[td[p[a] p[b]]]]',
        ],
        [
            'a break further down in such a table stays',
            table('Paged', row(p('a', 'Before') + p('b', 'Before'), p('c', 'Before'))) + p('d'),
            'table[tr[td[p[a] pageBreak[] p[b]] td[pageBreak[] p[c]]]] p[d]',
        ],
        [
            'and one in its second row',
            table('Paged', row(p('a', 'Before')), row(p('b', 'Before'))),
            'table[tr[td[p[a]]] tr[td[pageBreak[] p[b]]]]',
        ],
        [
            'so does the first in a table that only breaks before itself',
            p('a') + table('Both', row(p('b', 'Before'))),
            'p[a] pageBreak[] table[tr[td[pageBreak[] p[b]]]] pageBreak[]',
        ],
    ])('%s', (_name, body, expected) => {
        expect(shape(body, LOOKS)).toBe(expected);
    });
});

test('an empty paragraph with a line under it alone is a rule', () => {
    const line = 'fo:border-bottom="1pt solid #000000"';
    const automatic =
        style('Rule', 'Standard', line) +
        style('Box', 'Standard', 'fo:border="1pt solid #000000"') +
        style('None', 'Standard', 'fo:border-bottom="none"');
    const body = ['Rule', 'Box', 'None'].map((name) => p('', name)).join('') + p('a', 'Rule');
    expect(shape(body, automatic)).toBe('horizontalRule[] p[] p[] p[a]');
});

describe("a heading's number is text", () => {
    const outline = (levels: string) => `<text:outline-style style:name="Outline">${levels}</text:outline-style>`;
    const level = (at: number, attributes: string) => `<text:outline-level-style text:level="${at}" ${attributes}/>`;
    const LEVELS = outline(
        level(1, 'style:num-format="I" style:num-prefix="Part " style:num-suffix="."') +
            level(2, 'style:num-format="1" text:display-levels="2"') +
            level(3, 'style:num-format=""'),
    );
    const own = style('Own', 'Heading_20_1', '', '', 'style:list-style-name=""');
    test.each<[string, string, string]>([
        [
            'counted by level',
            h(1, 'a') + h(2, 'b') + h(2, 'c') + h(1, 'd') + h(2, 'e'),
            'h1[Part I. a] h2[I.1 b] h2[I.2 c] h1[Part II. d] h2[II.1 e]',
        ],
        ['a level with none', h(3, 'a'), 'h3[a]'],
        ['a second level with no first', h(2, 'a'), 'h2[I.1 a]'],
        [
            'one that states its number, and one that starts again',
            h(1, 'a', 'text:start-value="7"') + h(1, 'b') + h(1, 'c', 'text:restart-numbering="true"'),
            'h1[Part VII. a] h1[Part VIII. b] h1[Part I. c]',
        ],
        [
            'one with none of its own',
            `${h(1, 'a', 'text:is-list-header="true"')}<text:h text:style-name="Own">b</text:h>`,
            'h1[a] h1[b]',
        ],
    ])('%s', (_name, body, expected) => {
        expect(shape(body, own, LEVELS)).toBe(expected);
    });

    test('in a list it is the number of the list', () => {
        const lists = `<text:list-style style:name="L"><text:list-level-style-number text:level="1" style:num-format="a" style:num-suffix=")"/></text:list-style>`;
        const item = `<text:list-item>${h(1, 'a')}</text:list-item>`;
        expect(shape(`<text:list text:style-name="L">${item}${item}</text:list>`, lists, LEVELS)).toBe(
            'h1[a) a] h1[b) a]',
        );
    });
});
