import { describe, expect, test } from 'bun:test';
import { MAX_STORED_LENGTH } from '@workspace/formula/text';
import { costRatio } from '@workspace/lib/test/cost-ratio';
import { lossCounter } from '../../../lib/document/transform/protocol';
import type { DefinedName } from '../../../lib/import/sheets/names';
import { nameInliner } from '../../../lib/import/sheets/names';

// A workbook's defined names inlined into the formulas that use them, on the sheet each formula sits on.

function inliner(names: DefinedName[]) {
    const losses = lossCounter();
    let walked = 0;
    const charge = (chars: number) => {
        walked += chars;
    };
    const inlineOn = nameInliner(names, losses.lost, charge);
    return {
        inline: (formula: string, sheet: string) => inlineOn(sheet)(formula),
        warnings: () => losses.warnings(),
        walked: () => walked,
    };
}

describe('a defined name', () => {
    test('becomes the range it names, in any case it is written in', () => {
        const { inline, warnings } = inliner([{ name: 'Sales', text: "'Q 1'!$A$1:$A$9" }]);
        expect(inline('=SUM(Sales)+sales', 'Data')).toBe("=SUM('Q 1'!$A$1:$A$9)+'Q 1'!$A$1:$A$9");
        expect(warnings()).toEqual([]);
    });

    test("a sheet's own name wins over the workbook's on that sheet only, and a qualified one is that sheet's", () => {
        const { inline } = inliner([
            { name: 'Rate', text: 'Inputs!$B$2' },
            { name: 'RATE', sheet: 'Local', text: 'Local!$Z$1' },
            { name: 'Tax', sheet: 'My Sheet', text: '0.2' },
        ]);
        expect(inline('=Rate', 'local')).toBe('=Local!$Z$1');
        expect(inline('=Rate', 'Data')).toBe('=Inputs!$B$2');
        expect(inline('=Local!Rate+Data!Rate', 'Data')).toBe('=Local!$Z$1+Data!Rate');
        expect(inline("='My Sheet'!Tax*2", 'Data')).toBe('=0.2*2');
    });

    test('naming another name is inlined through it; a formula is inlined in parentheses, a constant as itself', () => {
        const { inline } = inliner([
            { name: 'Total', text: 'SUM(Sales)*Rate' },
            { name: 'Sales', text: 'Data!$A$1:$A$3' },
            { name: 'Rate', text: '0.2' },
            { name: 'Label', text: '"VAT"' },
        ]);
        expect(inline('=Total-1', 'Data')).toBe('=(SUM(Data!$A$1:$A$3)*0.2)-1');
        expect(inline('=Label&Rate', 'Data')).toBe('="VAT"&0.2');
    });

    test('pointing at a deleted range is #REF!, as Excel shows it', () => {
        const { inline, warnings } = inliner([{ name: 'Gone', text: 'Data!#REF!' }]);
        expect(inline('=Gone*2', 'Data')).toBe('=#REF!*2');
        expect(warnings()).toEqual([]);
    });

    // Each stays as written, and counts once however many formulas use it.
    test('in another workbook, over several areas, relative or in a cycle stays, counted once', () => {
        const { inline, warnings } = inliner([
            { name: 'External', text: '[1]Prices!$A$1' },
            { name: 'Areas', text: 'Data!$A$1,Data!$C$1' },
            { name: 'Here', text: 'Data!A1' },
            { name: 'Ping', text: 'Pong+1' },
            { name: 'Pong', text: 'Ping+1' },
        ]);
        for (const formula of ['=External+1', '=SUM(Areas)', '=Here', '=Ping', '=External'])
            expect(inline(formula, 'Data')).toBe(formula);
        expect(warnings()).toEqual([{ code: 'names-dropped', count: 4 }]);
    });

    test('that makes the formula longer than Excel allows stays, counted', () => {
        const { inline, warnings } = inliner([{ name: 'Long', text: `"${'x'.repeat(MAX_STORED_LENGTH / 2)}"` }]);
        expect(inline('=Long&Long&Long', 'Data')).toBe('=Long&Long&Long');
        expect(warnings()).toEqual([{ code: 'names-dropped', count: 1 }]);
    });

    // JavaScript lower-cases a dotted capital I to an i and a combining dot, two characters.
    test('is found in the lower case Excel compares it in, a dotted capital I too', () => {
        const { inline } = inliner([{ name: 'İndex', text: '0.2' }]);
        expect(inline('=İNDEX*2', 'Data')).toBe('=0.2*2');
    });

    test('nobody defined stays as written, uncounted', () => {
        const { inline, warnings } = inliner([{ name: 'Rate', text: '0.2' }]);
        expect(inline('=Unknown*2', 'Data')).toBe('=Unknown*2');
        expect(warnings()).toEqual([]);
    });

    // The formula's reader reads them, in a name's text as in the cell's own.
    test("keeps Excel's prefixes on the functions in its own text", () => {
        const { inline } = inliner([{ name: 'Distinct', text: '_xlfn.UNIQUE(Data!$A$1:$A$9)' }]);
        expect(inline('=SUM(Distinct)', 'Data')).toBe('=SUM((_xlfn.UNIQUE(Data!$A$1:$A$9)))');
    });
});

describe('a name in a formula', () => {
    const { inline } = inliner([
        { name: 'Rate', text: 'Inputs!$B$2' },
        { name: 'Sum', text: 'Data!$C$1:$C$3' },
        { name: 'RhoCO2', text: 'Data!$L$5' },
        { name: 'Prices', text: '0.5' },
        { name: 'Rate', sheet: 'Prices', text: '0.9' },
        { name: 'Double', text: 'Data!$A$1*2' },
    ]);

    test('beside an operator, after a unary minus or in any argument becomes its text', () => {
        expect(inline('=IF(A1>Rate,-Rate,MAX(1,Rate))', 'Data')).toBe(
            '=IF(A1>Inputs!$B$2,-Inputs!$B$2,MAX(1,Inputs!$B$2))',
        );
    });

    // Excel tells a function from a name by the parenthesis after it.
    test('named as a function is called, and the name it shadows is still inlined', () => {
        expect(inline('=SUM(Sum)+SUM (Sum)', 'Data')).toBe('=SUM(Data!$C$1:$C$3)+SUM (Data!$C$1:$C$3)');
    });

    test('in a string, a structured reference, a sheet prefix or another workbook stays as written', () => {
        const formula = '="Rate"&Table1[Rate]&Rate!A1&Prices!Rate2&[1]Prices!Rate&[1]!Rate&Rate[x]';
        expect(inline(formula, 'Data')).toBe(formula);
        expect(inline('=Prices!Rate', 'Data')).toBe('=0.9');
    });

    test('naming a formula that starts with a reference is put in parentheses', () => {
        expect(inline('=Double+1', 'Data')).toBe('=(Data!$A$1*2)+1');
    });

    // RHOCO is past Excel's last column, so Excel reads a name.
    test('shaped like a cell past the grid is a name', () => {
        expect(inline('=RhoCO2*2', 'Data')).toBe('=Data!$L$5*2');
    });

    test('is replaced alone, every space around it kept', () => {
        expect(inline('= SUM( A1 : B2 ) + Rate ', 'Data')).toBe('= SUM( A1 : B2 ) + Inputs!$B$2 ');
    });
});

describe('the walk over a formula', () => {
    test('is charged for a formula that names one, and for the name it inlines', () => {
        const { inline, walked } = inliner([{ name: 'Rate', text: '0.2' }]);
        inline('=A1*Rate', 'Data');
        expect(walked()).toBe('=A1*Rate'.length + '0.2'.length);
    });

    test('is skipped, uncharged, for a formula that only spells a name inside a longer word', () => {
        const { inline, walked } = inliner([{ name: 'Sales', text: 'Data!$A$1:$A$9' }]);
        for (const formula of ['=SalesTax+Sale', '=Data!Sales2*A1', `=${Array(1_000).fill('A1+Sum').join('+')}`])
            expect(inline(formula, 'Data')).toBe(formula);
        expect(walked()).toBe(0);
    });

    // One search over every name's spelling took 27 s a formula here, and 40,000 names were too many for it.
    test('of a workbook of 20,000 names is taken only by the formulas that use one', () => {
        const names = Array.from({ length: 20_000 }, (_, i) => ({
            name: `N${Bun.hash(String(i)).toString(36)}${i}`.padEnd(30, 'x'),
            text: '0.2',
        }));
        const { inline, walked } = inliner(names);
        const plain = `=${Array(1_000).fill('A1+Sum').join('+')}`;
        for (let i = 0; i < 300; i++) expect(inline(plain, 'Data')).toBe(plain);
        expect(walked()).toBe(0);
        const using = `${plain}+${names[19_999].name}`;
        expect(inline(using, 'Data')).toBe(`${plain}+0.2`);
        expect(walked()).toBe(using.length + '0.2'.length);
    });

    // About 1, and over 20 when each name a formula uses makes the key of its sheet anew.
    test('costs the same on a sheet with a name as long as a file', async () => {
        const formula = `=${Array(1_600).fill('Rate').join('+')}`;
        const onSheet = (sheet: string) => ({
            run: () => {
                const inline = nameInliner([{ name: 'Rate', text: '0.2' }], lossCounter().lost, () => {})(sheet);
                for (let i = 0; i < 40; i++) inline(formula);
            },
        });
        expect(await costRatio(onSheet('x'.repeat(100_000)), onSheet('x'))).toBeLessThan(7);
    });
});
