import { describe, expect, test } from 'bun:test';
import { workbookXml } from '../../../../lib/export/sheets/xlsx/package';
import { bookOf } from '../../../fixtures/sheets-book';

describe('the workbook part', () => {
    const sheets = bookOf(
        { name: 'Hidden', fields: { hide: 1 } },
        { name: 'Shown', records: { filter: { f: { rect: [1, 1, 9, 3] } } } },
        { name: 'Later', fields: { hide: 1 } },
    ).sheets();

    test('lists its sheets, the hidden ones hidden, and a filter database name per filtered sheet', () => {
        const xml = workbookXml(sheets, ['Hidden', 'Shown', 'Later'], ['rId1', 'rId2', 'rId3'], 1);
        expect(xml).toContain('<bookViews><workbookView activeTab="1"/></bookViews>');
        expect(xml).toContain(
            [
                '<sheets>',
                '<sheet name="Hidden" sheetId="1" state="hidden" r:id="rId1"/>',
                '<sheet name="Shown" sheetId="2" r:id="rId2"/>',
                '<sheet name="Later" sheetId="3" state="hidden" r:id="rId3"/>',
                '</sheets>',
                '<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="1" hidden="1">Shown!$B$2:$D$10</definedName></definedNames>',
            ].join(''),
        );
    });

    test.each([
        ['Лист1', 'Лист1!$A$1:$B$2'],
        ['Q1', '&apos;Q1&apos;!$A$1:$B$2'],
        ['R2D2', '&apos;R2D2&apos;!$A$1:$B$2'],
    ])('the filter database of a sheet named %s is %s', (name, range) => {
        const filtered = bookOf({ name, records: { filter: { f: { rect: [0, 0, 1, 1] } } } }).sheets();
        expect(workbookXml(filtered, [name], ['rId1'], 0)).toContain(`hidden="1">${range}</definedName>`);
    });
});
