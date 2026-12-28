import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { costRatio } from '@workspace/lib/test/cost-ratio';
import { countCalls } from '@workspace/lib/test/count-calls';
import { ApiError } from '../../../../lib/core/errors';
import { writeZip } from '../../../../lib/core/zip';
import * as blocks from '../../../../lib/import/doc/blocks';
import * as links from '../../../../lib/import/doc/links';
import { readOdt } from '../../../../lib/import/doc/odt/from-odt';
import * as tableGrid from '../../../../lib/import/doc/table-grid';
import type { OdtParts } from '../../../fixtures/odf';
import { buildOdt, contentPart, ODT_TYPE, readParts, shapeOfParts } from '../../../fixtures/odf';
import { countXmlScans } from '../../../fixtures/xml-scans';

const TOO_LARGE: [number, string] = [413, 'This document is too large to import'];
const INVALID: [number, string] = [400, 'Not a valid odt file'];

function refusal(read: () => unknown): [number, string] {
    try {
        read();
    } catch (error) {
        if (error instanceof ApiError) return [error.status, error.message];
        throw error;
    }
    throw new Error('expected a refusal');
}

const readBytes = (bytes: Uint8Array) =>
    readOdt(Buffer.from(bytes), { publicOrigin: undefined, maxMediaBytes: 1_000_000 });
const refusalOf = (parts: OdtParts) => refusal(() => readParts(parts));
const HUGE = '2000000000';
const cell = '<table:table-cell><text:p>a</text:p></table:table-cell>';
const row = (attributes = '', cells = cell) => `<table:table-row ${attributes}>${cells}</table:table-row>`;
const table = (rows: string, columns = '') => `<table:table>${columns}${rows}</table:table>`;

// Refused by the charge for what repeats, so before the doc's own weight is ever counted.
describe('a small file that asks for much is refused before it gets it', () => {
    afterEach(() => mock.restore());

    const columns = (count: number | string) => `<table:table-column table:number-columns-repeated="${count}"/>`;
    const repeatedRow = (count: number | string, cells = cell) => row(`table:number-rows-repeated="${count}"`, cells);
    const repeatedCell = (count: number | string) =>
        `<table:table-cell table:number-columns-repeated="${count}"><text:p>a</text:p></table:table-cell>`;

    test.each([
        ['spaces', `<text:p><text:s text:c="${HUGE}"/></text:p>`],
        ['spaces, a few at a time', `<text:p>${'<text:s text:c="1000000"/>'.repeat(20)}</text:p>`],
        ['columns', table(row(), columns(HUGE))],
        ['columns, a table at a time', table('', columns(1000)).repeat(151)],
        ['cells', table(row('', repeatedCell(HUGE)))],
        ['cells, a row at a time', table(row('', repeatedCell(1000)).repeat(60))],
        ['rows', table(repeatedRow(40_000))],
        ['rows that hold no cell', table(repeatedRow(200_000, ''))],
        ['rows that hold no cell, a table at a time', table(repeatedRow(1000, '')).repeat(151)],
        ['wide rows of one cell each', table(repeatedRow(20_000), columns(1000))],
    ])('%s', (_name, body) => {
        const weighed = spyOn(blocks, 'weighBlocks');
        expect(refusalOf({ body })).toEqual(TOO_LARGE);
        expect(weighed).not.toHaveBeenCalled();
    });

    test('a table past a thousand columns, before their widths are fitted', () => {
        const fitted = spyOn(tableGrid, 'fittedColumns');
        expect(refusalOf({ body: table(row(), columns(1001)) })).toEqual(TOO_LARGE);
        expect(fitted).not.toHaveBeenCalled();
    });

    test.each([
        ['a row past a thousand cells', table(row('', repeatedCell(1001)))],
        ['a paragraph of more nodes than the editor opens', `<text:p>${'<text:line-break/>'.repeat(50_001)}</text:p>`],
        ['more paragraphs than a doc may hold', '<text:p>a</text:p>'.repeat(75_001)],
        [
            'a long link that every word spells out',
            `<text:p><text:a xlink:href="https://eigen.is/${'a'.repeat(200_000)}">${'a<text:line-break/>'.repeat(400)}</text:a></text:p>`,
        ],
    ])('%s', (_name, body) => {
        expect(refusalOf({ body })).toEqual(TOO_LARGE);
    });

    test('a span of two billion takes the columns there are', () => {
        const wide = `<table:table-cell table:number-columns-spanned="${HUGE}" table:number-rows-spanned="${HUGE}"><text:p>a</text:p></table:table-cell>`;
        const shape = shapeOfParts({ body: table(row('', wide) + row('', cell + cell)) });
        expect(shape).toBe('table[tr[td2x1[p[a] p[a] p[a]]]]');
    });
});

// Each file names one costly thing from many places. Working it out at each of them would take minutes.
describe('what many places name is worked out once', () => {
    const paragraph = (name: string, parent: string, attributes = '') =>
        `<style:style style:name="${name}" style:family="paragraph" style:parent-style-name="${parent}" ${attributes}/>`;
    const each = (count: number, write: (index: number) => string) =>
        Array.from({ length: count }, (_, i) => write(i)).join('');
    // Every paragraph has a style of its own, whose parent is the costly one or a plain one.
    const inherited = (attributes: string) => (parent: string) => ({
        common: paragraph('Costly', '', attributes) + paragraph('Plain', ''),
        automatic: each(6000, (index) => paragraph(`P${index}`, parent)),
        body: each(6000, (index) => `<text:p text:style-name="P${index}">a</text:p>`),
    });
    const graphic = (name: string, clip: string) =>
        `<style:style style:name="${name}" style:family="graphic"><style:graphic-properties fo:clip="${clip}"/></style:style>`;

    test.each<[string, (style: string) => OdtParts]>([
        ['the role of a style with a long name', inherited(`style:display-name="${'Ab'.repeat(125_000)}"`)],
        ['the level of a heading style', inherited(`style:default-outline-level="${'1'.repeat(250_000)}"`)],
        [
            'the number of an item in a list of a long style name',
            (style) => {
                const [costly, plain] = ['L'.repeat(1_000_000), 'L'];
                const items = '<text:list-item><text:p>a</text:p></text:list-item>'.repeat(6000);
                const list = (name: string, inner: string) =>
                    `<text:list text:style-name="${name}">${inner}</text:list>`;
                return {
                    body:
                        style === 'Costly'
                            ? list(costly, items) + list(plain, '')
                            : list(costly, '') + list(plain, items),
                };
            },
        ],
        [
            'the crop of a picture style',
            (style) => ({
                files: [{ name: 'a.png', data: 'png' }],
                automatic: graphic('Costly', '0'.repeat(4_000_000)) + graphic('Plain', '0'),
                body: `<draw:frame draw:style-name="${style}"><draw:image xlink:href="a.png"/></draw:frame>`.repeat(
                    3000,
                ),
            }),
        ],
    ])('%s', async (_name, partsOf) => {
        const [costly, plain] = [buildOdt(partsOf('Costly')), buildOdt(partsOf('Plain'))];
        const ratio = await costRatio({ run: () => readBytes(costly) }, { run: () => readBytes(plain) });
        expect(ratio).toBeLessThan(5);
    });

    test('a level of a list style', async () => {
        const level = `<text:list-level-style-number text:level="1" style:num-format="1">${'<style:x/>'.repeat(2000)}</text:list-level-style-number>`;
        const lists =
            '<text:list text:style-name="L"><text:list-item><text:p>a</text:p></text:list-item></text:list>'.repeat(
                500,
            );
        const file = buildOdt({ automatic: `<text:list-style style:name="L">${level}</text:list-style>`, body: lists });
        expect(await countCalls(50_000, countXmlScans, () => readBytes(file))).toBeGreaterThan(2000);
    });

    test('the address of a link', () => {
        const linked = spyOn(links, 'linkTo');
        const body = `<text:p><text:a xlink:href="https://eigen.is">${'a<text:line-break/>'.repeat(50)}</text:a></text:p>`;
        expect(shapeOfParts({ body })).toStartWith('p[a(https://eigen.is){a}/');
        expect(linked).toHaveBeenCalledTimes(1);
        linked.mockRestore();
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

describe('files that are no odt', () => {
    test.each<[string, Uint8Array, [number, string]]>([
        ['no zip', Buffer.from('hello'), INVALID],
        ['no content', writeZip([{ name: 'mimetype', data: ODT_TYPE }]), INVALID],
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
