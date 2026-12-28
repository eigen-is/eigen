import { describe, expect, test } from 'bun:test';
import type { ListedCell } from '@workspace/lib/test/sheet-runs';
import { cellAt, formulaAt, linksOf, lookAt } from '../../../fixtures/imported-sheets';
import { cell, cellStyle, filled, float, readParts, row, table, words } from '../../../fixtures/ods';
import { present } from '../../../wait-test-helpers';

const of = (formula: string, attributes = '') => `table:formula="${formula}"${attributes && ` ${attributes}`}`;
const sheetOf = (rows: string, automatic = '') => readParts({ body: table(rows), automatic }).sheets[0];
const firstCell = (content: string) => cellAt(sheetOf(row(content)), 'A1');

describe('values', () => {
    test.each<[string, string, ListedCell]>([
        ['a number', float('1.5'), { v: 1.5 }],
        ['a number in words', cell('office:value-type="float" office:value="-1.2E3"', '-1200'), { v: -1200 }],
        ['a text', words('a &amp; b'), { v: 'a & b' }],
        ['a text that looks like a number', words('007'), { v: '007' }],
        [
            'a text the cell gives itself',
            cell('office:value-type="string" office:string-value="long"', 'lo'),
            { v: 'long' },
        ],
        ['a text with no type', cell('', 'plain'), { v: 'plain' }],
        ['a boolean', cell('office:value-type="boolean" office:boolean-value="true"', 'TRUE'), { v: true }],
        ['a false', cell('office:value-type="boolean" office:boolean-value="false"', 'FALSE'), { v: false }],
        ['a currency', cell('office:value-type="currency" office:currency="EUR" office:value="3"', '€3'), { v: 3 }],
        ['a percentage', cell('office:value-type="percentage" office:value="0.5"', '50%'), { v: 0.5 }],
        ['a date', cell('office:value-type="date" office:date-value="2026-01-05"', 'x'), { v: 46_027 }],
        [
            'a date and time',
            cell('office:value-type="date" office:date-value="2026-01-05T12:00:00"', 'x'),
            { v: 46_027.5 },
        ],
        [
            'a date before the year 100',
            cell('office:value-type="date" office:date-value="0099-12-31"', 'x'),
            { v: -657_435 },
        ],
        [
            'midnight at the end of a day',
            cell('office:value-type="date" office:date-value="2026-01-05T24:00:00"', 'x'),
            { v: 46_028 },
        ],
        ['a duration', cell('office:value-type="time" office:time-value="PT36H30M00S"', 'x'), { v: 36.5 / 24 }],
        ['a duration below zero', cell('office:value-type="time" office:time-value="-PT12H"', 'x'), { v: -0.5 }],
        [
            'an error as LibreOffice writes it',
            cell('office:value-type="string" calcext:value-type="error"', '#N/A'),
            { v: '#N/A', e: 1 },
        ],
        [
            'an error as Excel writes it',
            cell('office:value-type="error" office:string-value="#REF!"'),
            { v: '#REF!', e: 1 },
        ],
        ['an error of another program', cell('calcext:value-type="error"', 'Err:502'), { v: '#VALUE!', e: 1 }],
        [
            'a constant error',
            cell(`${of('of:=#N/A')} office:value-type="string" calcext:value-type="error"`, '#N/A'),
            { v: '#N/A', e: 1 },
        ],
        ['a constant error Excel saved as 0', float(0, of('msoxl:=#VALUE!')), { v: '#VALUE!', e: 1 }],
        [
            'two paragraphs',
            cell('office:value-type="string"', 'a</text:p><text:p>b<text:line-break/>c'),
            { v: 'a\nb\nc' },
        ],
        ['raw white space, as LibreOffice writes it', words(' a   b '), { v: ' a   b ' }],
        [
            'a text beside a note',
            `<table:table-cell office:value-type="string"><office:annotation><text:p>note</text:p></office:annotation><text:p>a</text:p></table:table-cell>`,
            { v: 'a' },
        ],
    ])('%s', (_name, content, expected) => {
        expect(firstCell(content)).toEqual(expected);
    });

    test.each([
        ['NaN', cell('office:value-type="float" office:value="NaN"', 'NaN')],
        ['INF', cell('office:value-type="float" office:value="INF"', 'NaN')],
        ['a number past any double', cell('office:value-type="float" office:value="1e999"', 'NaN')],
        ['a date of words', cell('office:value-type="date" office:date-value="soon"', 'NaN')],
        ...['2026-13-01', '2026-02-30', '2026-00-10', '2026-01-05T25:00:00', '2026-01-05T10:00:60'].map((date) => [
            `the date ${date}`,
            cell(`office:value-type="date" office:date-value="${date}"`, 'NaN'),
        ]),
        ['a duration of words', cell('office:value-type="time" office:time-value="a while"', 'NaN')],
    ])('%s is the text it shows', (_name, content) => {
        expect(firstCell(content)).toEqual({ v: 'NaN' });
    });

    test('a value shows as its kind where its style has no format for it', () => {
        const automatic = cellStyle('bold', '<style:text-properties fo:font-weight="bold"/>');
        const date = (attributes = '') =>
            cell(`office:value-type="date" office:date-value="2026-01-05" ${attributes}`, 'x');
        const sheet = sheetOf(
            row(
                date() +
                    date('table:style-name="bold"') +
                    cell('office:value-type="time" office:time-value="PT1H"', 'x') +
                    cell('office:value-type="percentage" office:value="0.5"', 'x'),
            ),
            automatic,
        );
        expect(['A1', 'B1', 'C1', 'D1'].map((ref) => lookAt(sheet, ref))).toEqual([
            { fa: 'M/d/yyyy' },
            { fa: 'M/d/yyyy', bl: 1 },
            { fa: '[h]:mm:ss' },
            { fa: '0.00%' },
        ]);
    });
});

test('a text of several lines wraps, since Eigen breaks lines in no other cell', () => {
    const automatic = cellStyle('bold', '<style:text-properties fo:font-weight="bold"/>');
    const lines = (attributes = '') => words('a</text:p><text:p>b', attributes);
    const sheet = sheetOf(row(lines() + lines('table:style-name="bold"') + words('a')), automatic);
    expect(['A1', 'B1', 'C1'].map((ref) => lookAt(sheet, ref))).toEqual([{ tb: '2' }, { bl: 1, tb: '2' }, {}]);
});

describe('a text of several looks', () => {
    const textStyle = (name: string, properties: string) =>
        `<style:style style:name="${name}" style:family="text"><style:text-properties ${properties}/></style:style>`;
    const automatic = [
        textStyle('B', 'fo:font-weight="bold"'),
        textStyle('Red', 'fo:color="#ff0000" fo:font-size="14pt" style:font-name="Source Serif 4"'),
        textStyle('Plain', 'fo:font-weight="normal" fo:color="#000000" style:use-window-font-color="true"'),
        cellStyle('bold', '<style:text-properties fo:font-weight="bold" fo:color="#0000ff"/>'),
    ].join('');
    const span = (style: string, text: string) => `<text:span text:style-name="${style}">${text}</text:span>`;

    test.each<[string, string, ListedCell]>([
        [
            'keeps each part’s look',
            words(`a ${span('B', 'b')}${span('Red', 'c')}`),
            { s: [{ v: 'a ' }, { v: 'b', bl: 1 }, { v: 'c', fc: '#FF0000', fs: 14, ff: 'Source Serif 4' }] },
        ],
        [
            'the rest wears the cell’s font, and a part takes what it doesn’t state from it',
            words(`a${span('Red', 'b')}${span('Plain', 'c')}`, 'table:style-name="bold"'),
            {
                s: [
                    { v: 'a', bl: 1, fc: '#0000FF' },
                    { v: 'b', bl: 1, fc: '#FF0000', fs: 14, ff: 'Source Serif 4' },
                    { v: 'c' },
                ],
            },
        ],
        [
            'parts of one look are one run, over lines too',
            words(`${span('B', 'a')}${span('B', 'b')}</text:p><text:p>${span('B', 'c')}<text:line-break/>d`),
            { s: [{ v: 'ab\nc\n', bl: 1 }, { v: 'd' }] },
        ],
        ['parts in the cell’s own look are plain text', words(span('B', 'a'), 'table:style-name="bold"'), { v: 'a' }],
        ['a number has no parts', cell('office:value-type="float" office:value="12"', span('B', '12')), { v: 12 }],
        ['nor has the result of a formula', words(span('B', 'a'), of('of:=UPPER([.B1])')), { v: 'a', f: '=UPPER(B1)' }],
    ])('%s', (_name, content, expected) => {
        const sheet = sheetOf(row(content), automatic);
        const { f, ...rest } = present(cellAt(sheet, 'A1'), 'the cell');
        expect(f === undefined ? rest : { ...rest, f: formulaAt(sheet, 'A1') }).toEqual(expected);
    });

    test('each cell of one that repeats wears its own column’s font', () => {
        const [sheet] = readParts({
            automatic,
            body: table(
                `<table:table-column/><table:table-column table:default-cell-style-name="bold"/>${row(words(`a${span('Red', 'b')}`, 'table:number-columns-repeated="2"'))}`,
            ),
        }).sheets;
        expect(['A1', 'B1'].map((ref) => cellAt(sheet, ref)?.s?.[0])).toEqual([
            { v: 'a' },
            { v: 'a', bl: 1, fc: '#0000FF' },
        ]);
    });
});

describe('links', () => {
    const to = (href: string, text = 'x') => `<text:a xlink:type="simple" xlink:href="${href}">${text}</text:a>`;
    const book = (cells: string) =>
        readParts({ body: table(row(cells), 'First') + table(row(words('there')), "Q1 'net'") });

    test('to the web, and to a sheet or its cells in every spelling', () => {
        const hrefs = ['https://a.example/?b=1&amp;c', '#First', "#'Q1 ''net'''.b2", '#$First.$A$1:.$B$3', '#.C4'];
        const { sheets, warnings } = book(hrefs.map((href) => words(to(href))).join(''));
        const [first, second] = sheets.map(({ id }) => id);
        expect(linksOf(sheets[0])).toEqual({
            '0_0': { type: 'webpage', address: 'https://a.example/?b=1&c' },
            '0_1': { type: 'sheet', sheet: first },
            '0_2': { type: 'range', ref: { sheet: second, rect: [1, 1, 1, 1] } },
            '0_3': { type: 'range', ref: { sheet: first, rect: [0, 0, 2, 1] } },
            '0_4': { type: 'range', ref: { sheet: first, rect: [3, 2, 3, 2] } },
        });
        expect(warnings).toEqual([]);
    });

    test('on a part of the text, a number, a formula, an empty cell and one that repeats', () => {
        const link = { type: 'webpage', address: 'b' } as const;
        const { sheets } = book(
            words(`a ${to('b')}`) +
                cell('office:value-type="float" office:value="5"', `<text:span>${to('b', '5')}</text:span>`) +
                words(to('b'), of('of:=UPPER(&quot;x&quot;)')) +
                cell('', to('b', '')) +
                words(to('b'), 'table:number-columns-repeated="2"'),
        );
        expect(sheets[0].cells.map(([, , { f, ...held }]) => held)).toEqual([
            { v: 'a x', link },
            { v: 5, link },
            { v: 'x', link },
            { link },
            { v: 'x', link },
            { v: 'x', link },
        ]);
    });

    test('a cell has one, and one to a place that is gone is counted, as is any after the first', () => {
        const { sheets, warnings } = book(
            words(to('a') + to('b') + to('a')) +
                words(to('#Gone.A1')) +
                words(to('#First.Print_Area')) +
                words(to('#')),
        );
        expect(linksOf(sheets[0])).toEqual({ '0_0': { type: 'webpage', address: 'a' } });
        expect(warnings).toEqual([{ code: 'links-dropped', count: 3 }]);
    });
});

describe('formulas', () => {
    test('keep the value the file saved', () => {
        const sheet = sheetOf(row(float(2) + float(4, of('of:=[.A1]*2'))));
        expect(formulaAt(sheet, 'B1')).toBe('=A1*2');
        expect(cellAt(sheet, 'B1')?.v).toBe(4);
    });

    test('read other sheets by their names, a repaired one included', () => {
        const { sheets } = readParts({
            body:
                table(row(float(1, of("of:=[$'a/b'.A1]+[Other.B2]"))), 'First') +
                table(row(float(5)), 'a/b') +
                table(row(''), 'Other'),
        });
        expect(formulaAt(sheets[0], 'A1', sheets)).toBe(`=${sheets[1].fields.name}!A1+Other!B2`);
        expect(sheets[1].fields.name).not.toContain('/');
    });

    test('one Eigen can’t read leaves the value and is counted', () => {
        const { sheets, warnings } = readParts({
            body: table(row(float(2, of('of:=[.A1')) + float(3, of(`of:=${'('.repeat(5000)}1${')'.repeat(5000)}`)))),
        });
        expect(sheets[0].cells).toEqual([
            [0, 0, { v: 2 }],
            [0, 1, { v: 3 }],
        ]);
        expect(warnings).toEqual([{ code: 'formulas-dropped', count: 2 }]);
    });

    test('a plain one that names a range takes the cell on its own line', () => {
        const sheet = sheetOf(row(float(1)) + row(cell() + float(4, of('of:=[.A1:.A9]*2'))));
        expect(formulaAt(sheet, 'B2')).toBe('=@A1:A9*2');
    });

    test('an array formula keeps its corner, and the cells it fills keep their values', () => {
        const size = (rows: number, columns: number) =>
            `table:number-matrix-rows-spanned="${rows}" table:number-matrix-columns-spanned="${columns}"`;
        const { sheets, warnings } = readParts({
            body: table(
                row(float(1) + float(2, of('of:=[.A1:.A2]*2', size(2, 1))) + float(9)) +
                    row(float(2) + float(4) + float(9)),
            ),
        });
        expect(formulaAt(sheets[0], 'B1')).toBe('=A1:A2*2');
        expect(cellAt(sheets[0], 'B2')).toEqual({ v: 4 });
        expect(warnings).toEqual([{ code: 'results-fixed', count: 1 }]);
    });

    test('in a repeated cell each copy reads the cell beside itself', () => {
        const sheet = sheetOf(row(float(1) + float(2, `${of('of:=[.A1]+1')} table:number-columns-repeated="2"`)));
        expect([formulaAt(sheet, 'B1'), formulaAt(sheet, 'C1')]).toEqual(['=A1+1', '=A1+1']);
    });
});

describe('repeats', () => {
    test('of a cell and of a row fill their places', () => {
        const sheet = sheetOf(
            row(float(1, 'table:number-columns-repeated="2"') + words('end'), 'table:number-rows-repeated="2"') +
                row(float(3)),
        );
        expect(sheet.cells.map(([r, c, { v }]) => [r, c, v]).sort()).toEqual([
            [0, 0, 1],
            [0, 1, 1],
            [0, 2, 'end'],
            [1, 0, 1],
            [1, 1, 1],
            [1, 2, 'end'],
            [2, 0, 3],
        ]);
    });

    test.each(['0', '-3', 'many', ''])('a repeat of “%s” is one', (count) => {
        const sheet = sheetOf(row(float(1, `table:number-columns-repeated="${count}"`) + float(2)));
        expect(cellAt(sheet, 'B1')?.v).toBe(2);
    });

    test('a filler to the end of the grid is a span', () => {
        const automatic = filled('red', '#ff0000');
        const sheet = sheetOf(
            row(float(1)) +
                row(
                    cell('table:style-name="red" table:number-columns-repeated="16384"'),
                    'table:number-rows-repeated="1048575"',
                ),
            automatic,
        );
        expect(lookAt(sheet, 'XFD1048576')).toEqual({ bg: '#FF0000' });
        expect(lookAt(sheet, 'A1')).toEqual({});
        expect(sheet.cells).toHaveLength(1);
    });
});

describe('looks of empty cells', () => {
    const automatic = filled('red', '#ff0000') + filled('blue', '#0000ff') + cellStyle('bare', '');
    const column = (style: string, count = 1) =>
        `<table:table-column table:default-cell-style-name="${style}" table:number-columns-repeated="${count}"/>`;
    const empty = (style: string, count = 1) =>
        cell(`table:style-name="${style}" table:number-columns-repeated="${count}"`);

    test.each([
        ['its own', empty('red'), { bg: '#FF0000' }],
        ['its row’s', cell(), { bg: '#0000FF' }],
    ])('a cell wears %s', (_name, content, expected) => {
        const sheet = sheetOf(row(content, 'table:default-cell-style-name="blue"'), automatic);
        expect(lookAt(sheet, 'A1')).toEqual(expected);
        expect(sheet.cells).toEqual([]);
    });

    test('a column’s reaches every row but where a cell takes it away', () => {
        const sheet = sheetOf(
            column('red', 3) +
                row(cell() + empty('bare') + empty('blue')) +
                row(float(1) + float(2, 'table:style-name="bare"')),
            automatic,
        );
        expect(['A1', 'B1', 'C1', 'A2', 'B2', 'C2', 'A900', 'D1'].map((ref) => lookAt(sheet, ref).bg)).toEqual([
            '#FF0000',
            undefined,
            '#0000FF',
            '#FF0000',
            undefined,
            '#FF0000',
            '#FF0000',
            undefined,
        ]);
    });

    test('a bare stretch over several columns takes each one’s look away', () => {
        const sheet = sheetOf(column('bare', 2) + column('red', 2) + column('blue') + row(empty('bare', 5)), automatic);
        expect(['A1', 'C1', 'D1', 'E1', 'C2', 'E2'].map((ref) => lookAt(sheet, ref).bg)).toEqual([
            undefined,
            undefined,
            undefined,
            undefined,
            '#FF0000',
            '#0000FF',
        ]);
    });
});

describe('merges', () => {
    const span = (rows: number | string, columns: number | string) =>
        `table:number-rows-spanned="${rows}" table:number-columns-spanned="${columns}"`;
    const rects = (rows: string) => Object.values(sheetOf(rows).records.merge ?? {}).map(({ rect }) => rect);

    test('cover the cells they span', () => {
        const covered = '<table:covered-table-cell/>';
        expect(rects(row(float(1, span(2, 2)) + covered + float(3)) + row(covered + covered + float(3)))).toEqual([
            [0, 0, 1, 1],
        ]);
    });

    test('of a repeated row are one for each', () => {
        expect(rects(row(cell(span(1, 3)), 'table:number-rows-repeated="3"'))).toEqual([
            [0, 0, 0, 2],
            [1, 0, 1, 2],
            [2, 0, 2, 2],
        ]);
    });

    test('that cross another are left out', () => {
        expect(rects(row(cell(span(2, 2)) + cell(span(1, 2))))).toEqual([[0, 0, 1, 1]]);
    });

    test('stop at the end of the grid, and one cell is no merge', () => {
        const rows = row(cell('table:number-columns-repeated="16383"') + cell(span(1, 5)) + cell());
        expect(rects(rows)).toEqual([]);
        expect(rects(row(cell('table:number-columns-repeated="16382"') + cell(span(1, 5))))).toEqual([
            [0, 16_382, 0, 16_383],
        ]);
    });
});

describe('the border of a merge', () => {
    const thin = { style: 1, color: '#000000' };
    const thick = { style: 13, color: '#FF0000' };
    const boxed = cellStyle(
        'boxed',
        '<style:table-cell-properties fo:border="thin solid #000000" fo:border-bottom="thick solid #ff0000"/>',
    );
    const red = filled('red', '#ff0000');
    const covered = (count: number, attributes = '') =>
        `<table:covered-table-cell table:number-columns-repeated="${count}"${attributes && ` ${attributes}`}/>`;
    const anchor = (rows: number, columns: number, attributes = 'table:style-name="boxed"') =>
        cell(`${attributes} table:number-rows-spanned="${rows}" table:number-columns-spanned="${columns}"`);

    test('stands on its first cell in the file, and in Eigen on the cells at its edge', () => {
        const rows =
            row(anchor(4, 3) + covered(2)) +
            row(covered(3), 'table:number-rows-repeated="2"') +
            row(covered(3, 'table:style-name="red"'));
        const sheet = sheetOf(rows, boxed + red);
        const looks = Object.fromEntries(
            ['A1', 'B1', 'C1', 'A2', 'B2', 'C2', 'C3', 'A4', 'B4', 'C4', 'D1', 'A5'].map((ref) => [
                ref,
                lookAt(sheet, ref),
            ]),
        );
        expect(looks).toEqual({
            A1: { bdt: thin, bdl: thin },
            B1: { bdt: thin },
            C1: { bdt: thin, bdr: thin },
            A2: { bdl: thin },
            B2: {},
            C2: { bdr: thin },
            C3: { bdr: thin },
            A4: { bg: '#FF0000', bdl: thin, bdb: thick },
            B4: { bg: '#FF0000', bdb: thick },
            C4: { bg: '#FF0000', bdr: thin, bdb: thick },
            D1: {},
            A5: {},
        });
    });

    test('is the edge cells’ own where they state one', () => {
        const own = cellStyle('own', '<style:table-cell-properties fo:border-right="2pt solid #0000ff"/>');
        const sheet = sheetOf(row(anchor(1, 2) + covered(1, 'table:style-name="own"')), boxed + own);
        expect(lookAt(sheet, 'B1')).toEqual({ bdt: thin, bdb: thick, bdr: { style: 8, color: '#0000FF' } });
    });

    test('goes round a covered cell that holds a value, and round each merge of a repeated row', () => {
        const seven = '<table:covered-table-cell office:value-type="float" office:value="7"/>';
        const sheet = sheetOf(row(anchor(1, 2) + seven, 'table:number-rows-repeated="2"'), boxed);
        for (const ref of ['B1', 'B2']) {
            expect(lookAt(sheet, ref)).toEqual({ bdt: thin, bdr: thin, bdb: thick });
            expect(cellAt(sheet, ref)?.v).toBe(7);
        }
    });

    test('comes from its column where its first cell has no style', () => {
        const column = '<table:table-column table:default-cell-style-name="boxed"/>';
        const sheet = sheetOf(column + row(anchor(1, 2, '') + covered(1)), boxed);
        expect(lookAt(sheet, 'A1')).toEqual({ bdt: thin, bdl: thin, bdb: thick });
        expect(lookAt(sheet, 'B1')).toEqual({ bdt: thin, bdr: thin, bdb: thick });
    });
});

test('a covered cell keeps what it holds', () => {
    const sheet = sheetOf(
        row(
            `${float(1, 'table:number-columns-spanned="2"')}<table:covered-table-cell office:value-type="float" office:value="7"/>`,
        ),
    );
    expect(present(cellAt(sheet, 'B1'), 'the covered cell').v).toBe(7);
});
