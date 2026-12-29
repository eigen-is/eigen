import { describe, expect, test } from 'bun:test';
import { countCalls } from '@workspace/lib/test/count-calls';
import { readOds } from '../../../../lib/import/sheets/ods/from-ods';
import { cellAt, formulaAt, importedBook } from '../../../fixtures/imported-sheets';
import { countOdfWork } from '../../../fixtures/odf-work';
import { buildOds, float, readParts, row, table, words } from '../../../fixtures/ods';
import { refusal } from '../../../fixtures/refusal';

const range = (name: string, address: string, base = '$Data.$A$1') =>
    `<table:named-range table:name="${name}" table:base-cell-address="${base}" table:cell-range-address="${address}"/>`;
const expression = (name: string, formula: string) =>
    `<table:named-expression table:name="${name}" table:base-cell-address="$Data.$A$1" table:expression="${formula}"/>`;
const database = (name: string, address: string) =>
    `<table:database-range table:name="${name}" table:target-range-address="${address}"/>`;
const named = (...names: string[]) => `<table:named-expressions>${names.join('')}</table:named-expressions>`;
const databases = (...ranges: string[]) => `<table:database-ranges>${ranges.join('')}</table:database-ranges>`;

const using = (formula: string) => float(5, `table:formula="${formula}"`);

// A formula in A1 of the first sheet of three, and the workbook's names. Data and My Data have names of their own.
function read(formula: string, names: string) {
    const book = readParts({
        body: [
            table(row(using(formula)), 'Main'),
            table(named(range('own', '$Data.$C$1')) + row(float(1)), 'Data'),
            table(named(range('own', "$'My Data'.$D$1")) + row(float(1)), 'My Data'),
            names,
        ].join(''),
    });
    return { shown: formulaAt(book.sheets[0], 'A1', book.sheets), ...book };
}

describe('a name in a formula', () => {
    const NAMES = named(
        range('Sales', '$Data.$A$1:.$B$9'),
        // As Excel writes a sheet, without its $.
        range('Rate', "'My Data'.$B$2", "'My Data'.$A$1"),
        range('Column', '$Data.$A:.$A'),
        range('Gone', '#REF!'),
        expression('Tax', '0.21'),
        expression('Total', 'of:=SUM(Sales;[$Data.$C$1])*Tax'),
        expression('Old', 'msoxl:=Data!$C$1*2'),
        expression('Areas', 'of:=[$Data.$A$1]~[$Data.$C$1]'),
        expression('Mark', '&quot;a;b&quot;'),
    );

    test.each([
        ['a range', 'of:=SUM(Sales)', '=SUM(Data!$A$1:$B$9)'],
        ['in any case', 'of:=SUM(SALES)', '=SUM(Data!$A$1:$B$9)'],
        ['as Excel marks one', 'of:=SUM($$Sales)*$$Rate', "=SUM(Data!$A$1:$B$9)*'My Data'!$B$2"],
        ['a whole column', 'of:=SUM(Column)', '=SUM(Data!$A:$A)'],
        ['a range that is gone', 'of:=Gone+1', '=#REF!+1'],
        ['a constant', 'of:=[.B1]*Tax', '=B1*0.21'],
        ['a text', 'of:=Mark&amp;1', '="a;b"&1'],
        ['two areas', 'of:=SUM(Areas)', '=SUM(((Data!$A$1,Data!$C$1)))'],
        ['a formula that names others', 'of:=Total-1', '=(SUM(Data!$A$1:$B$9,Data!$C$1)*0.21)-1'],
        ['a formula in the grammar of Excel', 'msoxl:=Old+1', '=(Data!$C$1*2)+1'],
        ['another sheet’s own', "of:='My Data'.own", "='My Data'!$D$1"],
        ['another sheet’s own as Excel marks it', "of:='Data'.$$own", '=Data!$C$1'],
        ['another sheet’s own without quotes, as LibreOffice writes it', 'of:=Data.own', '=Data!$C$1'],
    ])('is written out: %s', (_what, formula, shown) => {
        const { shown: read_, warnings } = read(formula, NAMES);
        expect(read_).toBe(shown);
        expect(warnings).toEqual([]);
    });

    test('is its own sheet’s before the workbook’s', () => {
        const { sheets } = readParts({
            body:
                table(named(range('Rate', '$Main.$C$1')) + row(using('of:=Rate')), 'Main') +
                table(row(using('of:=Rate')), 'Data') +
                named(range('Rate', '$Data.$B$1')),
        });
        expect(sheets.map((sheet) => formulaAt(sheet, 'A1', sheets))).toEqual(['=Main!$C$1', '=Data!$B$1']);
    });

    // It keeps the value the file saved, as an xlsx's does.
    test.each([
        ['relative to the cell that uses it', named(range('N', '$Data.B1'))],
        ['in another file', named(range('N', "'file:///tmp/b.ods'#$Data.$A$1"))],
        ['that names itself', named(expression('N', 'N+1'))],
    ])('stays where it can’t be written out, counted: %s', (_what, names) => {
        const { shown, sheets, warnings } = read('of:=SUM(N)', names);
        expect(shown).toBe('=SUM(N)');
        expect(cellAt(sheets[0], 'A1')?.v).toBe(5);
        expect(warnings).toEqual([
            { code: 'names-dropped', count: 1 },
            { code: 'results-fixed', count: 1 },
        ]);
    });

    test('that no formula uses counts nothing', () => {
        expect(read('of:=1+1', named(range('N', '$Data.B1'))).warnings).toEqual([]);
    });
});

describe('a database range in a formula', () => {
    test('is the whole range, its header too, as LibreOffice reads it', () => {
        const { shown, warnings } = read('of:=COUNTA(Income)', databases(database('Income', 'Data.A1:Data.C5')));
        expect(shown).toBe('=COUNTA(Data!$A$1:$C$5)');
        expect(warnings).toEqual([]);
    });

    test('gives way to a name', () => {
        const names = named(range('Income', '$Data.$Z$1')) + databases(database('Income', 'Data.A1:Data.C5'));
        expect(read('of:=Income', names).shown).toBe('=Data!$Z$1');
    });
});

describe('what a crafted file makes of its names is paid for', () => {
    test('a long name’s text in each formula that uses it', async () => {
        const file = (used: string) =>
            buildOds({
                body:
                    table(row(using(`of:=${used}`).repeat(100)), 'Main') +
                    named(expression('Long', `&quot;${'x'.repeat(8000)}&quot;`), expression('None', '1')),
            });
        const work = (used: string) =>
            countCalls(Number.POSITIVE_INFINITY, countOdfWork, () => importedBook(file(used), readOds));
        expect((await work('Long')) - (await work('None'))).toBeGreaterThan(100 * 8000);
    });

    test('a long sheet name for each name of the sheet', () => {
        const body = (length: number) =>
            table(
                named(...Array.from({ length: 1000 }, (_, index) => range(`n${index}`, '.$A$1'))),
                's'.repeat(length),
            );
        expect(readParts({ body: body(100) }).sheets).toHaveLength(1);
        expect(refusal(() => readParts({ body: body(1_000_000) }))).toEqual([
            413,
            'This spreadsheet is too large to import',
        ]);
    });
});

test('a label of its own accord is no name, and keeps the value', () => {
    const { sheets, warnings } = readParts({ body: table(row(words('Sales')) + row(using('of:=Sales'))) });
    expect(cellAt(sheets[0], 'A2')?.v).toBe(5);
    expect(warnings).toEqual([{ code: 'results-fixed', count: 1 }]);
});
