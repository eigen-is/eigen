// The import fits a row by the rule the editor's row fit shares: its lines in `fittedRowHeight` at the cell's largest
// font size, a merge one row tall across its columns, and a merge over several rows or a cell a merge covers for
// nothing. The editor's side of the same shapes is pinned in the sheet package's writer tests.

import { describe, expect, test } from 'bun:test';
import { fittedRowHeight } from '@workspace/lib/sheets';
import { importedSheets } from '../../fixtures/imported-sheets';
import { rowsXml, styleSheet, xlsxFixture } from '../../fixtures/xlsx';

// Column B is wide, so its text breaks at its line breaks alone; D and E are narrow, so three short words take one
// line across both and two in D alone. Row 5 holds a merge one row tall with a taller text in the cell it covers, rows
// 7 and 8 a merge two rows tall, row 10 a run larger than its cell's font and row 12 an empty cell in 24 pt. The
// Normal font is Calibri 11.
function imported() {
    const styles = styleSheet({
        fonts: ['<font><sz val="24"/><color rgb="FF333399"/><name val="Calibri"/></font>'],
        xfs: [
            '<xf numFmtId="0" fontId="0" fillId="0" borderId="0"><alignment wrapText="1"/></xf>',
            '<xf numFmtId="0" fontId="1" fillId="0" borderId="0"/>',
        ],
    });
    const data = rowsXml([
        ['B1', 'one', 1],
        ['B2', 'one\ntwo', 1],
        ['B3', 'one\ntwo\nthree', 1],
        ['D5', 'abc abc abc\nx\ny', 1],
        ['E5', 'one\ntwo\nthree\nfour', 1],
        ['D7', 'one\ntwo\nthree', 1],
        ['B10', { rich: '<r><t>small </t></r><r><rPr><sz val="24"/></rPr><t>large</t></r>' }],
        ['B12', undefined, 2],
    ]);
    const before =
        '<cols><col min="2" max="2" width="30" customWidth="1"/><col min="4" max="5" width="8" customWidth="1"/></cols>';
    const after = '<mergeCells count="2"><mergeCell ref="D5:E5"/><mergeCell ref="D7:D8"/></mergeCells>';
    const [sheet] = importedSheets(xlsxFixture({ sheets: [{ data, before, after }], styles }));
    return (row: number) => sheet.rows.find(([[top, bottom]]) => top <= row && row <= bottom)?.[1].size;
}

describe('the import fits a row by the shared rule', () => {
    test('one, two and three lines of 11 pt, one under the default', () => {
        const size = imported();
        expect(fittedRowHeight(1, 11)).toBeLessThan(21);
        expect([0, 1, 2].map(size)).toEqual([undefined, fittedRowHeight(2, 11), fittedRowHeight(3, 11)]);
    });

    test('a merge one row tall across its columns, the cell it covers for nothing', () => {
        expect(imported()(4)).toBe(fittedRowHeight(3, 11));
    });

    test('a merge two rows tall grows neither row', () => {
        const size = imported();
        expect([size(6), size(7)]).toEqual([undefined, undefined]);
    });

    test("a cell's largest run, and an empty cell's own font", () => {
        const size = imported();
        expect([size(9), size(11)]).toEqual([fittedRowHeight(1, 24), fittedRowHeight(1, 24)]);
    });
});
