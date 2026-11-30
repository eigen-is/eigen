// What a data-validation rule does on the grid, such as a drop-down list, a tick box or a number condition. This
// module checks a value against its rule, lays out tick boxes and list chevrons for the painter and the hit test,
// writes the hint a selected cell shows, and checks the draft the data-validation dialog edits. Which rule covers a
// cell is the book's to say.

import { REFERENCE_COLUMN_COUNT, REFERENCE_ROW_COUNT } from '@workspace/lib/sheets';
import type { CellAttrs } from '@workspace/lib/sheets/ops';
import type { Sheet } from '../../engine/book/handle';
import { booleanDisplay, dateToSerial, verticalAlign } from '../../engine/format';
import { iscelldata } from '../../engine/formula-utils';
import type { Context } from '../context';
import type { CellRect, DataValidationDraft, DataValidationRule, PixelRect, SingleRange } from '../types';
import { replaceHtml } from '../utils';
import { getRangeByTxt, referenceRange, scalarText } from './cell';
import { cellRectAt } from './location';
import { diff, isdatetime, isRealNull, isRealNum } from './validation';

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

// A value checked against a rule, as a cell holds or shows it.
type CellValueForValidation = string | number | boolean | null | undefined;

export function getDropdownList(ctx: Context, txt: string) {
    const list = new Set<string | number | boolean>();
    if (iscelldata(txt)) {
        const range = referenceRange(ctx, txt);
        const sheet = range && ctx.book.sheet(range.sheetId ?? ctx.currentSheetId);
        if (!sheet) return [];
        // Row by row, as the list shows them: the book walks its cells a column at a time.
        const held = [...sheet.values([range.row[0], range.column[0], range.row[1], range.column[1]])];
        for (const { r, c } of held.sort((a, b) => a.r - b.r || a.c - b.c)) {
            const value = sheet.scalar(r, c);
            if (value) list.add(sheet.text(r, c) || value);
        }
    } else {
        for (const item of txt.split(',')) {
            if (item.length > 0) list.add(item);
        }
    }
    return [...list];
}

function validateCellData(ctx: Context, item: DataValidationRule, value: CellValueForValidation) {
    const { type, type2, value1, value2 } = item;
    if (type === 'dropdown') {
        const list = new Set(getDropdownList(ctx, value1).map(String));

        // A rule that allows several values stores them comma-separated, and each one must be on the list.
        if (type2 && value != null && value !== '') {
            return String(value)
                .split(',')
                .every((i) => list.has(i));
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

// The tick box's side in px. The painter and the hit test both place it through checkboxRect, so they agree.
const CHECKBOX_SIZE = 10;
// The same padding the painter keeps inside a cell.
const CHECKBOX_PADDING = 2;

// A square glyph inside a cell's text box, such as the tick box or the list chevron. The painter works in canvas
// pixels and the hit test in sheet pixels, and the glyph sits at the same offset from the box in both.
export type CellGlyphRect = { x: number; y: number; size: number };

// The box a cell lays its text out in, from the painter's edges of the cell less the grid lines: one pixel at the top,
// two off the width and the height. A hit test passes the same edges in sheet pixels.
export function cellTextBox(left: number, top: number, right: number, bottom: number): PixelRect {
    return { left, top: top + 1, width: right - left - 2, height: bottom - top - 2 };
}

export function isCheckboxChecked(item: DataValidationRule, cellValue: CellValueForValidation) {
    if (isRealNull(cellValue)) return false;
    return String(cellValue).toUpperCase() === item.value1.toUpperCase();
}

// A tick box sits where the cell's own alignment puts it, and in the center without one, as in Google Sheets: General
// alignment does not move it.
export function checkboxRect(box: PixelRect, look: Readonly<CellAttrs>): CellGlyphRect {
    let x = box.left + (box.width - CHECKBOX_SIZE) / 2;
    if (look.ht === 1) {
        x = box.left + CHECKBOX_PADDING;
    } else if (look.ht === 2) {
        x = box.left + box.width - CHECKBOX_PADDING - CHECKBOX_SIZE;
    }

    let y = box.top + (box.height - CHECKBOX_SIZE) / 2;
    const vertical = verticalAlign(look);
    if (vertical === '1') {
        y = box.top + CHECKBOX_PADDING;
    } else if (vertical === '2') {
        y = box.top + box.height - CHECKBOX_PADDING - CHECKBOX_SIZE;
    }

    return { x, y, size: CHECKBOX_SIZE };
}

// The rule that governs one cell on the current sheet, as getCellHyperlink finds a cell's link.
export function getCellDataValidation(ctx: Context, r: number, c: number) {
    return ctx.book.sheet(ctx.currentSheetId)?.validation(r, c)?.rule;
}

// A cell of the book against its rule, as cellPassesRule checks a cell of the matrix: a list rule checks `display`, the
// text the cell shows, any other rule its value.
export function sheetCellPassesRule(
    ctx: Context,
    rule: DataValidationRule,
    sheet: Sheet,
    r: number,
    c: number,
    display: string,
) {
    if (rule.type === 'dropdown') return validateCellData(ctx, rule, display);
    return validateCellData(ctx, rule, sheet.scalar(r, c));
}

// Only a click on the box toggles it. A click anywhere else in the cell just selects the cell, so a tick box can be
// copied, filled and read in the formula bar without flipping. A cell that fails the rule paints no box to click.
export function isCheckboxClick(ctx: Context, r: number, c: number, box: PixelRect, x: number, y: number) {
    const rule = getCellDataValidation(ctx, r, c);
    if (rule?.type !== 'checkbox') return false;
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet || !sheetCellPassesRule(ctx, rule, sheet, r, c, sheet.display(r, c))) return false;
    const look = sheet.look(r, c);
    const rect = checkboxRect(box, look);
    return x >= rect.x && x < rect.x + rect.size && y >= rect.y && y < rect.y + rect.size;
}

// Whether a press or a key toggles the cell's tick box: the grid may edit, the cell's rule is a tick box, and a box is
// painted there. A box a formula computes can't be toggled, as a write would replace the formula, and a cell that
// fails the rule shows its value and no box.
export function holdsTickBox(ctx: Context, r: number, c: number) {
    if (!ctx.allowEdit) return false;
    const rule = getCellDataValidation(ctx, r, c);
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (rule?.type !== 'checkbox' || !sheet || sheet.hasFormula(r, c)) return false;
    return sheetCellPassesRule(ctx, rule, sheet, r, c, sheet.display(r, c));
}

// A list rule paints its chevron on every cell it covers, selected or not, so keyboard users and viewers who can't edit
// see the list too. These are the glyph's side in pixels and its gap from the cell's right edge.
const DROPDOWN_CHEVRON_SIZE = 8;
const DROPDOWN_CHEVRON_PADDING = 2;
// The click target around the glyph is wide enough for a finger, as the filter button's is.
const DROPDOWN_CHEVRON_HIT_WIDTH = 20;
// The narrowest text box that still gets a chevron: the glyph, its padding, and as much again clear to its left. In a
// narrower cell the glyph would look like the cell's content, so it is left out, as Google Sheets does.
const DROPDOWN_CHEVRON_MIN_WIDTH = DROPDOWN_CHEVRON_SIZE * 2 + DROPDOWN_CHEVRON_PADDING;

// Where the chevron sits, for the painter and the mousedown hit test alike. It is right-aligned and centered vertically
// whatever the cell's alignment, because it marks the cell and is not part of its content.
export function dropdownChevronRect(box: PixelRect): CellGlyphRect | undefined {
    if (box.width < DROPDOWN_CHEVRON_MIN_WIDTH) return undefined;
    return {
        x: box.left + box.width - DROPDOWN_CHEVRON_PADDING - DROPDOWN_CHEVRON_SIZE,
        y: box.top + (box.height - DROPDOWN_CHEVRON_SIZE) / 2,
        size: DROPDOWN_CHEVRON_SIZE,
    };
}

// A click on the chevron opens the list, as a click on the filter button opens its menu. A click anywhere else in the
// cell just selects it.
export function isDropdownChevronClick(ctx: Context, r: number, c: number, box: PixelRect, x: number, y: number) {
    if (getCellDataValidation(ctx, r, c)?.type !== 'dropdown') return false;
    const rect = dropdownChevronRect(box);
    if (!rect) return false;
    const right = rect.x + rect.size;
    return x >= right - DROPDOWN_CHEVRON_HIT_WIDTH && x <= right && y >= box.top && y <= box.top + box.height;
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
export type ValidationHint = {
    kind: 'invalid' | 'prompt';
    text: string;
    position: CellRect;
};

// "between 1 and 10", "greater than 5", "earlier than 2024-01-01".
function conditionPhrase(item: DataValidationRule) {
    const { type2, value1, value2 } = item;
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

// The warning shown when a rule refuses a typed value uses this text too, so both ways of reporting a rejected value
// say the same thing.
export function describeValidationRule(item: DataValidationRule, kind: ValidationHint['kind']) {
    const invalid = kind === 'invalid';
    const { type, type2 } = item;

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
        condition: conditionPhrase(item),
        value: item.value1,
        unchecked: item.value2,
    });
}

// What the card says and where, worked out from the focus cell on every render.
export function getValidationHint(ctx: Context, r: number, c: number): ValidationHint | undefined {
    const item = getCellDataValidation(ctx, r, c);
    if (!item) return undefined;
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet) return undefined;

    let kind: ValidationHint['kind'] | undefined;
    let text = '';
    // One card serves both, and a rejection wins because it is more urgent than the prompt.
    if (!isRealNull(scalarText(sheet, r, c)) && !sheetCellPassesRule(ctx, item, sheet, r, c, sheet.display(r, c))) {
        kind = 'invalid';
        text = describeValidationRule(item, 'invalid');
    } else if (item.hintShow) {
        kind = 'prompt';
        text = item.hintValue || describeValidationRule(item, 'prompt');
    }
    if (!kind || !text) return undefined;

    return { kind, text, position: cellRectAt(ctx, r, c) };
}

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
    anchor.style.left = `${right - 20}px`;
    anchor.style.top = `${top + (bottom - top - 20) / 2 - 2}px`;
}

// What is wrong with the values a data-validation draft compares against, such as a list with no options or a
// range that ends below its start, or undefined when the rule can be applied. The dialog shows it before OK applies.
export function validationValueProblem({ type, type2, value1, value2 }: DataValidationDraft): string | undefined {
    const v1 = parseFloat(value1).toString() !== 'NaN';
    const v2 = parseFloat(value2).toString() !== 'NaN';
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
            if (diff(value1, value2) > 0) return 'Date 2 cannot be less than date 1';
        }
    }
    return undefined;
}
