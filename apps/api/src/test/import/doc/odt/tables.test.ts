import { describe, expect, test } from 'bun:test';
import type { JSONContent } from '@tiptap/core';
import { EditorState } from '@tiptap/pm/state';
import { fixTables } from '@tiptap/pm/tables';
import { MAX_MERGED_ROWS } from '../../../../lib/import/doc/table-grid';
import { readParts, shapeOf, shapeOfParts } from '../../../fixtures/odf';

const column = (style: string, attributes = '') => `<table:table-column table:style-name="${style}" ${attributes}/>`;
const width = (name: string, value: string) =>
    `<style:style style:name="${name}" style:family="table-column"><style:table-column-properties style:column-width="${value}"/></style:style>`;
const AUTOMATIC = [
    width('Inch', '1in'),
    width('Wide', '100in'),
    width('Odd', '-3cm'),
    '<style:style style:name="Head" style:family="paragraph" style:parent-style-name="Table_20_Heading"/>',
].join('');
const COMMON = '<style:style style:name="Table_20_Heading" style:family="paragraph"/>';
const COVERED = '<table:covered-table-cell/>';
const cell = (text: string, attributes = '') =>
    `<table:table-cell ${attributes}><text:p>${text}</text:p></table:table-cell>`;
const row = (cells: string, attributes = '') => `<table:table-row ${attributes}>${cells}</table:table-row>`;
const table = (content: string) => `<table:table>${content}</table:table>`;
const spans = (columns: number, rows: number) =>
    `table:number-columns-spanned="${columns}" table:number-rows-spanned="${rows}"`;
const shape = (body: string) => shapeOfParts({ body, automatic: AUTOMATIC, common: COMMON });

function cellsOf(body: string, automatic = AUTOMATIC, common = COMMON): JSONContent[] {
    const [first] = readParts({ body, automatic, common }).doc.toJSON().content;
    return first.content.flatMap((each: JSONContent) => each.content ?? []);
}

describe('rows and cells', () => {
    test.each([
        [
            'a header row',
            table(`<table:table-header-rows>${row(cell('a'))}</table:table-header-rows>${row(cell('b'))}`),
            'table[tr[th[p[a]]] tr[td[p[b]]]]',
        ],
        [
            'a header cell beside a body cell',
            table(row(`<table:table-cell><text:p text:style-name="Head">a</text:p></table:table-cell>${cell('b')}`)),
            'table[tr[th[p[a]] td[p[b]]]]',
        ],
        [
            'a merge over columns',
            table(row(cell('a', spans(2, 1)) + COVERED) + row(cell('b') + cell('c'))),
            'table[tr[td2x1[p[a]]] tr[td[p[b]] td[p[c]]]]',
        ],
        [
            'a merge over rows',
            table(row(cell('a', spans(1, 2)) + cell('b')) + row(COVERED + cell('c'))),
            'table[tr[td1x2[p[a]] td[p[b]]] tr[td[p[c]]]]',
        ],
        [
            'a cell beside a merge that leaves out what it covers',
            table(column('Inch', 'table:number-columns-repeated="3"') + row(cell('a', spans(2, 1)) + cell('b'))),
            'table[tr[td2x1[p[a]] td[p[b]]]]',
        ],
        [
            'a cell, a row and a column that repeat',
            table(
                column('Inch', 'table:number-columns-repeated="2"') +
                    row(cell('a', 'table:number-columns-repeated="2"'), 'table:number-rows-repeated="2"'),
            ),
            'table[tr[td[p[a]] td[p[a]]] tr[td[p[a]] td[p[a]]]]',
        ],
        ['an empty cell', table(row('<table:table-cell/>')), 'table[tr[td[p[]]]]'],
        [
            'a table in a cell',
            table(row(`<table:table-cell>${table(row(cell('a')))}</table:table-cell>`)),
            'table[tr[td[table[tr[td[p[a]]]]]]]',
        ],
        ['a table with no rows', `${table(column('Inch'))}<text:p>a</text:p>`, 'p[a]'],
    ])('%s', (_name, body, expected) => {
        expect(shape(body)).toBe(expected);
    });
});

describe('a table whose cells do not fit its grid opens with nothing to repair', () => {
    test.each([
        [
            'a row short of the others',
            row(cell('a') + cell('b')) + row(cell('c')),
            'table[tr[td[p[a]] td[p[b]]] tr[td[p[c]] td[p[]]]]',
        ],
        ['a merge past the last row', row(cell('a', spans(1, 9)) + cell('b')), 'table[tr[td[p[a]] td[p[b]]]]'],
        [
            'a merge past the last column',
            row(cell('a', spans(9, 1))) + row(cell('b') + cell('c')),
            'table[tr[td2x1[p[a]]] tr[td[p[b]] td[p[c]]]]',
        ],
        [
            'two merges that would overlap',
            row(cell('a') + cell('b', spans(1, 2))) + row(cell('c', spans(2, 1)) + COVERED),
            'table[tr[td[p[a]] td1x2[p[b]]] tr[td[p[c]]]]',
        ],
        [
            'a covered cell nothing covers',
            row(cell('a') + COVERED) + row(cell('b') + cell('c')),
            'table[tr[td[p[a]] td[p[]]] tr[td[p[b]] td[p[c]]]]',
        ],
        [
            'more cells than places',
            row(cell('a', spans(1, 2)) + cell('b')) + row(cell('c') + cell('d')),
            'table[tr[td1x2[p[a]] td[p[b]]] tr[td[p[c] p[d]]]]',
        ],
        [
            'a row whose cells all lie under merges',
            row(cell('a', spans(1, 2))) + row(COVERED) + row(cell('b')),
            'table[tr[td[p[a]]] tr[td[p[b]]]]',
        ],
    ])('%s', (_name, rows, expected) => {
        const { doc } = readParts({ body: table(rows) });
        expect(shape(table(rows))).toBe(expected);
        expect(fixTables(EditorState.create({ doc }))).toBeUndefined();
    });
});

const styled = (name: string, family: string, properties: string) =>
    `<style:style style:name="${name}" style:family="${family}"><style:${family}-properties ${properties}/></style:style>`;
const fill = (color: string) => `fo:background-color="${color}"`;

describe('the fill of a cell', () => {
    const GRAY = '#f9fafb';
    const automatic = [
        styled('Red', 'table-cell', fill('#FF0000')),
        styled('Clear', 'table-cell', fill('transparent')),
        styled('White', 'table-cell', fill('#ffffff')),
        styled('Gray', 'table-cell', fill(GRAY)),
        styled('Odd', 'table-cell', fill('red')),
        styled('GreenRow', 'table-row', fill('#00ff00')),
        styled('Blue', 'table', fill('#0000ff')),
    ].join('');
    const named = (style: string) => cell('a', `table:style-name="${style}"`);
    const GREEN = 'table:style-name="GreenRow"';
    const fills = (body: string) => cellsOf(body, automatic).map(({ attrs }) => attrs?.['backgroundColor']);

    test.each<[string, string, (string | null)[]]>([
        [
            'is its own, where white and a word are none',
            row(['Red', 'White', 'Odd'].map(named).join('')),
            ['#ff0000', null, null],
        ],
        ["or its row's", row(named('Red') + named('Clear') + cell('a'), GREEN), ['#ff0000', '#00ff00', '#00ff00']],
        ['is none in white over a row with one', row(named('White'), GREEN), [null]],
        [
            'is no gray of a header, which has it by itself',
            `<table:table-header-rows>${row(named('Gray') + named('Red'))}</table:table-header-rows>${row(named('Gray'))}`,
            [null, '#ff0000', GRAY, null],
        ],
        [
            'is that of the style its row or its column has for cells that name none, the row first',
            column('', 'table:number-columns-repeated="2" table:default-cell-style-name="Red"') +
                column('', 'table:default-cell-style-name="Gray"') +
                row(cell('a') + cell('b') + cell('c')) +
                row(cell('a') + named('White'), 'table:default-cell-style-name="Gray"'),
            ['#ff0000', '#ff0000', GRAY, GRAY, null, null],
        ],
    ])('%s', (_name, content, expected) => {
        expect(fills(table(content))).toEqual(expected);
    });

    test("or else its table's", () => {
        const blue = `<table:table table:style-name="Blue">${row(cell('a'))}${row(cell('b'), GREEN)}</table:table>`;
        expect(fills(blue)).toEqual(['#0000ff', '#00ff00']);
    });
});

describe('text on a filled cell keeps the color a person sees', () => {
    const text = (name: string, color: string) =>
        `<style:style style:name="${name}" style:family="paragraph" style:parent-style-name="Standard"><style:text-properties fo:color="${color}"/></style:style>`;
    const automatic =
        styled('Dark', 'table-cell', fill('#1f3864')) + text('White', '#ffffff') + text('Navy', '#000080');
    const dark = (content: string) => `<table:table-cell table:style-name="Dark">${content}</table:table-cell>`;
    const plain = '<text:p>a</text:p>';
    const colorOf = (content: string) => {
        const common = '<style:style style:name="Standard" style:family="paragraph"/>';
        let color: string | undefined;
        readParts({ body: table(row(content)), automatic, common }).doc.descendants((node) => {
            color ??= node.marks.find(({ type }) => type.name === 'textStyle')?.attrs['color'];
        });
        return color;
    };

    test.each([
        ['none, which every program draws white', dark(plain), '#ffffff'],
        ['none in a table in it', dark(table(row(`<table:table-cell>${plain}</table:table-cell>`))), '#ffffff'],
        ['a color of its own', dark('<text:p text:style-name="Navy">a</text:p>'), '#000080'],
        ['white of its own', dark('<text:p text:style-name="White">a</text:p>'), '#ffffff'],
        ['none beside it', cell('a'), undefined],
    ])('%s', (_name, content, expected) => {
        expect(colorOf(content)).toBe(expected);
    });
});

describe('the sides of a cell', () => {
    const sidesOf = (properties: string) => {
        const [first] = cellsOf(table(row(cell('a', 'table:style-name="C"'))), styled('C', 'table-cell', properties));
        return ['borderTop', 'borderRight', 'borderBottom', 'borderLeft'].map((name) => first?.attrs?.[name]);
    };
    const all = (value: unknown) => [value, value, value, value];

    test.each<[string, string, unknown[]]>([
        ['none where the file states none', '', all('none')],
        ['all four in one', 'fo:border="1.5pt solid #FF0000"', all('2px solid #ff0000')],
        [
            'each on its own, over the one for all',
            'fo:border="none" fo:border-top="1pt dotted #112233" fo:border-left="3pt double #000000"',
            ['1.33px dotted #112233', 'none', 'none', '4px double #000000'],
        ],
        ["Word's order and its rounding", 'fo:border="#d0cece 0.018cm dash-dot"', all('0.67px dashed #d0cece')],
        ['a line Eigen has none of is solid', 'fo:border="0.75pt outset #000000"', all('1px solid #000000')],
        [
            'a line thicker or thinner than Eigen draws',
            'fo:border="0.05pt solid #000000" fo:border-top="2cm solid #000000"',
            ['8px solid #000000', ...Array(3).fill('0.5px solid #000000')],
        ],
        ["Eigen's own, which a cell has by itself", 'fo:border="0.75pt solid #d1d5db"', all(null)],
    ])('%s', (_name, properties, expected) => {
        expect(sidesOf(properties)).toEqual(expected);
    });
});

test("the alignment all paragraphs of a cell share is the cell's", () => {
    const align = (name: string, value: string) =>
        `<style:style style:name="${name}" style:family="paragraph"><style:paragraph-properties fo:text-align="${value}"/></style:style>`;
    const lines = (...styles: string[]) =>
        `<table:table-cell>${styles.map((name) => `<text:p text:style-name="${name}">a</text:p>`).join('')}</table:table-cell>`;
    const cells = cellsOf(
        table(row(lines('C', 'C') + lines('C', 'E') + lines('C', 'S') + lines('S', 'S') + lines('E'))),
        align('C', 'center') + align('E', 'end') + align('S', 'start'),
    );
    const aligned = cells.map(({ attrs, content }) => [
        attrs?.['align'],
        content?.map((paragraph) => paragraph.attrs?.['textAlign']),
    ]);
    expect(aligned).toEqual([
        ['center', [null, null]],
        [null, ['center', 'right']],
        [null, ['center', null]],
        [null, [null, null]],
        ['right', [null]],
    ]);
});

describe('widths', () => {
    test('a page-less file keeps them past the text column, none past the paper, but for a table in a cell', () => {
        const settings =
            '<config:config-item-set config:name="ooo:view-settings"><config:config-item config:name="InBrowseMode">true</config:config-item></config:config-item-set>';
        const inner = table(column('Wide') + column('Wide') + row(cell('a') + cell('b')));
        const outer = table(
            column('Wide') + column('Inch') + row(`<table:table-cell>${inner}</table:table-cell>${cell('c')}`),
        );
        const widths = (settings?: string) => {
            const found: number[] = [];
            readParts({ body: outer, automatic: AUTOMATIC, settings }).doc.descendants((node) => {
                found.push(...(node.attrs['colwidth'] ?? []));
            });
            return found;
        };
        // A4's 210 mm is 793.7 px, and its text column 642.
        expect(widths(settings)).toEqual([793, 385, 384, 96]);
        expect(widths()).toEqual([617, 297, 296, 25]);
    });

    // As LibreOffice writes a table that is as wide as its room, or a share of it.
    test.each([
        ['fill the room', 'table:align="margins"', [214, 428]],
        ['but for the margins', 'table:align="margins" fo:margin-left="60pt" fo:margin-right="1.25in"', [147, 295]],
        ['take a share of it', 'style:rel-width="50%"', [107, 214]],
        ["take the table's own width", 'style:width="225pt"', [100, 200]],
    ])('columns that state only their share %s', (_name, properties, expected) => {
        const automatic =
            styled('T', 'table', properties) +
            styled('One', 'table-column', 'style:rel-column-width="1000*"') +
            styled('Two', 'table-column', 'style:rel-column-width="2000*"');
        const body = `<table:table table:style-name="T">${column('One') + column('Two')}${row(cell('a') + cell('b'))}</table:table>`;
        expect(cellsOf(body, automatic).map(({ attrs }) => attrs?.['colwidth'][0])).toEqual(expected);
    });

    test('a column keeps its width, and one the file gives none is even', () => {
        const [first, second] = cellsOf(table(column('Inch') + column('Odd') + row(cell('a') + cell('b'))));
        expect(first?.attrs?.['colwidth']).toEqual([96]);
        expect(second?.attrs?.['colwidth']).toBeNull();
    });

    test('columns wider than the page fill it, in their proportion', () => {
        const cells = cellsOf(table(column('Wide') + column('Wide') + row(cell('a') + cell('b'))));
        const widths = cells.map(({ attrs }) => attrs?.['colwidth'][0]);
        expect(widths[0]).toBe(widths[1]);
        expect(widths[0]).toBeGreaterThan(300);
        expect(widths[0]).toBeLessThan(330);
    });
});

test('a table in a cell fits the room the cell has', () => {
    const inner = table(column('Wide') + row(cell('a')));
    const outer = table(
        column('Inch', 'table:number-columns-repeated="2"') +
            row(`<table:table-cell ${spans(2, 1)}>${inner}</table:table-cell>${COVERED}`),
    );
    const [holder] = cellsOf(outer);
    const nested = holder?.content?.[0]?.content?.[0]?.content?.[0];
    // Two columns of 96 px, less the 12 px a cell keeps free on each side.
    expect(nested?.attrs?.['colwidth']).toEqual([168]);
});

test('a long table that merges is split where the editor would open it slowly, each cell in its own column', () => {
    const above = row(cell('b') + cell('c')).repeat(MAX_MERGED_ROWS - 1);
    const merged = row(cell('a', spans(1, 3)) + cell('c')) + row(COVERED + cell('c')).repeat(2);
    const [first, second] = readParts({ body: table(above + merged) }).doc.children;
    expect(first.childCount).toBe(MAX_MERGED_ROWS);
    expect(shapeOf(second.toJSON())).toBe('table[tr[td[p[]] td[p[c]]] tr[td[p[]] td[p[c]]]]');
});

test('cells that repeat each number their list by the item the table stands in', () => {
    const numbers = (name: string, format: string) =>
        `<text:list-style style:name="${name}"><text:list-level-style-number text:level="1" style:num-format="${format}"><style:list-level-properties text:list-level-position-and-space-mode="label-alignment"><style:list-level-label-alignment fo:margin-left="36pt"/></style:list-level-properties></text:list-level-style-number></text:list-style>`;
    const indented =
        '<style:style style:name="In" style:family="table"><style:table-properties fo:margin-left="36pt"/></style:style>';
    const list = (name: string, content: string) =>
        `<text:list text:style-name="${name}"><text:list-item>${content}</text:list-item></text:list>`;
    const repeated = `<table:table-cell table:number-columns-repeated="3">${list('Letters', '<text:p>b</text:p>')}</table:table-cell>`;
    const body = `${list('Numbers', '<text:p>a</text:p>')}<table:table table:style-name="In"><table:table-row>${repeated}</table:table-row></table:table>`;
    const automatic = numbers('Numbers', '1') + numbers('Letters', 'a') + indented;
    const types: unknown[] = [];
    readParts({ body, automatic }).doc.descendants((node) => {
        if (node.type.name === 'orderedList') types.push(node.attrs['type']);
    });
    // Letters are what a list in a numbered one draws by itself.
    expect(types).toEqual([null, null, null, null]);
});
