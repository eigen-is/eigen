// What a data-validation rule does on the grid, such as a drop-down list, a tick box or a number condition. This
// module checks a value against its rule, reads a list rule's items and puts a rule into words, such as the hint a
// selected cell shows. Its callers include the painter and the typing writer, which refuses a value a rule prohibits.
// Which rule covers a cell is the book's to say.

import { formatDateOnly, isCalendarDay } from '@workspace/lib/date';
import type { Book } from '../../engine/book/handle';
import { booleanDisplay, dateToSerial } from '../../engine/format';
import { iscelldata } from '../../engine/formula-utils';
import { isRealNull, isRealNum } from '../../engine/validation';
import type { Context } from '../context';
import type { CellRect, DataValidationRule } from '../types';
import { byRow, replaceHtml } from '../utils';
import { referenceRange, scalarText } from './cell';
import { cellRectAt } from './location';

// A value checked against a rule, as a cell holds or shows it.
type CellValueForValidation = string | number | boolean | null | undefined;

// A list rule's items as text, read once for each version of the book, as the painter checks every validated cell it
// paints. The rule keeps its object from version to version while nobody changes it.
const lists = new WeakMap<DataValidationRule, { book: Book; items: ReadonlySet<string> }>();

export function dropdownItems(
    ctx: Pick<Context, 'book' | 'currentSheetId'>,
    rule: DataValidationRule,
): ReadonlySet<string> {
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
            for (const { r, c } of held.sort(byRow)) {
                const value = sheet.scalar(r, c);
                if (value) items.add(sheet.text(r, c) || String(value));
            }
        }
    }
    lists.set(rule, { book: ctx.book, items });
    return items;
}

// A cell's value against its rule, held or typed: a list rule checks `display`, the text the cell shows, any other rule
// the value.
export function cellPassesRule(
    ctx: Pick<Context, 'book' | 'currentSheetId'>,
    rule: DataValidationRule,
    value: CellValueForValidation,
    display: string,
) {
    const { type, type2, value1, value2 } = rule;
    if (type === 'dropdown') {
        const list = dropdownItems(ctx, rule);

        // A rule that allows several values stores them comma-separated, and each one must be on the list.
        return type2 === 'true' ? display.split(',').every((picked) => list.has(picked)) : list.has(display);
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
    return cellPassesRule(ctx, rule, sheet.scalar(r, c), sheet.display(r, c));
}

// The card a validated cell shows: why its value was rejected, or what to type.
type ValidationHint = {
    kind: 'invalid' | 'prompt';
    text: string;
    position: CellRect;
};

// What a hint sentence calls each type of number.
const NUMBER_NAMES: Readonly<Record<string, string>> = {
    number: 'a number',
    number_integer: 'a whole number',
    number_decimal: 'a decimal number',
};

// The words for a condition, keyed loosely because a stored one is free-form.
export const CONDITION_NAMES: Readonly<Record<string, string>> = {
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

export const TEXT_CONDITION_NAMES: Readonly<Record<string, string>> = {
    include: 'contains',
    exclude: 'does not contain',
    equal: 'is exactly',
};

// Whether a condition compares with two values.
export function isBetween(condition: string): boolean {
    return condition === 'between' || condition === 'notBetween';
}

// A rule's date as a person reads it. A stored one may be any text, which stays as it is.
export function dayText(value: string): string {
    return isCalendarDay(value) ? formatDateOnly(value) : value;
}

// "between 1 and 10", "contains ACME", "earlier than 1 Jan 2024".
export function conditionPhrase({ type, type2, value1, value2 }: DataValidationRule) {
    const label = (type === 'text_content' ? TEXT_CONDITION_NAMES : CONDITION_NAMES)[type2];
    if (!label) return '';
    const shown = (value: string) => (type === 'date' ? dayText(value) : value);
    return `${label} ${shown(value1)}${isBetween(type2) ? ` and ${shown(value2)}` : ''}`;
}

// Each rule type has two sentences: why the value in the cell was rejected, and what to type instead.
// biome-ignore-start lint/suspicious/noTemplateCurlyInString: replaceHtml fills these ${name} slots, not JavaScript
const HINT_FRAMES = {
    listInvalid: 'Input must be an item on the specified list.',
    listPrompt: 'Pick an item from the list.',
    numberInvalid: 'Input must be ${type} ${condition}.',
    numberPrompt: 'Enter ${type} ${condition}.',
    textIncludeInvalid: 'Text must contain ${value}.',
    textIncludePrompt: 'Enter text that contains ${value}.',
    textExcludeInvalid: 'Text must not contain ${value}.',
    textExcludePrompt: 'Enter text that does not contain ${value}.',
    textEqualInvalid: 'Text must be exactly ${value}.',
    textEqualPrompt: 'Enter exactly ${value}.',
    lengthInvalid: 'Text length must be ${condition}.',
    lengthPrompt: 'Enter text of length ${condition}.',
    dateInvalid: 'Date must be ${condition}.',
    checkboxInvalid: 'Input must be ${value} or ${unchecked}.',
    datePrompt: 'Enter a date ${condition}.',
};
// biome-ignore-end lint/suspicious/noTemplateCurlyInString: replaceHtml fills these ${name} slots, not JavaScript

export function describeValidationRule(rule: DataValidationRule, kind: ValidationHint['kind']) {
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
        type: NUMBER_NAMES[type] ?? '',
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
    if (!isRealNull(scalarText(sheet, r, c)) && !cellPassesRule(ctx, rule, sheet.scalar(r, c), sheet.display(r, c))) {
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
