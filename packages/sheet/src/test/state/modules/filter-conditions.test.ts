// A filter by condition on one column hides the rows under the header whose cell fails it: numbers compare as numbers
// when both sides read as one, text ignores case, as Google Sheets does, dates compare by day on a number shown in a
// date format, a negative condition keeps blanks in view, and a condition with an operand missing hides nothing.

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

    test('greaterThan compares numerically when both sides parse as numbers', () => {
        // lexicographic '9' > '10' would be true; numeric compare must win
        expect(matches(cond('greaterThan', '10'), counted(9))).toBe(false);
        expect(matches(cond('greaterThan', '10'), counted(11))).toBe(true);
        expect(matches(cond('greaterThan', '10'), counted(10))).toBe(false);
    });

    test('greaterThan falls back to case-insensitive string compare for non-numeric sides', () => {
        expect(matches(cond('greaterThan', 'Apple'), said('banana'))).toBe(true);
        expect(matches(cond('greaterThan', 'banana'), said('Apple'))).toBe(false);
    });

    test('greaterThanOrEqual / lessThan / lessThanOrEqual respect the boundary', () => {
        expect(matches(cond('greaterThanOrEqual', '10'), counted(10))).toBe(true);
        expect(matches(cond('greaterThanOrEqual', '10'), counted(9))).toBe(false);
        expect(matches(cond('lessThan', '10'), counted(9))).toBe(true);
        expect(matches(cond('lessThan', '10'), counted(10))).toBe(false);
        expect(matches(cond('lessThanOrEqual', '10'), counted(10))).toBe(true);
        expect(matches(cond('lessThanOrEqual', '10'), counted(11))).toBe(false);
    });

    test('equal matches a number cell against an equivalent numeric string', () => {
        expect(matches(cond('equal', '5'), counted(5))).toBe(true);
        expect(matches(cond('equal', '5.0'), counted(5))).toBe(true);
        expect(matches(cond('equal', '6'), counted(5))).toBe(false);
    });

    test('equal vs notEqual on mixed types: a text cell never equals a numeric input', () => {
        expect(matches(cond('equal', '5'), said('abc'))).toBe(false);
        expect(matches(cond('notEqual', '5'), said('abc'))).toBe(true);
        expect(matches(cond('equal', 'abc'), said('ABC'))).toBe(true);
        expect(matches(cond('notEqual', 'abc'), said('ABC'))).toBe(false);
    });

    test('notEqual keeps blank cells visible', () => {
        for (const cell of BLANKS) {
            expect(matches(cond('notEqual', '5'), cell)).toBe(true);
        }
    });

    test('between bounds are inclusive', () => {
        expect(matches(cond('between', '5', '10'), counted(5))).toBe(true);
        expect(matches(cond('between', '5', '10'), counted(10))).toBe(true);
        expect(matches(cond('between', '5', '10'), counted(7))).toBe(true);
        expect(matches(cond('between', '5', '10'), counted(4))).toBe(false);
        expect(matches(cond('between', '5', '10'), counted(11))).toBe(false);
    });

    test('between normalizes reversed bounds', () => {
        expect(matches(cond('between', '10', '5'), counted(7))).toBe(true);
    });

    test('notBetween is the complement of between and keeps blanks visible', () => {
        expect(matches(cond('notBetween', '5', '10'), counted(7))).toBe(false);
        expect(matches(cond('notBetween', '5', '10'), counted(11))).toBe(true);
        for (const cell of BLANKS) {
            expect(matches(cond('notBetween', '5', '10'), cell)).toBe(true);
        }
    });

    test('an amount or a percent as an operand is its number', () => {
        expect(matches(cond('greaterThan', '€5'), counted(6))).toBe(true);
        expect(matches(cond('greaterThan', '€5'), counted(5))).toBe(false);
        expect(matches(cond('lessThan', '25%'), counted(0.1))).toBe(true);
        expect(matches(cond('between', '1,000', '(5)'), counted(12))).toBe(true);
        // A cell that holds it as text still equals it.
        expect(matches(cond('equal', '€5'), said('€5'))).toBe(true);
    });

    test('dateEqual matches same-day date cells only', () => {
        expect(matches(cond('dateEqual', '2026-06-11'), dated('2026-06-11'))).toBe(true);
        expect(matches(cond('dateEqual', '2026-06-11'), dated('2026-06-12'))).toBe(false);
    });

    test('dateBefore and dateAfter compare at day granularity', () => {
        expect(matches(cond('dateBefore', '2026-06-11'), dated('2026-06-10'))).toBe(true);
        expect(matches(cond('dateBefore', '2026-06-11'), dated('2026-06-11'))).toBe(false);
        expect(matches(cond('dateAfter', '2026-06-11'), dated('2026-06-12'))).toBe(true);
        expect(matches(cond('dateAfter', '2026-06-11'), dated('2026-06-11'))).toBe(false);
        expect(matches(cond('dateAfter', '2026-06-11'), dated('2026-06-11 23:59'))).toBe(false);
        expect(matches(cond('dateEqual', '2026-06-11 8:00'), dated('2026-06-11 23:59'))).toBe(true);
    });

    test('date conditions never match non-date cells', () => {
        expect(matches(cond('dateEqual', '2026-06-11'), said('2026-06-11'))).toBe(false);
        expect(matches(cond('dateBefore', '2026-06-11'), counted(45000))).toBe(false);
        expect(matches(cond('dateAfter', '2026-06-11'), {})).toBe(false);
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

    test('positive conditions never match blank cells', () => {
        for (const cell of BLANKS) {
            expect(matches(cond('textContains', 'a'), cell)).toBe(false);
            expect(matches(cond('greaterThan', '0'), cell)).toBe(false);
            expect(matches(cond('equal', ''.padEnd(1, '0')), cell)).toBe(false);
            expect(matches(cond('between', '0', '9'), cell)).toBe(false);
        }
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

describe('FILTER_CONDITION_ITEMS', () => {
    test('lists all 18 conditions with distinct labels and sane arity', () => {
        expect(FILTER_CONDITION_ITEMS).toHaveLength(18);
        expect(new Set(FILTER_CONDITION_ITEMS.map((i) => i.name)).size).toBe(18);
        expect(new Set(FILTER_CONDITION_ITEMS.map((i) => i.label)).size).toBe(18);
        for (const item of FILTER_CONDITION_ITEMS) {
            expect([0, 1, 2]).toContain(item.arity);
        }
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
