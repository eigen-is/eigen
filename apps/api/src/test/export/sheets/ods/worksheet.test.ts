import { describe, expect, test } from 'bun:test';
import { writtenContent } from '../../../fixtures/ods';
import type { SheetSpec } from '../../../fixtures/sheets-book';
import { bookOf } from '../../../fixtures/sheets-book';

// The columns a sheet is written as, without the names of their widths.
function columnsOf(spec: SheetSpec): string[] {
    const content = writtenContent(bookOf(spec)).replace(/ table:style-name="[^"]*"/g, '');
    return [...content.matchAll(/<table:table-column.*?\/>/g)].map(([column]) => column);
}

test('the columns reach the end of the grid, a hidden run and a look each their own', () => {
    expect(columnsOf({ cells: { A1: 1 }, columns: [[[2, 3], { hidden: 1 }]] })).toEqual([
        '<table:table-column table:number-columns-repeated="2" table:default-cell-style-name="Default"/>',
        '<table:table-column table:number-columns-repeated="2" table:visibility="collapse" table:default-cell-style-name="Default"/>',
        '<table:table-column table:number-columns-repeated="16380" table:default-cell-style-name="Default"/>',
    ]);
});

describe('every style a sheet names', () => {
    test('stands before the first sheet', () => {
        const content = writtenContent(
            bookOf(
                { cells: { A1: 1 }, rows: [[[3, 3], { size: 50, custom: 1 }]], columns: [[[1, 1], { size: 33 }]] },
                {
                    fields: { hide: 1, defaultRowHeight: 31, defaultColWidth: 71 },
                    looks: [
                        ['C1:C1048576', { bg: '#123456' }],
                        ['A9:XFD9', { it: 1 }],
                        ['B2', { fa: '0.000', bl: 1 }],
                    ],
                    rows: [[[5, 5], { size: 44 }]],
                },
            ),
        );
        const [styles, body] = content.split('</office:automatic-styles>');
        const defined = new Set([...styles.matchAll(/ style:name="([^"]*)"/g)].map(([, name]) => name));
        const named = new Set(
            [...body.matchAll(/ table:(?:default-cell-)?style-name="([^"]*)"/g)].map(([, name]) => name),
        );
        named.delete('Default');
        expect(named.size).toBeGreaterThan(10);
        expect(named.difference(defined)).toEqual(new Set());
    });
});
