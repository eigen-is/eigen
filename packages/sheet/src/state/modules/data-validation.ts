// What a data-validation rule does on the grid, such as a drop-down list, a tick box or a number condition. This
// module checks a value against its rule, reads a list rule's items, writes the hint a selected cell shows, and
// checks the draft the data-validation dialog edits. The painter, the pointer and key handlers and the dialog call
// it. Which rule covers a cell is the book's to say.

import { REFERENCE_COLUMN_COUNT, REFERENCE_ROW_COUNT } from '@workspace/lib/sheets';
import dayjs from 'dayjs';
import type { Book, Sheet } from '../../engine/book/handle';
import { booleanDisplay, dateToSerial } from '../../engine/format';
import { iscelldata } from '../../engine/formula-utils';
import { isdatetime, isRealNull, isRealNum } from '../../engine/validation';
import type { Context } from '../context';
import type { CellRect, DataValidationDraft, DataValidationRule, SingleRange } from '../types';
import { replaceHtml } from '../utils';
import { getRangeByTxt, referenceRange, scalarText } from './cell';
import { cellRectAt } from './location';

// A value checked against a rule, as a cell holds or shows it.
type CellValueForValidation = string | number | boolean | null | undefined;

// A list rule's items as text, read once for each version of the book, as the painter checks every validated cell it
// paints. The rule keeps its object from version to version while nobody changes it.
const lists = new WeakMap<DataValidationRule, { book: Book; items: ReadonlySet<string> }>();

export function dropdownItems(ctx: Context, rule: DataValidationRule): ReadonlySet<string> {
    const kept = lists.get(rule);
    if (kept?.book === ctx.book) return kept.items;
    const items = new Set<string>();
    if (!iscelldata(rule.value1)) {
        for (const item of rule.value1.split(',')) {
            if (item.length > 0) items.add(item);
        }
    } else {
        const range = referenceRange(ctx, rule.value1);
        const sheet = range && ctx.book.sheet(range.sheetId ?? ctx.currentSheetId);
        if (range && sheet) {
            // Row by row, as the list shows them: the book walks its cells a column at a time.
            const held = [...sheet.values([range.row[0], range.column[0], range.row[1], range.column[1]])];
            for (const { r, c } of held.sort((a, b) => a.r - b.r || a.c - b.c)) {
                const value = sheet.scalar(r, c);
                if (value) items.add(sheet.text(r, c) || String(value));
            }
        }
    }
    lists.set(rule, { book: ctx.book, items });
    return items;
}

// A cell against its rule: a list rule checks `display`, the text the cell shows, any other rule its value.
export function cellPassesRule(
    ctx: Context,
    rule: DataValidationRule,
    sheet: Sheet,
    r: number,
    c: number,
    display: string,
) {
    const { type, type2, value1, value2 } = rule;
    const value: CellValueForValidation = type === 'dropdown' ? display : sheet.scalar(r, c);
    if (type === 'dropdown') {
        const list = dropdownItems(ctx, rule);

        // A rule that allows several values stores them comma-separated, and each one must be on the list.
        if (type2 && value != null && value !== '') {
            return String(value)
                .split(',')
                .every((picked) => list.has(picked));
        }

        return value != null && list.has(String(value));
    }
    if (type === 'checkbox') {
        if (isRealNull(value)) return true;
        const named = String(value).toUpperCase();
        return named === value1.toUpperCase() || named === value2.toUpperCase();
    }
    if (type === 'number' || type === 'number_integer' || type === 'number_decimal') {
        if (!isRealNum(value)) return false;
        const n = Number(value);
        if (type === 'number_integer' && n % 1 !== 0) return false;
        if (type === 'number_decimal' && n % 1 === 0) return false;
        return meetsCondition(n, type2, Number(value1), Number(value2));
    }
    if (type === 'text_content') {
        const s = String(value ?? '');
        if (type2 === 'include') return s.includes(value1);
        if (type2 === 'exclude') return !s.includes(value1);
        return type2 !== 'equal' || s === value1;
    }
    if (type === 'text_length') {
        return meetsCondition(String(value ?? '').length, type2, Number(value1), Number(value2));
    }
    if (type === 'date') {
        return typeof value === 'number' && meetsCondition(value, type2, operandSerial(value1), operandSerial(value2));
    }
    return true;
}

// A rule's date operand is YYYY-MM-DD text, read in local time as a typed date is. It can fall before 1900, where
// isdatetime stops: Excel's "any date" stores serial 1, which the importer writes as 1899-12-31.
function operandSerial(operand: string) {
    return dateToSerial(new Date(operand.replace(/-/g, '/')));
}

// The number and date rules name the same comparisons in their own words.
function meetsCondition(n: number, condition: string, v1: number, v2: number) {
    switch (condition) {
        case 'between':
            return n >= v1 && n <= v2;
        case 'notBetween':
            return n < v1 || n > v2;
        case 'equal':
            return n === v1;
        case 'notEqualTo':
            return n !== v1;
        case 'moreThanThe':
        case 'laterThan':
            return n > v1;
        case 'lessThan':
        case 'earlierThan':
            return n < v1;
        case 'greaterOrEqualTo':
        case 'noEarlierThan':
            return n >= v1;
        case 'lessThanOrEqualTo':
        case 'noLaterThan':
            return n <= v1;
        default:
            return true;
    }
}

// A tick box rule names the value that counts as checked and stores no second flag, so a TRUE that was imported, typed
// or computed shows ticked. These are the engine's own boolean texts, the ones a recalculated formula writes.
export const CHECKBOX_CHECKED_VALUE = booleanDisplay(true);
export const CHECKBOX_UNCHECKED_VALUE = booleanDisplay(false);

export function isCheckboxChecked(rule: DataValidationRule, cellValue: CellValueForValidation) {
    if (isRealNull(cellValue)) return false;
    return String(cellValue).toUpperCase() === rule.value1.toUpperCase();
}

// The rule that governs one cell on the current sheet.
export function getCellDataValidation(ctx: Context, r: number, c: number) {
    return ctx.book.sheet(ctx.currentSheetId)?.validation(r, c)?.rule;
}

// Whether a press or a key toggles the cell's tick box: the grid may edit and a box is painted there. A box a formula
// computes can't be toggled, as a write would replace the formula, and a cell that fails the rule shows no box.
export function holdsTickBox(ctx: Context, r: number, c: number) {
    if (!ctx.allowEdit) return false;
    const rule = getCellDataValidation(ctx, r, c);
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (rule?.type !== 'checkbox' || !sheet || sheet.hasFormula(r, c)) return false;
    return cellPassesRule(ctx, rule, sheet, r, c, sheet.display(r, c));
}

// The range the dialog's text names. A whole column such as B:B runs to the grid's last row, as Excel stores it, so the
// rule covers rows added later, and a whole row to its last column. The formula reader would stop at the cells.
export function validationRange(ctx: Context, txt: string): SingleRange | undefined {
    const range = getRangeByTxt(ctx, txt).at(-1);
    if (!range) return undefined;
    const ref = txt.slice(txt.lastIndexOf('!') + 1);
    if (/^\$?[A-Za-z]+:\$?[A-Za-z]+$/.test(ref))
        return { row: [range.row[0], REFERENCE_ROW_COUNT - 1], column: range.column };
    if (/^\$?\d+:\$?\d+$/.test(ref)) return { row: range.row, column: [range.column[0], REFERENCE_COLUMN_COUNT - 1] };
    return { row: range.row, column: range.column };
}

// The card a validated cell shows: why its value was rejected, or what to type.
type ValidationHint = {
    kind: 'invalid' | 'prompt';
    text: string;
    position: CellRect;
};

// The words a hint sentence puts in for its rule type and its condition, keyed loosely because both are free-form. Text
// rules have sentences of their own, because "Text must equal to ACME" reads wrong.
const OPTION_LABEL: Record<string, string> = {
    number: 'a number',
    number_integer: 'a whole number',
    number_decimal: 'a decimal number',
    between: 'between',
    notBetween: 'not between',
    equal: 'equal to',
    notEqualTo: 'not equal to',
    moreThanThe: 'greater than',
    lessThan: 'less than',
    greaterOrEqualTo: 'greater than or equal to',
    lessThanOrEqualTo: 'less than or equal to',
    earlierThan: 'earlier than',
    noEarlierThan: 'not earlier than',
    laterThan: 'later than',
    noLaterThan: 'not later than',
};

// "between 1 and 10", "greater than 5", "earlier than 2024-01-01".
function conditionPhrase(rule: DataValidationRule) {
    const { type2, value1, value2 } = rule;
    const label = OPTION_LABEL[type2];
    if (!label) return '';
    if (type2 === 'between' || type2 === 'notBetween') return `${label} ${value1} and ${value2}`;
    return `${label} ${value1}`;
}

// Each rule type has two sentences: why the value in the cell was rejected, and what to type instead.
// biome-ignore-start lint/suspicious/noTemplateCurlyInString: replaceHtml fills these ${name} slots, not JavaScript
const HINT_FRAMES = {
    listInvalid: 'Input must be an item on the specified list.',
    listPrompt: 'Pick an item from the list.',
    numberInvalid: 'Input must be ${type} ${condition}.',
    numberPrompt: 'Enter ${type} ${condition}.',
    textIncludeInvalid: 'Text must include ${value}.',
    textIncludePrompt: 'Enter text that includes ${value}.',
    textExcludeInvalid: 'Text must not include ${value}.',
    textExcludePrompt: 'Enter text that does not include ${value}.',
    textEqualInvalid: 'Text must be ${value}.',
    textEqualPrompt: 'Enter ${value}.',
    lengthInvalid: 'Text length must be ${condition}.',
    lengthPrompt: 'Enter text of length ${condition}.',
    dateInvalid: 'Date must be ${condition}.',
    checkboxInvalid: 'Input must be ${value} or ${unchecked}.',
    datePrompt: 'Enter a date ${condition}.',
};
// biome-ignore-end lint/suspicious/noTemplateCurlyInString: replaceHtml fills these ${name} slots, not JavaScript

function describeValidationRule(rule: DataValidationRule, kind: ValidationHint['kind']) {
    const invalid = kind === 'invalid';
    const { type, type2 } = rule;

    let frame = '';
    if (type === 'dropdown') {
        frame = invalid ? HINT_FRAMES.listInvalid : HINT_FRAMES.listPrompt;
    } else if (type === 'number' || type === 'number_integer' || type === 'number_decimal') {
        frame = invalid ? HINT_FRAMES.numberInvalid : HINT_FRAMES.numberPrompt;
    } else if (type === 'text_content') {
        if (type2 === 'include') frame = invalid ? HINT_FRAMES.textIncludeInvalid : HINT_FRAMES.textIncludePrompt;
        else if (type2 === 'exclude') frame = invalid ? HINT_FRAMES.textExcludeInvalid : HINT_FRAMES.textExcludePrompt;
        else if (type2 === 'equal') frame = invalid ? HINT_FRAMES.textEqualInvalid : HINT_FRAMES.textEqualPrompt;
    } else if (type === 'text_length') {
        frame = invalid ? HINT_FRAMES.lengthInvalid : HINT_FRAMES.lengthPrompt;
    } else if (type === 'date') {
        frame = invalid ? HINT_FRAMES.dateInvalid : HINT_FRAMES.datePrompt;
    } else if (type === 'checkbox' && invalid) {
        frame = HINT_FRAMES.checkboxInvalid;
    }
    // A tick box needs no prompt, so a valid one shows no card.
    if (!frame) return '';

    // A rule's value comes from a collaborator or an imported file, and String.replace would read a `$&` or `$1` in it
    // as a pattern. replaceHtml puts the value in as plain text.
    return replaceHtml(frame, {
        type: OPTION_LABEL[type] ?? '',
        condition: conditionPhrase(rule),
        value: rule.value1,
        unchecked: rule.value2,
    });
}

// What the card says and where, worked out from the focus cell on every render.
export function getValidationHint(ctx: Context, r: number, c: number): ValidationHint | undefined {
    const rule = getCellDataValidation(ctx, r, c);
    if (!rule) return undefined;
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet) return undefined;

    let kind: ValidationHint['kind'] | undefined;
    let text = '';
    // One card serves both, and a rejection wins because it is more urgent than the prompt.
    if (!isRealNull(scalarText(sheet, r, c)) && !cellPassesRule(ctx, rule, sheet, r, c, sheet.display(r, c))) {
        kind = 'invalid';
        text = describeValidationRule(rule, 'invalid');
    } else if (rule.hintShow) {
        kind = 'prompt';
        text = rule.hintValue || describeValidationRule(rule, 'prompt');
    }
    if (!kind || !text) return undefined;

    return { kind, text, position: cellRectAt(ctx, r, c) };
}

// The side of the square the list opens from, at the right edge of its cell.
const LIST_ANCHOR_SIZE = 20;

// Moves the hidden list anchor onto the focus cell when its rule is a list, and hides it otherwise.
export function cellFocus(ctx: Context, r: number, c: number) {
    // The list closes for everyone, viewers included. Otherwise a user who lost edit rights would keep a list the last
    // edit session left open.
    ctx.validationListOpen = false;
    if (!ctx.allowEdit) return;
    const anchor = document.getElementById('sheet-validation-list-anchor');
    if (!anchor) return;
    anchor.style.display = 'none';
    if (getCellDataValidation(ctx, r, c)?.type !== 'dropdown') return;

    const { top, bottom, left, right } = cellRectAt(ctx, r, c);

    anchor.style.display = 'block';
    anchor.style.maxWidth = `${right - left}px`;
    anchor.style.maxHeight = `${bottom - top}px`;
    anchor.style.left = `${right - LIST_ANCHOR_SIZE}px`;
    anchor.style.top = `${top + (bottom - top - LIST_ANCHOR_SIZE) / 2 - 2}px`;
}

// What is wrong with the values a data-validation draft compares against, such as a list with no options or a
// range that ends below its start, or undefined when the rule can be applied. The dialog shows it before OK applies.
export function validationValueProblem({ type, type2, value1, value2 }: DataValidationDraft): string | undefined {
    const v1 = !Number.isNaN(parseFloat(value1));
    const v2 = !Number.isNaN(parseFloat(value2));
    if (type === 'dropdown') {
        if (!value1) return 'The drop-down list option cannot be empty';
    } else if (type === 'checkbox') {
        if (!value1 || !value2) return 'Checkbox content cannot be empty';
    } else if (type === 'number' || type === 'number_integer' || type === 'number_decimal') {
        if (!v1) return 'The value entered is not a numeric type';
        if (type2 === 'between' || type2 === 'notBetween') {
            if (!v2) return 'The value entered is not a numeric type';
            if (Number(value2) < Number(value1)) return 'The value 2 cannot be less than the value 1';
        }
    } else if (type === 'text_content') {
        if (!value1) return 'The text content cannot be empty';
    } else if (type === 'text_length') {
        if (!v1) return 'The value entered is not a numeric type';
        if (!Number.isInteger(Number(value1)) || Number(value1) < 0)
            return 'Text length must be an integer greater than or equal to 0';
        if (type2 === 'between' || type2 === 'notBetween') {
            if (!v2) return 'The value entered is not a numeric type';
            if (!Number.isInteger(Number(value2)) || Number(value2) < 0)
                return 'Text length must be an integer greater than or equal to 0';
            if (Number(value2) < Number(value1)) return 'The value 2 cannot be less than the value 1';
        }
    } else if (type === 'date') {
        if (!isdatetime(value1)) return 'The value entered is not a date type';
        if (type2 === 'between' || type2 === 'notBetween') {
            if (!isdatetime(value2)) return 'The value entered is not a date type';
            if (dayjs(value1).diff(dayjs(value2)) > 0) return 'Date 2 cannot be less than date 1';
        }
    }
    return undefined;
}
