import { describe, expect, test } from 'bun:test';
import { detectAbsolute, functionCopy, inlineNames } from '../../engine/formula-shift';

describe('engine/formula-shift — functionCopy single-cell refs', () => {
    test('shifts a relative ref down', () => {
        expect(functionCopy('=A1', 1, 0)).toBe('A2');
        expect(functionCopy('=A1', 5, 0)).toBe('A6');
    });

    test('shifts a relative ref right', () => {
        expect(functionCopy('=A1', 0, 1)).toBe('B1');
        expect(functionCopy('=A1', 0, 25)).toBe('Z1');
        expect(functionCopy('=A1', 0, 26)).toBe('AA1');
    });

    test('absolute refs do not shift', () => {
        expect(functionCopy('=$A$1', 1, 0)).toBe('$A$1');
        expect(functionCopy('=$A1', 0, 1)).toBe('$A1');
        expect(functionCopy('=A$1', 1, 0)).toBe('A$1');
    });

    test('shifting off the sheet produces #REF!', () => {
        expect(functionCopy('=A1', -1, 0)).toBe('#REF!');
        expect(functionCopy('=A1', 0, -1)).toBe('#REF!');
        expect(functionCopy('=B2', -5, 0)).toBe('#REF!');
    });

    test('a $-frozen axis never moves and never errors', () => {
        expect(functionCopy('=A$1', -1, 0)).toBe('A$1');
        expect(functionCopy('=$A1', 0, -1)).toBe('$A1');
        expect(functionCopy('=$A$1', -5, 0)).toBe('$A$1');
    });

    test('sheet-qualified refs keep the prefix when they do not error', () => {
        expect(functionCopy('=Sheet1!A2', -1, 0)).toBe('Sheet1!A1');
        expect(functionCopy('=Sheet1!A1', -1, 0)).toBe('#REF!');
    });

    test('sheet-qualified refs preserve the prefix', () => {
        expect(functionCopy('=Sheet1!A1', 1, 0)).toBe('Sheet1!A2');
        expect(functionCopy('=Sheet1!$A$1', 1, 0)).toBe('Sheet1!$A$1');
    });

    test('strips a single leading equals before processing', () => {
        expect(functionCopy('=A1', 1, 0)).toBe('A2');
        expect(functionCopy('A1', 1, 0)).toBe('A2');
    });
});

describe('engine/formula-shift — functionCopy ranges', () => {
    test('shifts a relative range', () => {
        expect(functionCopy('=A1:B3', 1, 0)).toBe('A2:B4');
        expect(functionCopy('=A1:B3', 0, 1)).toBe('B1:C3');
    });

    test('preserves $-anchored leg in mixed range', () => {
        expect(functionCopy('=$A1:B$3', 1, 0)).toBe('$A2:B$3');
    });

    test('column-only range shifts cols only', () => {
        expect(functionCopy('=A:C', 0, 1)).toBe('B:D');
        expect(functionCopy('=A:C', 1, 0)).toBe('A:C');
    });

    test('row-only range shifts rows only', () => {
        // Regression: this returned `#REF!` and `A1:A3` respectively before the
        // fix in formula-shift.ts. The original state-side `functionCopy` (from
        // formula-range.ts) used `columnCharToIndex` which returns NaN for empty
        // input — the check `Number.isNaN(col[0]) && Number.isNaN(col[1])` then
        // routed row-only ranges to the cols-missing branch. The engine port
        // switched to `columnLabelToIndex` (returns -1) without updating the
        // missing-axis detection.
        expect(functionCopy('=1:3', 1, 0)).toBe('2:4');
        expect(functionCopy('=1:3', 0, 1)).toBe('1:3');
    });

    test('range going negative produces #REF!', () => {
        expect(functionCopy('=A1:B3', -5, 0)).toBe('#REF!');
        expect(functionCopy('=A1:B3', 0, -5)).toBe('#REF!');
        expect(functionCopy('=1:3', -5, 0)).toBe('#REF!');
        expect(functionCopy('=B:C', 0, -5)).toBe('#REF!');
        expect(functionCopy('=A:C', 0, -1)).toBe('#REF!');
    });

    test('a range leg shifted off the sheet produces #REF!', () => {
        // Rows are 1-based here: row 1 shifted up by 1 lands on row 0, which does not exist.
        expect(functionCopy('=A1:A2', -1, 0)).toBe('#REF!');
        expect(functionCopy('=A1:B2', 0, -1)).toBe('#REF!');
        // A frozen leg stays put while the other one walks off.
        expect(functionCopy('=A$2:B3', -5, 0)).toBe('#REF!');
        expect(functionCopy('=$A1:$B2', 0, -5)).toBe('$A1:$B2');
    });

    test('shifts both axes at once, so legs that cross re-sort per axis', () => {
        expect(functionCopy('=SUM(A1:A$1)', 3, 1)).toBe('SUM(B$1:B4)');
        expect(functionCopy('=SUM(A1:$B$2)', 2, 3)).toBe('SUM($B$2:D3)');
        expect(functionCopy('=SUM(A1:$C$3)', 0, 3)).toBe('SUM($C1:D$3)');
        expect(functionCopy('=SUM($B$1:D3)', 0, -3)).toBe('SUM(A$1:$B3)');
    });

    test('a reversed range shifts as its sorted twin', () => {
        expect(functionCopy('=SUM(A$3:A1)', 1, 0)).toBe('SUM(A2:A$3)');
        expect(functionCopy('=B3:A1', 1, 1)).toBe('B2:C4');
        expect(functionCopy('=C:A', 0, 1)).toBe('B:D');
        expect(functionCopy('=3:1', 1, 0)).toBe('2:4');
    });

    test('a ref shifted past the last row or column of the grid is #REF!', () => {
        expect(functionCopy('=A1048575', 1, 0)).toBe('A1048576');
        expect(functionCopy('=A1048576', 1, 0)).toBe('#REF!');
        expect(functionCopy('=XFC1', 0, 1)).toBe('XFD1');
        expect(functionCopy('=XFD1', 0, 1)).toBe('#REF!');
        expect(functionCopy('=SUM(A1:A1048576)', 1, 0)).toBe('SUM(#REF!)');
        expect(functionCopy('=SUM(A1:A1048576)', 0, 1)).toBe('SUM(B1:B1048576)');
    });

    test('a shifted range is still a ref the next copy shifts', () => {
        expect(functionCopy(functionCopy('=SUM(A1:A$1)', 3, 1), 1, 0)).toBe('SUM(B$1:B5)');
    });

    test('a $ on a row-only leg keeps the row put', () => {
        expect(functionCopy('=SUM($1:$3)', 2, 0)).toBe('SUM($1:$3)');
        expect(functionCopy('=SUM($1:3)', 2, 0)).toBe('SUM($1:5)');
    });

    test('sheet-qualified range preserves prefix on row-only and col-only', () => {
        expect(functionCopy('=Sheet1!A1:B3', 1, 0)).toBe('Sheet1!A2:B4');
        expect(functionCopy('=Sheet1!1:3', 1, 0)).toBe('Sheet1!2:4');
        expect(functionCopy('=Sheet1!A:C', 0, 1)).toBe('Sheet1!B:D');
    });
});

describe('engine/formula-shift — functionCopy formulas', () => {
    test('shifts refs inside arithmetic', () => {
        expect(functionCopy('=A1+B1', 1, 0)).toBe('A2+B2');
        expect(functionCopy('=A1*2', 1, 0)).toBe('A2*2');
    });

    test('shifts refs inside function calls', () => {
        expect(functionCopy('=SUM(A1,B1,C1)', 1, 0)).toBe('SUM(A2,B2,C2)');
        expect(functionCopy('=SUM(A1:A3)', 1, 0)).toBe('SUM(A2:A4)');
        expect(functionCopy('=AND(A1>0, B1>0)', 1, 0)).toBe('AND(A2>0, B2>0)');
    });

    test('shifts row-only range inside SUM', () => {
        expect(functionCopy('=SUM(1:3)', 1, 0)).toBe('SUM(2:4)');
    });

    test('handles unary minus', () => {
        expect(functionCopy('=-A1', 1, 0)).toBe('-A2');
    });

    test('preserves quoted strings', () => {
        expect(functionCopy('=A1&"x"', 1, 0)).toBe('A2&"x"');
    });

    test('step=0 is a no-op', () => {
        expect(functionCopy('=A1+B1', 0, 0)).toBe('A1+B1');
        expect(functionCopy('=A1:B3', 0, 0)).toBe('A1:B3');
    });
});

// What an xlsx's shared formulas and a paste write: a copy reads as the original at its offset, or as #REF!.
describe('engine/formula-shift — functionCopy sheet names, intersections and chained ranges', () => {
    test('a quoted sheet name is kept as written, its commas, spaces, brackets and doubled quotes too', () => {
        expect(functionCopy("=SUM('Q1, 2023'!A1:A3)", 1, 1)).toBe("SUM('Q1, 2023'!B2:B4)");
        expect(functionCopy("='My (Sheet)'!A1+'a+b'!A1", 1, 1)).toBe("'My (Sheet)'!B2+'a+b'!B2");
        expect(functionCopy("='It''s, here'!A1", 1, 1)).toBe("'It''s, here'!B2");
    });

    test('spaces are kept, and an intersection shifts both its ranges', () => {
        expect(functionCopy('=IF(A1>0, 1, 0)', 1, 1)).toBe('IF(B2>0, 1, 0)');
        expect(functionCopy('=A1 B1', 1, 1)).toBe('B2 C2');
        expect(functionCopy('=SUM(A1:B2 B1:C3)', 1, 1)).toBe('SUM(B2:C3 C2:D4)');
        expect(functionCopy('=A1&" x, y "&B1', 1, 1)).toBe('B2&" x, y "&C2');
    });

    test('a chained range moves every leg, or is #REF! when one leaves the sheet', () => {
        expect(functionCopy('=A1:A2:A3', 1, 1)).toBe('B2:B3:B4');
        expect(functionCopy('=SUM(Sheet1!A1:A2:B3)', 1, 1)).toBe('SUM(Sheet1!B2:B3:C4)');
        expect(functionCopy('=A1:A2:A3', -1, 0)).toBe('#REF!');
    });

    test('a range that names its sheet on both legs keeps both names', () => {
        expect(functionCopy("='Sheet 1'!A1:'Sheet 1'!B2", 1, 1)).toBe("'Sheet 1'!B2:'Sheet 1'!C3");
        expect(functionCopy('=SUM(Data!A1:Data!A3)', 1, 0)).toBe('SUM(Data!A2:Data!A4)');
    });

    test("spaces around a range's colon are the range's; before a bracket they are an intersection, as in Excel", () => {
        expect(functionCopy('=SUM(A1 :B2)', 1, 1)).toBe('SUM(B2:C3)');
        expect(functionCopy('=SUM(A1: B2)', 1, 1)).toBe('SUM(B2:C3)');
        expect(functionCopy('=SUM(A1  :  B2)+C1', 1, 1)).toBe('SUM(B2:C3)+D2');
        expect(functionCopy('=A1 (B1:C2)', 1, 1)).toBe('B2 (C2:D3)');
        expect(functionCopy('=SUM(A1:B2 (B1:C3))', 1, 1)).toBe('SUM(B2:C3 (C2:D4))');
        expect(functionCopy('=LOG10 (A1)', 1, 1)).toBe('LOH11 (B2)');
        expect(functionCopy("='a!b'!A1", 1, 1)).toBe("'a!b'!B2");
        expect(functionCopy('=A1  B1', 1, 1)).toBe('B2  C2');
    });

    test('a 3D reference, a workbook reference and whole rows and columns still shift as before', () => {
        expect(functionCopy('=SUM(Sheet1:Sheet3!A1)', 1, 1)).toBe('SUM(Sheet1:Sheet3!B2)');
        expect(functionCopy('=[1]Sheet1!A1', 1, 1)).toBe('[1]Sheet1!B2');
        expect(functionCopy('=SUM(A:A)', 1, 1)).toBe('SUM(B:B)');
        expect(functionCopy('=SUM(1:1)', 1, 1)).toBe('SUM(2:2)');
    });
});

describe('engine/formula-shift — detectAbsolute', () => {
    test('detects no $ for plain ref', () => {
        expect(detectAbsolute('A1')).toEqual([false, false]);
    });

    test('detects $ for fully absolute', () => {
        expect(detectAbsolute('$A$1')).toEqual([true, true]);
    });

    test('detects $ for mixed', () => {
        expect(detectAbsolute('$A1')).toEqual([false, true]);
        expect(detectAbsolute('A$1')).toEqual([true, false]);
    });

    test('returns false for the missing-half slot in col-only or row-only refs', () => {
        // `A` (col-only) — no row, so the row-frozen slot must be false.
        expect(detectAbsolute('A')[0]).toBe(false);
        // `1` (row-only) — no col, so the col-frozen slot must be false.
        expect(detectAbsolute('1')[1]).toBe(false);
    });
});

describe('engine/formula-shift — a minus before a whole row', () => {
    test('keeps a negative number', () => {
        expect(functionCopy('=-1+A1*-2', 1, 0)).toBe('-1+A2*-2');
    });
});

describe('engine/formula-shift — functionCopy functions in a range and structured references', () => {
    // A range may end or start at a function returning a reference: its other leg is a ref like any.
    test('a function bordering a colon leaves the leg beside it a ref', () => {
        expect(functionCopy('SUM(A1:OFFSET(A1,1,0))', 1, 0)).toBe('SUM(A2:OFFSET(A2,1,0))');
        expect(functionCopy('SUM(B2:INDEX(B:B,ROW()))', 1, 0)).toBe('SUM(B3:INDEX(B:B,ROW()))');
        expect(functionCopy('INDEX(A:A,1):A5', 1, 0)).toBe('INDEX(A:A,1):A6');
        expect(functionCopy("SUM('My Sheet'!A1:INDEX('My Sheet'!A:A,3))", 1, 0)).toBe(
            "SUM('My Sheet'!A2:INDEX('My Sheet'!A:A,3))",
        );
    });

    // `'` escapes a structured reference's special character; it opens no sheet name there.
    test('a structured reference is no ref, and its escape quote opens no sheet name', () => {
        expect(functionCopy("Table1[[#This Row],[Item '#]]*B1", 1, 0)).toBe("Table1[[#This Row],[Item '#]]*B2");
        expect(functionCopy('Table1[[#This Row],[A1]]+A1', 1, 0)).toBe('Table1[[#This Row],[A1]]+A2');
        expect(functionCopy("Table1[a'[b]*B1", 1, 0)).toBe("Table1[a'[b]*B2");
        expect(functionCopy("Table1[[#This Row],[a']b]]*B1", 1, 0)).toBe("Table1[[#This Row],[a']b]]*B2");
    });
});

describe('engine/formula-shift — inlineNames', () => {
    const names: Record<string, string> = {
        rate: 'Inputs!$B$2',
        sales: "'Q 1'!$A$1:$A$9",
        sum: 'Data!$C$1:$C$3',
        rhoco2: 'Data!$L$5',
        dynamic: '(OFFSET(Data!$A$1,0,0,3,1))',
    };
    // The resolver sees each name as written and the sheet that qualifies it, unquoted.
    const seen: [string, string | undefined][] = [];
    const resolve = (name: string, sheet: string | undefined) => {
        seen.push([name, sheet]);
        return sheet === 'Local' && name === 'Rate' ? 'Local!$Z$1' : names[name.toLowerCase()];
    };

    test('a name in any argument, beside an operator or after a unary minus becomes its text', () => {
        expect(inlineNames('=SUM(Sales)*Rate', resolve)).toBe("=SUM('Q 1'!$A$1:$A$9)*Inputs!$B$2");
        expect(inlineNames('=IF(A1>Rate,-Rate,MAX(1,Rate))', resolve)).toBe(
            '=IF(A1>Inputs!$B$2,-Inputs!$B$2,MAX(1,Inputs!$B$2))',
        );
        expect(inlineNames('=Rate&" "&Rate', resolve)).toBe('=Inputs!$B$2&" "&Inputs!$B$2');
        expect(inlineNames('=SUM(Dynamic)', resolve)).toBe('=SUM((OFFSET(Data!$A$1,0,0,3,1)))');
    });

    test('a name qualified by its sheet reaches the resolver with that sheet, unquoted', () => {
        seen.length = 0;
        expect(inlineNames("=Local!Rate+'Local'!Rate", resolve)).toBe('=Local!$Z$1+Local!$Z$1');
        expect(seen).toEqual([
            ['Rate', 'Local'],
            ['Rate', 'Local'],
        ]);
    });

    // Excel tells a function from a name by the parenthesis after it.
    test('a function named as a name is called, and the name it shadows is still inlined', () => {
        expect(inlineNames('=SUM(Sum)', resolve)).toBe('=SUM(Data!$C$1:$C$3)');
    });

    test('a string, a structured reference, a ref, a number and an unknown name stay as written', () => {
        expect(inlineNames('="Rate"&Table1[Rate]&A1&2.5&Other', resolve)).toBe('="Rate"&Table1[Rate]&A1&2.5&Other');
    });

    // The walker reads RhoCO2 as a cell, but RHOCO is past Excel's last column, so Excel reads a name.
    test('a name that looks like a cell past the grid is a name', () => {
        expect(inlineNames('=RhoCO2*2', resolve)).toBe('=Data!$L$5*2');
    });

    // The walker drops the spaces around a range's colon, which a formula without a name keeps.
    test('a formula without a name comes back as written, its spaces included', () => {
        const formula = '= SUM( A1 : B2 ) ';
        expect(inlineNames(formula, resolve)).toBe(formula);
        expect(inlineNames('Rate', resolve)).toBe('Inputs!$B$2');
    });
});
