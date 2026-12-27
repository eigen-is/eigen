import { describe, expect, test } from 'bun:test';
import type { JSONContent } from '@tiptap/core';
import { EditorState } from '@tiptap/pm/state';
import { fixTables } from '@tiptap/pm/tables';
import { docSchema } from '../../../../lib/document/doc-schema';
import { docxToPmJson } from '../../../../lib/import/doc/docx/from-docx';
import {
    buildDocxWithBands,
    GOLDEN_DOCX_IMAGE_RUN,
    importDocxBody,
    marksOfType,
    nodesOfType,
} from '../../../fixtures/golden-docx';

// Rows and cells, merges, header rows and the writer's floating figure.

// No body here has a section, so Word's: A4 less its 1 in margins, a 601 px text column.
const COLUMN_PX = 601;

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const paragraph = (inner: string, pPr = '') => `<w:p>${pPr && `<w:pPr>${pPr}</w:pPr>`}${inner}</w:p>`;
const cell = (text: string, tcPr = '', pPr = '') =>
    `<w:tc>${tcPr && `<w:tcPr>${tcPr}</w:tcPr>`}${paragraph(run(text), pPr)}</w:tc>`;
const row = (cells: string[], trPr = '') => `<w:tr>${trPr && `<w:trPr>${trPr}</w:trPr>`}${cells.join('')}</w:tr>`;
const table = (rows: string[], tblPr = '') =>
    `<w:tbl>${tblPr && `<w:tblPr>${tblPr}</w:tblPr>`}<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>${rows.join('')}</w:tbl>`;
const FILL = '<w:shd w:val="clear" w:fill="1F4E79"/>';

// Each row as its cells' types.
async function rowTypes(body: string): Promise<string[][]> {
    const { json } = await importDocxBody(body);
    return nodesOfType(json, 'tableRow').map((tableRow: JSONContent) =>
        (tableRow.content ?? []).map((node) => node.type ?? ''),
    );
}

describe('header rows', () => {
    // A fill is a cell's look, which the cell keeps: only w:tblHeader and a table style's first row mark a header.
    test('a filled first row over rows without a fill is no header row', async () => {
        const body = table([row([cell('Region', FILL), cell('Q1', FILL)]), row([cell('North'), cell('4')])]);
        expect(await rowTypes(body)).toEqual([
            ['tableCell', 'tableCell'],
            ['tableCell', 'tableCell'],
        ]);
    });

    // The writer's mark for a header cell beside a body cell, which w:tblHeader can't mark.
    test('a cell whose paragraph is in the Table Header style is a header cell', async () => {
        const { json } = await importDocxBody(
            table([row([cell('Head', '', '<w:pStyle w:val="TH"/>'), cell('Body')])]),
            { styles: '<w:style w:type="paragraph" w:styleId="TH"><w:name w:val="Table Header"/></w:style>' },
        );
        expect(
            nodesOfType(json, 'tableRow').map((tableRow) => (tableRow.content ?? []).map((node) => node.type)),
        ).toEqual([['tableHeader', 'tableCell']]);
    });

    test('a w:tblHeader row is a header row, and w:tblHeader off is not', async () => {
        const body = table([
            row([cell('A'), cell('B')], '<w:tblHeader/>'),
            row([cell('C'), cell('D')], '<w:tblHeader w:val="0"/>'),
        ]);
        expect(await rowTypes(body)).toEqual([
            ['tableHeader', 'tableHeader'],
            ['tableCell', 'tableCell'],
        ]);
    });
});

describe('table style first row', () => {
    const styles =
        '<w:style w:type="table" w:styleId="Grid"><w:name w:val="Grid"/><w:tblStylePr w:type="firstRow"><w:rPr><w:b/></w:rPr></w:tblStylePr></w:style>';
    const styled = (look: string) =>
        table([row([cell('Head'), cell('H2')]), row([cell('Body'), cell('B2')])], `<w:tblStyle w:val="Grid"/>${look}`);

    // ST_OnOff allows whitespace around the value.
    test.each(['1', 'true', 'on', ' true '])(
        'w:firstRow="%s" in tblLook applies the style\'s first row look',
        async (value) => {
            const { json } = await importDocxBody(styled(`<w:tblLook w:firstRow="${value}"/>`), { styles });
            expect(marksOfType(json, 'bold').map((mark) => mark.text)).toEqual(['Head', 'H2']);
        },
    );

    test('w:firstRow="false" in tblLook does not', async () => {
        const { json } = await importDocxBody(styled('<w:tblLook w:firstRow="false"/>'), { styles });
        expect(marksOfType(json, 'bold')).toEqual([]);
    });

    test("w:val's first row bit applies it without w:firstRow", async () => {
        const { json } = await importDocxBody(styled('<w:tblLook w:val="0420"/>'), { styles });
        expect(marksOfType(json, 'bold').map((mark) => mark.text)).toEqual(['Head', 'H2']);
    });

    test('w:firstRow="0" wins over the first row bit of w:val\'s mask', async () => {
        const { json } = await importDocxBody(styled('<w:tblLook w:val="0420" w:firstRow="0"/>'), { styles });
        expect(marksOfType(json, 'bold')).toEqual([]);
    });
    const filled = (fill: string) =>
        `<w:style w:type="table" w:styleId="Filled"><w:name w:val="Filled"/><w:tblStylePr w:type="firstRow"><w:tcPr><w:shd w:val="clear" w:fill="${fill}"/></w:tcPr></w:tblStylePr></w:style>`;
    const filledTable = (look: string) =>
        table(
            [row([cell('Head'), cell('H2')]), row([cell('Body'), cell('B2')])],
            `<w:tblStyle w:val="Filled"/>${look}`,
        );

    // As a first row its cells fill is, and as Word repeats one marked w:tblHeader.
    test("a first row the style fills is a header row, with the look on; white or the look off, it isn't", async () => {
        const typesOf = async (fill: string, look: string) => {
            const { json } = await importDocxBody(filledTable(look), { styles: filled(fill) });
            return nodesOfType(json, 'tableRow').map((tableRow) => (tableRow.content ?? []).map((node) => node.type));
        };
        expect(await typesOf('C0C0C0', '<w:tblLook w:firstRow="1"/>')).toEqual([
            ['tableHeader', 'tableHeader'],
            ['tableCell', 'tableCell'],
        ]);
        expect((await typesOf('FFFFFF', '<w:tblLook w:firstRow="1"/>'))[0]).toEqual(['tableCell', 'tableCell']);
        expect((await typesOf('C0C0C0', '<w:tblLook w:firstRow="0"/>'))[0]).toEqual(['tableCell', 'tableCell']);
    });

    // Word reads a table style's looks down its basedOn chain, as a paragraph style's.
    test('a style based on one with a first row look and fill takes both', async () => {
        const based = `${filled('C0C0C0').replace('<w:tcPr>', '<w:rPr><w:b/></w:rPr><w:tcPr>')}<w:style w:type="table" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Filled"/></w:style>`;
        const body = table(
            [row([cell('Head'), cell('H2')]), row([cell('Body'), cell('B2')])],
            '<w:tblStyle w:val="Child"/><w:tblLook w:firstRow="1"/>',
        );
        const { json } = await importDocxBody(body, { styles: based });
        expect(marksOfType(json, 'bold').map((mark) => mark.text)).toEqual(['Head', 'H2']);
        expect(
            nodesOfType(json, 'tableRow').map((tableRow) => (tableRow.content ?? []).map((node) => node.type)),
        ).toEqual([
            ['tableHeader', 'tableHeader'],
            ['tableCell', 'tableCell'],
        ]);
    });
});

describe('column widths', () => {
    const gridded = (grid: (number | string)[], cells: string[]) =>
        `<w:tbl><w:tblGrid>${grid.map((width) => `<w:gridCol w:w="${width}"/>`).join('')}</w:tblGrid>${row(cells)}</w:tbl>`;
    const colwidths = (json: JSONContent) => nodesOfType(json, 'tableCell').map((node) => node.attrs?.['colwidth']);

    // 200, 400 and 449 px: 1,049 px, which the editor would clip.
    test('a grid wider than the text column scales down to it, column by column', async () => {
        const { json } = await importDocxBody(gridded([3000, 6000, 6735], [cell('a'), cell('b'), cell('c')]));
        const widths = colwidths(json);
        expect(widths).toEqual([[115], [229], [257]]);
        expect(widths.flat().reduce((sum, width) => sum + width, 0)).toBe(COLUMN_PX);
    });

    test('a grid that fits keeps its widths', async () => {
        const { json } = await importDocxBody(gridded([3000, 4500], [cell('a'), cell('b')]));
        expect(colwidths(json)).toEqual([[200], [300]]);
    });

    test('a grid in universal measures, as Strict OOXML writes it, is read in points', async () => {
        const { json } = await importDocxBody(gridded(['150pt', '2in'], [cell('a'), cell('b')]));
        expect(colwidths(json)).toEqual([[200], [192]]);
    });

    // Inside the cell's padding, as the editor draws it: 200 px less 2 × 8.8 pt.
    test("a nested table scales down to its cell's width inside its padding", async () => {
        const nested = gridded([4500, 4500], [cell('x'), cell('y')]);
        const { json } = await importDocxBody(
            gridded([3000, 3000], [`<w:tc>${nested}${paragraph('')}</w:tc>`, cell('b')]),
        );
        expect(colwidths(json)).toEqual([[200], [88], [88], [200]]);
    });
});

// Word's Web Layout is how a page-less doc's docx opens, so the file imports page-less, and its tables keep the widths
// the editor draws past the text column, each column within the paper.
describe('a file in Web Layout', () => {
    const gridded = (grid: number[], cells: string[]) =>
        `<w:tbl><w:tblGrid>${grid.map((width) => `<w:gridCol w:w="${width}"/>`).join('')}</w:tblGrid>${row(cells)}</w:tbl>`;
    const colwidths = (json: JSONContent) => nodesOfType(json, 'tableCell').map((node) => node.attrs?.['colwidth']);
    const imported = async (body: string, view: string) =>
        docxToPmJson(Buffer.from(await buildDocxWithBands([], { body, settings: `<w:view w:val="${view}"/>` })));

    test('imports page-less, its tables at their own widths, a column no wider than the paper', async () => {
        const { json, page } = await imported(
            `${gridded([10005, 10005], [cell('a'), cell('b')])}${gridded([15000, 1500], [cell('c'), cell('d')])}`,
            'web',
        );
        expect(page.pageless).toBe(true);
        // A4's 210 mm is 793.7 px.
        expect(colwidths(json)).toEqual([[667], [667], [793], [100]]);
    });

    test("a nested table still scales down to its cell's width", async () => {
        const nested = gridded([4500, 4500], [cell('x'), cell('y')]);
        const { json } = await imported(
            gridded([3000, 3000], [`<w:tc>${nested}${paragraph('')}</w:tc>`, cell('b')]),
            'web',
        );
        expect(colwidths(json)).toEqual([[200], [88], [88], [200]]);
    });

    test('any other view imports paged, its tables fitted to the text column', async () => {
        const { json, page } = await imported(gridded([10005, 10005], [cell('a'), cell('b')]), 'print');
        expect(page.pageless).toBe(false);
        expect(
            colwidths(json)
                .flat()
                .reduce((sum, width) => sum + width, 0),
        ).toBe(COLUMN_PX);
    });
});

// A cell keeps its fill, so its text keeps the color Word draws it in; only a fill the schema drops, a shaded paragraph's,
// takes light text's color away, or it would vanish on Eigen's paper.
describe('cell fill', () => {
    const colored = (text: string, color: string, pPr = '', rPr = '') =>
        paragraph(`<w:r><w:rPr><w:color w:val="${color}"/>${rPr}</w:rPr><w:t>${text}</w:t></w:r>`, pPr);
    const colorsOf = async (body: string, styles = '') =>
        marksOfType((await importDocxBody(body, { styles })).json, 'textStyle').map((mark) => [
            mark.text,
            mark.attrs['color'],
        ]);
    const fillsOf = async (body: string, styles = '') =>
        nodesOfType((await importDocxBody(body, { styles })).json, 'tableRow').map((tableRow: JSONContent) =>
            (tableRow.content ?? []).map((node) => node.attrs?.['backgroundColor'] ?? null),
        );
    const filledCell = (inner: string, fill: string) =>
        `<w:tc><w:tcPr><w:shd w:val="clear" w:fill="${fill}"/></w:tcPr>${inner}</w:tc>`;

    test("a cell's fill is its background, in lowercase, the header's grey too; white and auto are none", async () => {
        const body = table([
            row([
                cell('a', '<w:shd w:val="clear" w:fill="CFE2F3"/>'),
                cell('b', '<w:shd w:val="solid" w:color="00FF00"/>'),
            ]),
            row([
                cell('c', '<w:shd w:val="clear" w:fill="FFFFFF"/>'),
                cell('d', '<w:shd w:val="clear" w:fill="auto"/>'),
            ]),
            row([cell('e', '<w:shd w:val="clear" w:fill="F9FAFB"/>'), cell('f')]),
        ]);
        expect(await fillsOf(body)).toEqual([
            ['#cfe2f3', '#00ff00'],
            [null, null],
            ['#f9fafb', null],
        ]);
    });

    test("a header row keeps its fill beside its header type, and the header's grey is none", async () => {
        const grey = '<w:shd w:val="clear" w:fill="F9FAFB"/>';
        const body = table([
            row([cell('Region', FILL), cell('Q1', grey)], '<w:tblHeader/>'),
            row([cell('North'), cell('4')]),
        ]);
        expect(await fillsOf(body)).toEqual([
            ['#1f4e79', null],
            [null, null],
        ]);
        expect(await rowTypes(body)).toEqual([
            ['tableHeader', 'tableHeader'],
            ['tableCell', 'tableCell'],
        ]);
    });

    test("a table style's first row fill and a table's own fill are the cells'; a cell's explicit none wins", async () => {
        const styles =
            '<w:style w:type="table" w:styleId="Dark"><w:name w:val="Dark"/><w:tblStylePr w:type="firstRow"><w:tcPr><w:shd w:val="clear" w:fill="4472C4"/></w:tcPr></w:tblStylePr></w:style>';
        const styled = table(
            [row([cell('head'), cell('b')]), row([cell('body'), cell('d')])],
            '<w:tblStyle w:val="Dark"/><w:tblLook w:firstRow="1"/>',
        );
        expect(await fillsOf(styled, styles)).toEqual([
            ['#4472c4', '#4472c4'],
            [null, null],
        ]);
        const whole = table(
            [row([cell('filled'), cell('clear', '<w:shd w:val="clear" w:fill="auto"/>')])],
            '<w:shd w:val="clear" w:fill="000000"/>',
        );
        expect(await fillsOf(whole)).toEqual([['#000000', null]]);
    });

    // nil is no shading at all, whatever fill it names.
    test('a w:shd of nil is no fill, and a cell of nil in a filled table is none', async () => {
        const nil = '<w:shd w:val="nil" w:fill="CFE2F3"/>';
        expect(await fillsOf(table([row([cell('a', nil), cell('b')])]))).toEqual([[null, null]]);
        expect(
            await fillsOf(table([row([cell('a', nil), cell('b')])], '<w:shd w:val="clear" w:fill="000000"/>')),
        ).toEqual([[null, '#000000']]);
    });

    test('white and light grey text in a teal cell keep their color', async () => {
        const inner = [colored('white', 'FFFFFF'), colored('light', 'D9D9D9'), colored('grey', '808080')].join('');
        expect(await colorsOf(table([row([filledCell(inner, '008080'), cell('b')])]))).toEqual([
            ['white', '#ffffff'],
            ['light', '#d9d9d9'],
            ['grey', '#808080'],
        ]);
    });

    // Word draws auto text on a dark fill white, as on a dark highlight.
    test("auto text in a dark cell, or a nested table's plain cell in one, is white; in a light cell it has no color", async () => {
        const nested = table([row([`<w:tc>${paragraph(run('nested'))}</w:tc>`, cell('b')])]);
        const body = table([
            row([
                filledCell(`${paragraph(run('dark'))}${nested}`, '1F4E79'),
                filledCell(paragraph(run('light')), 'CFE2F3'),
            ]),
        ]);
        expect(await colorsOf(body)).toEqual([
            ['dark', '#ffffff'],
            ['nested', '#ffffff'],
            ['b', '#ffffff'],
        ]);
    });

    test('white text in a shaded paragraph loses its color, in a cell too', async () => {
        const shaded = colored('white', 'FFFFFF', '<w:shd w:val="clear" w:fill="1F4E79"/>');
        expect(await colorsOf(shaded)).toEqual([]);
        expect(await colorsOf(table([row([filledCell(shaded, '008080'), cell('b')])]))).toEqual([]);
    });

    test('white text on no fill keeps its color', async () => {
        expect(await colorsOf(colored('white', 'FFFFFF'))).toEqual([['white', '#ffffff']]);
    });
});

describe('cell borders', () => {
    // Each row as its cells' sides, top, right, bottom and left, null where the cell draws Eigen's own.
    const sidesOf = async (body: string, styles = '') =>
        nodesOfType((await importDocxBody(body, { styles })).json, 'tableRow').map((tableRow: JSONContent) =>
            (tableRow.content ?? []).map((node) =>
                ['borderTop', 'borderRight', 'borderBottom', 'borderLeft'].map((name) => node.attrs?.[name] ?? null),
            ),
        );
    const side = (name: string, val = 'single', sz = 4, color = '000000') =>
        `<w:${name} w:val="${val}" w:sz="${sz}" w:space="0" w:color="${color}"/>`;
    const tcBorders = (...sides: string[]) => `<w:tcBorders>${sides.join('')}</w:tcBorders>`;
    const tblBorders = (...sides: string[]) => `<w:tblBorders>${sides.join('')}</w:tblBorders>`;
    const grid = (tblPr = '') => table([row([cell('a'), cell('b')]), row([cell('c'), cell('d')])], tblPr);
    const THIN = '0.67px solid #000000';
    const RED = '1px solid #ff0000';
    const ALL = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'];

    test("a table with no borders of its own or its style's draws none on every side", async () => {
        expect(await sidesOf(grid())).toEqual([
            [
                ['none', 'none', 'none', 'none'],
                ['none', 'none', 'none', 'none'],
            ],
            [
                ['none', 'none', 'none', 'none'],
                ['none', 'none', 'none', 'none'],
            ],
        ]);
    });

    // An outer side takes the table's side, an inner one insideH or insideV.
    test("the table's borders draw by position, outside and inside", async () => {
        const borders = tblBorders(
            side('top', 'single', 12),
            side('left'),
            side('bottom', 'double', 6),
            side('right', 'dotted'),
            side('insideH', 'nil'),
            side('insideV', 'dashed', 6, 'FF0000'),
        );
        expect(await sidesOf(grid(borders))).toEqual([
            [
                ['2px solid #000000', '1px dashed #ff0000', 'none', THIN],
                ['2px solid #000000', '0.67px dotted #000000', 'none', '1px dashed #ff0000'],
            ],
            [
                ['none', '1px dashed #ff0000', '1px double #000000', THIN],
                ['none', '0.67px dotted #000000', '1px double #000000', '1px dashed #ff0000'],
            ],
        ]);
    });

    // start and end are left and right; nil is none, beside a side drawn.
    test("a cell's own sides win over the table's, start and end read as left and right", async () => {
        const body = table(
            [
                row([
                    cell('a', tcBorders(side('top', 'nil'), side('start', 'single', 6, 'FF0000'))),
                    cell('b', tcBorders(side('end', 'nil'), side('bottom', 'single', 6, 'FF0000'))),
                ]),
            ],
            tblBorders(...ALL.map((name) => side(name))),
        );
        expect(await sidesOf(body)).toEqual([
            [
                ['none', THIN, THIN, RED],
                [THIN, 'none', RED, THIN],
            ],
        ]);
    });

    const STYLES = [
        `<w:style w:type="table" w:styleId="Base"><w:name w:val="Base"/><w:tblPr>${tblBorders(...ALL.map((name) => side(name, 'single', 6, 'FF0000')))}</w:tblPr></w:style>`,
        `<w:style w:type="table" w:styleId="Grid"><w:name w:val="Grid"/><w:basedOn w:val="Base"/><w:tblPr>${tblBorders(side('insideH', 'nil'))}</w:tblPr><w:tblStylePr w:type="firstRow"><w:tcPr>${tcBorders(side('bottom', 'single', 12), side('insideV', 'nil'))}</w:tcPr></w:tblStylePr></w:style>`,
    ].join('');

    // The style's sides come through its basedOn chain, each side from the nearest style that sets it.
    test("a table style's borders draw where the table sets none, through its basedOn", async () => {
        expect(await sidesOf(grid('<w:tblStyle w:val="Grid"/><w:tblLook w:firstRow="0"/>'), STYLES)).toEqual([
            [
                [RED, RED, 'none', RED],
                [RED, RED, 'none', RED],
            ],
            [
                ['none', RED, RED, RED],
                ['none', RED, RED, RED],
            ],
        ]);
    });

    // Word's order: the cell, the style's first row, the table, the style.
    test("the style's first row wins over the table's borders, and the table's over the style's", async () => {
        const body = grid(
            `<w:tblStyle w:val="Grid"/>${tblBorders(side('top'), side('bottom'), side('insideH'))}<w:tblLook w:firstRow="1"/>`,
        );
        expect(await sidesOf(body, STYLES)).toEqual([
            [
                [THIN, 'none', '2px solid #000000', RED],
                [THIN, RED, '2px solid #000000', 'none'],
            ],
            [
                [THIN, RED, THIN, RED],
                [THIN, RED, THIN, RED],
            ],
        ]);
    });

    test("Word's styles become the four the editor draws, and auto is black", async () => {
        const styled = (val: string) =>
            table([
                row([
                    cell(
                        'a',
                        tcBorders(...['top', 'left', 'bottom', 'right'].map((name) => side(name, val, 4, 'auto'))),
                    ),
                ]),
            ]);
        const firstSide = async (val: string) => (await sidesOf(styled(val)))[0]?.[0]?.[0];
        expect(await firstSide('dashSmallGap')).toBe('0.67px dashed #000000');
        expect(await firstSide('dashDotStroked')).toBe('0.67px dashed #000000');
        expect(await firstSide('dotted')).toBe('0.67px dotted #000000');
        expect(await firstSide('thinThickSmallGap')).toBe('0.67px double #000000');
        expect(await firstSide('threeDEmboss')).toBe('0.67px solid #000000');
        expect(await firstSide('outset')).toBe('0.67px solid #000000');
        expect(await firstSide('none')).toBe('none');
    });

    test('a width past what the editor draws is held to it', async () => {
        const sized = (sz: number) => table([row([cell('a', tcBorders(side('top', 'single', sz)))])]);
        expect((await sidesOf(sized(2)))[0]?.[0]?.[0]).toBe('0.5px solid #000000');
        expect((await sidesOf(sized(96)))[0]?.[0]?.[0]).toBe('8px solid #000000');
    });

    // Eigen's own grey is the look a cell draws without sides of its own, so the writer's table reads back as unset.
    test("a side in Eigen's own grey reads as unset", async () => {
        const grey = tblBorders(...ALL.map((name) => side(name, 'single', 6, 'D1D5DB')));
        expect(await sidesOf(grid(grey))).toEqual([
            [
                [null, null, null, null],
                [null, null, null, null],
            ],
            [
                [null, null, null, null],
                [null, null, null, null],
            ],
        ]);
    });

    test('a vertically merged cell takes its bottom from its last row', async () => {
        const body = table(
            [
                row([cell('A', '<w:vMerge w:val="restart"/>'), cell('b')]),
                row([cell('', `<w:vMerge/>${tcBorders(side('bottom', 'single', 6, 'FF0000'))}`), cell('c')]),
            ],
            tblBorders(...ALL.map((name) => side(name))),
        );
        expect((await sidesOf(body))[0]?.[0]).toEqual([THIN, THIN, RED, THIN]);
    });
});

describe('merges', () => {
    test('gridSpan and vMerge are colspan and rowspan', async () => {
        const body = table([
            row([cell('Both', '<w:gridSpan w:val="2"/>')]),
            row([cell('Down', '<w:vMerge w:val="restart"/>'), cell('x')]),
            row([cell('', '<w:vMerge/>'), cell('y')]),
        ]);
        const { json } = await importDocxBody(body);
        expect(
            nodesOfType(json, 'tableCell').map((node) => [node.attrs?.['colspan'], node.attrs?.['rowspan']]),
        ).toEqual([
            [2, 1],
            [1, 2],
            [1, 1],
            [1, 1],
        ]);
    });

    // A row of nothing but continuations has no cell of its own to hold, so the cells above stop short of it.
    test('a row of vMerge continuations only is dropped, and the cells above span one row less', async () => {
        const body = table([
            row([cell('A', '<w:vMerge w:val="restart"/>'), cell('B', '<w:vMerge w:val="restart"/>')]),
            row([cell('', '<w:vMerge/>'), cell('', '<w:vMerge/>')]),
            row([cell('C'), cell('D')]),
        ]);
        const { json } = await importDocxBody(body);
        expect(
            nodesOfType(json, 'tableRow').map((tableRow) =>
                (tableRow.content ?? []).map((node) => node.attrs?.['rowspan']),
            ),
        ).toEqual([
            [1, 1],
            [1, 1],
        ]);
    });

    // Word draws no cell there, so an empty one would draw a column Word lacks.
    test("w:gridAfter's columns widen the row's last cell, w:gridBefore's its first", async () => {
        const body = table([
            row([cell('A')], '<w:gridAfter w:val="1"/>'),
            row([cell('B')], '<w:gridBefore w:val="1"/>'),
        ]);
        const { json } = await importDocxBody(body);
        expect(
            nodesOfType(json, 'tableRow').map((tableRow) =>
                (tableRow.content ?? []).map((node) => [node.attrs?.['colspan'], node.attrs?.['colwidth']]),
            ),
        ).toEqual([[[2, [200, 200]]], [[2, [200, 200]]]]);
    });

    // A merged cell spans its columns in every row it covers, so a row's skipped columns beside it stay a cell.
    test('the columns a row skips beside a merged cell are an empty cell', async () => {
        const body = table([
            row([cell('A', '<w:vMerge w:val="restart"/>')], '<w:gridAfter w:val="1"/>'),
            row([cell('', '<w:vMerge/>')], '<w:gridAfter w:val="1"/>'),
            row([cell('B', '<w:vMerge w:val="restart"/>')], '<w:gridBefore w:val="1"/>'),
        ]);
        const { json } = await importDocxBody(body);
        expect(
            nodesOfType(json, 'tableRow').map((tableRow) =>
                (tableRow.content ?? []).map((node) => [node.attrs?.['colspan'], node.attrs?.['rowspan'] ?? 1]),
            ),
        ).toEqual([
            [
                [1, 2],
                [1, 1],
            ],
            [[1, 1]],
            [
                [1, 1],
                [1, 1],
            ],
        ]);
        expect(fixTables(EditorState.create({ doc: docSchema().nodeFromJSON(json) }))).toBeUndefined();
    });

    test('a cell whose paragraphs share one alignment is an aligned cell', async () => {
        const centered = `<w:tc>${paragraph(run('a'), '<w:jc w:val="center"/>')}${paragraph(run('b'), '<w:jc w:val="center"/>')}</w:tc>`;
        const { json } = await importDocxBody(table([row([centered, cell('c')])]));
        expect(nodesOfType(json, 'tableCell').map((node) => node.attrs?.['align'] ?? null)).toEqual(['center', null]);
    });
});

describe('wrappers', () => {
    // The block walk's wrappers hold rows and cells too.
    test('rows and cells inside wrappers are read', async () => {
        const wrap = (local: string, inner: string) => `<w:${local}>${inner}</w:${local}>`;
        const body = table([
            row([cell('A'), wrap('smartTag', cell('B'))]),
            wrap('smartTag', row([cell('C'), wrap('customXml', cell('D'))])),
            wrap('ins', row([cell('E'), cell('F')])),
        ]);
        expect(await rowTypes(body)).toEqual([
            ['tableCell', 'tableCell'],
            ['tableCell', 'tableCell'],
            ['tableCell', 'tableCell'],
        ]);
    });
});

describe("the writer's wrapped figure", () => {
    test('a floating one-cell table holding a picture and its caption is a wrapped figure', async () => {
        const float = `<w:tbl><w:tblPr><w:tblpPr w:tblpXSpec="right"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc>${paragraph(GOLDEN_DOCX_IMAGE_RUN)}${paragraph(run('A caption'))}</w:tc></w:tr></w:tbl>`;
        const { json } = await importDocxBody(`${float}${paragraph(run('Text beside it.'))}`);
        expect(nodesOfType(json, 'table')).toEqual([]);
        expect(nodesOfType(json, 'figure').map((node) => [node.attrs?.['layout'], node.attrs?.['caption']])).toEqual([
            ['wrap-right', 'A caption'],
        ]);
        expect(nodesOfType(json, 'text').map((node) => node.text)).toEqual(['Text beside it.']);
    });
});

// The reader writes each table as the editor opens it: well formed, so fixTables, which the editor runs on open, has
// nothing to repair, and a crafted merge can't make the editor add cells past the output budget.
describe('a table as the editor opens it', () => {
    const tc = (text: string, tcPr = '') => cell(text, tcPr);
    const RESTART = '<w:vMerge w:val="restart"/>';
    const CONTINUE = '<w:vMerge/>';
    const span = (n: number) => `<w:gridSpan w:val="${n}"/>`;
    const gridOf = (...widths: number[]) =>
        `<w:tblGrid>${widths.map((width) => `<w:gridCol w:w="${width}"/>`).join('')}</w:tblGrid>`;
    const tableOn = (grid: string, rows: string[]) => `<w:tbl>${grid}${rows.join('')}</w:tbl>`;
    // Each row as colspan x rowspan and the cell's text.
    const shape = (json: JSONContent) =>
        nodesOfType(json, 'tableRow').map((tableRow) =>
            (tableRow.content ?? []).map(
                (node) =>
                    `${node.attrs?.['colspan'] ?? 1}x${node.attrs?.['rowspan'] ?? 1}:${nodesOfType(node, 'text')
                        .map((text) => text.text)
                        .join('')}`,
            ),
        );
    const repairs = (json: JSONContent) => fixTables(EditorState.create({ doc: docSchema().nodeFromJSON(json) }));

    test.each([
        ['w:gridBefore', [row([tc('A'), tc('B')]), row([tc('C')], '<w:gridBefore w:val="1"/>')]],
        ['w:gridAfter', [row([tc('A')], '<w:gridAfter w:val="1"/>'), row([tc('B'), tc('C')])]],
        ['a row short of the grid', [row([tc('A'), tc('B')]), row([tc('C')])]],
        ['a row past the grid', [row([tc('A'), tc('B'), tc('C')]), row([tc('D'), tc('E')])]],
        ['a w:gridSpan', [row([tc('A', span(2))]), row([tc('B'), tc('C')])]],
        [
            'a vMerge over two rows',
            [row([tc('A', RESTART), tc('B')]), row([tc('', CONTINUE), tc('C')]), row([tc('D'), tc('E')])],
        ],
        [
            'a vMerge over a span',
            [row([tc('A', span(2) + RESTART), tc('B')]), row([tc('', span(2) + CONTINUE), tc('C')])],
        ],
        ['a continuation with nothing above', [row([tc('A'), tc('B')]), row([tc('C'), tc('', CONTINUE)])]],
    ])('%s needs no repair', async (_, rows) => {
        const { json } = await importDocxBody(table(rows));
        expect(nodesOfType(json, 'table')).toHaveLength(1);
        expect(repairs(json)).toBeUndefined();
    });

    // A continuation under a column a cell above spans, past where it starts, is a cell of its own.
    test('a continuation inside a merged cell above is no part of it', async () => {
        const { json } = await importDocxBody(
            tableOn(gridOf(500, 500, 500), [
                row([tc('X'), tc('A', span(2) + RESTART)]),
                row([tc('B', span(2)), tc('', CONTINUE)]),
                row([tc('C', span(2)), tc('', CONTINUE)]),
            ]),
        );
        expect(shape(json)).toEqual([['1x1:X', '2x1:A'], ['2x1:B', '1x2:'], ['2x1:C']]);
        expect(repairs(json)).toBeUndefined();
    });

    // A row without the continuation, a skipped column say, ends the merge; a continuation after it starts one.
    test('a merge a row leaves out stops above that row', async () => {
        const { json } = await importDocxBody(
            table([
                row([tc('A', RESTART), tc('B')]),
                row([tc('D')], '<w:gridBefore w:val="1"/>'),
                row([tc('', CONTINUE), tc('E')]),
            ]),
        );
        expect(shape(json)).toEqual([['1x1:A', '1x1:B'], ['2x1:D'], ['1x1:', '1x1:E']]);
        expect(repairs(json)).toBeUndefined();
    });

    test("a short row ends in one cell of its first cell's type over the columns it misses, with their widths", async () => {
        const { json } = await importDocxBody(
            tableOn(gridOf(3000, 1500, 1500), [row([tc('A')], '<w:tblHeader/>'), row([tc('B'), tc('C'), tc('D')])]),
        );
        const [first] = nodesOfType(json, 'tableRow');
        expect(
            (first?.content ?? []).map((node) => [node.type, node.attrs?.['colspan'], node.attrs?.['colwidth']]),
        ).toEqual([
            ['tableHeader', 1, [200]],
            ['tableHeader', 2, [100, 100]],
        ]);
        expect(repairs(json)).toBeUndefined();
    });

    // Past the grid's widths a column has none, so the cell padding a row there is a second.
    test("a row short of a row past the grid's widths ends in a cell within them and one past them", async () => {
        const { json } = await importDocxBody(table([row([tc('A'), tc('B'), tc('C')]), row([tc('D')])]));
        expect(
            nodesOfType(json, 'tableRow').map((tableRow) =>
                (tableRow.content ?? []).map((node) => [node.attrs?.['colspan'], node.attrs?.['colwidth']]),
            ),
        ).toEqual([
            [
                [1, [200]],
                [1, [200]],
                [1, null],
            ],
            [
                [1, [200]],
                [1, [200]],
                [1, null],
            ],
        ]);
        expect(repairs(json)).toBeUndefined();
    });

    // A column of no width is 0 in a cell over it and others, as the editor gives it; a cell over it alone has none.
    test('a column the grid gives no width', async () => {
        const { json } = await importDocxBody(
            tableOn(gridOf(3000, 0), [row([tc('A'), tc('B')]), row([tc('C', span(2))])]),
        );
        expect(nodesOfType(json, 'tableCell').map((node) => node.attrs?.['colwidth'])).toEqual([[200], null, [200, 0]]);
        expect(repairs(json)).toBeUndefined();
    });

    describe("Word's 63 columns", () => {
        const grid63 = gridOf(...Array(63).fill(100));
        const cells = (prefix: string, count: number) =>
            Array.from({ length: count }, (_, index) => tc(`${prefix}${index}`));

        test.each([
            ['no grid', ''],
            ['a 63-column grid', grid63],
        ])(
            'a w:gridBefore of 63 over %s leaves the last column to its cells, the first spanning the row',
            async (_, grid) => {
                const { json } = await importDocxBody(
                    tableOn(grid, [row([tc('A'), tc('B')], '<w:gridBefore w:val="63"/>')]),
                );
                expect(shape(json)).toEqual([['63x1:AB']]);
                expect(repairs(json)).toBeUndefined();
            },
        );

        test('a continuation into the last column reads the cells after it there, and as the last cell extends', async () => {
            const { json } = await importDocxBody(
                tableOn(grid63, [
                    row([...cells('a', 62), tc('M', RESTART)]),
                    row([...cells('b', 62), tc('', CONTINUE), tc('LOST1'), tc('LOST2')]),
                    row([...cells('c', 62), tc('', CONTINUE)]),
                ]),
            );
            expect(shape(json).map((tableRow) => tableRow.at(-1))).toEqual(['1x1:M', '1x2:LOST1LOST2', '1x1:c61']);
            expect(repairs(json)).toBeUndefined();
        });

        test('a continuation over all 63 columns reads the cells after it in its place', async () => {
            const { json } = await importDocxBody(
                tableOn(grid63, [row([tc('M', span(63) + RESTART)]), row([tc('', span(63) + CONTINUE), tc('LOST3')])]),
            );
            expect(shape(json)).toEqual([['63x1:M'], ['63x1:LOST3']]);
            expect(repairs(json)).toBeUndefined();
        });

        test('the last column holds the text of the cells past it, not their empty lines', async () => {
            const { json } = await importDocxBody(
                tableOn(grid63, [
                    row([...cells('a', 62), tc('last'), ...Array(1000).fill('<w:tc><w:p/></w:tc>'), tc('end')]),
                ]),
            );
            const last = nodesOfType(json, 'tableCell').at(-1);
            expect((last?.content ?? []).map((node) => nodesOfType(node, 'text').map((text) => text.text))).toEqual([
                ['last'],
                ['end'],
            ]);
            expect(repairs(json)).toBeUndefined();
        });
    });
});
