import { describe, expect, test } from 'bun:test';
import { bindSheet, printA1, printStored, repointSheet } from '../../text';
import { ShapeTable } from '../../text/shapes';
import { sheetName, tree } from './support';

describe('bindSheet', () => {
    test('binds the references that name the sheet, in any case, and no other', () => {
        const before = tree("=Later!A1+SUM('LATER'!A:A)+later!Rate+Later!#REF!+'Later on'!A1+Sheet2!A1", 'A1');
        expect(printStored(bindSheet(before, 'Later', 'n9'))).toBe(
            "=[n9]!RC+SUM([n9]!C:C)+[n9]!Rate+[n9]!#REF!+'Later on'!RC+[s2]!RC",
        );
    });
    test('returns the same tree when nothing names the sheet', () => {
        const before = tree('=Later!A1+Sheet2!A1+A1', 'A1');
        expect(bindSheet(before, 'Sheet2', 'n9')).toBe(before);
        expect(bindSheet(before, 'Late', 'n9')).toBe(before);
    });
    test('folds case as sheet names do, so ß is not ss', () => {
        const before = tree("='Straße'!A1", 'A1');
        expect(bindSheet(before, 'STRASSE', 'n9')).toBe(before);
        expect(bindSheet(before, 'straße', 'n9')).not.toBe(before);
    });
    test('leaves a shape that names no sheet any more', () => {
        const table = new ShapeTable();
        const shape = table.shape(table.internTree(tree('=Later!A1+Later!B2', 'A1')));
        expect(shape.namesSheet).toBe(true);
        if (shape.tree === null) throw new Error('unparsed');
        expect(table.shape(table.internTree(bindSheet(shape.tree, 'later', 'n9'))).namesSheet).toBe(false);
    });
});

describe('repointSheet', () => {
    test('points every reference to one sheet at another, names and errors on it too, and no other', () => {
        const before = tree('=Sheet2!A1+SUM(Sheet2!A:A)+Sheet2!Rate+Sheet2!#REF!+Sheet3!A1+A1+"[s2]!A1"', 'A1');
        expect(printStored(repointSheet(before, 's2', 'k'))).toBe(
            '=[k]!RC+SUM([k]!C:C)+[k]!Rate+[k]!#REF!+[s3]!RC+RC+"[s2]!A1"',
        );
    });
    test('returns the same tree when nothing names the sheet', () => {
        const before = tree('=Sheet3!A1+A1', 'A1');
        expect(repointSheet(before, 's2', 'k')).toBe(before);
    });
});

describe('a deleted sheet needs no rewrite', () => {
    const before = tree('=Sheet2!A1+SUM(Sheet2!A:A)', 'A1');
    const without = (id: string) => (id === 's2' ? undefined : sheetName(id));
    test('its references read #REF! while it is gone and bind again when undo brings it back', () => {
        expect(printA1(before, 0, 0, without)).toBe('=#REF!+SUM(#REF!)');
        expect(printA1(before, 0, 0, sheetName)).toBe('=Sheet2!A1+SUM(Sheet2!A:A)');
    });
    test('a new sheet of the same name has another id, so they stay #REF!', () => {
        const names = (id: string) => (id === 'n9' ? 'Sheet2' : without(id));
        expect(printA1(bindSheet(before, 'Sheet2', 'n9'), 0, 0, names)).toBe('=#REF!+SUM(#REF!)');
    });
});
