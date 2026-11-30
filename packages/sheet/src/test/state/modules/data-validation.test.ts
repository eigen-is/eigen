// Data-validation runtime paths the xlsx importer relies on. The dominant
// imported shape is a dropdown whose value1 is a live quoted cross-sheet
// $-anchored range ref ('MASTER DATA'!$B$2:$B$4) — getDropdownList must keep
// resolving it by sheet NAME. Date rules carry YYYY-MM-DD operand strings.

import { describe, expect, test } from 'bun:test';
import { REFERENCE_COLUMN_COUNT, REFERENCE_ROW_COUNT } from '@workspace/lib/sheets';
import type { CellAttrs, Scalar } from '@workspace/lib/sheets/ops';
import { dateToSerial } from '../../../engine/format';
import {
    cellTextBox,
    checkboxRect,
    dropdownChevronRect,
    getCellDataValidation,
    getDropdownList,
    getValidationHint,
    isCheckboxChecked,
    isCheckboxClick,
    isDropdownChevronClick,
    sheetCellPassesRule,
    validationRange,
    validationValueProblem,
} from '../../../state/modules/data-validation';
import { validationAt } from '../../../state/modules/validation-rules';
import type { Cell, DataValidationDraft, DataValidationRule } from '../../../state/types';
import { reader, workbookOf } from '../../book';
import type { SheetsContext } from '../factories/context';
import { contextFactory, loaded, workbookContextFactory } from '../factories/context';
import { validationsByCell } from '../factories/validations';

describe('getDropdownList', () => {
    test('resolves a quoted cross-sheet $-anchored range ref by sheet name', () => {
        const ctx = contextFactory() as SheetsContext;
        ctx.sheets[1].name = 'MASTER DATA';
        ctx.sheets[1].data = [
            [null, null, null, null],
            [null, { v: 'Alpha', m: 'Alpha' }, null, null],
            [null, { v: 'Beta', m: 'Beta' }, null, null],
            [null, { v: 'Beta', m: 'Beta' }, null, null],
        ];
        expect(getDropdownList(loaded(ctx), "'MASTER DATA'!$B$2:$B$4")).toEqual(['Alpha', 'Beta']);
    });

    test('splits a comma literal into options', () => {
        const ctx = contextFactory() as SheetsContext;
        expect(getDropdownList(ctx, 'Red,Green,Blue')).toEqual(['Red', 'Green', 'Blue']);
    });
});

// A cell that holds `value` against its rule, as the painter checks a cell of the book.
function passes(ctx: SheetsContext, rule: DataValidationRule, value: Scalar | null, look: CellAttrs = {}) {
    const sheet = reader(workbookOf({ cells: value === null ? {} : { A1: value }, looks: [['A1', look]] })).sheet('s1');
    if (!sheet) throw new Error('no sheet');
    return sheetCellPassesRule(ctx, rule, sheet, 0, 0, sheet.display(0, 0));
}

describe('a value against its rule', () => {
    const serial = (date: string) => dateToSerial(new Date(date.replace(/-/g, '/')));

    test('a date rule compares serials, and its operands are YYYY-MM-DD', () => {
        const ctx = contextFactory() as SheetsContext;
        const rule: DataValidationRule = {
            type: 'date',
            type2: 'between',
            value1: '2024-01-01',
            value2: '2024-12-31',
        };
        expect(passes(ctx, rule, serial('2024-06-15'))).toBe(true);
        expect(passes(ctx, rule, serial('2025-06-15'))).toBe(false);
        expect(passes(ctx, rule, 'not a date')).toBe(false);
    });

    test('a list rule reads what the cell shows, a number rule its value', () => {
        const ctx = contextFactory() as SheetsContext;
        const list: DataValidationRule = { type: 'dropdown', type2: '', value1: '50%,75%', value2: '' };
        const number: DataValidationRule = { type: 'number', type2: 'lessThan', value1: '1', value2: '' };
        expect(passes(ctx, list, 0.5, { fa: '0%' })).toBe(true);
        expect(passes(ctx, list, 0.5)).toBe(false);
        expect(passes(ctx, number, 0.5, { fa: '0%' })).toBe(true);
    });

    // Excel's "date >= 1/1/1900" stores serial 1, which the importer writes as 1899-12-31.
    test('an imported any-date rule passes every date', () => {
        const ctx = workbookContextFactory();
        const rule: DataValidationRule = { type: 'date', type2: 'noEarlierThan', value1: '1899-12-31', value2: '' };
        expect(passes(ctx, rule, serial('2024-06-15'))).toBe(true);
    });
});

// Tick boxes. The rule names the value that counts as checked; the cell says
// whether it is. These pin the four defects the feature shipped with: applying
// a rule wiped the range, the box ignored the cell value, any click in the cell
// toggled, and a formula cell was silently replaced with a literal.
const TICK_BOX: DataValidationRule = { type: 'checkbox', type2: '', value1: 'TRUE', value2: 'FALSE' };

function tickBoxContext(data: SheetsContext['sheets'][number]['data']) {
    const ctx = contextFactory() as SheetsContext;
    ctx.sheets[0].data = data;
    ctx.sheets[0].dataValidations = validationsByCell({ '0_0': TICK_BOX, '1_0': TICK_BOX, '2_0': TICK_BOX });
    return loaded(ctx);
}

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
        const rule: DataValidationRule = { type: 'checkbox', type2: '', value1: 'Yes', value2: 'No' };
        expect(isCheckboxChecked(rule, 'Yes')).toBe(true);
        expect(isCheckboxChecked(rule, 'No')).toBe(false);
    });
});

describe('a tick box rule and the value its cell holds', () => {
    const YES_NO: DataValidationRule = { type: 'checkbox', type2: '', value1: 'Yes', value2: 'No' };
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

    test('where two rules overlap, the last in order wins on every tab, whatever order the map holds them in', () => {
        const a = { ranges: [{ row: [0, 1], column: [0, 0] }], order: 'a0', rule: LIST_RULE };
        const b = { ranges: [{ row: [1, 2], column: [0, 0] }], order: 'a1', rule: TICK_BOX };
        for (const validations of [
            { a, b },
            { b, a },
        ]) {
            expect(validationAt(validations, 1, 0)).toEqual(TICK_BOX);
        }
        // The order key decides, not the id: here the ids sort the other way.
        const reversed = { z: a, y: b };
        expect(validationAt(reversed, 1, 0)).toEqual(TICK_BOX);
    });
});

describe('validationRange', () => {
    test('a whole column runs to the last row of the grid, and a whole row to its last column', () => {
        const ctx = contextFactory() as SheetsContext;
        expect(validationRange(ctx, 'B:B')).toEqual({ row: [0, REFERENCE_ROW_COUNT - 1], column: [1, 1] });
        expect(validationRange(ctx, '2:3')).toEqual({ row: [1, 2], column: [0, REFERENCE_COLUMN_COUNT - 1] });
        expect(validationRange(ctx, 'B2:C4')).toEqual({ row: [1, 3], column: [1, 2] });
        expect(validationRange(ctx, '')).toBeUndefined();
    });
});

describe('cellTextBox', () => {
    test('insets the cell by the grid lines it must not paint over', () => {
        expect(cellTextBox(0, 0, 74, 20)).toEqual({ left: 0, top: 1, width: 72, height: 18 });
    });
});

describe('isCheckboxClick', () => {
    // A cell without its own alignment centres the 10px box, at x 31..40, y 5..14.
    const box = cellTextBox(0, 0, 74, 20);

    const YES_NO: DataValidationRule = { type: 'checkbox', type2: '', value1: 'Yes', value2: 'No' };
    const oneCell = (cell: Cell, rule: DataValidationRule) => {
        const ctx = tickBoxContext([[cell, null, null, null]]);
        ctx.sheets[0].dataValidations = validationsByCell({ '0_0': rule });
        return loaded(ctx);
    };

    test('a tick box is centered, as in Google Sheets, unless its cell is aligned', () => {
        const x = (ht?: number) => checkboxRect(box, { ht }).x;
        expect([undefined, 0, 7, 1, 2].map(x)).toEqual([31, 31, 31, 2, 60]);
    });

    test('a click finds the box of a rule with its own values in the centre, where the painter draws it', () => {
        const ctx = oneCell({ v: 'Yes', m: 'Yes' }, YES_NO);
        expect(isCheckboxClick(ctx, 0, 0, box, 36, 9)).toBe(true);
        expect(isCheckboxClick(ctx, 0, 0, box, 7, 9)).toBe(false);
    });

    test('a cell holding a value its rule does not name has no box to click', () => {
        for (const ctx of [oneCell({ v: 'Maybe', m: 'Maybe' }, YES_NO), oneCell({ v: 'Yes', m: 'Yes' }, TICK_BOX)]) {
            expect(isCheckboxClick(ctx, 0, 0, box, 36, 9)).toBe(false);
            expect(isCheckboxClick(ctx, 0, 0, box, 7, 9)).toBe(false);
        }
    });

    test('places the box by the cell alignment', () => {
        expect(checkboxRect(box, { ht: 1, vt: 0 })).toEqual({ x: 2, y: 5, size: 10 });
        expect(checkboxRect(box, { ht: 0, vt: 1 })).toEqual({ x: 31, y: 3, size: 10 });
        expect(checkboxRect(box, { ht: 2, vt: 2 })).toEqual({ x: 60, y: 7, size: 10 });
        expect(checkboxRect(box, { vt: 7 })).toEqual({ x: 31, y: 5, size: 10 });
    });

    test('only a click on the box counts', () => {
        const ctx = tickBoxContext([
            [{ v: false, m: 'FALSE', ct: { fa: 'General', t: 'b' } }, null, null, null],
            [null, null, null, null],
            [null, null, null, null],
            [null, null, null, null],
        ]);
        expect(isCheckboxClick(ctx, 0, 0, box, 36, 9)).toBe(true);
        // Just outside the box on each axis, and out in the empty rest of the cell.
        expect(isCheckboxClick(ctx, 0, 0, box, 41, 9)).toBe(false);
        expect(isCheckboxClick(ctx, 0, 0, box, 36, 15)).toBe(false);
        expect(isCheckboxClick(ctx, 0, 0, box, 7, 9)).toBe(false);
    });

    test('every corner pixel of the box answers a click, and no pixel around it', () => {
        const ctx = tickBoxContext([
            [{ v: false, m: 'FALSE', ct: { fa: 'General', t: 'b' } }, null, null, null],
            [null, null, null, null],
            [null, null, null, null],
            [null, null, null, null],
        ]);
        const rect = checkboxRect(box, {});
        const last = rect.size - 1;
        for (const [x, y] of [
            [rect.x, rect.y],
            [rect.x + last, rect.y],
            [rect.x, rect.y + last],
            [rect.x + last, rect.y + last],
        ]) {
            expect(isCheckboxClick(ctx, 0, 0, box, x, y)).toBe(true);
        }
        for (const [x, y] of [
            [rect.x, rect.y - 1],
            [rect.x - 1, rect.y],
            [rect.x + rect.size, rect.y + last],
            [rect.x + last, rect.y + rect.size],
        ]) {
            expect(isCheckboxClick(ctx, 0, 0, box, x, y)).toBe(false);
        }
    });

    test('ignores cells without a tick box rule', () => {
        const ctx = tickBoxContext([
            [null, null, null, null],
            [null, null, null, null],
            [null, null, null, null],
            [null, null, null, null],
        ]);
        expect(isCheckboxClick(ctx, 3, 3, box, 7, 9)).toBe(false);
    });
});

// The always-on list chevron. The painter and the mousedown hit-test share one
// geometry (dropdownChevronRect), the same split the tick box and the filter
// button use — these pin them together, threshold included.
const LIST_RULE: DataValidationRule = { type: 'dropdown', type2: '', value1: 'Red,Green,Blue', value2: '' };

function listContext() {
    const ctx = contextFactory() as SheetsContext;
    ctx.sheets[0].dataValidations = validationsByCell({
        '0_0': LIST_RULE,
        '1_0': TICK_BOX,
        '2_0': { type: 'number', type2: 'moreThanThe', value1: '3', value2: '' },
    });
    return loaded(ctx);
}

describe('dropdownChevronRect', () => {
    // Cell A1's text box is 72×18, so the 8px glyph lands at x 62..70, y 6..14.
    const box = cellTextBox(0, 0, 74, 20);

    test('right-aligns the glyph and centres it vertically, whatever the cell alignment', () => {
        expect(dropdownChevronRect(box)).toEqual({ x: 62, y: 6, size: 8 });
        expect(dropdownChevronRect({ left: 100, top: 40, width: 40, height: 30 })).toEqual({ x: 130, y: 51, size: 8 });
    });

    test('drops the glyph in a column too narrow to carry it', () => {
        // The threshold is the glyph, its padding, and as much again clear to its left.
        expect(dropdownChevronRect({ ...box, width: 18 })).toEqual({ x: 8, y: 6, size: 8 });
        expect(dropdownChevronRect({ ...box, width: 17 })).toBeUndefined();
        expect(dropdownChevronRect({ ...box, width: 0 })).toBeUndefined();
    });
});

describe('isDropdownChevronClick', () => {
    // Glyph at x 60..70 ⇒ the finger-sized hit box spans x 50..70, full height.
    const box = cellTextBox(0, 0, 74, 20);
    const RIGHT = 70;
    const DROPDOWN_CHEVRON_HIT_WIDTH = 20;

    test('only a click on the chevron counts', () => {
        const ctx = listContext();
        expect(isDropdownChevronClick(ctx, 0, 0, box, RIGHT - 1, 9)).toBe(true);
        expect(isDropdownChevronClick(ctx, 0, 0, box, RIGHT - DROPDOWN_CHEVRON_HIT_WIDTH, box.top)).toBe(true);
        expect(isDropdownChevronClick(ctx, 0, 0, box, RIGHT, box.top + box.height)).toBe(true);
        // One pixel outside each edge.
        expect(isDropdownChevronClick(ctx, 0, 0, box, RIGHT - DROPDOWN_CHEVRON_HIT_WIDTH - 1, 9)).toBe(false);
        expect(isDropdownChevronClick(ctx, 0, 0, box, RIGHT + 1, 9)).toBe(false);
        expect(isDropdownChevronClick(ctx, 0, 0, box, RIGHT - 1, box.top - 1)).toBe(false);
        expect(isDropdownChevronClick(ctx, 0, 0, box, RIGHT - 1, box.top + box.height + 1)).toBe(false);
    });

    test('ignores every rule type that draws no chevron, and cells with no rule', () => {
        const ctx = listContext();
        expect(isDropdownChevronClick(ctx, 1, 0, box, RIGHT - 1, 9)).toBe(false);
        expect(isDropdownChevronClick(ctx, 2, 0, box, RIGHT - 1, 9)).toBe(false);
        expect(isDropdownChevronClick(ctx, 3, 3, box, RIGHT - 1, 9)).toBe(false);
    });

    test('a column too narrow to paint the chevron has nothing to click either', () => {
        const ctx = listContext();
        const narrow = { ...box, width: 21 };
        expect(isDropdownChevronClick(ctx, 0, 0, narrow, narrow.width, 9)).toBe(false);
    });
});

// validationValueProblem checks the dialog's rule before it is written. Every branch must refuse what it complains
// about: the dropdown and checkbox branches used to warn and fall through, so an empty rule was applied anyway and the
// range rendered as `☐ FALS`. An empty-valued rule is not a default TRUE/FALSE rule, so the painter drew the label too.
const draft = (rule: Partial<DataValidationDraft>): DataValidationDraft => ({
    type: 'dropdown',
    type2: '',
    rangeTxt: 'A1:A3',
    value1: '',
    value2: '',
    prohibitInput: false,
    hintShow: false,
    hintValue: '',
    ...rule,
});

describe('validationValueProblem', () => {
    test('refuses a drop-down rule with no options', () => {
        expect(validationValueProblem(draft({ type: 'dropdown', value1: '' }))).toBe(
            'The drop-down list option cannot be empty',
        );
    });

    test('refuses a checkbox rule with an empty selected or not-selected value', () => {
        expect(validationValueProblem(draft({ type: 'checkbox', value1: '', value2: '' }))).toBe(
            'Checkbox content cannot be empty',
        );
        expect(validationValueProblem(draft({ type: 'checkbox', value1: 'Yes', value2: '' }))).toBe(
            'Checkbox content cannot be empty',
        );
    });

    test('refuses a range that ends below its start', () => {
        expect(validationValueProblem(draft({ type: 'number', type2: 'between', value1: '5', value2: '1' }))).toBe(
            'The value 2 cannot be less than the value 1',
        );
    });

    test('accepts the rules it has no complaint about', () => {
        expect(validationValueProblem(draft({ type: 'dropdown', value1: 'Red,Green' }))).toBeUndefined();
        expect(validationValueProblem(draft({ type: 'checkbox', value1: 'TRUE', value2: 'FALSE' }))).toBeUndefined();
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
        const rule: DataValidationRule = { type: 'number', type2: 'between', value1: '1', value2: '10' };
        const hint = getValidationHint(hintContext(rule, { v: 42, m: '42' }), 1, 1);
        expect(hint).toEqual({
            kind: 'invalid',
            text: 'Input must be a number between 1 and 10.',
            position: { left: 74, top: 20, right: 148, bottom: 40 },
        });
    });

    test('says what a list cell wants, the way Google does', () => {
        const rule: DataValidationRule = { type: 'dropdown', type2: '', value1: 'Red,Green', value2: '' };
        expect(getValidationHint(hintContext(rule, { v: 'Purple', m: 'Purple' }), 1, 1)?.text).toBe(
            'Input must be an item on the specified list.',
        );
        expect(getValidationHint(hintContext({ ...rule, hintShow: true }), 1, 1)).toEqual({
            kind: 'prompt',
            text: 'Pick an item from the list.',
            position: { left: 74, top: 20, right: 148, bottom: 40 },
        });
    });

    test('a list rule reads what the cell shows, as its items are text', () => {
        const rule: DataValidationRule = { type: 'dropdown', type2: '', value1: '1,2', value2: '' };
        expect(getValidationHint(hintContext(rule, { v: 1, m: '1' }), 1, 1)).toBeUndefined();
        expect(getValidationHint(hintContext(rule, { v: 1 }), 1, 1)).toBeUndefined();
        const formatted: Cell = { v: 1, m: '1.00', ct: { fa: '0.00', t: 'n' } };
        expect(getValidationHint(hintContext({ ...rule, value1: '1.00,2.00' }, formatted), 1, 1)).toBeUndefined();
    });

    test('phrases each remaining rule type as a sentence', () => {
        const cases: [DataValidationRule, Cell, string][] = [
            [
                { type: 'text_content', type2: 'include', value1: 'ACME', value2: '' },
                { v: 'Globex', m: 'Globex' },
                'Text must include ACME.',
            ],
            [
                { type: 'text_content', type2: 'exclude', value1: 'ACME', value2: '' },
                { v: 'ACME Corp', m: 'ACME Corp' },
                'Text must not include ACME.',
            ],
            [
                { type: 'text_content', type2: 'equal', value1: 'ACME', value2: '' },
                { v: 'Globex', m: 'Globex' },
                'Text must be ACME.',
            ],
            [
                { type: 'text_length', type2: 'lessThan', value1: '3', value2: '' },
                { v: 'Globex', m: 'Globex' },
                'Text length must be less than 3.',
            ],
            [
                { type: 'date', type2: 'between', value1: '2024-01-01', value2: '2024-12-31' },
                { v: '2025-06-15', m: '2025-06-15' },
                'Date must be between 2024-01-01 and 2024-12-31.',
            ],
            [
                { type: 'number_integer', type2: 'moreThanThe', value1: '5', value2: '' },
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
        const rule: DataValidationRule = { type: 'date', type2: 'between', value1: '2024-01-01', value2: '2024-12-31' };
        const shown = (m: string, v: number): Cell => ({ v, m, ct: { fa: 'd mmm yyyy', t: 'd' } });
        expect(getValidationHint(hintContext(rule, shown('15 Jun 2024', 45458)), 1, 1)).toBeUndefined();
        expect(getValidationHint(hintContext(rule, shown('2024-06-15', 45458)), 1, 1)).toBeUndefined();
        expect(getValidationHint(hintContext(rule, shown('15 Jun 2025', 45823)), 1, 1)?.text).toBe(
            'Date must be between 2024-01-01 and 2024-12-31.',
        );
    });

    test('a plain number under a date rule is read as a serial, and text that is no date fails', () => {
        const rule: DataValidationRule = { type: 'date', type2: 'laterThan', value1: '2024-01-01', value2: '' };
        expect(getValidationHint(hintContext(rule, { v: 45458, m: '45458' }), 1, 1)).toBeUndefined();
        expect(getValidationHint(hintContext(rule, { v: 'soon', m: 'soon' }), 1, 1)?.kind).toBe('invalid');
    });

    test('shows the author prompt verbatim, markup and all — React renders it as text', () => {
        const rule: DataValidationRule = {
            type: 'dropdown',
            type2: '',
            value1: 'Red',
            value2: '',
            hintShow: true,
            hintValue: '<img src=x onerror=alert(1)>',
        };
        expect(getValidationHint(hintContext(rule), 1, 1)).toEqual({
            kind: 'prompt',
            text: '<img src=x onerror=alert(1)>',
            position: { left: 74, top: 20, right: 148, bottom: 40 },
        });
    });

    test('a rejection outranks the prompt, and a valid value shows the prompt alone', () => {
        const rule: DataValidationRule = {
            type: 'number',
            type2: 'between',
            value1: '1',
            value2: '10',
            hintShow: true,
            hintValue: 'Score out of ten',
        };
        expect(getValidationHint(hintContext(rule, { v: 42, m: '42' }), 1, 1)?.kind).toBe('invalid');
        expect(getValidationHint(hintContext(rule, { v: 4, m: '4' }), 1, 1)?.text).toBe('Score out of ten');
    });

    test('stays silent where there is nothing to say', () => {
        const rule: DataValidationRule = { type: 'number', type2: 'between', value1: '1', value2: '10' };
        // A valid value, an empty cell, a cell with no rule, and a tick box holding one of its values.
        expect(getValidationHint(hintContext(rule, { v: 4, m: '4' }), 1, 1)).toBeUndefined();
        expect(getValidationHint(hintContext(rule), 1, 1)).toBeUndefined();
        expect(getValidationHint(hintContext(rule), 0, 0)).toBeUndefined();
        const ticked = { v: true, m: 'TRUE', ct: { fa: 'General', t: 'b' } };
        expect(getValidationHint(hintContext({ ...TICK_BOX, hintShow: true }, ticked), 1, 1)).toBeUndefined();
    });

    test('a tick box holding a value its rule does not name says which values it takes', () => {
        const hint = getValidationHint(hintContext(TICK_BOX, { v: 'nope', m: 'nope' }), 1, 1);
        expect(hint).toMatchObject({ kind: 'invalid', text: 'Input must be TRUE or FALSE.' });
    });
});
