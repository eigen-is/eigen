// The filter menu's dates: getFilterColumnValues lists a column's date cells as days, and dateTree draws those as
// year > month > day, each keyed by its ISO parts, with the text Excel's tree shows: 2024 > August > 5. A time or a
// duration shows no day, so it stays out.

import { describe, expect, test } from 'bun:test';
import { parseCellInput } from '../../../engine/format';
import type { Context } from '../../../state/context';
import type { FilterDateNode } from '../../../state/modules/filter-menu';
import { dateTree, getFilterColumnValues } from '../../../state/modules/filter-menu';
import type { Cell } from '../../../state/types';
import { workbookOf } from '../../book';
import { bookContext } from '../factories/book-context';
import type { SheetsContext } from '../factories/context';
import { contextFactory } from '../factories/context';

function date(iso: string): Cell {
    const { value: v, fa } = parseCellInput(iso);
    if (typeof v !== 'number') throw new Error(`${iso} is no date`);
    return { v, m: iso, ct: { fa, t: 'd' } };
}

function text(v: string): Cell {
    return { v, m: v, ct: { fa: 'General', t: 's' } };
}

// Header on row 0, four dated rows below it in one column.
function dateContext(): Context {
    return contextFactory({
        sheets: [
            {
                name: 'sheet',
                id: 'id_1',
                data: [
                    [text('When')],
                    [date('2024-08-05')],
                    [date('2024-08-15')],
                    [date('2024-11-09')],
                    [date('2023-03-02')],
                ],
                order: 0,
                row: 5,
                column: 1,
            },
        ],
    }) as SheetsContext;
}

type LabelTree = { text: string; children: LabelTree[] };

function labels(node: FilterDateNode): LabelTree {
    return { text: node.text, children: node.children.map(labels) };
}

function leaf(text: string): LabelTree {
    return { text, children: [] };
}

describe('getFilterColumnValues date tree', () => {
    test('labels read as year > full month name > bare day', () => {
        const { days } = getFilterColumnValues(dateContext(), 0, 0, 4);
        expect(dateTree(days).map(labels)).toEqual([
            {
                text: '2024',
                children: [
                    { text: 'August', children: [leaf('5'), leaf('15')] },
                    { text: 'November', children: [leaf('9')] },
                ],
            },
            { text: '2023', children: [{ text: 'March', children: [leaf('2')] }] },
        ]);
    });

    test('keys keep the padded ISO parts the ticks and the folded rows are tracked by', () => {
        const { days } = getFilterColumnValues(dateContext(), 0, 0, 4);
        const [year] = dateTree(days);
        expect(year.key).toBe('2024');
        const [august] = year.children;
        expect(august.key).toBe('2024-08');
        const [fifth] = august.children;
        expect(fifth.key).toBe('2024-08-05');
    });

    test('holds a date with a time under its day, and leaves times and durations to the plain list', () => {
        const ctx = bookContext(
            workbookOf({
                cells: { A1: 'When', A2: 45_040.604_166_7, A3: 0.395_833_3, A4: 1.0625, A5: 0.395_833_3 },
                looks: [
                    ['A2', { fa: 'yyyy-MM-dd hh:mm' }],
                    ['A3', { fa: 'hh:mm' }],
                    ['A4', { fa: '[h]:mm:ss' }],
                    ['A5', { fa: 'hh:mm' }],
                ],
            }),
        );
        const { days, values } = getFilterColumnValues(ctx, 0, 0, 4);
        expect(dateTree(days).map(labels)).toEqual([
            { text: '2023', children: [{ text: 'April', children: [leaf('24')] }] },
        ]);
        expect(values.map(({ text, rows }) => [text, rows])).toEqual([
            ['09:30', [2, 4]],
            ['25:30:00', [3]],
        ]);
    });
});
