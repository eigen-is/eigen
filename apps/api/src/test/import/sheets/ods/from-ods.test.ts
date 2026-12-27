import { describe, expect, test } from 'bun:test';
import { BATCH_BYTES } from '../../../../lib/import/sheets/batches';
import { readOds } from '../../../../lib/import/sheets/ods/from-ods';
import { buildOds, cell, float, readParts, row, table, words } from '../../../fixtures/ods';

const HIDDEN =
    '<style:style style:name="hidden" style:family="table"><style:table-properties table:display="false"/></style:style>';

describe('sheets', () => {
    test('keep their order and names, a missing, a forbidden and a doubled one repaired', () => {
        const names = ['Totals', 'Totals', 'a/b', '', 'Été 1'];
        const { sheets } = readParts({ body: names.map((name) => table(row(float(1)), name)).join('') });
        const read = sheets.map(({ fields }) => fields.name);
        expect(new Set(read.map((name) => name.toLowerCase())).size).toBe(names.length);
        expect([read[0], read[4]]).toEqual(['Totals', 'Été 1']);
        expect(sheets.map(({ fields }) => fields.order)).toEqual(sheets.map(({ fields }) => fields.order).sort());
    });

    test('stay hidden, but not all of them', () => {
        const hidden = (name: string) => table(row(float(1)), name, ' table:style-name="hidden"');
        const hides = (body: string) =>
            readParts({ body, automatic: HIDDEN }).sheets.map(({ fields }) => fields.hide ?? 0);
        expect(hides(table(row(float(1)), 'a') + hidden('b'))).toEqual([0, 1]);
        expect(hides(hidden('a') + hidden('b'))).toEqual([0, 1]);
    });

    test('of another file, kept for its formulas, are none of this one', () => {
        const { sheets } = readParts({
            body: table(row(float(1)), 'a') + table(row(float(2)), "'file:///tmp/b.ods'#Sheet1"),
        });
        expect(sheets.map(({ fields }) => fields.name)).toEqual(['a']);
    });

    test('take the names and ids the workbook they join leaves free', () => {
        const { sheets } = readOds(buildOds({ body: table(row(float(1)), 'Data') }), {
            maxMediaBytes: 0,
            reserved: ['Data'],
            sheetId: () => 'fresh',
        });
        expect(sheets[0].id).toBe('fresh');
        expect(sheets[0].fields.name).not.toBe('Data');
    });
});

test('a sheet in many batches is the sheet in one', () => {
    // Long enough for some twenty batches, whose ends fall anywhere between the cells of the rows.
    const pad = 'x'.repeat(BATCH_BYTES / 50);
    const rows = (note: string) =>
        Array.from({ length: 1000 }, (_, index) =>
            row(
                float(index) +
                    words(`row ${index}`) +
                    float(index * 2, `table:formula="of:=[.A${index + 1}]*2"`) +
                    cell(index % 7 === 0 ? 'table:number-columns-spanned="2"' : ''),
                note && `table:x="${note}"`,
            ),
        ).join('');
    expect(readParts({ body: table(rows(pad)) })).toEqual(readParts({ body: table(rows('')) }));
});
