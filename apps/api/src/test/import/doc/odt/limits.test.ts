import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';
import type { JSONContent } from '@tiptap/core';
import { ODT_MIME } from '@workspace/lib/constants/mime';
import { costRatio } from '@workspace/lib/test/cost-ratio';
import { countCalls } from '@workspace/lib/test/count-calls';
import { writeZip } from '../../../../lib/core/zip';
import * as blocks from '../../../../lib/import/doc/blocks';
import { readOdt } from '../../../../lib/import/doc/odt/from-odt';
import * as tableGrid from '../../../../lib/import/doc/table-grid';
import type { OdtParts } from '../../../fixtures/odf';
import { buildOdt, contentPart, readParts, shapeOfParts } from '../../../fixtures/odf';
import { countOdfWork } from '../../../fixtures/odf-work';
import { refusal } from '../../../fixtures/refusal';

const TOO_LARGE: [number, string] = [413, 'This document is too large to import'];
const INVALID: [number, string] = [400, 'Not a valid odt file'];

const readBytes = (bytes: Uint8Array) =>
    readOdt(Buffer.from(bytes), { publicOrigin: undefined, maxMediaBytes: 1_000_000 });
const refusalOf = (parts: OdtParts) => refusal(() => readParts(parts));
const HUGE = '2000000000';
const cell = '<table:table-cell><text:p>a</text:p></table:table-cell>';
const row = (attributes = '', cells = cell) => `<table:table-row ${attributes}>${cells}</table:table-row>`;
const table = (rows: string, columns = '') => `<table:table>${columns}${rows}</table:table>`;

afterEach(() => mock.restore());

// Refused by the charge for what repeats, so before the doc's own weight is ever counted.
describe('a small file that asks for much is refused before it gets it', () => {
    const columns = (count: number | string) => `<table:table-column table:number-columns-repeated="${count}"/>`;
    const repeatedRow = (count: number | string, cells = cell) => row(`table:number-rows-repeated="${count}"`, cells);
    const repeatedCell = (count: number | string) =>
        `<table:table-cell table:number-columns-repeated="${count}"><text:p>a</text:p></table:table-cell>`;

    test.each([
        ['columns', table(row(), columns(HUGE))],
        ['columns, a table at a time', table('', columns(1000)).repeat(151)],
        ['cells', table(row('', repeatedCell(HUGE)))],
        ['cells, a row at a time', table(row('', repeatedCell(1000)).repeat(60))],
        ['rows', table(repeatedRow(40_000))],
        ['rows that hold no cell, a table at a time', table(repeatedRow(1000, '')).repeat(151)],
        ['wide rows of one cell each', table(repeatedRow(20_000), columns(1000))],
    ])('%s', (_name, body) => {
        const weighed = spyOn(blocks, 'weighBlocks');
        expect(refusalOf({ body })).toEqual(TOO_LARGE);
        expect(weighed).not.toHaveBeenCalled();
    });

    test('headings whose numbers are thousands of letters', () => {
        const levels = Array.from({ length: 10 }, (_, index) => index + 1)
            .map(
                (level) =>
                    `<text:outline-level-style text:level="${level}" style:num-format="a" text:start-value="99999" text:display-levels="${level}"/>`,
            )
            .join('');
        const heading = '<text:h text:style-name="H" text:outline-level="10">a</text:h>';
        const common = `<style:style style:name="H" style:family="paragraph" style:default-outline-level="1"/><text:outline-style>${levels}</text:outline-style>`;
        const weighed = spyOn(blocks, 'weighBlocks');
        expect(refusalOf({ body: heading.repeat(2000), common })).toEqual(TOO_LARGE);
        expect(weighed).not.toHaveBeenCalled();
    });

    test('a table past a thousand columns, before their widths are fitted', () => {
        const fitted = spyOn(tableGrid, 'fittedColumns');
        expect(refusalOf({ body: table(row(), columns(1001)) })).toEqual(TOO_LARGE);
        expect(fitted).not.toHaveBeenCalled();
    });

    const longStyled = (items: string) => `<text:list text:style-name="${'n'.repeat(100_000)}">${items}</text:list>`;
    test.each([
        ['a row past a thousand cells', table(row('', repeatedCell(1001)))],
        ['a paragraph of more nodes than the editor opens', `<text:p>${'<text:line-break/>'.repeat(50_001)}</text:p>`],
        ['more paragraphs than a doc may hold', '<text:p>a</text:p>'.repeat(75_001)],
        [
            'a long style that the lists in a list take from it',
            longStyled('<text:list-item><text:list/></text:list-item>'.repeat(500)),
        ],
        [
            'a long style of two lists, that the lists past the tenth level of one take from it',
            longStyled('') +
                longStyled(
                    `${'<text:list-item><text:list>'.repeat(10)}<text:list-item>${'<text:list/>'.repeat(500)}</text:list-item>${'</text:list></text:list-item>'.repeat(10)}`,
                ),
        ],
        [
            'a long style that the cells of a row take from it',
            table(row(`table:default-cell-style-name="${'n'.repeat(100_000)}"`, '<table:table-cell/>'.repeat(500))),
        ],
        [
            'a long style that the rows of a column take from it',
            table(
                row('', '<table:table-cell/>').repeat(500),
                `<table:table-column table:default-cell-style-name="${'n'.repeat(100_000)}"/>`,
            ),
        ],
        [
            'a long link that every word spells out',
            `<text:p><text:a xlink:href="https://eigen.is/${'a'.repeat(200_000)}">${'a<text:line-break/>'.repeat(400)}</text:a></text:p>`,
        ],
    ])('%s', (_name, body) => {
        expect(refusalOf({ body })).toEqual(TOO_LARGE);
    });

    test('a long style name that every word in it is looked up by, as it may be one of code', () => {
        const name = 'n'.repeat(200_000);
        const automatic = `<style:style style:name="${name}" style:family="text"><style:text-properties fo:font-family="Courier New"/></style:style>`;
        const body = `<text:p><text:span text:style-name="${name}">${'a<text:line-break/>'.repeat(400)}</text:span></text:p>`;
        expect(refusalOf({ automatic, body })).toEqual(TOO_LARGE);
    });

    test('a long border that every cell of a style draws', () => {
        const border = `fo:border="${' '.repeat(100_000)}1pt solid #000000"`;
        const automatic = `<style:style style:name="C" style:family="table-cell"><style:table-cell-properties ${border}/></style:style>`;
        const cells = '<table:table-cell table:style-name="C"/>'.repeat(200);
        expect(refusalOf({ automatic, body: table(row('', cells)) })).toEqual(TOO_LARGE);
    });
});

test('the items of a list cost the same however long the name of its style', async () => {
    const read = (name: string) => {
        const list = (items: number) =>
            `<text:list text:style-name="${name}">${'<text:list-item><text:p>a</text:p></text:list-item>'.repeat(items)}</text:list>`;
        const file = buildOdt({ body: list(1) + list(10_000) });
        return { run: () => readBytes(file) };
    };
    // About 1, and 35 when each item looks its style up.
    expect(await costRatio(read('n'.repeat(1_000_000)), read('n'))).toBeLessThan(6);
});

describe('a count of two billion is held to the table it is in', () => {
    test('a share of two billion columns', () => {
        const automatic = `<style:style style:name="C" style:family="table-column"><style:table-column-properties style:rel-column-width="${HUGE}*"/></style:style>`;
        const column = '<table:table-column table:style-name="C" table:number-columns-repeated="2"/>';
        const [read] = readParts({ automatic, body: table(row('', cell + cell), column) }).doc.toJSON().content;
        expect(read.content[0].content.map((each: JSONContent) => each.attrs?.['colwidth'])).toEqual([[321], [321]]);
    });

    test('a span of two billion takes the columns there are', () => {
        const wide = `<table:table-cell table:number-columns-spanned="${HUGE}" table:number-rows-spanned="${HUGE}"><text:p>a</text:p></table:table-cell>`;
        const shape = shapeOfParts({ body: table(row('', wide) + row('', cell + cell)) });
        expect(shape).toBe('table[tr[td2x1[p[a] p[a] p[a]]]]');
    });
});

describe('the headers of a file', () => {
    const paged = (pages: number, header: string, more = ''): OdtParts => {
        const names = Array.from({ length: pages }, (_, index) => `M${index}`);
        return {
            masters: names
                .map(
                    (name) =>
                        `<style:master-page style:name="${name}"><style:header>${header}</style:header>${more}</style:master-page>`,
                )
                .join(''),
            automatic: names
                .map(
                    (name) =>
                        `<style:style style:name="${name}" style:family="paragraph" style:master-page-name="${name}"/>`,
                )
                .join(''),
            body: names.map((name) => `<text:p text:style-name="${name}">a</text:p>`).join(''),
        };
    };
    // The odd pages show it, and so does the first page, whose footer is another.
    const FIRST = '<style:footer-first><text:p>b</text:p></style:footer-first>';

    test('of all the pages it names, one is read, once', async () => {
        const costOf = async (pages: number, more?: string) => {
            const workOf = (header: string) =>
                countCalls(1_000_000, countOdfWork, () => readParts(paged(pages, header, more)));
            return (await workOf(`<text:p>${'a'.repeat(1000)}</text:p>`)) - (await workOf('<text:p>a</text:p>'));
        };
        expect(Object.keys(readParts(paged(2, '<text:p>a</text:p>', FIRST)).bands).toSorted()).toEqual([
            'footerFirst',
            'header',
            'headerFirst',
        ]);
        expect(await costOf(100, FIRST)).toBeLessThan(1.5 * (await costOf(1)));
    });

    test('are weighed for each place that shows them', () => {
        const long = '<text:p>a</text:p>'.repeat(40_000);
        expect(refusalOf(paged(1, long))).toBeUndefined();
        expect(refusalOf(paged(1, long, FIRST))).toEqual(TOO_LARGE);
    });
});

describe('nesting', () => {
    const nest = (open: string, close: string, depth: number) =>
        `${open.repeat(depth)}<text:p>x</text:p>${close.repeat(depth)}`;

    test('tables nested past the eighth are their text', () => {
        const body = nest(
            '<table:table><table:table-row><table:table-cell>',
            '</table:table-cell></table:table-row></table:table>',
            30,
        );
        const shape = shapeOfParts({ body });
        expect(shape.match(/table/g)?.length).toBe(8);
        expect(shape).toContain('p[x]');
    });

    test.each([
        ['sections', nest('<text:section>', '</text:section>', 400), 'p[x]'],
        ['spans', `<text:p>${'<text:span>'.repeat(400)}x${'</text:span>'.repeat(400)}</text:p>`, 'p[x]'],
        ['groups', `<text:p>x${'<draw:g>'.repeat(400)}${'</draw:g>'.repeat(400)}</text:p>`, 'p[x]'],
    ])('400 nested %s read', (_name, body, shape) => {
        expect(shapeOfParts({ body })).toBe(shape);
    });

    test.each([
        ['notes', '<text:p>a<text:note><text:note-body>', '</text:note-body></text:note></text:p>'],
        ['text boxes', '<text:p>a<draw:frame><draw:text-box>', '</draw:text-box></draw:frame></text:p>'],
        ['frames', '<draw:frame><draw:text-box>', '</draw:text-box></draw:frame>'],
        ['lists', '<text:list><text:list-item><text:p>a</text:p>', '</text:list-item></text:list>'],
        [
            'tables',
            '<table:table><table:table-row><table:table-cell>',
            '</table:table-cell></table:table-row></table:table>',
        ],
    ])('%s nested past the fiftieth are refused', (_name, open, close) => {
        expect(shapeOfParts({ body: nest(open, close, 50) })).toContain('p[x]');
        expect(refusalOf({ body: nest(open, close, 51) })).toEqual(TOO_LARGE);
    });

    test('pictures in nested groups cost what they cost in one', async () => {
        const pictures = '<draw:frame><draw:image xlink:href="a.png"/></draw:frame>'.repeat(20_000);
        const read = (depth: number) => {
            const body = `<text:p>${'<draw:g>'.repeat(depth)}${pictures}${'</draw:g>'.repeat(depth)}</text:p>`;
            const file = buildOdt({ files: [{ name: 'a.png', data: 'png' }], body });
            return { run: () => readBytes(file) };
        };
        // About 1, and 11 when each group hands its pictures on.
        expect(await costRatio(read(6000), read(1))).toBeLessThan(4);
    });
});

test.each([
    ['in a paragraph', (pictures: string) => `<text:p>${pictures}</text:p>`],
    ['in the body itself', (pictures: string) => `<draw:a>${pictures}</draw:a>`],
])('more than 50,000 pictures %s are refused', (_name, body) => {
    const files = [{ name: 'a.png', data: 'png' }];
    const picture = '<draw:frame><draw:image xlink:href="a.png"/></draw:frame>';
    expect(refusalOf({ files, body: body(picture.repeat(50_001)) })).toEqual(TOO_LARGE);
});

test('a picture past the most bytes the pictures may take is left out and counted', () => {
    const files = ['a', 'b'].map((name) => ({ name: `${name}.png`, data: Buffer.alloc(600_000) }));
    const pictures = files.map(({ name }) => `<draw:frame><draw:image xlink:href="${name}"/></draw:frame>`);
    const { media, warnings } = readBytes(buildOdt({ files, body: `<text:p>${pictures.join('')}</text:p>` }));
    expect(media).toHaveLength(1);
    expect(warnings).toEqual([{ code: 'images-dropped', count: 1 }]);
});

describe('files that are no odt', () => {
    test.each<[string, Uint8Array, [number, string]]>([
        ['no zip', Buffer.from('hello'), INVALID],
        ['no content', writeZip([{ name: 'mimetype', data: ODT_MIME }]), INVALID],
        [
            'a DOCTYPE, whose entities would grow',
            writeZip([{ name: 'content.xml', data: `<!DOCTYPE x [<!ENTITY a "a">]>${contentPart('')}` }]),
            INVALID,
        ],
        ['content that is no XML', buildOdt({ body: '<text:p>' }), INVALID],
        [
            'a spreadsheet named .odt',
            buildOdt({ mimetype: 'application/vnd.oasis.opendocument.spreadsheet' }),
            [400, 'This file is an OpenDocument spreadsheet, not an OpenDocument text document'],
        ],
        [
            'an encrypted one',
            buildOdt({
                manifest:
                    '<manifest:file-entry manifest:full-path="content.xml"><manifest:encryption-data/></manifest:file-entry>',
            }),
            [400, 'This document is password-protected. Remove the password in LibreOffice and import it again.'],
        ],
    ])('%s', (_name, bytes, expected) => {
        expect(refusal(() => readBytes(bytes))).toEqual(expected);
    });
});
