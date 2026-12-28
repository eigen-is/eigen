import { describe, expect, test } from 'bun:test';
import { newChartSpecParts, sampleChartSpec } from '@workspace/lib/charts';
import { readOds } from '../../../../lib/import/sheets/ods/from-ods';
import { cellAt, formulaAt, importedBook, lineAt, lookAt } from '../../../fixtures/imported-sheets';
import { exportOds } from '../../../fixtures/ods';
import type { SheetSpec } from '../../../fixtures/sheets-book';
import { bookOf } from '../../../fixtures/sheets-book';

const roundTrip = (...specs: SheetSpec[]) => importedBook(exportOds(bookOf(...specs)).bytes, readOds).sheets;

const rects = (sheet: ReturnType<typeof roundTrip>[number]) =>
    Object.values(sheet.records.merge ?? {}).map(({ rect }) => rect);

describe('an ods export read back by the import', () => {
    test('keeps each kind of value', () => {
        const cells = {
            A1: 'text',
            A2: 1.5,
            A3: -0.1 - 0.2,
            A4: true,
            A5: false,
            A6: { v: '#N/A', e: 1 },
            A7: 'two\nlines',
            A8: '  spaced   out  ',
            A9: '<&"\'>',
            A10: '=not typed',
            A11: '007',
        } as const;
        const [sheet] = roundTrip({ cells: { ...cells, A10: { v: '=not typed' } } });
        expect(Object.keys(cells).map((ref) => cellAt(sheet, ref))).toEqual(
            Object.values(cells).map((held) => (typeof held === 'object' ? held : { v: held })),
        );
    });

    test.each([
        [46_380, 'yyyy-MM-dd'],
        [46_380.75, 'd/M/yyyy h:mm'],
        [46_380.123456, 'yyyy-MM-dd hh:mm:ss'],
        [-1000.5, 'yyyy-MM-dd'],
        [0.999999999, 'yyyy-MM-dd'],
        [-200_000, 'yyyy-MM-dd'],
        [0.75, 'h:mm'],
        [1.5, '[h]:mm:ss'],
        [-0.25, '[h]:mm'],
        [0.256, '0.0%'],
        [1234.5, '#,##0.00 €'],
        [-5, '_(* #,##0_);_(* (#,##0);_(* -??_);_(@_)'],
    ])('%d shown as %s keeps its number and its format', (value, fa) => {
        const [sheet] = roundTrip({ cells: { A1: value }, looks: [['A1', { fa }]] });
        expect(cellAt(sheet, 'A1')?.v).toBeCloseTo(value, 8);
        expect(lookAt(sheet, 'A1').fa).toBe(fa);
    });

    test('keeps formulas and their values, one that reads another sheet too', () => {
        const formulas = {
            B1: '=SUM(A1:A2)*2',
            B2: "='Q1 & Q2'!A1",
            B3: '=IF(A1>1,"a;b",Sheet1!$A$2)',
            B4: '=1/0',
            B5: '=XLOOKUP(2,A1:A2,A1:A2)',
            B6: '=CEILING(A2,2)',
        };
        const sheets = roundTrip({ cells: { A1: 1, A2: 2, ...formulas } }, { name: 'Q1 & Q2', cells: { A1: 'there' } });
        const [sheet] = sheets;
        expect(Object.keys(formulas).map((ref) => formulaAt(sheet, ref, sheets))).toEqual(Object.values(formulas));
        expect(Object.keys(formulas).map((ref) => cellAt(sheet, ref)?.v)).toEqual([6, 'there', 2, '#DIV/0!', 2, 2]);
    });

    test('keeps the look of a cell, of a block without values and of whole columns and rows', () => {
        const look = { bl: 1, it: 1, fc: '#C00000', bg: '#FFF2CC', ht: 2, vt: 1 } as const;
        const [sheet] = roundTrip({
            cells: { B2: 'x', D900: 1 },
            looks: [
                ['D1:D1048576', { bg: '#DDEBF7' }],
                ['A20:XFD21', { bg: '#E2EFDA' }],
                ['B2', look],
                ['F5:H9', { bg: '#112233' }],
            ],
        });
        expect(lookAt(sheet, 'B2')).toEqual(look);
        for (const ref of ['D1', 'D900', 'D1048576']) expect(lookAt(sheet, ref).bg).toBe('#DDEBF7');
        for (const ref of ['A20', 'D21', 'XFD20']) expect(lookAt(sheet, ref).bg).toBe('#E2EFDA');
        for (const ref of ['F5', 'H9']) expect(lookAt(sheet, ref).bg).toBe('#112233');
        for (const ref of ['E1', 'I9', 'A22', 'XFD19']) expect(lookAt(sheet, ref)).toEqual({});
    });

    test('keeps widths, heights and hidden lines, and the sizes of the sheet', () => {
        const [sheet] = roundTrip({
            fields: { defaultColWidth: 80, defaultRowHeight: 24 },
            cells: { A1: 1, C3: 3 },
            columns: [
                [[0, 0], { size: 200 }],
                [[2, 3], { hidden: 1 }],
            ],
            rows: [
                [[0, 0], { size: 60, custom: 1 }],
                [[4, 9], { hidden: 1 }],
            ],
        });
        expect(sheet.fields).toMatchObject({ defaultColWidth: 80, defaultRowHeight: 24 });
        expect(lineAt(sheet.columns, 0)?.size).toBe(200);
        expect([1, 2, 3, 4].map((column) => lineAt(sheet.columns, column)?.hidden)).toEqual([
            undefined,
            1,
            1,
            undefined,
        ]);
        expect(lineAt(sheet.rows, 0)).toEqual({ size: 60, custom: 1 });
        expect([3, 4, 9, 10].map((row) => lineAt(sheet.rows, row)?.hidden)).toEqual([undefined, 1, 1, undefined]);
    });

    test('keeps merges, side by side and below one another, and what a covered cell holds', () => {
        const [sheet] = roundTrip({
            cells: { A1: 'a', B1: 'under', D2: 'd' },
            merges: ['A1:B3', 'D2:E2', 'C3:F4', 'A5:XFD5'],
        });
        expect(rects(sheet).map(String).sort()).toEqual(['0,0,2,1', '1,3,1,4', '2,2,3,5', '4,0,4,16383']);
        expect(cellAt(sheet, 'B1')?.v).toBe('under');
    });

    test('keeps the names, the order and the hidden ones of its sheets', () => {
        const sheets = roundTrip({ name: "It's <1>" }, { name: 'Off', fields: { hide: 1 } }, { name: 'Été' });
        expect(sheets.map(({ fields }) => [fields.name, fields.hide ?? 0])).toEqual([
            ["It's <1>", 0],
            ['Off', 1],
            ['Été', 0],
        ]);
    });
});

test('what the file leaves out is counted', () => {
    const { warnings } = exportOds(
        bookOf({
            cells: {
                A1: { v: 'site', link: { type: 'webpage', address: 'https://example.org/' } },
                A2: '=NOSUCH(1)',
                A3: 5,
            },
            looks: [['A3', { fa: '[DBNum1]0' }]],
            records: {
                chart: {
                    c: {
                        index: 'a0',
                        x: 0,
                        y: 0,
                        width: 300,
                        height: 200,
                        ...newChartSpecParts(sampleChartSpec('column')),
                        specData: '{',
                    },
                },
                validation: {
                    v: { ranges: [[0, 0, 0, 0]], order: 'a0', rule: { type: 'list', options: [{ text: 'a' }] } },
                },
            },
        }),
    );
    expect(Object.fromEntries(warnings.map((warning) => [warning.code, 'count' in warning && warning.count]))).toEqual({
        'charts-dropped': 1,
        'validations-dropped': 1,
        'links-dropped': 1,
        'formulas-dropped': 1,
        'number-formats-dropped': 1,
    });
});
