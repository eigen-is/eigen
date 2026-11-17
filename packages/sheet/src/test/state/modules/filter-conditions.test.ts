// Filter-by-condition evaluator. A condition stored on a column's FilterEntry
// (`byCondition`) is evaluated against the column's cells on Confirm and the
// non-matching rows become that column's `rowhidden` set — flowing through the
// same saveFilter merge as by-values. Semantics pinned here: numeric compare
// when both sides parse as numbers, case-insensitive text (Google behavior),
// day-granularity dates on a number shown in a date format, negatives keep blanks visible,
// incomplete input is a no-op (never "hide everything").

import { describe, expect, test } from 'bun:test';
import type { Scalar } from '@workspace/lib/sheets/ops';
import { cellsOf } from '../../../engine/book/handle';
import { parseCellInput } from '../../../engine/format';
import type { Context } from '../../../state/context';
import {
    buildFilterConditionMatcher,
    clearFilter,
    FILTER_CONDITION_ITEMS,
    getFilterConditionHiddenRows,
    saveFilter,
} from '../../../state/modules/filter';
import type { Cell, FilterCondition, FilterConditionName } from '../../../state/types';
import { workbookOf } from '../../book';
import { contextFactory, editInPlace, loaded } from '../factories/context';

function text(v: string): Cell {
    return { v, m: v, ct: { fa: 'General', t: 's' } };
}

function num(v: number): Cell {
    return { v, m: String(v), ct: { fa: 'General', t: 'n' } };
}

function cond(conditionName: FilterConditionName, ...values: string[]): FilterCondition {
    return { conditionName, values };
}

// A cell as the book holds it, with the number format it shows in.
type Held = { cell?: Scalar; fa?: string };

const BLANKS: Held[] = [{}, { cell: '' }, { cell: '  ' }];

function matches(condition: FilterCondition, { cell, fa }: Held): boolean {
    const sheet = cellsOf(
        workbookOf({ cells: cell === undefined ? {} : { A1: cell }, looks: fa ? [['A1', { fa }]] : [] }),
    ).sheet('s1');
    if (!sheet) throw new Error('no sheet');
    return buildFilterConditionMatcher(condition)(sheet, 0, 0);
}

const said = (cell: string): Held => ({ cell });
const counted = (cell: number): Held => ({ cell });

function dated(iso: string): Held {
    const [, ct, v] = parseCellInput(iso);
    if (typeof v !== 'number') throw new Error(`${iso} is no date`);
    return { cell: v, fa: ct.fa };
}

describe('buildFilterConditionMatcher', () => {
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

    test('dateEqual matches same-day date cells only', () => {
        expect(matches(cond('dateEqual', '2026-06-11'), dated('2026-06-11'))).toBe(true);
        expect(matches(cond('dateEqual', '2026-06-11'), dated('2026-06-12'))).toBe(false);
    });

    test('dateBefore and dateAfter compare at day granularity', () => {
        expect(matches(cond('dateBefore', '2026-06-11'), dated('2026-06-10'))).toBe(true);
        expect(matches(cond('dateBefore', '2026-06-11'), dated('2026-06-11'))).toBe(false);
        expect(matches(cond('dateAfter', '2026-06-11'), dated('2026-06-12'))).toBe(true);
        expect(matches(cond('dateAfter', '2026-06-11'), dated('2026-06-11'))).toBe(false);
    });

    test('date conditions never match non-date cells', () => {
        expect(matches(cond('dateEqual', '2026-06-11'), said('2026-06-11'))).toBe(false);
        expect(matches(cond('dateBefore', '2026-06-11'), counted(45000))).toBe(false);
        expect(matches(cond('dateAfter', '2026-06-11'), {})).toBe(false);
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

// Filter range: header on row 0, data on rows 1-4. Column 0 numeric, column 1 text.
function filterContext(): Context {
    return contextFactory({
        sheets: [
            {
                name: 'sheet',
                id: 'id_1',
                data: [
                    [text('Amount'), text('Name'), null, null],
                    [num(5), text('Alice'), null, null],
                    [num(15), text('Bob'), null, null],
                    [num(25), text('Carol'), null, null],
                    [null, text('Dave'), null, null],
                ],
                order: 0,
                row: 5,
                column: 4,
                filterRange: { row: [0, 4], column: [0, 1] },
            },
        ],
    }) as Context;
}

describe('getFilterConditionHiddenRows', () => {
    test('returns the non-matching rows of the column as the hidden set', () => {
        const ctx = filterContext();
        const hidden = getFilterConditionHiddenRows(ctx, 0, 0, 4, cond('greaterThan', '10'));
        // rows 1 (5) and 4 (blank) fail; rows 2 (15) and 3 (25) match
        expect(hidden).toEqual({ 1: 0, 4: 0 });
    });

    test('skips rows already hidden by other columns', () => {
        const ctx = filterContext();
        // column 1 filter already hid row 2
        ctx.sheets[0].filter = {
            1: {
                rowhidden: { 2: 0 },
                optionstate: true,
                str: 0,
                edr: 4,
                cindex: 1,
                stc: 0,
                edc: 1,
            },
        };
        const hidden = getFilterConditionHiddenRows(ctx, 0, 0, 4, cond('greaterThan', '10'));
        expect(hidden).toEqual({ 1: 0, 4: 0 });
        expect(hidden[2]).toBeUndefined();
    });
});

describe('saveFilter with a condition', () => {
    test('merges condition-hidden rows into config.rowhidden and persists byCondition on the sheet', () => {
        const ctx = filterContext();
        const byCondition = cond('greaterThan', '10');
        const hidden = getFilterConditionHiddenRows(ctx, 0, 0, 4, byCondition);
        saveFilter(ctx, true, hidden, byCondition, 0, 4, 0, 0, 1);

        expect(ctx.sheets[0].config?.rowhidden).toEqual({ 1: 0, 4: 0 });
        expect(ctx.sheets[0].filter?.[0]?.byCondition).toEqual(byCondition);
        expect(ctx.sheets[0].filter?.[0]?.optionstate).toBe(true);
    });

    test('coexists with another column filter via the otherHiddenRows merge', () => {
        const ctx = filterContext();
        // column 1 by-values filter hides row 3
        saveFilter(ctx, true, { 3: 0 }, undefined, 0, 4, 1, 0, 1);
        const byCondition = cond('greaterThan', '10');
        const hidden = getFilterConditionHiddenRows(ctx, 0, 0, 4, byCondition);
        saveFilter(ctx, true, hidden, byCondition, 0, 4, 0, 0, 1);

        expect(ctx.sheets[0].config?.rowhidden).toEqual({ 1: 0, 3: 0, 4: 0 });
        expect(ctx.sheets[0].filter?.[1]?.byCondition).toBeUndefined();
        expect(ctx.sheets[0].filter?.[0]?.byCondition).toEqual(byCondition);
    });

    test('clearFilter removes the condition entry and unhides its rows', () => {
        const ctx = filterContext();
        const byCondition = cond('greaterThan', '10');
        const hidden = getFilterConditionHiddenRows(ctx, 0, 0, 4, byCondition);
        saveFilter(ctx, true, hidden, byCondition, 0, 4, 0, 0, 1);

        clearFilter(ctx);
        expect(ctx.sheets[0].config?.rowhidden).toEqual({});
        expect(ctx.sheets[0].filter).toBeUndefined();
    });
});

// Row 5 is hidden by hand. The filter on the Name column hides Alice's row 2 only.
describe('saveFilter and a row hidden by hand', () => {
    function handHiddenContext() {
        const ctx = filterContext();
        ctx.sheets[0].config = { rowhidden: { 4: 0 } };
        return loaded(ctx);
    }

    test('a filter keeps the row hidden, and so does clearing the filter', () => {
        const ctx = handHiddenContext();
        editInPlace(ctx, (draft) => saveFilter(draft, true, { 1: 0 }, undefined, 0, 4, 1, 0, 1));
        expect(ctx.sheets[0].config?.rowhidden).toEqual({ 1: 0, 4: 0 });

        editInPlace(ctx, (draft) => clearFilter(draft));
        expect(ctx.sheets[0].config?.rowhidden).toEqual({ 4: 0 });
    });

    test('a filter that shows its own rows again leaves the row hidden', () => {
        // Each save is its own commit, so the second reads the rows the first hid.
        const ctx = handHiddenContext();
        editInPlace(ctx, (draft) => saveFilter(draft, true, { 1: 0 }, undefined, 0, 4, 1, 0, 1));
        editInPlace(ctx, (draft) => saveFilter(draft, false, {}, undefined, 0, 4, 1, 0, 1));
        expect(ctx.sheets[0].config?.rowhidden).toEqual({ 4: 0 });
    });
});
