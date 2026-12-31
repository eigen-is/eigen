import { describe, expect, test } from 'bun:test';
import { newChartSpecParts, sampleChartSpec } from '@workspace/lib/charts';
import type { CellLink } from '@workspace/lib/sheets';
import { BORDER_STYLES } from '@workspace/lib/sheets';
import type { CellAttrs, SheetFields } from '@workspace/lib/sheets/ops';
import { readOds } from '../../../../lib/import/sheets/ods/from-ods';
import { cellAt, formulaAt, importedBook, lineAt, lookAt } from '../../../fixtures/imported-sheets';
import { exportOds, writtenContent } from '../../../fixtures/ods';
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
        [1234.5, '#,##0.00 [$zł]'],
        [-5, '_(* #,##0_);_(* (#,##0);_(* -??_);_(@_)'],
    ])('%d shown as %s keeps its number and its format', (value, fa) => {
        const [sheet] = roundTrip({ cells: { A1: value }, looks: [['A1', { fa }]] });
        expect(cellAt(sheet, 'A1')?.v).toBeCloseTo(value, 8);
        expect(lookAt(sheet, 'A1').fa).toBe(fa);
    });

    test('keeps the runs of a text, over lines and in a cell with a look of its own', () => {
        const cells = {
            A1: { s: [{ v: ' a ' }, { v: ' b\nc ', bl: 1, fc: '#FF0000' }, { v: '\n d', fs: 14, un: 1 }] },
            A2: { s: [{ v: 'none of it' }, { v: 'all', it: 1, ff: 'Source Serif 4', cl: 1, bl: 1 }] },
        } as const;
        const [sheet] = roundTrip({
            cells: { A1: { s: [...cells.A1.s] }, A2: { s: [...cells.A2.s] } },
            looks: [['A2', { bl: 1, fc: '#00FF00', fs: 18, ff: 'Source Serif 4', un: 1 }]],
        });
        expect(['A1', 'A2'].map((ref) => cellAt(sheet, ref))).toEqual([
            { s: [{ v: ' a ' }, { v: ' b\nc \n', bl: 1, fc: '#FF0000' }, { v: ' d', fs: 14, un: 1 }] },
            { s: [...cells.A2.s] },
        ]);
    });

    test('keeps links on every kind of cell, and on an empty one', () => {
        const web: CellLink = { type: 'webpage', address: 'https://a.example/?q="1"&b=ü' };
        const place: CellLink = { type: 'range', ref: { sheet: 's2', rect: [1, 1, 2, 2] } };
        const sheets = roundTrip(
            {
                cells: {
                    A1: { v: 'text', link: web },
                    A2: { v: 5, link: web },
                    A3: { link: place },
                    A4: { s: [{ v: 'a\n' }, { v: 'b', bl: 1 }], link: place },
                    A5: { v: 'sheet', link: { type: 'sheet', sheet: 's2' } },
                    A6: { v: 'bare', link: { type: 'webpage', address: 'a.example' } },
                },
            },
            { name: "Q1 'net'", cells: { A1: 'there' } },
        );
        const there = sheets[1].id;
        const range: CellLink = { type: 'range', ref: { sheet: there, rect: [1, 1, 2, 2] } };
        expect(['A1', 'A2', 'A3', 'A4', 'A5', 'A6'].map((ref) => cellAt(sheets[0], ref))).toEqual([
            { v: 'text', link: web },
            { v: 5, link: web },
            { link: range },
            { s: [{ v: 'a\n' }, { v: 'b', bl: 1 }], link: range },
            { v: 'sheet', link: { type: 'range', ref: { sheet: there, rect: [0, 0, 0, 0] } } },
            { v: 'bare', link: { type: 'webpage', address: 'https://a.example' } },
        ]);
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

    test.each<[string, CellAttrs]>([
        ['underline and strikethrough', { un: 1, cl: 1 }],
        ['a font and a size', { ff: 'Source Serif 4', fs: 10.5 }],
        ['wrap', { tb: '2' }],
        ['a turn up', { rt: 30 }],
        ['a turn down', { rt: -90 }],
        ['stacked characters', { rt: 'vertical' }],
        ...Object.keys(BORDER_STYLES).map((style): [string, CellAttrs] => [
            `border ${style}`,
            { bdt: { style: Number(style), color: '#C00000' }, bdd: { style: Number(style), color: '#0000FF' } },
        ]),
    ])('keeps %s, with a value and without', (_name, look) => {
        const [sheet] = roundTrip({
            cells: { A1: 'x' },
            looks: [
                ['A1', look],
                ['B2:C3', { ...look, bg: '#FFF2CC' }],
            ],
        });
        expect(lookAt(sheet, 'A1')).toEqual(look);
        for (const ref of ['B2', 'C3']) expect(lookAt(sheet, ref)).toEqual({ ...look, bg: '#FFF2CC' });
    });

    test('keeps the border round a merge, which its first cell states in the file', () => {
        const [thin, thick] = [1, 13].map((style) => ({ style, color: '#000000' }));
        const looks: SheetSpec['looks'] = [
            ['B2:D2', { bdt: thin }],
            ['B2:B4', { bdl: thin }],
            ['D2:D4', { bdr: thick }],
            ['B4:D4', { bdb: thick }],
        ];
        const spec = { cells: { B2: 'one\ntwo' }, merges: ['B2:D4'], looks };
        const [sheet] = roundTrip(spec);
        expect(lookAt(sheet, 'B2')).toEqual({ bdt: thin, bdl: thin, tb: '2' });
        expect(lookAt(sheet, 'D2')).toEqual({ bdt: thin, bdr: thick });
        expect(lookAt(sheet, 'D4')).toEqual({ bdr: thick, bdb: thick });
        const content = writtenContent(bookOf(spec));
        const name = content.match(/table:style-name="([^"]*)" table:number-columns-spanned/)?.[1];
        const style = content.match(new RegExp(`<style:style style:name="${name}".*?</style:style>`))?.[0];
        for (const [side, width] of Object.entries({ top: '0.74', left: '0.74', right: '2.49', bottom: '2.49' }))
            expect(style).toContain(`fo:border-${side}="${width}pt solid #000000"`);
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

    test('keeps frozen panes, a hidden grid, the color of a tab and the span of a filter', () => {
        const fields = [
            { frozenRows: 2, frozenColumns: 3, grid: 0, color: '#C00000' },
            { frozenRows: 40_000 },
            { frozenColumns: 1 },
            {},
        ] as const;
        const sheets = roundTrip(
            {
                name: "Q&A 'x'",
                cells: { A1: 1 },
                fields: fields[0],
                records: { filter: { s1: { rect: [1, 0, 9, 3] } } },
            },
            { cells: { A1: 1 }, fields: fields[1] },
            { cells: { A1: 1 }, fields: fields[2], records: { filter: { s3: { rect: [0, 0, 0, 0] } } } },
            { cells: { A1: 1 } },
        );
        const view = ({ frozenRows, frozenColumns, grid, color }: Partial<SheetFields>) => ({
            frozenRows,
            frozenColumns,
            grid,
            color,
        });
        expect(sheets.map((sheet) => view(sheet.fields))).toEqual(fields.map(view));
        expect(sheets.map(({ records }) => Object.values(records.filter ?? {}))).toEqual([
            [{ rect: [1, 0, 9, 3] }],
            [],
            [{ rect: [0, 0, 0, 0] }],
            [],
        ]);
    });

    test.each(['Sheet.1', "It's 5%", 'A1', '$x'])('keeps what names the sheet %s', (name) => {
        const range = { sheet: 'sheet-0', rect: [0, 0, 2, 1] satisfies [number, number, number, number] };
        const spec: SheetSpec = {
            id: 'sheet-0',
            name,
            cells: { A1: 1, A2: { v: 'to it', link: { type: 'range', ref: range } } },
            records: {
                filter: { 'sheet-0': { rect: range.rect } },
                conditionalFormat: {
                    'sheet-0/format-1': {
                        type: 'default',
                        look: { bl: 1 },
                        conditionName: 'greaterThan',
                        conditionValue: ['1'],
                        ranges: [range.rect],
                        order: 'a0',
                    },
                },
                validation: {
                    'sheet-0/validation-1': {
                        rule: { type: 'list', source: range },
                        ranges: [[0, 2, 4, 2]],
                        order: 'a0',
                    },
                },
            },
        };
        const { bytes, warnings } = exportOds(bookOf(spec));
        expect(warnings).toEqual([]);
        const [sheet] = importedBook(bytes, readOds).sheets;
        expect(sheet.fields.name).toBe(name);
        expect(cellAt(sheet, 'A2')?.link).toEqual({ type: 'range', ref: range });
        const { filter, conditionalFormat, validation } = spec.records ?? {};
        expect(sheet.records).toMatchObject({ filter, conditionalFormat, validation });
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
                A1: { v: 'a script', link: { type: 'webpage', address: 'javascript:alert(1)' } },
                A4: { v: 'gone', link: { type: 'sheet', sheet: 'gone' } },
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
                    v: { ranges: [[0, 0, 0, 0]], order: 'a0', rule: { type: 'tickBox', checked: 'a', unchecked: 'b' } },
                },
            },
        }),
    );
    expect(Object.fromEntries(warnings.map((warning) => [warning.code, 'count' in warning && warning.count]))).toEqual({
        'charts-dropped': 1,
        'validations-dropped': 1,
        'links-dropped': 2,
        'formulas-dropped': 1,
        'number-formats-dropped': 1,
    });
});
