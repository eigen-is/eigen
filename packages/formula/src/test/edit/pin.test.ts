import { describe, expect, test } from 'bun:test';
import { pinReferences, printA1, printStored } from '../../text';
import { reread, sheetName, tree } from './support';

describe('pinReferences', () => {
    test.each([
        ['a cell', '=F1', '=$F$1', '=R1C6'],
        ['a cell on another sheet', '=Sheet2!B34', '=Sheet2!$B$34', '=[s2]!R34C2'],
        ['a cell pinned on one axis', '=$F1+F$1', '=$F$1+$F$1', '=R1C6+R1C6'],
        [
            'a range and a range half pinned',
            '=SUM(A1:B2,$A1:B$2)',
            '=SUM($A$1:$B$2,$A$1:$B$2)',
            '=SUM(R1C1:R2C2,R1C1:R2C2)',
        ],
        ['whole columns and rows', '=SUM(A:B,2:3)', '=SUM($A:$B,$2:$3)', '=SUM(C1:C2,R2:R3)'],
    ])('makes %s absolute', (_name, typed, shown, stored) => {
        const pinned = pinReferences(tree(typed, 'A1'));
        expect(printA1(pinned, 0, 0, sheetName)).toBe(shown);
        expect(reread(pinned)).toEqual(pinned);
        expect(printStored(pinned)).toBe(stored);
    });

    test('leaves a tree with nothing to pin the same object', () => {
        const before = tree('=MAX($A$1:$B$2,$C:$C,5)&"A1"', 'A1');
        expect(pinReferences(before)).toBe(before);
    });
});
