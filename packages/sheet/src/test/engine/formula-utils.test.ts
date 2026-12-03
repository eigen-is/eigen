import { describe, expect, test } from 'bun:test';
import { findSheetByName } from '@workspace/formula/text';
import { formulaOperators, iscelldata, LAST_COLUMN, LAST_ROW, resolveCellRange } from '../../engine/formula-utils';

// ─── formulaOperators ───────────────────────────────────────────────────────

describe('engine/formula-utils — formulaOperators', () => {
    test("holds Excel's operators and nothing else", () => {
        expect([...formulaOperators].sort()).toEqual(
            ['<>', '<=', '>=', '=', '+', '-', '>', '<', '/', '*', '%', '&', '^'].sort(),
        );
    });

    test("leaves out JavaScript's == and !=, which Excel has no operator for", () => {
        expect(formulaOperators.has('==')).toBe(false);
        expect(formulaOperators.has('!=')).toBe(false);
    });
});

// ─── iscelldata ─────────────────────────────────────────────────────────────

describe('engine/formula-utils — iscelldata', () => {
    test('recognizes simple cell reference A1', () => {
        expect(iscelldata('A1')).toBe(true);
    });

    test('recognizes multi-letter column Z99', () => {
        expect(iscelldata('Z99')).toBe(true);
    });

    test('recognizes absolute column $A1', () => {
        expect(iscelldata('$A1')).toBe(true);
    });

    test('recognizes absolute row A$1', () => {
        expect(iscelldata('A$1')).toBe(true);
    });

    test('recognizes fully absolute $A$1', () => {
        expect(iscelldata('$A$1')).toBe(true);
    });

    test('recognizes multi-letter column AA100', () => {
        expect(iscelldata('AA100')).toBe(true);
    });

    test('recognizes range A1:B3', () => {
        expect(iscelldata('A1:B3')).toBe(true);
    });

    test('recognizes column-only range A:C', () => {
        expect(iscelldata('A:C')).toBe(true);
    });

    test('recognizes range with absolute refs $A$1:$B$3', () => {
        expect(iscelldata('$A$1:$B$3')).toBe(true);
    });

    test('recognizes row-only range 1:3', () => {
        expect(iscelldata('1:3')).toBe(true);
    });

    test('recognizes absolute row-only range $1:$3', () => {
        expect(iscelldata('$1:$3')).toBe(true);
    });

    test('recognizes sheet-qualified reference Sheet1!A1', () => {
        expect(iscelldata('Sheet1!A1')).toBe(true);
    });

    test('recognizes sheet-qualified range Sheet1!A1:B3', () => {
        expect(iscelldata('Sheet1!A1:B3')).toBe(true);
    });

    test('a quoted sheet name may hold a `!`', () => {
        expect(iscelldata("'a!b'!A1")).toBe(true);
        expect(iscelldata("'a!b'!Name")).toBe(false);
    });

    test('rejects plain text', () => {
        expect(iscelldata('hello')).toBe(false);
    });

    test('rejects empty string', () => {
        expect(iscelldata('')).toBe(false);
    });

    // Excel reads a reversed range as its sorted twin, so it is a ref the shifters must see.
    test('accepts reversed ranges', () => {
        expect(iscelldata('B1:A1')).toBe(true);
        expect(iscelldata('A3:A1')).toBe(true);
        expect(iscelldata('A$3:A1')).toBe(true);
        expect(iscelldata('C:A')).toBe(true);
        expect(iscelldata('3:1')).toBe(true);
    });

    test('rejects number-only string', () => {
        expect(iscelldata('123')).toBe(false);
    });

    test('reads a sheet name as a formula reads it: bare in any script or with a dot, quoted otherwise', () => {
        expect(iscelldata('Лист1!A1:B2')).toBe(true);
        expect(iscelldata('日本!$A$1')).toBe(true);
        expect(iscelldata('Sales.2024!A:A')).toBe(true);
        expect(iscelldata("'It''s'!1:3")).toBe(true);
        expect(iscelldata('My sheet!A1')).toBe(false);
        expect(iscelldata('Data!A1:data!B2')).toBe(true);
        expect(iscelldata('Sheet1!A1:Sheet2!B2')).toBe(false);
    });

    test('rejects what a formula reads as no reference on one sheet', () => {
        for (const text of ['=A1', ' A1', 'A1 ', 'ZZZZ1', 'A0', 'A1048577', 'Sheet1:Sheet2!A1', '[1]Sheet1!A1']) {
            expect(iscelldata(text)).toBe(false);
        }
    });
});

describe('engine/formula-utils — resolveCellRange', () => {
    const sheets = [
        { id: 's1', name: 'Main' },
        { id: 's2', name: 'Лист1' },
    ];
    const resolve = (text: string) => resolveCellRange((name) => findSheetByName(sheets, name), text, 's1');

    test('a range on the formula sheet, reversed, a whole column and a whole row', () => {
        expect(resolve('B3:A1')).toEqual({ row: [0, 2], column: [0, 1], sheetId: 's1' });
        expect(resolve('C:A')).toEqual({ row: [0, LAST_ROW], column: [0, 2], sheetId: 's1' });
        expect(resolve('$2:$4')).toEqual({ row: [1, 3], column: [0, LAST_COLUMN], sheetId: 's1' });
    });

    test('a sheet named bare or quoted, in any letter case; a missing sheet reads as none', () => {
        expect(resolve('лист1!B2')).toEqual({ row: [1, 1], column: [1, 1], sheetId: 's2' });
        expect(resolve("'Лист1'!A1:'Лист1'!B2")).toEqual({ row: [0, 1], column: [0, 1], sheetId: 's2' });
        expect(resolve('Gone!A1')).toBeNull();
        expect(resolve('A1:Лист1!B2')).toBeNull();
    });
});

// ─── checkBracketNum ────────────────────────────────────────────────────────
