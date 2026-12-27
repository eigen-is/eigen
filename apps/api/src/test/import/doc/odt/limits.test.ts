import { describe, expect, test } from 'bun:test';
import { ApiError } from '../../../../lib/core/errors';
import { writeZip } from '../../../../lib/core/zip';
import { readOdt } from '../../../../lib/import/doc/odt/from-odt';
import type { OdtParts } from '../../../fixtures/odf';
import { buildOdt, contentPart, ODT_TYPE, readParts, shapeOfParts } from '../../../fixtures/odf';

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

const refusalOf = (parts: OdtParts) => refusal(() => readParts(parts));
const HUGE = '2000000000';
const cell = '<table:table-cell><text:p>a</text:p></table:table-cell>';
const row = (attributes = '', cells = cell) => `<table:table-row ${attributes}>${cells}</table:table-row>`;
const table = (rows: string, columns = '') => `<table:table>${columns}${rows}</table:table>`;

// Each would cost gigabytes or minutes, were it made before it is counted.
describe('a small file that asks for much is refused before it gets it', () => {
    test.each([
        ['spaces', `<text:p><text:s text:c="${HUGE}"/></text:p>`],
        ['spaces, a few at a time', `<text:p>${'<text:s text:c="1000000"/>'.repeat(20)}</text:p>`],
        ['columns', table(row(), `<table:table-column table:number-columns-repeated="${HUGE}"/>`)],
        ['more columns than any table has', table(row(), '<table:table-column table:number-columns-repeated="1001"/>')],
        ['cells', table(row('', `<table:table-cell table:number-columns-repeated="${HUGE}"/>`))],
        ['rows', table(row(`table:number-rows-repeated="${HUGE}"`))],
        ['rows, a few at a time', table(row('table:number-rows-repeated="9000"').repeat(20))],
        [
            'wide rows of one cell each',
            table(
                row('table:number-rows-repeated="20000"'),
                '<table:table-column table:number-columns-repeated="1000"/>',
            ),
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
        expect(refusal(() => readOdt(Buffer.from(bytes), { publicOrigin: undefined, maxMediaBytes: 1000 }))).toEqual(
            expected,
        );
    });
});
