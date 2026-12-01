import { describe, expect, test } from 'bun:test';
import { applyOps } from '../../../engine/book/apply-ops';
import { blockInput, blockLooks, filteredRows, mergeOps, runsOutside } from '../../../engine/book/block-ops';
import { reader, workbookOf } from '../../book';

describe('engine/book/block-ops', () => {
    test('a landing writes what its source cell holds and wears, as a format per look and one input', () => {
        const book = workbookOf({ cells: { A1: 'x', B1: '=A1&"!"' }, looks: [['A1', { bl: 1 }]] });
        const sheet = reader(book).sheet('s1');
        if (!sheet) throw new Error('no sheet');
        const landings = [
            { rect: [2, 0, 4, 0] as const, from: [0, 0] as const },
            { rect: [2, 1, 2, 1] as const, from: [0, 1] as const },
        ];
        expect(blockLooks(sheet, landings).map(({ set }) => set)).toEqual([{ bl: 1 }, {}]);
        expect(blockInput(sheet, landings)).toEqual({
            kind: 'input',
            sheet: 's1',
            texts: ['=RC[-1]&"!"'],
            runs: [[[2, 0, 4, 0], { v: 'x' }]],
            cells: [[2, 1, { f: 0 }]],
        });
    });

    test('the rows a writer skips are the ones the filter leaves out, and a row hidden by hand is not', () => {
        const book = workbookOf({
            cells: { A1: 1 },
            rows: [[[4, 4], { hidden: 1 }]],
            records: {
                filter: { f: { rect: [0, 0, 9, 1] } },
                filterColumn: {
                    a: { filter: 'f', column: 0, rows: [[2, 3]] },
                    b: { filter: 'f', column: 1, rows: [[3, 6]] },
                },
            },
        });
        const sheet = reader(book).sheet('s1');
        if (!sheet) throw new Error('no sheet');
        expect(runsOutside(0, 9, filteredRows(sheet))).toEqual([
            [0, 1],
            [7, 9],
        ]);
    });

    test('a merge empties every cell it covers but its corner, and takes the place of the merges inside it', () => {
        const book = workbookOf({
            cells: { A1: 'kept', B1: 'gone', A2: 'gone too', C3: 'outside' },
            merges: ['A2:B2'],
        });
        const sheet = reader(book).sheet('s1');
        if (!sheet) throw new Error('no sheet');
        applyOps(book, mergeOps(sheet, 'm', [0, 0, 1, 1]));
        expect([sheet.value(0, 0), sheet.value(0, 1), sheet.value(1, 0), sheet.value(2, 2)]).toEqual([
            'kept',
            null,
            null,
            'outside',
        ]);
        expect([...sheet.records('merge').keys()]).toEqual(['m']);
        expect(mergeOps(sheet, 'one', [5, 5, 5, 5])).toEqual([
            { kind: 'record', sheet: 's1', type: 'merge', id: 'one', set: { rect: [5, 5, 5, 5] }, whole: 1 },
        ]);
    });
});
