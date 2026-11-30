import { describe, expect, test } from 'bun:test';
import { findSheetByName, sheetFinder, sheetNameKey } from '../../engine/a1-notation';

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
