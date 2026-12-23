// The dress an editor's painting thread keeps: a post's parts replace the ones held, part by part, the sheets stand in
// the post's order, and what it then reads is what the workbook that posted them reads.

import { describe, expect, test } from 'bun:test';
import type { CellAttrs, Rect, SheetContent } from '@workspace/lib/sheets/ops';
import { WHOLE_GRID } from '@workspace/lib/sheets/rect';
import type { Dress, DressPost } from '../../../engine/book/dress';
import { blankSheet, DRESS_PARTS, DressCopy } from '../../../engine/book/dress';
import { workbookOf } from '../../book';

const BOLD: CellAttrs = { bl: 1 };
const book = () =>
    workbookOf(
        {
            id: 'a',
            cells: { A1: { v: 'x', link: { type: 'webpage', address: 'https://eigen.is' } } },
            looks: [['A1:B2', BOLD]],
            rows: [[[1, 2], { size: 40, custom: 1 }]],
            columns: [[[0, 0], { hidden: 1 }]],
            merges: ['C3:D4'],
        },
        { id: 'b', looks: [['A1:A1', { it: 1 }]] },
    );
const whole = (source: Dress): DressPost => {
    const order = [...source.sheets.keys()];
    return structuredClone({ order, sheets: order.map((id) => source.worn(id, DRESS_PARTS)) });
};
const read = (dress: Dress) => [...dress.sheets.keys()].map((id) => dress.worn(id, DRESS_PARTS));

describe('Dress', () => {
    test('a copy that takes every part of every sheet reads as the workbook', () => {
        const source = book();
        const copy = new DressCopy([]);
        copy.wear(whole(source));
        expect(read(copy)).toEqual(read(source));
        expect(copy.looks.look(copy.sheets.get('a')?.bands.look(0, 0) ?? -1)).toEqual(BOLD);
        expect(copy.records.merge('a', 2, 2)).toEqual([2, 2, 3, 3]);
        expect(copy.sheets.get('a')?.extras.at(0, 0)?.link).toEqual({ type: 'webpage', address: 'https://eigen.is' });
    });

    test('a part a post names replaces the one held, and the other parts stay the same objects', () => {
        const source = book();
        const copy = new DressCopy([]);
        copy.wear(whole(source));
        const before = copy.sheets.get('a');
        for (const part of DRESS_PARTS) {
            const held = copy.sheets.get('a');
            copy.wear(structuredClone({ order: ['a', 'b'], sheets: [source.worn('a', [part])] }));
            const after = copy.sheets.get('a');
            for (const other of ['bands', 'rows', 'columns', 'extras'] as const) {
                expect(after?.[other] === held?.[other]).toBe(other !== part);
            }
        }
        expect(copy.sheets.get('b')).toBe(copy.sheets.get('b'));
        expect(before).not.toBe(copy.sheets.get('a'));
        expect(read(copy)).toEqual(read(source));
    });

    test('a records post replaces the sheet records and its fields', () => {
        const copy = new DressCopy([]);
        copy.wear(whole(book()));
        copy.wear({
            order: ['a', 'b'],
            sheets: [{ id: 'a', records: { fields: { name: 'New', order: 'a0' }, records: {} } }],
        });
        expect(copy.records.fields('a').name).toBe('New');
        expect(copy.records.merge('a', 2, 2)).toBeUndefined();
        expect(copy.records.fields('b').name).toBe('Sheet2');
    });

    test('a records post keeps the object of a record it repeats, and brings a new one for a record it changed', () => {
        const records = (...ranges: Rect[]): SheetContent['records'] => ({
            merge: { m: { rect: [2, 2, 3, 3] } },
            conditionalFormat: {
                r: {
                    type: 'default',
                    order: 'a0',
                    look: { bg: '#ff0000' },
                    conditionName: 'formula',
                    conditionValue: ['=RC>2'],
                    ranges,
                },
            },
        });
        const post = (...ranges: Rect[]): DressPost => ({
            order: ['a'],
            sheets: [{ id: 'a', records: { fields: { name: 'Sheet1', order: 'a0' }, records: records(...ranges) } }],
        });
        const copy = new DressCopy([]);
        copy.wear(post([0, 0, 4, 0]));
        const held = () => [
            copy.records.fields('a'),
            copy.records.records('a', 'merge').get('m'),
            copy.records.records('a', 'conditionalFormat').get('r'),
        ];
        const before = held();
        copy.wear(post([0, 0, 4, 0]));
        expect(held().map((record, at) => record === before[at])).toEqual([true, true, true]);
        // One range more, after the ones held.
        copy.wear(post([0, 0, 4, 0], [9, 9, 9, 9]));
        expect(held().map((record, at) => record === before[at])).toEqual([true, true, false]);
        expect(copy.records.records('a', 'conditionalFormat').get('r')?.ranges).toHaveLength(2);
    });

    test('the sheets stand in the order the post names, and a sheet it leaves out is gone with its records', () => {
        const copy = new DressCopy([]);
        copy.wear(whole(book()));
        copy.wear({ order: ['b', 'a'], sheets: [] });
        expect([...copy.sheets.keys()]).toEqual(['b', 'a']);
        copy.wear({ order: ['b'], sheets: [] });
        expect([...copy.sheets.keys()]).toEqual(['b']);
        expect(() => copy.records.fields('a')).toThrow();
        expect(() => copy.worn('a', DRESS_PARTS)).toThrow('No sheet a');
    });

    test('a post names what it changed, and nothing when it repeats what the copy holds', () => {
        const source = book();
        const copy = new DressCopy([]);
        expect(copy.wear(whole(source))).toEqual({
            cells: [
                ['a', WHOLE_GRID],
                ['b', WHOLE_GRID],
            ],
            lines: true,
        });
        expect(copy.wear(structuredClone(whole(source)))).toEqual({ cells: [], lines: false });
    });

    test('a post of one part names the cells whose look differs, or that a line does', () => {
        const flat = (...bands: number[]) => Int32Array.from(bands);
        const copy = new DressCopy([blankSheet()]);
        const post = (sheet: Omit<DressPost['sheets'][number], 'id'>) =>
            copy.wear({ order: ['sheet-1'], sheets: [{ id: 'sheet-1', ...sheet }] });
        // Column B bold from row 5 to 9, then from row 5 to 12, its looks listed in another order.
        const looks: CellAttrs[] = [BOLD];
        expect(post({ bands: { looks, flat: flat(0, 0, 1, 3, 0, 0, 5, 1, 10, 0, 2, 0) } })).toEqual({
            cells: [['sheet-1', [5, 1, 9, 1]]],
            lines: false,
        });
        const italic: CellAttrs[] = [{ it: 1 }, BOLD];
        expect(post({ bands: { looks: italic, flat: flat(0, 0, 1, 3, 0, 0, 5, 2, 13, 0, 2, 0) } })).toEqual({
            cells: [['sheet-1', [10, 1, 12, 1]]],
            lines: false,
        });
        const rows: SheetContent['rows'] = [[[3, 3], { size: 40 }]];
        expect(post({ rows })).toEqual({ cells: [], lines: true });
        expect(post({ rows: structuredClone(rows) })).toEqual({ cells: [], lines: false });
        const columns: SheetContent['columns'] = [[[1, 1], { size: 200 }]];
        expect(post({ columns })).toEqual({ cells: [], lines: true });
        expect(post({ extras: [[2, 2, { qp: 1 }]] })).toEqual({ cells: [['sheet-1', WHOLE_GRID]], lines: false });
    });

    test('the looks no band wears any more are swept once the table holds twice the looks in use', () => {
        const copy = new DressCopy([blankSheet()]);
        const bands = (count: number, first: number) => {
            const looks = Array.from({ length: count }, (_, at): CellAttrs => ({ fs: first + at }));
            return { looks, flat: Int32Array.from([0, count, ...looks.flatMap((_, at) => [at, at + 1])]) };
        };
        copy.wear({ order: ['sheet-1'], sheets: [{ id: 'sheet-1', bands: bands(200, 1) }] });
        expect(copy.looks.size).toBe(201);
        copy.wear({ order: ['sheet-1'], sheets: [{ id: 'sheet-1', bands: bands(100, 1000) }] });
        expect(copy.looks.size).toBe(301);
        copy.wear({ order: ['sheet-1'], sheets: [{ id: 'sheet-1', bands: bands(150, 2000) }] });
        expect(copy.looks.size).toBe(151);
        expect(copy.looks.look(copy.sheets.get('sheet-1')?.bands.look(149, 5) ?? -1)).toEqual({ fs: 2149 });
    });

    test('the blank sheet is the one a document with no snapshot starts from', () => {
        const dress = new DressCopy([blankSheet()]);
        expect([...dress.sheets.keys()]).toEqual(['sheet-1']);
        expect(dress.records.fields('sheet-1').name).toBe('Sheet1');
    });
});
