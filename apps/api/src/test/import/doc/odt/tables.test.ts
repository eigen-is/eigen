import { describe, expect, test } from 'bun:test';
import type { JSONContent } from '@tiptap/core';
import { EditorState } from '@tiptap/pm/state';
import { fixTables } from '@tiptap/pm/tables';
import { MAX_MERGED_ROWS } from '../../../../lib/import/doc/table-grid';
import { readParts, shapeOfParts } from '../../../fixtures/odf';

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

function cellsOf(body: string): JSONContent[] {
    const [first] = readParts({ body, automatic: AUTOMATIC }).doc.toJSON().content;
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

test('a long table that merges is split where the editor would open it slowly', () => {
    const rows = Array.from({ length: MAX_MERGED_ROWS + 2 }, (_, index) =>
        row(index === MAX_MERGED_ROWS - 1 ? cell('a', spans(1, 3)) : index > MAX_MERGED_ROWS - 1 ? COVERED : cell('b')),
    );
    const tables: JSONContent[] = readParts({ body: table(rows.join('')) }).doc.toJSON().content;
    expect(tables.map(({ content }) => content?.length)).toEqual([MAX_MERGED_ROWS, 2]);
});
