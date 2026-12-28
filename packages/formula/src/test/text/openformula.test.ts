import { describe, expect, test } from 'bun:test';
import { costRatio } from '../../../../lib/src/test/cost-ratio';
import { EXCEL_2007_FUNCTIONS, EXCEL_FUTURE_FUNCTIONS } from '../../functions/excel-names';
import { FUNCTIONS } from '../../functions/library';
import type { FormulaNode } from '../../text';
import {
    isLegacy,
    openFormulaText,
    parseOpenRange,
    parseStored,
    parseXlsx,
    printA1,
    printOpenFormula,
    printStored,
    xlsxTree,
} from '../../text';
import type { RangeText } from '../../text/parser';
import { at, dice, findSheet, sheetName, showsAsAnother, treeA1 } from './support';
import { fileFormulas } from './xlsx-support';

// The tree of a table:formula at a cell, as an ods reader takes it.
function read(text: string, row: number, column: number): ReturnType<typeof parseXlsx> {
    const a1 = openFormulaText(text);
    return a1 === null ? { reason: 'syntax', at: 0 } : parseXlsx(a1, row, column, findSheet);
}

// What the formula bar shows for a table:formula at D2, or why it does not read.
function bar(text: string): string {
    const tree = read(text, ...at('D2'));
    return 'reason' in tree ? tree.reason : printA1(tree, ...at('D2'), sheetName);
}

function written(tree: FormulaNode, row: number, column: number): string | null {
    return printOpenFormula(xlsxTree(tree, FUNCTIONS, isLegacy(tree, FUNCTIONS)), row, column, sheetName);
}

// The table:formula of a formula typed at D2.
function file(typed: string): string | null {
    return written(treeA1(typed, 'D2'), ...at('D2'));
}

describe('a formula both ways', () => {
    // Typed, in a file, and as the formula bar shows it again where that is another spelling.
    test.each<[typed: string, text: string, shown?: string]>([
        ['=SUM(A1:B2)', 'of:=SUM([.A1:.B2])'],
        ['=$A$1+A$1*$A1', 'of:=[.$A$1]+[.A$1]*[.$A1]'],
        ['=SUM(A:A,$B:C,1:1,$2:3)', 'of:=SUM([.A:.A];[.$B:.C];[.1:.1];[.$2:.3])'],
        ['=Sheet2!A1', "of:=[$'Sheet2'.A1]"],
        ["=SUM('My Sheet'!A1:B2)", "of:=SUM([$'My Sheet'.A1:.B2])"],
        ["='Bob''s'!A1", "of:=[$'Bob''s'.A1]"],
        ["=SUM('Sheet1:Sheet3'!A1:B2)", "of:=SUM([$'Sheet1'.A1:$'Sheet3'.B2])", '=SUM(Sheet1:Sheet3!A1:B2)'],
        ["=SUM('Sheet1:Sheet3'!A1)", "of:=SUM([$'Sheet1'.A1:$'Sheet3'.A1])", '=SUM(Sheet1:Sheet3!A1)'],
        ['=IF(TRUE,"a;b|c~[.A1]!""",)', 'of:=IF(TRUE();"a;b|c~[.A1]!""";)'],
        ['=SUM({1,-2;TRUE,"()"})', 'of:=SUM({1;-2|TRUE;"()"})'],
        ['=SUM((A1,B1:B3))', 'of:=SUM(([.A1]~[.B1:.B3]))'],
        ['=SUM(A1:B2 B1:B3)', 'of:=SUM([.A1:.B2]![.B1:.B3])'],
        ['=A1:INDEX(B:B,3)', 'of:=[.A1]:INDEX([.B:.B];3)'],
        ['=-2^2%&"x"<>A1', 'of:=-2^2%&"x"<>[.A1]'],
        ['= ( 1 + 2 )', 'of:= ( 1 + 2 )'],
        ['=IFERROR(#REF!,#N/A)', 'of:=IFERROR(#REF!;#N/A)'],
        ['=XLOOKUP(1,A1:A3,B1:B3)', 'of:=COM.MICROSOFT.XLOOKUP(1;[.A1:.A3];[.B1:.B3])'],
        ['=FILTER(A1:A3,B1:B3)', 'of:=COM.MICROSOFT.FILTER([.A1:.A3];[.B1:.B3])'],
        ['=LET(x,2,x+1)', 'of:=COM.MICROSOFT.LET(_xlpm.x;2;_xlpm.x+1)'],
        ['=ORG.LIBREOFFICE.EASTERSUNDAY(2026)', 'of:=ORG.LIBREOFFICE.EASTERSUNDAY(2026)'],
    ])('%s is %s', (typed, text, shown = typed) => {
        expect(file(typed)).toBe(text);
        expect(bar(text)).toBe(shown);
    });

    // An @ that a plain cell takes by itself is not written; a cell that reads the file puts it back.
    test('a plain formula goes without the @ it stands for', () => {
        expect(file('=@A1:A3*2')).toBe('of:=[.A1:.A3]*2');
    });

    test('a sheet or a cell that is gone is #REF!', () => {
        const offGrid = parseStored('=R[-5]C+[gone]!RC');
        if ('reason' in offGrid) throw new Error(offGrid.reason);
        expect(printOpenFormula(offGrid, 0, 0, sheetName)).toBe('of:=#REF!+#REF!');
        expect(bar('of:=[.#REF!]+[#REF!.A1]+SUM([$Sheet2.A1:.#REF!])')).toBe('=#REF!+#REF!+SUM(#REF!)');
    });
});

describe('an address outside a formula', () => {
    test.each<[string, RangeText | null]>([
        ['.B2', { rect: [1, 1, 1, 1] }],
        ['$Data.$B$2:.$C$9', { sheet: 'data', rect: [1, 1, 8, 2] }],
        ["'Data'.C9:'Data'.B2", { sheet: 'data', rect: [1, 1, 8, 2] }],
        ['Data.B2:C3', { sheet: 'data', rect: [1, 1, 2, 2] }],
        ['Data.B:.B', { sheet: 'data', rect: [0, 1, 1_048_575, 1] }],
        ['Gone.A1', { missing: 'Gone', rect: [0, 0, 0, 0] }],
        ['Data.A1 Data.B2', null],
        ["'file:///x.ods'#$Data.A1", null],
        ['Data', null],
        ['', null],
    ])('%p', (address, cells) => {
        const find = (name: string) => (name === 'Data' ? { id: 'data' } : undefined);
        expect(parseOpenRange(address, find)).toEqual(cells);
    });
});

// Every name Excel has comes back as itself or as the older name of the same function, or the formula is not written:
// the names LibreOffice 26.8 answered #NAME? to in each spelling a file could give them.
describe('the names of functions', () => {
    const names = [...EXCEL_2007_FUNCTIONS, ...EXCEL_FUTURE_FUNCTIONS];
    const spelled = names.map((name): [string, string | null] => [name, file(`=${name}(1)`)]);

    test('a function LibreOffice lacks is written by none', () => {
        const lacking = spelled.filter(([, text]) => text === null).map(([name]) => name);
        expect(lacking).toHaveLength(36);
        expect(lacking).toEqual(expect.arrayContaining(['ANCHORARRAY', 'LAMBDA', 'MAP', 'REGEXTEST', 'SINGLE']));
    });

    test('every other name reads back as itself or as its older name, and no other two are one', () => {
        const texts = spelled.flatMap(([name, text]) => (text === null ? [] : [{ name, text }]));
        const renamed = texts.filter(({ name, text }) => bar(text) !== `=${name}(1)`);
        expect(renamed).toHaveLength(34);
        // The older name is written as the newer one is, and reads back as itself.
        for (const { text } of renamed) expect(file(bar(text))).toBe(text);
        expect(new Set(texts.map(({ text }) => text)).size).toBe(texts.length - renamed.length);
    });

    test('a function this engine computes reads back as one it computes', () => {
        const back = [...FUNCTIONS.keys()].flatMap((name) => {
            const text = file(`=${name}(1)`);
            return text === null ? [] : [bar(text).slice(1, -'(1)'.length)];
        });
        expect(back.length).toBeGreaterThan(200);
        expect(back.filter((name) => !FUNCTIONS.has(name))).toEqual([]);
    });

    test.each([
        ['FDIST', 'LEGACY.FDIST'],
        ['F.DIST', 'FDIST'],
        ['FINV', 'LEGACY.FINV'],
        ['F.INV', 'FINV'],
        ['NORMSDIST', 'LEGACY.NORMSDIST'],
        ['FORMULATEXT', 'FORMULA'],
        ['CEILING', 'COM.MICROSOFT.CEILING'],
        ['CEILING.MATH', 'COM.MICROSOFT.CEILING.MATH'],
        ['FLOOR', 'COM.MICROSOFT.FLOOR'],
        ['STDEV.S', 'STDEV'],
        ['STDEV', 'STDEV'],
        ['VAR.P', 'VARP'],
        ['F.DIST.RT', 'LEGACY.FDIST'],
        ['NORM.S.DIST', 'COM.MICROSOFT.NORM.S.DIST'],
        ['RANK.AVG', 'COM.MICROSOFT.RANK.AVG'],
        ['NETWORKDAYS.INTL', 'COM.MICROSOFT.NETWORKDAYS.INTL'],
        ['IFNA', 'IFNA'],
        ['DAYS', 'DAYS'],
        ['VLOOKUP', 'VLOOKUP'],
    ])('%s is %s', (name, theirs) => {
        expect(file(`=${name}(1)`)).toBe(`of:=${theirs}(1)`);
    });
});

describe('what other programs write', () => {
    test.each([
        ['LibreOffice', 'of:=IF(TRUE();[$Sheet2.$A$1];1)', '=IF(TRUE,Sheet2!$A$1,1)'],
        ['an old OpenOffice', 'oooc:=SUM([.A1:.B2];1)', '=SUM(A1:B2,1)'],
        ['a file with no prefix', '=SUM([.A1:.B2])', '=SUM(A1:B2)'],
        ['a forced recalculation', 'of:==[.A1]+1', '=A1+1'],
        ['Google', 'of:=com.microsoft.xlookup([.A1];[.B:.B];[.C:.C])', '=XLOOKUP(A1,B:B,C:C)'],
        ['Google, with an Excel mark', 'of:=_xlfn.networkdays.intl(1;2)', '=NETWORKDAYS.INTL(1,2)'],
        ['Google, a call of a lambda', 'of:=lambda(x;x+1)(2)', '=LAMBDA(x,x+1)(2)'],
        ['Excel, a sheet without its $', 'of:=SUM([Sheet2.B2:.B4])', '=SUM(Sheet2!B2:B4)'],
        ['Excel, an implicit intersection', 'of:=COM.MICROSOFT.SINGLE([.A1:.A3])', '=@A1:A3'],
        ['Excel in its own grammar', "msoxl:=SUM('My Sheet'!A1,_xlfn.IFNA(B1,2))", "=SUM('My Sheet'!A1,IFNA(B1,2))"],
        // A bare CEILING rounds -5 by -2 to -4, as CEILING.MATH does; Excel's CEILING gives -6.
        ['the CEILING of the norm', 'of:=CEILING([.A1];-2)', '=CEILING.MATH(A1,-2)'],
        [
            'a union with no brackets',
            'of:=AREAS([.A1]~[.B1])+RANK(1;[.A1]~[.B1];1)',
            '=AREAS((A1,B1))+RANK(1,(A1,B1),1)',
        ],
        ['a sheet named with a bracket and a dot', 'of:=[$\'My Sheet\'.A1]&"]"', '=\'My Sheet\'!A1&"]"'],
    ])('%s: %s', (_program, text, shown) => {
        expect(bar(text)).toBe(shown);
    });

    test.each([
        ['a cell of another file', "of:=['file:///C:/a.ods'#$Sheet1.A1]"],
        ['an automatic label', "of:='a'+'b'"],
        ['brackets that do not close', 'of:=SUM([.A1'],
        ['a bracket too many', 'of:=1)'],
        ['a bracket too few', 'of:=SUM(1'],
        ['nothing', 'of:='],
    ])('%s does not read', (_what, text) => {
        expect(bar(text)).toBe('syntax');
    });

    test.each([
        ['a name', 'of:=SUM(Sales)*my.rate', 'SUM(Sales)*my.rate'],
        ['a name as Excel marks it', 'of:=SUM($$Sales)', 'SUM(Sales)'],
        ["another sheet's own name", "of:='My Sheet'.Rate+$'It''s'.my.rate", "'My Sheet'!Rate+'It''s'!my.rate"],
        ["another sheet's own name in Excel", "of:=SUM('S1'.$$Sales)", "SUM('S1'!Sales)"],
        ['a text that spells one', `of:="'S1'.$$Sales"`, `"'S1'.$$Sales"`],
    ])('%s stands in the text for the reader to look up', (_what, text, a1) => {
        expect(openFormulaText(text)).toBe(a1);
    });

    // About 1, and 60 when each quote starts a search of its own to the end.
    test('quotes that name no sheet cost what a text does', async () => {
        const rewritten = (body: string) => ({
            run: () => {
                for (let i = 0; i < 10; i++) openFormulaText(`of:=${body}`);
            },
        });
        const length = 30_001;
        expect(await costRatio(rewritten("'".repeat(length)), rewritten('+'.repeat(length)))).toBeLessThan(7);
    });

    test('a bracket that never ends costs what one that does', async () => {
        const parsed = (text: string) => () => {
            for (let i = 0; i < 20_000; i++) read(text, 0, 0);
        };
        const quotes = "'".repeat(25);
        expect(bar(`of:=[${quotes}`)).toBe('syntax');
        // About 1.5, and 35 when a pair of quotes reads two ways.
        expect(await costRatio({ run: parsed(`of:=[${quotes}`) }, { run: parsed(`of:=[${quotes}'.A1]`) })).toBeLessThan(
            7,
        );
    });

    test('a formula far too deep is refused', () => {
        expect(bar(`of:=${'('.repeat(100_000)}1${')'.repeat(100_000)}`)).toBe('too-deep');
    });
});

test.each([
    ['a name', '=Rate*2'],
    ['a table', '=SUM(Sales[Qty])'],
    ['another workbook', '=[1]Sheet1!A1'],
    ['a spill', '=SUM(A1#)'],
    ['an error only newer Excels have', '=IFERROR(#SPILL!,1)'],
    ['a function nobody has', '=NOSUCHFN(1)'],
    ['a function LibreOffice lacks', '=1+SUM(1,(ARRAYTOTEXT(A1)))'],
])('a formula with %s is not written', (_what, typed) => {
    expect(file(typed)).toBeNull();
});

// A tree without what a round trip does not keep: whitespace, an Excel mark on a function that takes none, and a cell
// named twice.
const key = (tree: FormulaNode) =>
    printStored(tree)
        .replace(/\s+/g, '')
        .replace(/_xlfn\./gi, '')
        .replace(/(R(?:\d+|\[-?\d+\])?C(?:\d+|\[-?\d+\])?):\1(?![\d[])/g, '$1');

test('over generated formulas, what is written reads back as the same tree', () => {
    const next = fileFormulas(5, false);
    const { random } = dice(6);
    let same = 0;
    for (let run = 0; run < 4000; run += 1) {
        const text = next();
        const row = Math.floor(random() * 40);
        const column = Math.floor(random() * 40);
        const tree = parseXlsx(text, row, column, findSheet);
        // TRUE() reads as TRUE, which stands beside no colon.
        if (text.includes('TRUE(') || 'reason' in tree || showsAsAnother(tree, row, column)) continue;
        const spelled = written(tree, row, column);
        if (spelled === null || spelled.includes('#REF!')) continue;
        const back = read(spelled, row, column);
        if ('reason' in back || key(back) !== key(tree)) throw new Error(`${text} -> ${spelled}`);
        same += 1;
    }
    expect(same).toBeGreaterThan(400);
});
