import { describe, expect, spyOn, test } from 'bun:test';
import { dateSerial } from '@workspace/formula/text';
import { REFERENCE_ROW_COUNT } from '@workspace/lib/sheets';
import type { CellAttrs, Scalar } from '@workspace/lib/sheets/ops';
import { applyOps } from '../../../engine/book/apply-ops';
import { cellsOf, Sheet } from '../../../engine/book/handle';
import {
    cellPassesRule,
    cellPills,
    dropdownItems,
    getCellDataValidation,
    getValidationHint,
    isCheckboxChecked,
} from '../../../state/modules/data-validation';
import type { Cell, DataValidationRule } from '../../../state/types';
import { inputOp, reader, workbookOf } from '../../book';
import { bookContext } from '../factories/book-context';
import type { SheetsContext } from '../factories/context';
import { contextFactory, loaded, workbookContextFactory } from '../factories/context';
import { listRule, sourceRule, tickBox, validationsByCell } from '../factories/validations';

describe('dropdownItems', () => {
    const data = () =>
        bookContext(
            workbookOf({ name: 'Main' }, { name: 'MASTER DATA', cells: { B2: 'Alpha', B3: 'Beta', B4: 'Beta' } }, {}),
        );

    test('reads the cells of its source, on whichever sheet the rule is', () => {
        const rule = sourceRule('s2', [1, 1, 3, 1]);
        const ctx = data();
        expect([...dropdownItems(ctx, rule).options.keys()]).toEqual(['Alpha', 'Beta']);
        ctx.currentSheetId = 's3';
        expect([...dropdownItems({ ...ctx }, rule).options.keys()]).toEqual(['Alpha', 'Beta']);
    });

    test('reads none from a source whose cells are gone, or whose sheet is', () => {
        expect([...dropdownItems(data(), sourceRule('s2', null)).options.keys()]).toEqual([]);
        expect([...dropdownItems(data(), sourceRule('gone', [1, 1, 3, 1])).options.keys()]).toEqual([]);
    });

    test('takes typed options as they are', () => {
        const ctx = contextFactory() as SheetsContext;
        expect([...dropdownItems(ctx, listRule(['Red', 'Green, light', ' Blue'])).options.keys()]).toEqual([
            'Red',
            'Green, light',
            ' Blue',
        ]);
    });

    test('lists a range row by row, as the list shows it', () => {
        const ctx = bookContext(workbookOf({ cells: { B1: 'a', C1: 'b', B2: 'c', C2: 'd' } }));
        expect([...dropdownItems(ctx, sourceRule('s1', [0, 1, 1, 2])).options.keys()]).toEqual(['a', 'b', 'c', 'd']);
    });

    test('offers a source cell that holds 0 or FALSE, and passes it', () => {
        const ctx = bookContext(workbookOf({ cells: { A1: 0, A2: 1, A4: false, A5: 'x' } }));
        const rule = sourceRule('s1', [0, 0, 4, 0]);
        expect([...dropdownItems(ctx, rule).options.keys()]).toEqual(['0', '1', 'FALSE', 'x']);
        expect(['0', 'FALSE'].map((display) => cellPassesRule(ctx, rule, display, display))).toEqual([true, true]);
    });

    test('a whole column reads to the end of the grid its sheet shows', () => {
        const ctx = bookContext(workbookOf({ cells: { A1: 'a', A5000: 'z' } }));
        expect([...dropdownItems(ctx, sourceRule('s1', [0, 0, 1_048_575, 0])).options.keys()]).toEqual(['a', 'z']);
    });

    // The painter checks every validated cell it paints, so a 1,000-item list over a column is read once a version.
    test("reads a range's items once for each version of the book", () => {
        const workbook = workbookOf({ cells: { A1: 'Red', A2: 'Blue', B1: 'Red', B2: 'Green' } });
        const ctx = bookContext(workbook);
        const rule = sourceRule('s1', [0, 0, 1, 0]);
        const sheet = ctx.book.sheet('s1');
        if (!sheet) throw new Error('no sheet');
        const reads = spyOn(Sheet.prototype, 'values');
        try {
            expect([0, 1, 0, 1].map((r) => cellPassesRule(ctx, rule, sheet.scalar(r, 1), sheet.display(r, 1)))).toEqual(
                [true, false, true, false],
            );
            expect(reads).toHaveBeenCalledTimes(1);
            applyOps(workbook, [inputOp('s1', { cells: [[1, 0, { v: 'Green' }]] })]);
            workbook.engine.recalc();
            ctx.book = cellsOf(workbook, workbook.engine);
            const next = ctx.book.sheet('s1');
            if (!next) throw new Error('no sheet');
            expect(cellPassesRule(ctx, rule, next.scalar(1, 1), next.display(1, 1))).toBe(true);
            expect(reads).toHaveBeenCalledTimes(2);
        } finally {
            reads.mockRestore();
        }
    });
});

describe('the pills of a list cell', () => {
    const OPEN = { text: 'Open', color: '#2b7fff' };
    const DONE = { text: 'Done', color: '#00c950' };
    const colored = listRule([OPEN, DONE, 'Waiting']);
    test.each([
        ['a list with no colors', listRule(['Open', 'Done']), 'Open', []],
        ['a colored option', colored, 'Done', [DONE]],
        ['an option with no color, a gray pill', colored, 'Waiting', [{ text: 'Waiting' }]],
        ['a value that is no option', colored, 'Later', []],
        ['an empty cell', colored, '', []],
        [
            'two picks of a several-pick list',
            listRule([OPEN, DONE, 'Waiting'], true),
            'Open,Waiting',
            [OPEN, { text: 'Waiting' }],
        ],
        ['several picks, one no option', listRule([OPEN, DONE], true), 'Open,Later', []],
        ['two picks where one may be picked', colored, 'Open,Done', []],
        ['a list from a range', sourceRule('s2', [0, 0, 3, 0]), 'Open', []],
        ['a tick box', tickBox(), 'TRUE', []],
    ])('%s', (_, rule, display, pills) => {
        expect(cellPills(bookContext(workbookOf({})), rule, display)).toEqual(pills);
    });
});

describe('a list rule that allows several values', () => {
    test('passes only when every picked value is on the list', () => {
        const ctx = contextFactory() as SheetsContext;
        const rule = listRule(['Red', 'Green', 'Blue'], true);
        expect(passes(ctx, rule, 'Red,Blue')).toBe(true);
        expect(passes(ctx, rule, 'Red,Purple')).toBe(false);
        expect(passes(ctx, rule, 'Purple,Red')).toBe(false);
    });
});

// A cell that holds `value` against its rule, as the painter checks a cell of the book.
function passes(ctx: SheetsContext, rule: DataValidationRule, value: Scalar | null, look: CellAttrs = {}) {
    const sheet = reader(workbookOf({ cells: value === null ? {} : { A1: value }, looks: [['A1', look]] })).sheet('s1');
    if (!sheet) throw new Error('no sheet');
    return cellPassesRule(ctx, rule, sheet.scalar(0, 0), sheet.display(0, 0));
}

describe('a value against its rule', () => {
    test('a date rule compares serials', () => {
        const ctx = contextFactory() as SheetsContext;
        const rule: DataValidationRule = {
            type: 'date',
            condition: 'between',
            values: [dateSerial(2024, 1, 1), dateSerial(2024, 12, 31)],
        };
        expect(passes(ctx, rule, dateSerial(2024, 6, 15))).toBe(true);
        expect(passes(ctx, rule, dateSerial(2025, 6, 15))).toBe(false);
        expect(passes(ctx, rule, 'not a date')).toBe(false);
    });

    // An imported or a collaborator's rule may hold its bounds high first, as the conditional formats may.
    test.each([
        ['between', [5, 11], [true, false]],
        ['notBetween', [5, 11], [false, true]],
    ] as const)('a %s rule reads its bounds in either order', (condition, values, passed) => {
        const ctx = contextFactory() as SheetsContext;
        const rule: DataValidationRule = { type: 'number', condition, values: [10, 1] };
        expect(values.map((value) => passes(ctx, rule, value))).toEqual([...passed]);
    });

    test('a list rule reads what the cell shows, a number rule its value', () => {
        const ctx = contextFactory() as SheetsContext;
        const number: DataValidationRule = { type: 'number', condition: 'lessThan', values: [1] };
        expect(passes(ctx, listRule(['50%', '75%']), 0.5, { fa: '0%' })).toBe(true);
        expect(passes(ctx, listRule(['50%', '75%']), 0.5)).toBe(false);
        expect(passes(ctx, number, 0.5, { fa: '0%' })).toBe(true);
    });

    // As Excel's Decimal, which takes any number; Whole number takes whole ones only.
    test('a number rule takes whole numbers too, and a whole rule only those', () => {
        const ctx = workbookContextFactory();
        const rule = (kind?: 'whole'): DataValidationRule => ({
            type: 'number',
            ...(kind && { kind }),
            condition: 'greaterThan',
            values: [0],
        });
        expect([2, 2.5].map((value) => passes(ctx, rule(), value))).toEqual([true, true]);
        expect([2, 2.5].map((value) => passes(ctx, rule('whole'), value))).toEqual([true, false]);
    });

    test.each([
        ['contains', 'ACME Corp', true],
        ['contains', 'Globex', false],
        ['notContains', 'ACME Corp', false],
        ['exactly', 'ACME', true],
        ['exactly', 'ACME Corp', false],
    ] as const)('a text rule that %s ACME takes %s: %p', (match, value, passed) => {
        expect(passes(workbookContextFactory(), { type: 'text', match, text: 'ACME' }, value)).toBe(passed);
    });
});

// Tick boxes. The rule names the value that counts as checked; the cell says
// whether it is. These pin the four defects the feature shipped with: applying
// a rule wiped the range, the box ignored the cell value, any click in the cell
// toggled, and a formula cell was silently replaced with a literal.
const TICK_BOX = tickBox();
const LIST_RULE = listRule(['Red', 'Green', 'Blue']);

describe('isCheckboxChecked', () => {
    test('reads the cell value, not a flag on the rule', () => {
        expect(isCheckboxChecked(TICK_BOX, true)).toBe(true);
        expect(isCheckboxChecked(TICK_BOX, 'TRUE')).toBe(true);
        // The xlsx importer used to display literal booleans lower-cased.
        expect(isCheckboxChecked(TICK_BOX, 'true')).toBe(true);
        expect(isCheckboxChecked(TICK_BOX, 'FALSE')).toBe(false);
        expect(isCheckboxChecked(TICK_BOX, false)).toBe(false);
        expect(isCheckboxChecked(TICK_BOX, null)).toBe(false);
        expect(isCheckboxChecked(TICK_BOX, '')).toBe(false);
    });

    test('honours a rule with custom selected/not-selected values', () => {
        const rule = tickBox('Yes', 'No');
        expect(isCheckboxChecked(rule, 'Yes')).toBe(true);
        expect(isCheckboxChecked(rule, 'No')).toBe(false);
    });
});

describe('a tick box rule and the value its cell holds', () => {
    const YES_NO = tickBox('Yes', 'No');
    const check = (rule: DataValidationRule, value: Scalar | null) =>
        passes(contextFactory() as SheetsContext, rule, value);

    test('either value the rule names passes, whatever its case', () => {
        expect([true, false, 'TRUE', 'false'].map((value) => check(TICK_BOX, value))).toEqual([true, true, true, true]);
        expect(['Yes', 'No', 'yes'].map((value) => check(YES_NO, value))).toEqual([true, true, true]);
    });

    test('an empty cell passes, so a fresh range marks nothing', () => {
        expect([null, ''].map((value) => check(TICK_BOX, value))).toEqual([true, true]);
    });

    test('a value the rule does not name fails, as under any other rule', () => {
        expect(['Yes', 'Maybe', 'n/a', 0].map((value) => check(TICK_BOX, value))).toEqual([false, false, false, false]);
        expect(['Maybe', 'TRUE', true].map((value) => check(YES_NO, value))).toEqual([false, false, false]);
    });
});

describe('the rule over a cell', () => {
    test('a whole-column rule applies at row 5000 of a sheet that grew past its first thousand rows', () => {
        const ctx = contextFactory() as SheetsContext;
        ctx.sheets[0].data = Array.from({ length: 6000 }, () => [null, null]);
        ctx.sheets[0].dataValidations = {
            v: { ranges: [{ row: [0, REFERENCE_ROW_COUNT - 1], column: [1, 1] }], order: 'a0', rule: LIST_RULE },
        };
        loaded(ctx);
        expect(getCellDataValidation(ctx, 4999, 1)).toEqual(LIST_RULE);
        expect(getCellDataValidation(ctx, 4999, 0)).toBeUndefined();
    });
});

// The in-grid validation card. It replaces a DOM singleton that cellFocus wrote
// with innerHTML on mousedown: the model is derived from the focus cell on every
// render instead, so it cannot strand over the wrong cell, an arrow-key user
// gets it, and rule text is content rather than markup.
function hintContext(rule: DataValidationRule, value?: Cell) {
    const ctx = contextFactory() as SheetsContext;
    ctx.sheets[0].data = [
        [null, null, null, null],
        [null, value ?? null, null, null],
        [null, null, null, null],
        [null, null, null, null],
    ];
    ctx.sheets[0].dataValidations = validationsByCell({ '1_1': rule });
    return loaded(ctx);
}

describe('getValidationHint', () => {
    test('explains a rejected value in place of the old "Failure:" translationese', () => {
        const rule: DataValidationRule = { type: 'number', condition: 'between', values: [1, 10] };
        const hint = getValidationHint(hintContext(rule, { v: 42, m: '42' }), 1, 1);
        expect(hint).toEqual({
            kind: 'invalid',
            text: 'Input must be a number between 1 and 10.',
            position: { left: 74, top: 20, right: 148, bottom: 40 },
        });
    });

    test('says what a list cell wants, the way Google does', () => {
        const rule = listRule(['Red', 'Green']);
        expect(getValidationHint(hintContext(rule, { v: 'Purple', m: 'Purple' }), 1, 1)?.text).toBe(
            'Input must be an item on the specified list.',
        );
        expect(getValidationHint(hintContext({ ...rule, help: '' }), 1, 1)).toEqual({
            kind: 'prompt',
            text: 'Pick an item from the list.',
            position: { left: 74, top: 20, right: 148, bottom: 40 },
        });
    });

    test('a list rule reads what the cell shows, as its items are text', () => {
        const rule = listRule(['1', '2']);
        expect(getValidationHint(hintContext(rule, { v: 1, m: '1' }), 1, 1)).toBeUndefined();
        expect(getValidationHint(hintContext(rule, { v: 1 }), 1, 1)).toBeUndefined();
        const formatted: Cell = { v: 1, m: '1.00', ct: { fa: '0.00', t: 'n' } };
        expect(getValidationHint(hintContext(listRule(['1.00', '2.00']), formatted), 1, 1)).toBeUndefined();
    });

    test('phrases each remaining rule type as a sentence', () => {
        const cases: [DataValidationRule, Cell, string][] = [
            [
                { type: 'text', match: 'contains', text: 'ACME' },
                { v: 'Globex', m: 'Globex' },
                'Text must contain ACME.',
            ],
            [
                { type: 'text', match: 'notContains', text: 'ACME' },
                { v: 'ACME Corp', m: 'ACME Corp' },
                'Text must not contain ACME.',
            ],
            [
                { type: 'text', match: 'exactly', text: 'ACME' },
                { v: 'Globex', m: 'Globex' },
                'Text must be exactly ACME.',
            ],
            [
                { type: 'length', condition: 'lessThan', values: [3] },
                { v: 'Globex', m: 'Globex' },
                'Text length must be less than 3.',
            ],
            [
                { type: 'date', condition: 'between', values: [dateSerial(2024, 1, 1), dateSerial(2024, 12, 31)] },
                { v: '2025-06-15', m: '2025-06-15' },
                'Date must be between 1 Jan 2024 and 31 Dec 2024.',
            ],
            [
                { type: 'number', kind: 'whole', condition: 'greaterThan', values: [5] },
                { v: 2, m: '2' },
                'Input must be a whole number greater than 5.',
            ],
        ];
        for (const [rule, cell, text] of cases) {
            expect(getValidationHint(hintContext(rule, cell), 1, 1)?.text).toBe(text);
        }
    });

    // 2024-06-15 is serial 45458. A date shows the text of its format, so the check reads the serial.
    test('a date passes its rule whatever format it shows', () => {
        const rule: DataValidationRule = {
            type: 'date',
            condition: 'between',
            values: [dateSerial(2024, 1, 1), dateSerial(2024, 12, 31)],
        };
        const shown = (m: string, v: number): Cell => ({ v, m, ct: { fa: 'd mmm yyyy', t: 'd' } });
        expect(getValidationHint(hintContext(rule, shown('15 Jun 2024', 45458)), 1, 1)).toBeUndefined();
        expect(getValidationHint(hintContext(rule, shown('2024-06-15', 45458)), 1, 1)).toBeUndefined();
        expect(getValidationHint(hintContext(rule, shown('15 Jun 2025', 45823)), 1, 1)?.text).toBe(
            'Date must be between 1 Jan 2024 and 31 Dec 2024.',
        );
    });

    test('a plain number under a date rule is read as a serial, and text that is no date fails', () => {
        const rule: DataValidationRule = { type: 'date', condition: 'greaterThan', values: [dateSerial(2024, 1, 1)] };
        expect(getValidationHint(hintContext(rule, { v: 45458, m: '45458' }), 1, 1)).toBeUndefined();
        expect(getValidationHint(hintContext(rule, { v: 'soon', m: 'soon' }), 1, 1)?.kind).toBe('invalid');
    });

    test('shows the author prompt verbatim, markup and all — React renders it as text', () => {
        const rule: DataValidationRule = { ...listRule(['Red']), help: '<img src=x onerror=alert(1)>' };
        expect(getValidationHint(hintContext(rule), 1, 1)).toEqual({
            kind: 'prompt',
            text: '<img src=x onerror=alert(1)>',
            position: { left: 74, top: 20, right: 148, bottom: 40 },
        });
    });

    test('a rejection outranks the prompt, and a valid value shows the prompt alone', () => {
        const rule: DataValidationRule = {
            type: 'number',
            condition: 'between',
            values: [1, 10],
            help: 'Score out of ten',
        };
        expect(getValidationHint(hintContext(rule, { v: 42, m: '42' }), 1, 1)?.kind).toBe('invalid');
        expect(getValidationHint(hintContext(rule, { v: 4, m: '4' }), 1, 1)?.text).toBe('Score out of ten');
    });

    test('stays silent where there is nothing to say', () => {
        const rule: DataValidationRule = { type: 'number', condition: 'between', values: [1, 10] };
        // A valid value, an empty cell, a cell with no rule, and a tick box holding one of its values.
        expect(getValidationHint(hintContext(rule, { v: 4, m: '4' }), 1, 1)).toBeUndefined();
        expect(getValidationHint(hintContext(rule), 1, 1)).toBeUndefined();
        expect(getValidationHint(hintContext(rule), 0, 0)).toBeUndefined();
        const ticked = { v: true, m: 'TRUE', ct: { fa: 'General', t: 'b' } };
        expect(getValidationHint(hintContext({ ...TICK_BOX, help: '' }, ticked), 1, 1)).toBeUndefined();
    });

    test('a tick box holding a value its rule does not name says which values it takes', () => {
        const hint = getValidationHint(hintContext(TICK_BOX, { v: 'nope', m: 'nope' }), 1, 1);
        expect(hint).toMatchObject({ kind: 'invalid', text: 'Input must be TRUE or FALSE.' });
    });
});
