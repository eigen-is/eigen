import { describe, expect, test } from 'bun:test';
import type { JSONContent } from '@tiptap/core';
import type { OdtParts } from '../../../fixtures/odf';
import { readParts, shapeOf } from '../../../fixtures/odf';

// An odt's table of contents as the doc's own node, by the templates of its source and beside the entries it saved.

const p = (content: string, style = '') => `<text:p text:style-name="${style}">${content}</text:p>`;
const h = (level: number, content: string) => `<text:h text:outline-level="${level}">${content}</text:h>`;
const TAB = '<text:index-entry-tab-stop style:type="right" style:leader-char="."/>';
const NUMBER = '<text:index-entry-page-number/>';
const template = (level: number, page = TAB + NUMBER, style = `Contents_20_${level}`) =>
    `<text:table-of-content-entry-template text:outline-level="${level}" text:style-name="${style}"><text:index-entry-text/>${page}</text:table-of-content-entry-template>`;
const contents = (entries: string, { levels = ' text:outline-level="3"', templates = template(1) } = {}) =>
    `<text:table-of-content text:name="T"><text:table-of-content-source${levels}>${templates}</text:table-of-content-source><text:index-body>${entries}</text:index-body></text:table-of-content>`;
const entry = (text: string, page = 1) => p(`${text}<text:tab/>${page}`);

function read(body: string, parts: OdtParts = {}) {
    const { doc, warnings } = readParts({ body, ...parts });
    const json: JSONContent = doc.toJSON();
    const nodes = (json.content ?? []).filter(({ type }) => type === 'tableOfContents');
    return { shape: shapeOf(json), attrs: nodes.map(({ attrs }) => attrs), warnings };
}

describe('between the blocks of the body', () => {
    test('its title stands before it, and its entries are the headings of the doc', () => {
        const title = `<text:index-title text:name="H">${p('Contents')}</text:index-title>`;
        const body = contents(title + entry('One') + entry('Two')) + h(1, 'One') + h(2, 'Two');
        expect(read(body)).toMatchObject({
            shape: 'p[Contents] tableOfContents[] h1[One] h2[Two]',
            attrs: [{ levels: 3, pageNumbers: true, leader: 'dot', level1: null }],
            warnings: [],
        });
    });

    test('one that starts a page starts it', () => {
        const automatic =
            '<style:style style:name="Paged" style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:style>';
        const paged = contents(p('One', 'Paged')) + h(1, 'One');
        expect(read(p('a') + paged, { automatic }).shape).toBe('p[a] pageBreak[] tableOfContents[] h1[One]');
        expect(read(paged, { automatic }).shape).toBe('tableOfContents[] h1[One]');
    });

    test('in a cell, a list or a note it stays its paragraphs, counted, and so does any other index', () => {
        const cell = `<table:table><table:table-row><table:table-cell>${contents(p('One'))}</table:table-cell></table:table-row></table:table>`;
        const warnings = [{ code: 'blocks-flattened', count: 1 }];
        expect(read(cell)).toMatchObject({ shape: 'table[tr[td[p[One]]]]', warnings });
        const list = `<text:list><text:list-item>${contents(p('One'))}</text:list-item></text:list>`;
        expect(read(list)).toMatchObject({ shape: 'ul[li[p[One]]]', warnings });
        const note = p(`a<text:note><text:note-body>${contents(p('One'))}</text:note-body></text:note>`);
        expect(read(note)).toMatchObject({ shape: 'p[a(p[One])]', warnings });
        const index = `<text:illustration-index><text:index-body>${p('One')}</text:index-body></text:illustration-index>`;
        expect(read(index)).toMatchObject({ shape: 'p[One]', warnings });
    });

    test('the first eight are nodes, and the rest stay their paragraphs, counted', () => {
        const { shape, warnings } = read(contents(p('One')).repeat(10) + h(1, 'One'));
        expect(shape).toBe(`${'tableOfContents[] '.repeat(8)}p[One] p[One] h1[One]`);
        expect(warnings).toEqual([{ code: 'blocks-flattened', count: 2 }]);
    });
});

describe('the entries the file saved', () => {
    const HEADINGS = h(1, 'One') + h(2, 'Two') + h(3, 'Three');
    const CHANGED = [{ code: 'toc-entries-changed', count: 1 }];

    test.each([
        ['the same', contents(entry('One') + entry('Two') + entry('Three')), []],
        ['the same to its depth', contents(entry('One'), { levels: ' text:outline-level="1"' }), []],
        ['without page numbers', contents(p('One') + p('Two') + p('Three'), { templates: template(1, '') }), []],
        ['one renamed since', contents(entry('One') + entry('Second') + entry('Three')), CHANGED],
        ['one added since', contents(entry('One') + entry('Two')), CHANGED],
    ])('%s', (_name, toc, warnings) => {
        expect(read(toc + HEADINGS).warnings).toMatchObject(warnings);
        expect(read(toc + HEADINGS).warnings).toHaveLength(warnings.length);
    });

    test('a number stands off by a tab there and by a space in its heading', () => {
        const styles =
            '<text:outline-style style:name="Outline"><text:outline-level-style text:level="1" style:num-format="1" style:num-suffix="."/></text:outline-style>';
        const { shape, warnings } = read(contents(entry('1.<text:tab/>One')) + h(1, 'One'), { common: styles });
        expect([shape, warnings]).toEqual(['tableOfContents[] h1[1. One]', []]);
    });
});

describe('its look', () => {
    const attrsOf = (options: Parameters<typeof contents>[1], common = '') =>
        read(contents(p('One'), options) + h(1, 'One'), { common }).attrs[0];

    test.each([
        ['two levels', { levels: ' text:outline-level="2"' }, { levels: 2 }],
        ['more than the doc has', { levels: ' text:outline-level="10"' }, { levels: 6 }],
        ['a depth it leaves out', { levels: '' }, { levels: 6 }],
        ['no page numbers', { templates: template(1, '') }, { pageNumbers: false, leader: 'dot' }],
        [
            'no leader',
            { templates: template(1, `<text:index-entry-tab-stop style:type="right"/>${NUMBER}`) },
            { pageNumbers: true, leader: 'none' },
        ],
        [
            'a tab before the text, which leads nowhere',
            {
                templates: template(
                    1,
                    `<text:index-entry-tab-stop style:type="left" style:leader-char=" "/>${TAB}${NUMBER}`,
                ),
            },
            { leader: 'dot' },
        ],
        ['no templates', { templates: '' }, { pageNumbers: true, leader: 'dot' }],
    ])('%s', (_name, options, attrs) => {
        expect(attrsOf(options)).toMatchObject(attrs);
    });

    test('the style of each level sets it apart from the text, along its parents', () => {
        const style = (name: string, parent: string, text: string) =>
            `<style:style style:name="${name}" style:family="paragraph" style:parent-style-name="${parent}"><style:text-properties ${text}/></style:style>`;
        const common = [
            '<style:style style:name="Standard" style:family="paragraph"><style:text-properties fo:font-size="12pt"/></style:style>',
            style('Index', 'Standard', 'fo:font-size="14pt" fo:font-weight="bold"'),
            style('Contents_20_1', 'Index', `fo:font-family="'JetBrains Mono'"`),
            style('Contents_20_2', 'Standard', 'fo:font-size="12pt" fo:font-style="italic"'),
            style('Contents_20_3', 'Standard', 'fo:font-size="12pt" fo:font-weight="normal"'),
        ].join('');
        const templates = [1, 2, 3, 7].map((level) => template(level)).join('');
        expect(attrsOf({ templates }, common)).toMatchObject({
            level1: { font: 'JetBrains Mono', size: 14, bold: true },
            level2: { italic: true },
            level3: null,
            level4: null,
        });
    });
});
