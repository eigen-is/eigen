import { describe, expect, test } from 'bun:test';
import { styleRegistry } from '../../../../lib/export/sheets/ods/styles';
import { cellValue, paragraphsXml } from '../../../../lib/export/sheets/ods/values';
import type { SheetSpec } from '../../../fixtures/sheets-book';
import { bookOf } from '../../../fixtures/sheets-book';

// What the cell A1 of a book is written as.
function written(...specs: SheetSpec[]) {
    const lost: string[] = [];
    const [sheet] = bookOf(...specs).sheets();
    const names: Record<string, string> = { s1: 'Sheet1', s2: 'Q1 data' };
    const count = (code: string) => lost.push(code);
    const { attributes, text } = cellValue(sheet, 0, 0, {
        styles: styleRegistry(count),
        lost: count,
        sheetName: (id) => names[id],
    });
    return { attributes: attributes.trim(), text, lost };
}

describe('the type of a value', () => {
    test.each([
        [1.5, undefined, 'office:value-type="float" office:value="1.5"', '1.5'],
        [0.25, '0%', 'office:value-type="percentage" office:value="0.25"', '25%'],
        [46_380, 'yyyy-MM-dd', 'office:value-type="date" office:date-value="2026-12-24"', '2026-12-24'],
        [46_380.5, 'h:mm', 'office:value-type="time" office:time-value="PT1113132H00M00S"', '12:00'],
        [46_380.5, 'd/M/yy h:mm', 'office:value-type="date" office:date-value="2026-12-24T12:00:00"', '24/12/26 12:00'],
        [1.000_005_787, '[h]:mm:ss.0', 'office:value-type="time" office:time-value="PT24H00M00.499997S"', '24:00:00.5'],
        [true, undefined, 'office:value-type="boolean" office:boolean-value="true"', 'TRUE'],
        ['a & b', undefined, 'office:value-type="string"', 'a &amp; b'],
    ])('%p shown as %p', (value, fa, attributes, shown) => {
        const cell = written({ cells: { A1: value }, looks: fa ? [['A1', { fa }]] : [] });
        expect(cell).toEqual({ attributes, text: `<text:p>${shown}</text:p>`, lost: [] });
    });

    // LibreOffice counts the days before the Gregorian calendar in another one, and no program reads a fifth digit.
    test.each([-115_860, 3_000_000])('a date no other program reads as we do is a number: %d', (value) => {
        const { attributes } = written({ cells: { A1: value }, looks: [['A1', { fa: 'yyyy-MM-dd' }]] });
        expect(attributes).toBe(`office:value-type="float" office:value="${value}"`);
    });

    test('a moment that rounds to midnight is the next day', () => {
        const { attributes } = written({
            cells: { A1: 46_380.999_999_999_99 },
            looks: [['A1', { fa: 'd/M/yy h:mm' }]],
        });
        expect(attributes).toContain('office:date-value="2026-12-25"');
    });

    test('an error is a formula of nothing else, with the mark LibreOffice gives one', () => {
        expect(written({ cells: { A1: { v: '#N/A', e: 1 } } }).attributes).toBe(
            'table:formula="of:=#N/A" office:value-type="string" office:string-value="" calcext:value-type="error"',
        );
    });

    test('each line of a text is a paragraph, its spaces kept', () => {
        expect(written({ cells: { A1: 'a  b\n\nc' } }).text).toBe(
            '<text:p>a <text:s text:c="1"/>b</text:p><text:p></text:p><text:p>c</text:p>',
        );
    });

    // LibreOffice loses a tab in a span, and a tab or spaces in a link.
    test('a tab stands between the spans and the links of its text', () => {
        const to = (text: string) => `<text:a xlink:type="simple" xlink:href="b">${text}</text:a>`;
        const bold = (text: string) => `<text:span text:style-name="B">${text}</text:span>`;
        const [tab, space] = ['<text:tab/>', '<text:s text:c="1"/>'];
        const runs = [{ text: 'a\tb  c\t', style: 'B' }, { text: 'd' }];
        expect(paragraphsXml(runs, undefined)).toBe(`<text:p>${bold('a')}${tab}${bold(`b ${space}c`)}${tab}d</text:p>`);
        expect(paragraphsXml(runs, 'b')).toBe(
            `<text:p>${bold(to('a'))}${tab}${bold(to('b '))}${space}${bold(to('c'))}${tab}${to('d')}</text:p>`,
        );
        expect(paragraphsXml([{ text: '\t' }], 'b')).toBe(`<text:p>${tab}${to('')}</text:p>`);
    });
});

describe('a formula', () => {
    test('is written as OpenFormula beside its value', () => {
        const { attributes } = written(
            { cells: { A1: "=SUM(B1:B2,'Q1 data'!A1)", B1: 1, B2: 2 } },
            { name: 'Q1 data', cells: { A1: 4 } },
        );
        expect(attributes).toBe(
            'table:formula="of:=SUM([.B1:.B2];[$&apos;Q1 data&apos;.A1])" office:value-type="float" office:value="7"',
        );
    });

    // ONLYOFFICE shows an empty cell for a text result that is in the paragraphs alone.
    test.each([
        ['="a<b"', 'a&lt;b'],
        ['="one"&CHAR(10)&"two"', 'one&#10;two'],
        ['=""', ''],
    ])('states its text result: %s', (formula, result) => {
        const { attributes } = written({ cells: { A1: formula } });
        expect(attributes).toEndWith(`office:value-type="string" office:string-value="${result}"`);
    });

    test('of an array states the one cell it fills', () => {
        const { attributes } = written({ cells: { A1: '=SUM(IF(B1:B2>1,B1:B2))', B1: 1, B2: 2 } });
        expect(attributes).toStartWith('table:number-matrix-columns-spanned="1" table:number-matrix-rows-spanned="1" ');
        expect(attributes).toEndWith('office:value="2"');
    });

    test('the format has no words for leaves its value and is counted', () => {
        const { attributes, lost } = written({ cells: { A1: { f: '=NOSUCH(1)', v: 5 } } });
        expect(attributes).not.toContain('table:formula');
        expect(lost).toEqual(['formulas-dropped']);
    });
});
