import { describe, expect, test } from 'bun:test';
import { cellsOf } from '../../../engine/book/handle';
import { workbookOf } from '../../book';

describe('the test factory', () => {
    const book = cellsOf(
        workbookOf(
            {
                cells: { A1: 2, B1: '=A1*3', C1: '=Data!A1&"x"', A2: { s: [{ v: 'rich', bl: 1 }] }, A3: 'text' },
                looks: [
                    ['A1:B2', { bl: 1 }],
                    ['B2:C3', { fc: '#ff0000' }],
                ],
                rows: [[[4, 5], { hidden: 1 }]],
                merges: ['D1:E2'],
                records: { comment: { c1: { row: 0, column: 0 } } },
                fields: { frozenRows: 1 },
            },
            { name: 'Data', cells: { A1: 'x' } },
        ),
    );
    const sheet = book.sheet('s1');

    test('cells hold values, typed formulas computed and rich runs, the tabs in the order given', () => {
        expect(book.sheets().map(({ fields }) => fields.name)).toEqual(['Sheet1', 'Data']);
        expect([sheet?.value(0, 0), sheet?.value(0, 1), sheet?.value(2, 0)]).toEqual([2, 6, 'text']);
        expect(sheet?.content(1, 0)).toEqual({ s: [{ v: 'rich', bl: 1 }] });
        expect([sheet?.content(0, 2)?.f, sheet?.value(0, 2)]).toEqual(['=[s2]!RC[-2]&"x"', 'xx']);
    });

    test('looks set their keys over the ones before, and lines, merges, records and fields hold', () => {
        expect([sheet?.look(0, 0), sheet?.look(1, 1), sheet?.look(2, 2), sheet?.look(3, 3)]).toEqual([
            { bl: 1 },
            { bl: 1, fc: '#ff0000' },
            { fc: '#ff0000' },
            {},
        ]);
        expect([sheet?.row(4), sheet?.row(6)]).toEqual([{ hidden: 1 }, {}]);
        expect(sheet?.merge(1, 4)).toEqual([0, 3, 1, 4]);
        expect(sheet?.comments(0, 0)).toEqual(['c1']);
        expect(sheet?.fields.frozenRows).toBe(1);
    });
});
