import { describe, expect, test } from 'bun:test';
import { Texts } from '../../eval/readers';
import { CALC, DIV0, NA, VALUE } from '../../index';
import { grouped, seeded, typedDecimal } from '../format/typed-decimal';
import type { Cells } from '../recalc/support';
import { evaluate } from '../recalc/support';

const EMOJI = String.fromCodePoint(128512);
const NBSP = String.fromCharCode(160);

// The fixture of the text sheets of Excel batch 8. B1 is blank, D6 is 300 times x, D10 an emoji and an a.
const SHEET: Cells = {
    A1: 1.5,
    A2: -2.5,
    A3: 0,
    A4: 10,
    A5: 1e300,
    B2: '3',
    B3: true,
    B4: DIV0,
    B5: 'abc',
    B6: '=""',
    D1: 'Hello World',
    D2: '  two  spaces  ',
    D3: 'straße',
    D4: 'ÀÉÎõü',
    D5: 'a~*?b',
    D6: 'x'.repeat(300),
    D7: '1,234.50',
    D10: `${EMOJI}a`,
};

type Row = readonly [formula: string, expected: ReturnType<typeof evaluate>];

function rows(name: string, table: readonly Row[]) {
    test.each(table)(`${name}: %s is %p`, (formula, expected) => {
        expect(evaluate(formula, SHEET)).toBe(expected);
    });
}

describe('the parts of a text', () => {
    rows('LEFT', [
        ['=LEFT(D1,3)', 'Hel'],
        ['=LEFT(D1)', 'H'],
        ['=LEFT(D1,)', ''],
        ['=LEFT(D1,1.9)', 'H'],
        ['=LEFT(D1,-1)', VALUE],
        ['=LEFT(D1,99)', 'Hello World'],
        ['=LEFT(12.5,3)', '12.'],
    ]);
    rows('RIGHT', [
        ['=RIGHT(D1,3)', 'rld'],
        ['=RIGHT(D1)', 'd'],
        ['=RIGHT(D1,)', ''],
        ['=RIGHT(D1,1.9)', 'd'],
        ['=RIGHT(D1,0.5)', ''],
        ['=RIGHT(D1,-0.5)', VALUE],
        ['=RIGHT(D1,32768)', 'Hello World'],
        ['=RIGHT(A5,3)', '300'],
        ['=RIGHT(TRUE,3)', 'RUE'],
        ['=RIGHT("",1)', ''],
    ]);
    rows('MID', [
        ['=MID(D1,3,4)', 'llo '],
        ['=MID(D1,0.5,1)', VALUE],
        ['=MID(D1,1,-1)', VALUE],
        ['=MID(D1,32768,1)', ''],
        ['=MID(D6,299,5)', 'xx'],
        ['=MID(D1,1.9,2.9)', 'He'],
        ['=MID(D1,2^31-1,1)', ''],
        ['=MID(D1,2^31,1)', VALUE],
        ['=MID(D1,1,2^31-1)', 'Hello World'],
        ['=MID(D1,1,2^31)', VALUE],
    ]);
    rows('REPLACE', [
        ['=REPLACE(D1,1,5,"X")', 'X World'],
        ['=REPLACE(D1,1,32767,"X")', 'X'],
        ['=REPLACE(D1,1,32768,"X")', VALUE],
        ['=REPLACE(D1,32767,1,"X")', 'Hello WorldX'],
        ['=REPLACE(D1,32768,1,"X")', VALUE],
        ['=REPLACE(D1,A5,5,"X")', VALUE],
        ['=REPLACE(D1,0,1,"X")', VALUE],
        ['=REPLACE(1234,2,1,9)', '1934'],
        ['=REPLACE(D1,1.9,1.9,"X")', 'Xello World'],
        ['=REPLACE(D1,1,4.9,"X")', 'Xo World'],
    ]);
    rows('LEN', [
        ['=LEN(D2)', 15],
        ['=LEN(1/3)', 17],
        ['=LEN(B1)', 0],
    ]);

    // The owner's pick: a character is one UTF-16 code unit. Excel on the web answers 2, the emoji, a and Xa.
    rows('an emoji is two characters', [
        ['=LEN(D10)', 3],
        ['=LEFT(D10,2)', EMOJI],
        ['=RIGHT(D10,1)', 'a'],
        ['=MID(D10,3,1)', 'a'],
        ['=REPLACE(D10,1,2,"X")', 'Xa'],
        ['=FIND("a",D10)', 3],
        ['=SEARCH("a",D10)', 3],
    ]);
});

describe('letter case, spaces and characters no one sees', () => {
    rows('LOWER, UPPER and PROPER', [
        ['=LOWER(D1)', 'hello world'],
        ['=LOWER(D4)', 'àéîõü'],
        ['=LOWER(A5)', '1e+300'],
        ['=LOWER("ǆ ß İ ı ŉ")', 'ǆ ß i ı ŉ'],
        ['=LOWER("ΟΔΥΣΣΕΥΣ ΑΣ")', 'οδυσσευς ας'],
        ['=LOWER("ΑΣ İ")', 'ας i'],
        ['=UPPER(D3)', 'STRAßE'],
        ['=PROPER(D2)', '  Two  Spaces  '],
        ['=PROPER(D3)', 'Straße'],
        ['=PROPER(D4)', 'Àéîõü'],
        ['=PROPER(D5)', 'A~*?B'],
        ['=PROPER(D10)', `${EMOJI}A`],
        ['=PROPER(B3)', 'True'],
        ['=PROPER(A5)', '1E+300'],
        ['=PROPER("o\'neil mc-donald 3rd x2y")', "O'Neil Mc-Donald 3Rd X2Y"],
        ['=PROPER("ǆ ß İ ı ŉ")', 'Ǆ ß I I ŉ'],
        ['=PROPER("ΟΔΥΣΣΕΥΣ ΑΣ")', 'Οδυσσευς Ας'],
        ['=PROPER("ﬁ ﬂ")', 'ﬁ ﬂ'],
        ['=PROPER("e"&UNICHAR(769)&"lise")', `E${String.fromCharCode(769)}lise`],
    ]);
    rows('TRIM', [
        ['=TRIM(D2)', 'two spaces'],
        ['=TRIM("  a   b  ")', 'a b'],
        ['=TRIM(" "&CHAR(9)&" a")', '\t a'],
        ['=TRIM(" a"&CHAR(160)&CHAR(160)&"b ")', `a${NBSP}${NBSP}b`],
        ['=TRIM(CHAR(10))', '\n'],
        ['=TRIM(12345)', '12345'],
    ]);
    rows('CLEAN', [
        ['=CLEAN(D2)', '  two  spaces  '],
        ['=CLEAN(CHAR(7)&"a"&CHAR(10)&"b"&CHAR(127)&CHAR(160))', `ab${String.fromCharCode(127)}${NBSP}`],
        ['=CLEAN("a"&CHAR(13)&"b"&CHAR(9))', 'ab'],
        ['=CLEAN(CHAR(128)&CHAR(129)&CHAR(133))', '€…'],
        ['=LEN(CLEAN(UNICHAR(8232)&UNICHAR(8203)&UNICHAR(65279)&"x"))', 4],
    ]);
});

describe('finding and replacing', () => {
    rows('FIND', [
        ['=FIND("o",D1)', 5],
        ['=FIND("o",D1,5)', 5],
        ['=FIND("o",D1,6)', 8],
        ['=FIND("o",D1,5.9)', 5],
        ['=FIND("o",D1,9)', VALUE],
        ['=FIND("O",D1)', VALUE],
        ['=FIND("o",D1,0.5)', VALUE],
        ['=FIND("o",D1,)', VALUE],
        ['=FIND("o",D1,TRUE)', 5],
        ['=FIND("",D1)', 1],
        ['=FIND("",D1,12)', 12],
        ['=FIND("",D1,13)', VALUE],
        ['=FIND("","")', 1],
        ['=FIND("","",2)', VALUE],
        ['=FIND("*",D5)', 3],
        ['=FIND("~*",D5)', 2],
        ['=FIND("a?b",D5)', VALUE],
        ['=FIND("ss",D3)', VALUE],
        ['=FIND("é",D4)', VALUE],
        ['=FIND(1,12345)', 1],
        ['=FIND("x",D6,300)', 300],
        ['=FIND("x",D6,301)', VALUE],
    ]);
    rows('SEARCH', [
        ['=SEARCH("O",D1)', 5],
        ['=SEARCH("o",D1,6)', 8],
        ['=SEARCH("o",D1,9)', VALUE],
        ['=SEARCH("o",D1,0.5)', VALUE],
        ['=SEARCH("",D1,11)', 11],
        ['=SEARCH("",D1,12)', VALUE],
        ['=SEARCH("","")', VALUE],
        ['=SEARCH("?",D5)', 1],
        ['=SEARCH("*",D5)', 1],
        ['=SEARCH("~*",D5)', 3],
        ['=SEARCH("~?",D5)', 4],
        ['=SEARCH("~~",D5)', 2],
        ['=SEARCH("~",D5)', 1],
        ['=SEARCH("a?b",D5)', VALUE],
        ['=SEARCH("a*b",D5)', 1],
        ['=SEARCH("a??b",D5)', VALUE],
        ['=SEARCH("a~*?b",D5)', VALUE],
        ['=SEARCH("~b","a~b")', 3],
        ['=SEARCH("a~","a~b")', 1],
        ['=SEARCH("~~b","a~b")', 2],
        ['=SEARCH("*c","abc")', 1],
        ['=SEARCH("b*","abc")', 2],
        ['=SEARCH("?c","abcabc")', 2],
        ['=SEARCH("b*a*d","abcabc")', VALUE],
        ['=SEARCH("*","")', VALUE],
        ['=SEARCH("ss",D3)', VALUE],
        ['=SEARCH("ß",D3)', 5],
        ['=SEARCH("é",D4)', 2],
        ['=SEARCH("x",D6,300)', 300],
        ['=SEARCH("x",D6,301)', VALUE],
    ]);
    rows('SUBSTITUTE', [
        ['=SUBSTITUTE(D1,"o","0")', 'Hell0 W0rld'],
        ['=SUBSTITUTE(D1,"o","0",2)', 'Hello W0rld'],
        ['=SUBSTITUTE(D1,"o","0",3)', 'Hello World'],
        ['=SUBSTITUTE(D1,"O","0")', 'Hello World'],
        ['=SUBSTITUTE(D1,"o",,1)', 'Hell World'],
        ['=SUBSTITUTE("banana","a","x",0)', VALUE],
        ['=SUBSTITUTE("banana","a","x",0.5)', VALUE],
        ['=SUBSTITUTE("banana","a","x",2.9)', 'banxna'],
        ['=SUBSTITUTE("banana","a","x",TRUE)', VALUE],
        ['=SUBSTITUTE("banana","a","x",B3)', VALUE],
        ['=SUBSTITUTE("banana","a","x",)', VALUE],
        ['=SUBSTITUTE("banana","a","x","2")', 'banxna'],
        ['=SUBSTITUTE("banana","a","x",1E+300)', VALUE],
        ['=SUBSTITUTE("banana","","x")', 'banana'],
        ['=SUBSTITUTE("banana","a","")', 'bnn'],
        ['=SUBSTITUTE("aaa","aa","b")', 'ba'],
        ['=SUBSTITUTE("aaaa","aa","b")', 'bb'],
        ['=SUBSTITUTE("aaaa","aa","b",2)', 'aba'],
        ['=SUBSTITUTE(D5,"*","-")', 'a~-?b'],
        ['=SUBSTITUTE(1234,2,9)', '1934'],
        ['=LEN(SUBSTITUTE(D6,"x","yyy"))', 900],
        ['=SUBSTITUTE(REPT("x",20000),"x","yy")', VALUE],
    ]);
    rows('REPT', [
        ['=REPT("ab",3)', 'ababab'],
        ['=REPT("ab",2.9)', 'abab'],
        ['=REPT("ab",0.5)', ''],
        ['=REPT("ab",-1)', VALUE],
        ['=LEN(REPT("a",32767))', 32767],
        ['=REPT("a",32768)', VALUE],
        ['=LEN(REPT("ab",16383.9))', 32766],
        ['=REPT("ab",16384)', VALUE],
        ['=REPT("x",1E+300)', VALUE],
        ['=REPT("",32768)', ''],
        ['=REPT(TRUE,2)', 'TRUETRUE'],
        ['=REPT(D6,110)', VALUE],
    ]);
    rows('EXACT', [
        ['=EXACT("a","A")', false],
        ['=EXACT(1,"1")', true],
        ['=EXACT(TRUE,"TRUE")', true],
        ['=EXACT(FALSE,0)', false],
        ['=EXACT(B1,"")', true],
        ['=EXACT(B1,B6)', true],
        ['=EXACT(0.1+0.2,0.3)', true],
        ['=EXACT(D3,"STRASSE")', false],
        ['=EXACT(D1,B4)', DIV0],
    ]);
});

describe('joining', () => {
    rows('TEXTJOIN', [
        ['=TEXTJOIN(",",TRUE,"a",B1:B3)', 'a,3,TRUE'],
        ['=TEXTJOIN(",",FALSE,"a",B1:B3)', 'a,,3,TRUE'],
        ['=TEXTJOIN(",",B1,"a",B1:B3)', 'a,,3,TRUE'],
        ['=TEXTJOIN(",",FALSE,"","")', ','],
        ['=TEXTJOIN(A1:A2,TRUE,"a",B1:B3)', 'a1.53-2.5TRUE'],
        ['=LEN(TEXTJOIN("|",FALSE,REPT("x",32767)))', 32767],
        ['=TEXTJOIN("|",FALSE,REPT("x",32766),"y")', CALC],
        ['=TEXTJOIN("|",TRUE,REPT("x",32767),"")', CALC],
        ['=LEN(TEXTJOIN("|",TRUE,REPT("x",32765),"","y"))', 32767],
        ['=LEN(TEXTJOIN(REPT("x",32000),FALSE,"a","b"))', 32002],
        ['=TEXTJOIN(REPT("x",32766),FALSE,"a","b")', CALC],
    ]);
    rows('CONCAT and CONCATENATE', [
        ['=CONCAT(A1:A2,B1:B3)', '1.5-2.53TRUE'],
        ['=LEN(CONCAT(REPT("x",32767),""))', 32767],
        ['=CONCAT(REPT("x",32767),"y")', CALC],
        ['=CONCATENATE(D1,D3)', 'Hello Worldstraße'],
        ['=LEN(CONCATENATE(REPT("x",32766),"y"))', 32767],
        ['=CONCATENATE(REPT("x",32767),"y")', VALUE],
        ['=CONCATENATE(REPT("x",32766),"yz")', VALUE],
    ]);
});

// A whole column is read as far as a column of it stores: the blank cells below are one run, joined as many blanks.
describe('joining whole columns', () => {
    const cells: Cells = { A1: 'a', A2: 'b', A3: 'c', B2: 'x', C1: '-', E1: 12, E2: '18' };
    test.each([
        ['=TEXTJOIN(",",TRUE,A:Q)', 'a,-,12,b,x,18,c'],
        ['=CONCAT(A:Q)', 'a-12bx18c'],
        ['=TEXTJOIN("",FALSE,A:Q)', 'a-12bx18c'],
        ['=TEXTJOIN(",",FALSE,A1:A6)', 'a,b,c,,,'],
        ['=TEXTJOIN(",",FALSE,A1:B4)', 'a,,b,x,c,,,'],
        ['=TEXTJOIN(",",FALSE,A:A)', CALC],
        ['=TEXTJOIN(C1:C5,FALSE,A1:A3,"d","e","f","g","h")', 'a-bcdef-gh'],
        ['=TEXTJOIN(C1:C5,FALSE,A1:A6,"z")', 'a-bc-z'],
        ['=TEXTJOIN({"","","-"},FALSE,"a",A4:A8,"z")', 'a--z'],
        ['=TEXTJOIN(C:C,TRUE,A:A,"z")', 'a-bcz'],
        ['=TEXTBEFORE("p-q",C:C)', ''],
        ['=GCD(E:E)', 6],
    ])('%s is %p', (formula, expected) => {
        expect(evaluate(formula, cells, 'Z1')).toBe(expected);
    });
    test('empty texts side by side are one entry, which a blank run below a range joins', () => {
        const texts = new Texts();
        for (const text of ['a', '', '', 'b', '']) Texts.add(texts, text, 1);
        Texts.add(texts, '', 1000);
        expect([texts.texts, texts.counts]).toEqual([
            ['a', '', 'b', ''],
            [1, 2, 1, 1001],
        ]);
    });
});

// Excel's own answers, batch 20 part C: the longest text counts UTF-16 units in Excel too, whatever LEN counts.
describe('the longest text is 32,767 UTF-16 units', () => {
    rows('an emoji takes two of them', [
        ['=ISTEXT(REPT(UNICHAR(128512),16383))', true],
        ['=REPT(UNICHAR(128512),16384)', VALUE],
        ['=ISTEXT(CONCAT(REPT("a",32765),UNICHAR(128512)))', true],
        ['=CONCAT(REPT("a",32766),UNICHAR(128512))', CALC],
        ['=TEXTJOIN("",TRUE,REPT("a",32766),UNICHAR(128512))', CALC],
        ['=ISTEXT(SUBSTITUTE(REPT("a",32766),"a",UNICHAR(128512),1))', true],
        ['=SUBSTITUTE(REPT("a",32767),"a",UNICHAR(128512),1)', VALUE],
    ]);
});

describe('characters and their codes', () => {
    rows('CHAR and CODE', [
        ['=CHAR(65.9)', 'A'],
        ['=CHAR(128)', '€'],
        ['=CODE(CHAR(129))', 129],
        ['=CHAR(136)', 'ˆ'],
        ['=CODE("ˆ")', 136],
        ['=CHAR(159)', 'Ÿ'],
        ['=CHAR(255.9)', 'ÿ'],
        ['=CHAR(256)', VALUE],
        ['=CHAR(0.5)', VALUE],
        ['=CHAR(FALSE)', VALUE],
        ['=CODE(D1)', 72],
        ['=CODE(TRUE)', 84],
        ['=CODE("€")', 128],
        ['=CODE("é")', 233],
        ['=CODE("Ā")', 63],
        ['=CODE(D10)', 63],
        ['=CODE(CHAR(141))', 141],
        ['=CODE("")', VALUE],
        ['=CODE(B1)', VALUE],
        ['=CODE(65)', 54],
    ]);
    rows('UNICHAR and UNICODE', [
        ['=UNICHAR(65.5)', 'A'],
        ['=UNICODE(UNICHAR(128))', 128],
        ['=UNICHAR(8364)', '€'],
        ['=UNICODE(UNICHAR(55295))', 55295],
        ['=UNICHAR(55296)', NA],
        ['=UNICHAR(55357)', NA],
        ['=UNICHAR(57343)', NA],
        ['=UNICODE(UNICHAR(57344))', 57344],
        ['=UNICHAR(65534)', NA],
        ['=UNICHAR(65535)', NA],
        ['=UNICODE(UNICHAR(64975))', 64975],
        ['=UNICHAR(64976)', NA],
        ['=UNICHAR(65007)', NA],
        ['=UNICODE(UNICHAR(65008))', 65008],
        ['=UNICHAR(128512)', EMOJI],
        ['=UNICHAR(1114111)', NA],
        ['=UNICHAR(1114112)', VALUE],
        ['=UNICHAR(0.5)', VALUE],
        ['=UNICHAR(FALSE)', VALUE],
        ['=UNICHAR(1E+300)', VALUE],
        ['=UNICODE(D10)', 128512],
        ['=UNICODE("€")', 8364],
        ['=UNICODE(CHAR(128))', 8364],
        ['=UNICODE(65)', 54],
        ['=UNICODE("")', VALUE],
    ]);
});

// CODE, UNICODE and REPT answer for a text of any length, as LEN and LEFT do, where Excel refuses a text longer
// than 255 characters. Excel's rows of batch 11 (L1 is 300 times a, L3 256 times, L4 300 typed) and of the family.
describe("a text past 255 characters, which differs from Excel by the owner's pick", () => {
    const LONG = { ...SHEET, L1: '=REPT("a",300)', L3: '=REPT("a",256)', L4: 'a'.repeat(300) };
    test.each([
        ['=CODE(L1)', VALUE, 97],
        ['=CODE(L3)', VALUE, 97],
        ['=UNICODE(L1)', VALUE, 97],
        ['=UNICODE(L3)', VALUE, 97],
        ['=REPT(L1,2)', VALUE, 'a'.repeat(600)],
        ['=LEN(REPT(L1,2))', VALUE, 600],
        ['=REPT(L3,1)', VALUE, 'a'.repeat(256)],
        ['=CODE(REPT("a",300))', VALUE, 97],
        ['=UNICODE(REPT("a",256))', VALUE, 97],
        ['=LEN(REPT(REPT("a",300),2))', VALUE, 600],
        ['=CHAR(CODE(L1))', VALUE, 'a'],
        ['=CODE(L4)', VALUE, 97],
        ['=UNICODE(L4)', VALUE, 97],
        ['=REPT(L4,2)', VALUE, 'a'.repeat(600)],
        ['=LEN(REPT(L4,2))', VALUE, 600],
        ['=REPT(REPT("x",256),2)', VALUE, 'x'.repeat(512)],
        ['=CODE(REPT("x",256))', VALUE, 120],
        ['=REPT(D6,109)', VALUE, 'x'.repeat(32700)],
        ['=CODE(D6)', VALUE, 120],
        ['=UNICODE(D6)', VALUE, 120],
    ])('%s is %p in Excel', (formula, excel, ours) => {
        expect([evaluate(formula, LONG), excel]).toEqual([ours, VALUE]);
    });
});

describe('numbers as text', () => {
    rows('TEXT', [
        ['=TEXT(1234.567,"0.00")', '1234.57'],
        ['=TEXT(1234.567,"#,##0")', '1,235'],
        ['=TEXT(-1234.567,"#,##0.00;(#,##0.00)")', '(1,234.57)'],
        ['=TEXT(0.5,"#")', '1'],
        ['=TEXT(0,"#")', ''],
        ['=TEXT(2.5,"0")', '3'],
        ['=TEXT(-0.5,"0")', '-1'],
        ['=TEXT(0,"0;(0);zero;@")', 'z1899ro'],
        ['=TEXT(1234.567,"abc")', 'a46c'],
        ['=TEXT(1234.567,"?/?")', '8642/7'],
        ['=TEXT(1234.567,"0.0E+00")', '1.2E+03'],
        ['=TEXT(1234.567,"General")', '1234.567'],
        ['=TEXT(1234.567,"@")', '1234.567'],
        ['=TEXT(123456789012345678,"0")', '123456789012345000'],
        ['=TEXT(1E+15,"0")', '1000000000000000'],
        ['=LEN(TEXT(1E+300,"0"))', 301],
        ['=TEXT(1234.567,"")', ''],
        ['=TEXT(-1234.567,"")', '-'],
        ['=TEXT(1234.567,)', ''],
        ['=TEXT(1234.567,B1)', ''],
        ['=TEXT(1234.567,TRUE)', VALUE],
        ['=TEXT(1234.567,0)', '1235'],
        ['=TEXT("abc","0.00")', 'abc'],
        ['=TEXT("abc","")', 'abc'],
        ['=TEXT(TRUE,"0.00")', 'TRUE'],
        ['=TEXT(B3,"yyyy-mm-dd")', 'TRUE'],
        ['=TEXT(B1,"0.00")', '0.00'],
        ['=TEXT(,"0.00")', '0.00'],
        ['=TEXT(B6,"0.00")', ''],
        ['=TEXT("12","0.00")', '12.00'],
        ['=TEXT("12","")', ''],
        ['=TEXT(D7,"0.0")', '1234.5'],
        ['=TEXT("2024-03-15","d mmm")', '15 Mar'],
        ['=TEXT("12:30","h:mm")', '12:30'],
        ['=TEXT(B4,"0")', DIV0],
        ['=TEXT("a","0;;;""t:""@")', 't:a'],
        ['=TEXT(TRUE,"0;;;""t:""@")', 'TRUE'],
        ['=TEXT("abc",TRUE)', 'abc'],
        ['=TEXT(0.285,"0%")', '29%'],
        ['=TEXT(PI(),"0.000000000000000000")', '3.141592653589790000'],
        ['=TEXT(1/3,"0.00000000000000000000")', '0.33333333333333300000'],
    ]);
    // The day line is Google's, by the owner's pick: day 0 is 30 December 1899, a negative number is an earlier day
    // and 1900 has no 29 February. Excel answers 1900-01-00 for 0, 1900-02-29 for 60 and #VALUE! below 0.
    rows('TEXT with a date format', [
        ['=TEXT(45000.75,"yyyy-mm-dd")', '2023-03-15'],
        ['=TEXT(45000.75,"dd/mm/yyyy hh:mm:ss")', '15/03/2023 18:00:00'],
        ['=TEXT(45000.75,"h:mm AM/PM")', '6:00 PM'],
        ['=TEXT(45000.75,"[h]:mm")', '1080018:00'],
        ['=TEXT(45000.75,"dddd mmmm")', 'Wednesday March'],
        ['=TEXT(0,"yyyy-mm-dd")', '1899-12-30'],
        ['=TEXT(1,"yyyy-mm-dd")', '1899-12-31'],
        ['=TEXT(60,"yyyy-mm-dd")', '1900-02-28'],
        ['=TEXT(61,"yyyy-mm-dd")', '1900-03-01'],
        ['=TEXT(-1,"yyyy-mm-dd")', '1899-12-29'],
        ['=TEXT(-141639,"yyyy-mm-dd")', '1512-03-15'],
        ['=TEXT(-0.25,"yyyy-mm-dd hh:mm")', '1899-12-29 18:00'],
        ['=TEXT(0,"dddd")', 'Saturday'],
        ['=TEXT(1,"dddd")', 'Sunday'],
        ['=TEXT(-6,"dddd")', 'Sunday'],
        ['=TEXT(-1234.567,"0;(0);zero;@")', '(1235)'],
    ]);
    // 15 March 1512 was a Friday, and -0.25 is the evening of Friday 29 December 1899.
    rows('TEXT with a weekday before day 0', [
        ['=TEXT(-7,"dddd")', 'Saturday'],
        ['=TEXT(-141639,"dddd")', 'Friday'],
        ['=TEXT(-0.25,"dddd")', 'Friday'],
    ]);
    rows('TEXT at midnight, from 1E+21, at a half and at half a second', [
        ['=TEXT(45000.999995,"yyyy-mm-dd hh:mm:ss")', '2023-03-16 00:00:00'],
        ['=DAY(45000.999995)', 16],
        ['=TEXT(1E+21,"0")', '1000000000000000000000'],
        ['=TEXT(1.005,"0.00")', '1.01'],
        ['=TEXT(74.945,"#,##0.00")', '74.95'],
        ['=TEXT(0.1*2.85,"0.00")', '0.29'],
        ['=TEXT(1/3000000,"0.0000000000")', '0.0000003333'],
        ['=TEXT(41787+(10*3600+32*60+11.5)/86400,"hh:mm:ss")', '10:32:12'],
    ]);
    rows('FIXED', [
        ['=FIXED(1234.567)', '1,234.57'],
        ['=FIXED(1234.567,,FALSE)', '1,234.57'],
        ['=FIXED(1234.567,2,)', '1,234.57'],
        ['=FIXED(1234.567,2,TRUE)', '1234.57'],
        ['=FIXED(1234.567,2,"3")', VALUE],
        ['=FIXED(1234.567,B1)', '1,235'],
        ['=FIXED(1234.567,-2,FALSE)', '1,200'],
        ['=FIXED(1234.567,-15)', '0'],
        ['=FIXED(1234.567,-128)', '0'],
        ['=FIXED(1234.567,-0.5,TRUE)', '1235'],
        ['=FIXED(1234.567,1.9,TRUE)', '1234.6'],
        ['=FIXED(1234.567,20,TRUE)', '1234.56700000000000000000'],
        ['=LEN(FIXED(1234.567,127,FALSE))', 133],
        ['=FIXED(1234.567,128)', VALUE],
        ['=FIXED(-1234.567,-2,TRUE)', '-1200'],
        ['=FIXED(0.5,0,TRUE)', '1'],
        ['=FIXED(1.005,2)', '1.01'],
        ['=FIXED(74.945,2)&" "&FIXED(260.405,2)&" "&DOLLAR(1.255)', '74.95 260.41 $1.26'],
        ['=FIXED(1E+15,2,TRUE)', '1000000000000000.00'],
        ['=FIXED(5E+20,0,TRUE)', '500000000000000000000'],
        ['=FIXED(5E+20,2,TRUE)', '500000000000000000000.00'],
        ['=FIXED(5E+20,-2,TRUE)', '500000000000000000000'],
        ['=FIXED(1E+21,0)', '1,000,000,000,000,000,000,000'],
        ['=FIXED(1E+21,0,TRUE)', '1000000000000000000000'],
        ['=FIXED(123456789012345678,1,TRUE)', '123456789012345000.0'],
        ['=FIXED(0.000001,2,TRUE)', '0.00'],
        ['=FIXED(0,-2,TRUE)', '0'],
        ['=FIXED(-0.001,2)', '0.00'],
        ['=FIXED(999.995,2)', '1,000.00'],
        ['=FIXED(0.05,1,TRUE)', '0.1'],
        ['=LEN(FIXED(1E+254,0,TRUE))', 255],
        ['=FIXED(1E+255,0,TRUE)', VALUE],
        ['=FIXED(1E+300,2,TRUE)', VALUE],
        ['=FIXED("abc",2)', VALUE],
    ]);
    rows('DOLLAR', [
        ['=DOLLAR(1234.567)', '$1,234.57'],
        ['=DOLLAR(1234.567,)', '$1,235'],
        ['=DOLLAR(-1234.567,2)', '($1,234.57)'],
        ['=DOLLAR(-1234.567,-2)', '($1,200)'],
        ['=DOLLAR(1234.567,-15)', '$0'],
        ['=LEN(DOLLAR(1234.567,127))', 134],
        ['=DOLLAR(1234.567,128)', VALUE],
        ['=DOLLAR(0.5,0)', '$1'],
        ['=DOLLAR(0)', '$0.00'],
        ['=DOLLAR(-0.001,2)', '($0.00)'],
        ['=DOLLAR(5E+20,0)', '$500,000,000,000,000,000,000'],
        ['=DOLLAR(5E+20,2)', '$500,000,000,000,000,000,000.00'],
        ['=DOLLAR(-1E+21,0)', '($1,000,000,000,000,000,000,000)'],
        ['=DOLLAR(123456789.987654321,0)', '$123,456,790'],
        ['=DOLLAR(1E+300,0)', VALUE],
        ['=DOLLAR(TRUE,2)', '$1.00'],
    ]);
    rows('NUMBERVALUE', [
        ['=NUMBERVALUE("1.5")', 1.5],
        ['=NUMBERVALUE("1,234.5")', 1234.5],
        ['=NUMBERVALUE("1.234,5",",",".")', 1234.5],
        ['=NUMBERVALUE("1 234,5",",")', 1234.5],
        ['=NUMBERVALUE("1,5",",")', 1.5],
        ['=NUMBERVALUE("1,5",".",",")', 15],
        ['=NUMBERVALUE("1,2,3",",")', VALUE],
        ['=NUMBERVALUE("1.5",".",".")', VALUE],
        ['=NUMBERVALUE("1.5","")', VALUE],
        ['=NUMBERVALUE("1.5",,",")', VALUE],
        ['=NUMBERVALUE("1.5",".",)', VALUE],
        ['=NUMBERVALUE("1,5",",.")', 1.5],
        ['=NUMBERVALUE("1x5","x")', 1.5],
        ['=NUMBERVALUE("1.5","x")', 1.5],
        ['=NUMBERVALUE("1.5",12.5,",")', VALUE],
        ['=NUMBERVALUE("1.5",".",12.5)', 0.5],
        ['=NUMBERVALUE("12%")', 0.12],
        ['=NUMBERVALUE("12%%")', 0.0012],
        ['=NUMBERVALUE("(5)")', -5],
        ['=NUMBERVALUE("5-")', VALUE],
        ['=NUMBERVALUE("--5")', VALUE],
        ['=NUMBERVALUE("+5")', 5],
        ['=NUMBERVALUE("$5")', 5],
        ['=NUMBERVALUE("5$")', VALUE],
        ['=NUMBERVALUE(".5")', 0.5],
        ['=NUMBERVALUE("5.")', 5],
        ['=NUMBERVALUE("1E3")', 1000],
        ['=NUMBERVALUE("1E+")', VALUE],
        ['=NUMBERVALUE("1e400")', VALUE],
        ['=NUMBERVALUE("0x1F")', VALUE],
        ['=NUMBERVALUE("1.5.5")', VALUE],
        ['=NUMBERVALUE("")', 0],
        ['=NUMBERVALUE(" ")', 0],
        ['=NUMBERVALUE(B1)', 0],
        ['=NUMBERVALUE("1 2"&CHAR(9)&"3"&CHAR(10))', 123],
        ['=NUMBERVALUE("3"&CHAR(160)&"000")', VALUE],
        ['=NUMBERVALUE("1,2,3",".",",")', 123],
        ['=NUMBERVALUE("1.000,5")', VALUE],
        ['=NUMBERVALUE("1,000.5,0")', VALUE],
        ['=NUMBERVALUE("1.5,5")', VALUE],
        ['=NUMBERVALUE("(-5)")', VALUE],
        ['=NUMBERVALUE("-$5")', -5],
        ['=NUMBERVALUE("%")', 0],
        ['=NUMBERVALUE("12:30")', 0.5208333333333334],
        ['=NUMBERVALUE("2024-03-15")', 45366],
        ['=NUMBERVALUE("3/15")', VALUE],
        ['=NUMBERVALUE("Mar 15")', VALUE],
        ['=NUMBERVALUE(TRUE)', VALUE],
        ['=NUMBERVALUE(12.5)', 12.5],
    ]);
});

describe('TEXTBEFORE and TEXTAFTER', () => {
    rows('TEXTBEFORE', [
        ['=TEXTBEFORE(D1," ")', 'Hello'],
        ['=TEXTBEFORE(D1," ",,0,0,"nf")', 'Hello'],
        ['=TEXTBEFORE(D1,"o",2)', 'Hello W'],
        ['=TEXTBEFORE(D1,"o",-2)', 'Hell'],
        ['=TEXTBEFORE(D1,"o",3)', NA],
        ['=TEXTBEFORE(D1,"o",3,0,0,"nf")', 'nf'],
        ['=TEXTBEFORE(D1,"o",3,0,1)', 'Hello World'],
        ['=TEXTBEFORE(D1," ",0)', VALUE],
        ['=TEXTBEFORE(D1," ",0.5)', VALUE],
        ['=TEXTBEFORE(D1," ",1.9)', 'Hello'],
        ['=TEXTBEFORE(D1," ",B1)', VALUE],
        ['=TEXTBEFORE(D1," ",32767)', VALUE],
        ['=TEXTBEFORE(D1,"Hello World")', ''],
        ['=TEXTBEFORE(D1,"Hello World",2)', VALUE],
        ['=TEXTBEFORE(D6,"x",-300)', ''],
        ['=TEXTBEFORE(D6,"x",-301)', VALUE],
        ['=TEXTBEFORE(D6,"xx",151)', NA],
        ['=TEXTBEFORE(D1,"O")', NA],
        ['=TEXTBEFORE(D1,"O",1,1)', 'Hell'],
        ['=TEXTBEFORE(D4,"é",1,1)', 'À'],
        ['=TEXTBEFORE(D3,"ss",1,1)', NA],
        ['=TEXTBEFORE(D1," ",1,2)', VALUE],
        ['=TEXTBEFORE(D1," ",1,-1)', VALUE],
        ['=TEXTBEFORE(D1," ",1,0,2)', VALUE],
        ['=TEXTBEFORE(D1," ",1,B1,B1)', 'Hello'],
        ['=TEXTBEFORE(D1,"")', ''],
        ['=TEXTBEFORE(D1,B1)', ''],
        ['=TEXTBEFORE(D1,"",-1)', 'Hello World'],
        ['=TEXTBEFORE(""," ")', NA],
        ['=TEXTBEFORE(B1," ",1,0,0,"nf")', VALUE],
        ['=TEXTBEFORE("","",1,0,0,"nf")', ''],
        ['=TEXTBEFORE(D1,{"x","o"})', 'Hell'],
        ['=TEXTBEFORE("a-b-c",{"b","-"})', 'a'],
        ['=TEXTBEFORE("abcabc",{"c","bc"},-1)', 'abcab'],
        ['=TEXTBEFORE("abcabc",{"bc","c"},-1)', 'abca'],
        ['=TEXTBEFORE(D1,B1:B6)', DIV0],
        ['=TEXTBEFORE(D5,"*")', 'a~'],
        ['=TEXTBEFORE(D2,"  ",2)', '  two'],
        ['=TEXTBEFORE(D2,"  ",-1)', '  two  spaces'],
        ['=TEXTBEFORE("a---b","--")', 'a'],
        ['=TEXTBEFORE("a---b","--",2)', NA],
        ['=TEXTBEFORE("a---b","--",-1)', 'a-'],
        ['=TEXTBEFORE("a-b-c","-",4,0,1)', NA],
        ['=TEXTBEFORE("a-b-c","-",-3,0,1)', ''],
        ['=TEXTBEFORE("a-b-c","-",-4,0,1)', NA],
        ['=TEXTBEFORE("aXbxc","x",-1,1)', 'aXb'],
        ['=TEXTBEFORE(1234.5,".")', '1234'],
        ['=TEXTBEFORE(D1,"x",1,0,0,5)', '5'],
        ['=TEXTBEFORE(D1,"x",1,0,0,B1)', ''],
        ['=TEXTBEFORE(D1,"x",1,0,0,D1)', 'Hello World'],
        ['=TEXTBEFORE(D1," ",1,0,B4,NA())', DIV0],
    ]);
    rows('TEXTAFTER', [
        ['=TEXTAFTER(D1," ")', 'World'],
        ['=TEXTAFTER(D1,"o",2)', 'rld'],
        ['=TEXTAFTER(D1,"o",-2)', ' World'],
        ['=TEXTAFTER(D1,"o",3)', NA],
        ['=TEXTAFTER(D1,"o",3,0,1)', ''],
        ['=TEXTAFTER(D1,"x",1,0,1)', ''],
        ['=TEXTAFTER(D1,"")', 'Hello World'],
        ['=TEXTAFTER(D1,"",-1)', ''],
        ['=TEXTAFTER(D1,"Hello World",2,0,1)', VALUE],
        ['=TEXTAFTER(D1,{" ","o"})', ' World'],
        ['=TEXTAFTER("abcabc",{"b","bc"})', 'cabc'],
        ['=TEXTAFTER("abcabc",{"bc","b"})', 'abc'],
        ['=TEXTAFTER(D2,"  ",3)', ''],
        ['=TEXTAFTER(D2,"  ",4)', NA],
        ['=TEXTAFTER("a---b","--")', '-b'],
        ['=TEXTAFTER("a---b","--",-1)', 'b'],
        ['=TEXTAFTER("a-b-c","-",-3,0,1)', 'a-b-c'],
        ['=TEXTAFTER("aXbxc","x",1,1)', 'bxc'],
        ['=TEXTAFTER(D6,"x",301)', VALUE],
        ['=TEXTAFTER(D1,"x",1,0,0,"nf")', 'nf'],
    ]);
});

// A typed decimal of up to 15 digits is written as that decimal rounded half away from zero, and past its digits
// come zeros. TEXT is not held to it: numfmt rounds a half down for some.
test('FIXED and DOLLAR write a typed decimal rounded half away from zero', () => {
    const random = seeded(1005);
    for (let run = 0; run < 1500; run += 1) {
        const decimals = Math.floor(random() * 8);
        const { typed, rounded, negative } = typedDecimal(random, decimals);
        const sign = negative && Number(rounded) !== 0 ? '-' : '';
        const more = Math.floor(random() * 12);
        const texts = `FIXED(${typed},${decimals},TRUE)&"|"&DOLLAR(${typed},${decimals})`;
        const longer = `FIXED(${rounded},${decimals + more},TRUE)`;
        const money = negative ? `($${grouped(rounded)})` : `$${grouped(rounded)}`;
        const padded = `${decimals === 0 && more > 0 ? `${rounded}.` : rounded}${'0'.repeat(more)}`;
        expect([typed, evaluate(`=${texts}&"|"&${longer}`, SHEET)]).toEqual([
            typed,
            `${sign}${rounded}|${money}|${padded}`,
        ]);
    }
});

test('an array where one value is asked gives one answer per element', () => {
    const joined = '=TEXTJOIN("|",TRUE,RIGHT(D1,{1,5}),FIND({"o","W"},D1),TEXTBEFORE(D1,"x",1,0,0,A1:A2))';
    expect(evaluate(joined, SHEET)).toBe('d|World|5|7|1.5|-2.5');
});
