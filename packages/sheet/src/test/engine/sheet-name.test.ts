import { describe, expect, test } from 'bun:test';
import { isSheetName } from '@workspace/lib/sheets';
import { findSheetByName, sheetFinder, sheetNameKey } from '../../engine/a1-notation';
import { legalSheetNames } from '../../engine/sheet-name';

describe('engine/sheet-name — legalSheetNames', () => {
    test('every name it gives follows the rule, a cut through a surrogate pair too', () => {
        const emoji = String.fromCodePoint(0x1f600);
        const names = legalSheetNames([
            'a:b',
            "'x'",
            '',
            ' ',
            "''",
            'x'.repeat(40),
            `${'y'.repeat(30)}${emoji}`,
            'a[b]/c',
        ]);
        expect(names.every(isSheetName)).toBe(true);
        expect(names[2]).toBe('Sheet3');
        expect(names[3]).toBe('Sheet4');
        expect(names[6]).toBe('y'.repeat(30));
    });

    test('a reserved name is numbered, and the first holding any other keeps it', () => {
        expect(legalSheetNames(['history', 'Data', 'DATA'], ['History'])).toEqual(['history (2)', 'Data', 'DATA (2)']);
    });
});

describe('engine/sheet-name — sheetNameKey', () => {
    test('a Greek name matches in any case, its final sigma too', () => {
        expect(sheetNameKey('ΟΔΟΣ')).toBe(sheetNameKey('οδοσ'));
        expect(sheetNameKey('ΟΔΟΣ')).toBe(sheetNameKey('οδος'));
    });

    test('ß matches no ss, as no character folds to two', () => {
        expect(sheetNameKey('Straße')).not.toBe(sheetNameKey('STRASSE'));
        expect(sheetNameKey('Straße')).toBe(sheetNameKey('STRAßE'));
    });
});

describe('engine/sheet-name — findSheetByName', () => {
    const sheets = [{ name: 'Data' }, { name: 'data' }];

    test('a name finds the sheet of exactly that name before one in another case', () => {
        expect(findSheetByName(sheets, 'data')).toBe(sheets[1]);
        expect(findSheetByName(sheets, 'Data')).toBe(sheets[0]);
        expect(findSheetByName(sheets, 'DATA')).toBe(sheets[0]);
        expect(findSheetByName(sheets, 'Other')).toBeUndefined();
    });

    test('a sheetFinder reads each name as findSheetByName does', () => {
        const workbook = [...sheets, { name: 'ΟΔΟΣ' }, { name: 'Straße' }];
        const findSheet = sheetFinder(workbook);
        for (const name of ['data', 'Data', 'DATA', 'οδος', 'STRAßE', 'STRASSE', 'Other']) {
            expect(findSheet(name)).toBe(findSheetByName(workbook, name));
        }
    });

    // A name no sheet holds is compared with each sheet's name, so it must not build the key of each.
    test('a name no sheet holds is missed among many sheets in a moment', () => {
        const many = Array.from({ length: 1000 }, (_, i) => ({ name: `Sheet number ${i}`.padEnd(31, '_') }));
        const started = performance.now();
        for (let i = 0; i < 10_000; i += 1) expect(findSheetByName(many, 'nosuch')).toBeUndefined();
        expect(performance.now() - started).toBeLessThan(1000);
    });
});
