import { describe, expect, test } from 'bun:test';
import {
    MAX_STORED_LENGTH,
    parseA1,
    parseStored,
    parseXlsx,
    printStored,
    sheetFinder,
    storedKey,
    storedText,
    typedText,
} from '../../text';
import { ShapeTable } from '../../text/shapes';
import { at, dice, findSheet, keyOf, NO_SHEET, sheetName } from './support';

// A sheet whose id is as long as the ids a workbook gives, so a!A1 is twelve times as long stored as typed.
const wide = sheetFinder([
    { id: '0b9f6c1e-6a4d-4c1b-9a53-3f1f0c9d2e77', name: 'a' },
    { id: 'k3', name: 'b' },
]);
const LAST = [1048575, 16383] as const;

function crossed(typed: string, host = 'B2'): { stored: string; shown: string; parsed: boolean } {
    const stored = storedText(typed, ...at(host), findSheet);
    if (typeof stored !== 'string') throw new Error(stored.reason);
    const table = new ShapeTable();
    const shape = table.shape(table.intern(stored, NO_SHEET));
    return { stored, shown: typedText(shape, ...at(host), sheetName), parsed: shape.tree !== null };
}

describe('typed text and stored text', () => {
    test.each([
        ['=A1+1', '=R[-1]C[-1]+1', '=A1+1'],
        ['=sum( Sheet2!$A:$A )', '=SUM( [s2]!C1:C1 )', '=SUM( Sheet2!$A:$A )'],
        ['=RC', '=rc', '=rc'],
    ])('a formula that parses is stored as its shape: %s', (typed, stored, shown) => {
        expect(crossed(typed)).toEqual({ stored, shown, parsed: true });
    });

    test.each([
        '=R[1]C[1]',
        '=R[1]C',
        '=R[-1]C[2]:RC',
        '=SUM(1,',
        '=1+',
        '=',
        '= ',
        '==1',
        '===',
        '=#FOO!',
        '=A1:Sheet2!B2',
    ])('text that does not parse is stored behind a second =, and shows as typed: %p', (typed) => {
        expect('reason' in parseA1(typed, ...at('B2'), findSheet)).toBe(true);
        expect(crossed(typed)).toEqual({ stored: `=${typed}`, shown: typed, parsed: false });
    });

    test('marked text is refused by both grammars, whatever follows the mark', () => {
        for (const text of ['==1', '==RC', '==R[1]C[1]', '==', '== 1', '==SUM(RC)']) {
            expect(parseStored(text)).toEqual({ reason: 'syntax', at: 1 });
            expect(parseA1(text, 0, 0, findSheet)).toEqual({ reason: 'syntax', at: 1 });
        }
    });

    test('stored text that fails without a mark shows as it is', () => {
        const table = new ShapeTable();
        const shape = table.shape(table.intern('=SUM(1,', NO_SHEET));
        expect(typedText(shape, 0, 0, sheetName)).toBe('=SUM(1,');
    });

    test('a formula whose stored text would pass the bound is refused, at the host where it would', () => {
        const typed = `=${'a!A1+'.repeat(150)}1`;
        expect(typed).toHaveLength(752);
        const near = keyOf(typed, 0, 0, wide);
        expect(near).toHaveLength(150 * 42 + 2);
        expect(printStored(readBack(near))).toBe(near);
        // Far down the grid each a!A1 is two long offsets as well, 60 characters stored.
        expect(storedText(typed, ...LAST, wide)).toEqual({ reason: 'too-long', at: 0 });
    });

    test('a formula of a file whose stored text would pass the bound is refused as too long', () => {
        const text = `${'a!A1+'.repeat(150)}1`;
        const tree = parseXlsx(text, ...LAST, wide);
        if ('reason' in tree) throw new Error(tree.reason);
        expect(storedKey(tree)).toEqual({ reason: 'too-long', at: 0 });
        const near = parseXlsx(text, 0, 0, wide);
        if ('reason' in near) throw new Error(near.reason);
        expect(storedKey(near)).toBe(keyOf(`=${text}`, 0, 0, wide));
    });

    test('the longest stored text is stored, and one character more is not', () => {
        const terms = (MAX_STORED_LENGTH - 2) / 2;
        const longest = `=${'1+'.repeat(terms)}1`;
        expect(keyOf(longest, 0, 0, wide)).toBe(longest);
        // 1.0 is stored as 1, and A1 at B2 as R[-1]C[-1]: the bound is on what is stored, either way.
        expect(keyOf(`=${'1+'.repeat(terms)}1.0`, 0, 0, wide)).toBe(longest);
        const longer = `=${'1+'.repeat(terms - 1)}A1`;
        expect(longer).toHaveLength(MAX_STORED_LENGTH - 1);
        expect(keyOf(longer, 0, 0, wide)).toBe(`=${'1+'.repeat(terms - 1)}RC`);
        expect(storedText(longer, 1, 1, wide)).toEqual({ reason: 'too-long', at: 0 });
    });

    test('law: near the bound a typed formula is refused, or its stored text reads back as itself', () => {
        const { random, pick } = dice(20261113);
        const terms = ['a!A1', 'a!$B$2:C3', 'b!XFD1048576', 'A1', '$C$7', ' 1.50', '"x"', 'SUM(a!A:A, 2)', 'a!Rate'];
        let refused = 0;
        let stored = 0;
        for (let run = 0; run < 60; run += 1) {
            const [row, column] = pick([[0, 0], LAST, [500000, 8000]] as const);
            const target = MAX_STORED_LENGTH + Math.floor(random() * 400) - 200;
            const few = pick([terms, terms.slice(0, 1), terms.slice(0, 3), terms.slice(3)]);
            let typed = '=1';
            for (let length = 2; length < target; ) {
                const term = pick(few);
                typed += `+${term}`;
                length += keyOf(`=${term}`, row, column, wide).length;
            }
            const key = storedText(typed, row, column, wide);
            const tree = parseA1(typed, row, column, wide);
            if ('reason' in tree) throw new Error(tree.reason);
            if (typeof key !== 'string') {
                refused += 1;
                expect(printStored(tree).length).toBeGreaterThan(MAX_STORED_LENGTH);
                continue;
            }
            stored += 1;
            expect(key.length).toBeLessThanOrEqual(MAX_STORED_LENGTH);
            expect(printStored(readBack(key))).toBe(key);
        }
        expect(refused).toBeGreaterThan(10);
        expect(stored).toBeGreaterThan(10);
    });
});

describe('a formula holds at most 8,192 characters as it is stored', () => {
    test('a key of 8,192 characters is stored and read back, and one of 8,193 is too long', () => {
        expect(MAX_STORED_LENGTH).toBe(8192);
        const longest = `=${'1+'.repeat(4095)}1`;
        expect(longest).toHaveLength(8192);
        expect(storedText(longest, 0, 0, wide)).toBe(longest);
        expect(printStored(readBack(longest))).toBe(longest);
        expect(storedText(`${longest}2`, 0, 0, wide)).toEqual({ reason: 'too-long', at: 0 });
        expect(parseStored(`${longest}2`)).toEqual({ reason: 'too-long', at: MAX_STORED_LENGTH });
    });

    test('the bound counts the key, not the typed text, either way', () => {
        // 1.000… is stored as 1, so a typed text past the bound can store well inside it.
        expect(storedText(`=1.${'0'.repeat(9000)}+A1`, 1, 1, wide)).toBe('=1+R[-1]C[-1]');
        // a!A1 stores the sheet's id: 400 terms typed in 2,002 characters would store 16,802.
        const crossed = `=${'a!A1+'.repeat(400)}1`;
        expect(crossed).toHaveLength(2002);
        expect(storedText(crossed, 0, 0, wide)).toEqual({ reason: 'too-long', at: 0 });
        expect(storedText(`=${'a!A1+'.repeat(195)}1`, 0, 0, wide)).toHaveLength(8192);
    });

    test('text that does not parse is kept behind its mark only while the kept text fits', () => {
        const broken = `=${'1+'.repeat(4095)}`;
        expect(broken).toHaveLength(8191);
        expect(storedText(broken, 0, 0, wide)).toBe(`=${broken}`);
        expect(storedText(`${broken}+`, 0, 0, wide)).toEqual({ reason: 'too-long', at: 0 });
    });
});

function readBack(stored: string) {
    const tree = parseStored(stored);
    if ('reason' in tree) throw new Error(`${stored.length} characters do not read back: ${tree.reason}`);
    return tree;
}
