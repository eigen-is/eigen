import { describe, expect, test } from 'bun:test';
import { costRatio } from '@workspace/lib/test/cost-ratio';
import { parseXml } from '../../../../lib/core/xml';
import { rowsOf } from '../../../../lib/import/sheets/ods/worksheet';
import { namespaceDeclarations } from '../../../../lib/odf/odf';
import { lineAt } from '../../../fixtures/imported-sheets';
import { cell, float, readParts, row, table } from '../../../fixtures/ods';
import { present } from '../../../wait-test-helpers';

const column = (name: string, width: string) =>
    `<style:style style:name="${name}" style:family="table-column"><style:table-column-properties style:column-width="${width}"/></style:style>`;
const height = (name: string, size: string, fits?: boolean) =>
    `<style:style style:name="${name}" style:family="table-row"><style:table-row-properties style:row-height="${size}"${fits === undefined ? '' : ` style:use-optimal-row-height="${fits}"`}/></style:style>`;
const columns = (style: string, count = 1, attributes = '') =>
    `<table:table-column table:style-name="${style}" table:number-columns-repeated="${count}" ${attributes}/>`;

const sheetOf = (content: string, automatic = '') => readParts({ body: table(content), automatic }).sheets[0];

describe('columns', () => {
    test('keep their widths, the most common one as the sheet’s', () => {
        const sheet = sheetOf(
            columns('wide') + columns('narrow', 2) + columns('usual', 16_381) + row(float(1)),
            column('wide', '3in') + column('narrow', '0.5in') + column('usual', '1in'),
        );
        expect(sheet.fields.defaultColWidth).toBe(96);
        expect(sheet.columns).toEqual([
            [[0, 0], { size: 288 }],
            [[1, 2], { size: 48 }],
        ]);
    });

    test('stay hidden, in groups and header columns too', () => {
        const sheet = sheetOf(
            `<table:table-header-columns>${columns('a')}</table:table-header-columns><table:table-column-group><table:table-column-group>${columns('a', 2, 'table:visibility="collapse"')}</table:table-column-group></table:table-column-group>${columns('a', 1, 'table:visibility="filter"')}${row(float(1))}`,
        );
        expect(sheet.columns).toEqual([
            [[1, 2], { hidden: 1 }],
            [[3, 3], { hidden: 1 }],
        ]);
    });

    test('past the last there is are left out', () => {
        const sheet = sheetOf(columns('a', 2_000_000_000, 'table:visibility="collapse"').repeat(3) + row(float(1)));
        expect(sheet.columns).toEqual([[[0, 16_383], { hidden: 1 }]]);
    });

    test.each(['0in', '-1in', 'NaN', 'wide'])('a width of %s leaves the default', (width) => {
        const sheet = sheetOf(columns('a', 2) + row(float(1)), column('a', width));
        expect(sheet.fields.defaultColWidth).toBe(85);
        expect(sheet.columns).toEqual([]);
    });
});

describe('rows', () => {
    test('keep a height set by hand, and one that fits its text may fit again', () => {
        const sheet = sheetOf(
            row(float(1), 'table:style-name="tall"') + row(float(1), 'table:style-name="fits"') + row(float(1)),
            height('tall', '0.75in', false) + height('fits', '0.5in', true),
        );
        expect(lineAt(sheet.rows, 0)).toEqual({ size: 72, custom: 1 });
        expect(lineAt(sheet.rows, 1)).toEqual({ size: 48 });
        expect(lineAt(sheet.rows, 2)?.custom).toBeUndefined();
    });

    test('of one height throughout the sheet are its default, not set by hand', () => {
        const sheet = sheetOf(
            row(float(1), 'table:style-name="all"') +
                row(cell(), 'table:style-name="all" table:number-rows-repeated="1048575"'),
            height('all', '0.25in', false),
        );
        expect(sheet.fields.defaultRowHeight).toBe(24);
        expect(sheet.rows).toEqual([]);
    });

    test('stay hidden, a filtered one and one of no height too', () => {
        const sheet = sheetOf(
            row(float(1)) +
                row(float(1), 'table:visibility="collapse"') +
                row(float(1), 'table:visibility="filter"') +
                row(float(1), 'table:style-name="none"'),
            height('none', '0in'),
        );
        expect([0, 1, 2, 3, 4].map((line) => lineAt(sheet.rows, line)?.hidden)).toEqual([
            undefined,
            1,
            1,
            1,
            undefined,
        ]);
    });

    test('cost the same however deep their group stands', async () => {
        const read = (depth: number) => {
            const group = (tag: string) => `<${tag}table:table-row-group>`.repeat(depth);
            const xml = `<r${namespaceDeclarations(['table'])}>${group('')}${row('').repeat(20_000)}${group('/')}</r>`;
            const root = present(parseXml(xml), 'a table');
            const rows = () => [...rowsOf(root, { root, rowsAt: (element) => [element] })];
            expect(rows()).toHaveLength(20_000);
            return { run: () => Array.from({ length: 20 }, rows) };
        };
        // About 1, and 60 when a row passes through every group it stands in.
        expect(await costRatio(read(250), read(1))).toBeLessThan(8);
    });

    test('come in order out of their groups and header blocks', () => {
        const sheet = sheetOf(
            `<table:table-header-rows>${row(float(1))}</table:table-header-rows><table:table-row-group>${row(float(2))}<table:table-row-group table:display="false">${row(float(3))}</table:table-row-group>${row(float(4))}</table:table-row-group><table:table-rows>${row(float(5))}</table:table-rows>${row(float(6))}`,
        );
        expect(sheet.cells.map(([r, , { v }]) => [r, v])).toEqual([1, 2, 3, 4, 5, 6].map((v, index) => [index, v]));
    });
});
