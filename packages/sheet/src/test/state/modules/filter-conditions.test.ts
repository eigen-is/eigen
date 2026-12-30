// A filter by condition on one column hides the rows under the header whose cell fails it, as Google Sheets does. With a
// number as its operand a condition compares numbers, and a text or a boolean equals and orders with none. With a text
// it compares every cell as text, ignoring case. A blank passes only the text conditions' negative and Is not equal to,
// an error no compare, a date condition takes any number as a day, and one with an operand missing hides nothing.

import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import type { FilterColumnRecord, Scalar } from '@workspace/lib/sheets/ops';
import { parseCellInput } from '../../../engine/format';
import { conditionHiddenRows, FILTER_CONDITION_ITEMS } from '../../../state/modules/filter-menu';
import type { SheetSpec } from '../../book';
import { reader, workbookOf } from '../../book';

type Condition = NonNullable<FilterColumnRecord['condition']>;

function cond(name: string, ...values: string[]): Condition {
    return { name, values };
}

// A cell as the book holds it, with the number format it shows in.
type Held = { cell?: Scalar; fa?: string };

const BLANKS: Held[] = [{}, { cell: '' }, { cell: '  ' }];

// Whether the cell under a header passes the condition: the rows it hides leave it in view.
function matches(condition: Condition, { cell, fa }: Held): boolean {
    const book = workbookOf({ cells: cell === undefined ? {} : { A2: cell }, looks: fa ? [['A2', { fa }]] : [] });
    book.engine.recalc();
    const sheet = reader(book).sheet('s1');
    if (!sheet) throw new Error('no sheet');
    return conditionHiddenRows(sheet, 0, 0, 1, condition).length === 0;
}

const said = (cell: string): Held => ({ cell });
const counted = (cell: number): Held => ({ cell });

function dated(iso: string): Held {
    const { value: cell, fa } = parseCellInput(iso);
    if (typeof cell !== 'number') throw new Error(`${iso} is no date`);
    return { cell, fa };
}

afterEach(() => setSystemTime());

describe('a condition', () => {
    test('isEmpty matches missing, null, empty and whitespace-only cells', () => {
        for (const cell of BLANKS) {
            expect(matches(cond('isEmpty'), cell)).toBe(true);
        }
        expect(matches(cond('isEmpty'), said('a'))).toBe(false);
        expect(matches(cond('isEmpty'), counted(0))).toBe(false);
    });

    test('isNotEmpty is the exact complement of isEmpty', () => {
        for (const cell of BLANKS) {
            expect(matches(cond('isNotEmpty'), cell)).toBe(false);
        }
        expect(matches(cond('isNotEmpty'), counted(0))).toBe(true);
    });

    test('textContains is case-insensitive (Google behavior)', () => {
        expect(matches(cond('textContains', 'apple'), said('Apple Pie'))).toBe(true);
        expect(matches(cond('textContains', 'APPLE'), said('apple pie'))).toBe(true);
        expect(matches(cond('textContains', 'apple'), said('cherry'))).toBe(false);
    });

    test('text conditions compare the display string, not the raw value', () => {
        // 50% renders as m '50%' over raw v 0.5
        const percent: Held = { cell: 0.5, fa: '0%' };
        expect(matches(cond('textContains', '50%'), percent)).toBe(true);
        expect(matches(cond('textContains', '0.5'), percent)).toBe(false);
    });

    test('textNotContains keeps blank cells visible', () => {
        for (const cell of BLANKS) {
            expect(matches(cond('textNotContains', 'apple'), cell)).toBe(true);
        }
        expect(matches(cond('textNotContains', 'apple'), said('Apple'))).toBe(false);
        expect(matches(cond('textNotContains', 'apple'), said('cherry'))).toBe(true);
    });

    test('textStartsWith and textEndsWith are case-insensitive', () => {
        expect(matches(cond('textStartsWith', 'app'), said('Apple Pie'))).toBe(true);
        expect(matches(cond('textStartsWith', 'pie'), said('Apple Pie'))).toBe(false);
        expect(matches(cond('textEndsWith', 'PIE'), said('Apple Pie'))).toBe(true);
        expect(matches(cond('textEndsWith', 'app'), said('Apple Pie'))).toBe(false);
    });

    test('textEquals matches the whole display string case-insensitively', () => {
        expect(matches(cond('textEquals', 'apple'), said('Apple'))).toBe(true);
        expect(matches(cond('textEquals', 'apple'), said('Apple Pie'))).toBe(false);
    });

    test('a date with its month written out is that day, of this year where it names none', () => {
        setSystemTime(new Date(2027, 0, 5));
        expect(matches(cond('dateEqual', '11 Jun 2026'), dated('2026-06-11'))).toBe(true);
        expect(matches(cond('dateEqual', '11 Jun 2026'), dated('2026-06-12'))).toBe(false);
        expect(matches(cond('dateEqual', '11 June'), dated('2027-06-11'))).toBe(true);
        expect(matches(cond('dateAfter', '11 June'), dated('2027-06-11'))).toBe(false);
        expect(matches(cond('greaterThan', '11 Jun 2026'), dated('2026-06-12'))).toBe(true);
    });

    test('unparseable date input is a no-op: every cell matches', () => {
        expect(matches(cond('dateEqual', 'not a date'), dated('2026-06-11'))).toBe(true);
        expect(matches(cond('dateBefore', 'garbage'), said('x'))).toBe(true);
    });

    test('blank required input is a no-op: every cell matches', () => {
        expect(matches(cond('textContains', ''), said('anything'))).toBe(true);
        expect(matches(cond('greaterThan', ' '), counted(1))).toBe(true);
        expect(matches(cond('between', '5', ''), counted(7))).toBe(true);
    });

    test('a cell of white space alone is a blank: only a negative that keeps blanks matches it', () => {
        for (const cell of BLANKS) {
            expect(matches(cond('notEqual', '5'), cell)).toBe(true);
            expect(matches(cond('notBetween', '5', '10'), cell)).toBe(false);
            expect(matches(cond('textContains', 'a'), cell)).toBe(false);
            expect(matches(cond('lessThan', 'a'), cell)).toBe(false);
            expect(matches(cond('dateBefore', '2026-06-11'), cell)).toBe(false);
        }
    });
});

// What the cells that pass a condition show, of a column of them under a header.
function staying(column: Held[], condition: Condition): string[] {
    const book = workbookOf({
        cells: Object.fromEntries(column.flatMap(({ cell }, at) => (cell === undefined ? [] : [[`A${at + 2}`, cell]]))),
        looks: column.flatMap(({ fa }, at) => (fa ? [[`A${at + 2}`, { fa }] as const] : [])),
    });
    const [sheet] = reader(book).sheets();
    const hidden = new Set(conditionHiddenRows(sheet, 0, 0, column.length, condition));
    return column.flatMap((_, at) => (hidden.has(at + 1) ? [] : [sheet.display(at + 1, 0)]));
}

// Each row is what Google Sheets keeps in view.
describe('a compare keeps in view', () => {
    const MIXED = [
        counted(5),
        counted(10),
        counted(20),
        said('N/A'),
        said('apple'),
        said('=1/0'),
        counted(30),
        said('15'),
        { cell: true },
        { cell: false },
        {},
        counted(-3),
        said('banana'),
        dated('2023-04-24'),
    ];
    const DAY = '2023-04-24';

    test.each<[name: string, values: string[], stay: string[]]>([
        ['greaterThan', ['10'], ['20', '30', DAY]],
        ['greaterThanOrEqual', ['10'], ['10', '20', '30', DAY]],
        ['lessThan', ['10'], ['5', '-3']],
        ['lessThanOrEqual', ['10'], ['5', '10', '-3']],
        ['equal', ['10'], ['10']],
        ['equal', ['15'], []],
        ['notEqual', ['10'], ['5', '20', 'N/A', 'apple', '30', '15', 'TRUE', 'FALSE', '', '-3', 'banana', DAY]],
        ['notEqual', ['15'], ['5', '10', '20', 'N/A', 'apple', '30', '15', 'TRUE', 'FALSE', '', '-3', 'banana', DAY]],
        ['between', ['5', '20'], ['5', '10', '20']],
        ['between', ['20', '5'], ['5', '10', '20']],
        ['notBetween', ['5', '20'], ['N/A', 'apple', '30', '15', 'TRUE', 'FALSE', '-3', 'banana', DAY]],
        ['greaterThan', ['2023-04-01'], [DAY]],

        ['greaterThan', ['b'], ['N/A', 'TRUE', 'FALSE', 'banana']],
        ['lessThan', ['b'], ['5', '10', '20', 'apple', '30', '15', '-3', DAY]],
        ['lessThanOrEqual', ['Apple'], ['5', '10', '20', 'apple', '30', '15', '-3', DAY]],
        ['equal', ['Apple'], ['apple']],
        ['equal', ['TRUE'], ['TRUE']],
        ['equal', ['N/A'], ['N/A']],
        ['equal', ['#DIV/0!'], []],
        ['notEqual', ['Apple'], ['5', '10', '20', 'N/A', '30', '15', 'TRUE', 'FALSE', '', '-3', 'banana', DAY]],
        ['between', ['a', 'b'], ['apple']],
        ['notBetween', ['a', 'b'], ['5', '10', '20', 'N/A', '30', '15', 'TRUE', 'FALSE', '-3', 'banana', DAY]],
        ['between', ['1', 'b'], ['5', '10', '20', 'apple', '30', '15', DAY]],
    ])('%s %j', (name, values, stay) => {
        expect(staying(MIXED, cond(name, ...values))).toEqual(stay);
    });

    const AMOUNTS_AND_PERCENTS = [
        counted(5),
        counted(6),
        said('£5'),
        { cell: 0.5, fa: '0%' },
        counted(0.5),
        { cell: 5, fa: '£#,##0.00' },
    ];

    test.each<[name: string, values: string[], stay: string[]]>([
        ['equal', ['50%'], ['50%', '0.5']],
        ['equal', ['£5'], ['5', '£5.00']],
        ['greaterThan', ['25%'], ['5', '6', '50%', '0.5', '£5.00']],
        ['between', ['5.50', '(1,000)'], ['5', '50%', '0.5', '£5.00']],
    ])('an amount or a percent read as its number: %s %j', (name, values, stay) => {
        expect(staying(AMOUNTS_AND_PERCENTS, cond(name, ...values))).toEqual(stay);
    });
});

// As in Google Sheets, but for a date held as text, which Google takes for Date is and Date is after alone.
describe('a date condition takes any number as a day, whatever its format', () => {
    const DAYS = [
        dated('2023-04-24'),
        dated('2023-04-24 14:30'),
        dated('2023-04-25'),
        dated('2022-01-01'),
        counted(45_040),
        counted(50_000),
        counted(-3),
        dated('09:30'),
        said('24 April 2023'),
        said('2025-01-01'),
        { cell: true },
        said('=1/0'),
        {},
        said('hello'),
    ];

    test.each<[name: string, value: string, stay: string[]]>([
        ['dateEqual', '2023-04-24', ['2023-04-24', '2023-04-24 14:30', '45040']],
        ['dateEqual', '2023-04-24 8:00', ['2023-04-24', '2023-04-24 14:30', '45040']],
        ['dateBefore', '2023-04-24', ['2022-01-01', '-3', '9:30']],
        ['dateAfter', '2023-04-24', ['2023-04-25', '50000']],
    ])('%s %s', (name, value, stay) => {
        expect(staying(DAYS, cond(name, value))).toEqual(stay);
    });
});

describe('FILTER_CONDITION_ITEMS', () => {
    test('lists all 18 conditions with distinct labels and sane arity', () => {
        expect(FILTER_CONDITION_ITEMS).toHaveLength(18);
        expect(new Set(FILTER_CONDITION_ITEMS.map((i) => i.name)).size).toBe(18);
        expect(new Set(FILTER_CONDITION_ITEMS.map((i) => i.label)).size).toBe(18);
        for (const item of FILTER_CONDITION_ITEMS) {
            expect([0, 1, 2]).toContain(item.arity);
        }
        expect(FILTER_CONDITION_ITEMS.find((i) => i.name === 'isEmpty')?.arity).toBe(0);
        expect(FILTER_CONDITION_ITEMS.find((i) => i.name === 'textContains')?.arity).toBe(1);
        expect(FILTER_CONDITION_ITEMS.find((i) => i.name === 'between')?.arity).toBe(2);
        expect(FILTER_CONDITION_ITEMS.find((i) => i.name === 'notBetween')?.arity).toBe(2);
    });
});

// A filter over A1:B5, its header on the first row: amounts in A, names in B.
const AMOUNTS: SheetSpec = {
    cells: { A1: 'Amount', B1: 'Name', A2: 5, B2: 'Alice', A3: 15, B3: 'Bob', A4: 25, B4: 'Carol', B5: 'Dave' },
    records: { filter: { f: { rect: [0, 0, 4, 1] } } },
};

describe('conditionHiddenRows', () => {
    const hidden = (spec: SheetSpec) => {
        const book = workbookOf(spec);
        book.engine.recalc();
        const sheet = reader(book).sheet('s1');
        if (!sheet) throw new Error('no sheet');
        return conditionHiddenRows(sheet, 0, 0, 4, cond('greaterThan', '10'));
    };

    test('are the rows of the column whose cell fails, a blank one too', () => {
        expect(hidden(AMOUNTS)).toEqual([1, 4]);
    });

    test("leave out the rows another column's filter hides already", () => {
        const filterColumn = { b: { filter: 'f', column: 1, rows: [[1, 2]] as [number, number][] } };
        expect(hidden({ ...AMOUNTS, records: { ...AMOUNTS.records, filterColumn } })).toEqual([4]);
    });

    test('a condition this build does not know hides nothing', () => {
        const book = workbookOf(AMOUNTS);
        book.engine.recalc();
        const sheet = reader(book).sheet('s1');
        if (!sheet) throw new Error('no sheet');
        expect(conditionHiddenRows(sheet, 0, 0, 4, cond('isPrime'))).toEqual([]);
    });
});
