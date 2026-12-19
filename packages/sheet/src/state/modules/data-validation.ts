// What a data-validation rule does on the grid, such as a drop-down list, a tick box or a number condition. This
// module checks a value against its rule, reads a list rule's items, picks the options a cell shows as pills and puts a
// rule into words, such as the hint a selected cell shows. Its callers include the painter and the typing writer, which refuses a value a rule prohibits.
// Which rule covers a cell is the book's to say.

import { serialDate } from '@workspace/formula/text';
import { formatDateOnly } from '@workspace/lib/date';
import type { ListOption, ValueCondition } from '@workspace/lib/sheets';
import type { Book } from '../../engine/book/handle';
import { booleanDisplay } from '../../engine/format';
import { isRealNull, isRealNum } from '../../engine/validation';
import type { Context } from '../context';
import type { CellRect, DataValidationRule } from '../types';
import { byRow, replaceHtml } from '../utils';
import { scalarText, shownRange } from './cell';
import { cellRectAt } from './location';

// A value checked against a rule, as a cell holds or shows it.
type CellValueForValidation = string | number | boolean | null | undefined;
type TickBoxRule = Extract<DataValidationRule, { type: 'tickBox' }>;
type TextMatch = Extract<DataValidationRule, { type: 'text' }>['match'];

// A list rule's items as text, read once for each version of the book, as the painter checks every validated cell it
// paints. The rule keeps its object from version to version while nobody changes it.
const lists = new WeakMap<DataValidationRule, { book: Book; items: ReadonlySet<string> }>();

// The items of a list rule, its options or the texts its source's cells show, and none for a rule of another type.
export function dropdownItems(ctx: Pick<Context, 'book'>, rule: DataValidationRule): ReadonlySet<string> {
    const kept = lists.get(rule);
    if (kept?.book === ctx.book) return kept.items;
    const items = new Set<string>();
    if (rule.type === 'list' && 'options' in rule) {
        for (const { text } of rule.options) items.add(text);
    } else if (rule.type === 'list' && rule.source) {
        const range = shownRange(ctx.book, rule.source);
        const sheet = range && ctx.book.sheet(range.sheetId);
        if (range && sheet) {
            // Row by row, as the list shows them: the book walks its cells a column at a time.
            const held = [...sheet.values([range.row[0], range.column[0], range.row[1], range.column[1]])];
            for (const { r, c } of held.sort(byRow)) {
                const value = sheet.scalar(r, c);
                if (value !== null && value !== '') items.add(sheet.text(r, c) || String(value));
            }
        }
    }
    lists.set(rule, { book: ctx.book, items });
    return items;
}

// The typed options of a list that has a color by their text, and none for a list without one.
const pillOptions = new WeakMap<DataValidationRule, ReadonlyMap<string, ListOption>>();

// The options a cell shows as pills, left to right: each value of a typed list with a colored option, gray for an
// option without one. None when a value is no option, which the cell shows as text with its invalid mark.
export function cellPills(rule: DataValidationRule, display: string): readonly ListOption[] {
    if (rule.type !== 'list' || !('options' in rule) || display === '') return [];
    let options = pillOptions.get(rule);
    if (!options) {
        const colored = rule.options.some(({ color }) => color !== undefined);
        options = new Map(colored ? rule.options.map((option) => [option.text, option]) : []);
        pillOptions.set(rule, options);
    }
    const pills = (rule.several ? display.split(',') : [display]).map((value) => options.get(value));
    return pills.every((pill) => pill !== undefined) ? pills : [];
}

// A cell's value against its rule, held or typed: a list rule checks `display`, the text the cell shows, any other rule
// the value.
export function cellPassesRule(
    ctx: Pick<Context, 'book'>,
    rule: DataValidationRule,
    value: CellValueForValidation,
    display: string,
): boolean {
    switch (rule.type) {
        case 'list': {
            const list = dropdownItems(ctx, rule);
            // A rule that allows several values stores them comma-separated, and each one must be on the list.
            return rule.several ? display.split(',').every((picked) => list.has(picked)) : list.has(display);
        }
        case 'tickBox': {
            if (isRealNull(value)) return true;
            const named = String(value).toUpperCase();
            return named === rule.checked.toUpperCase() || named === rule.unchecked.toUpperCase();
        }
        case 'number':
            if (!isRealNum(value)) return false;
            if (rule.kind === 'whole' && Number(value) % 1 !== 0) return false;
            return meetsCondition(Number(value), rule.condition, rule.values);
        case 'text': {
            const text = String(value ?? '');
            if (rule.match === 'contains') return text.includes(rule.text);
            if (rule.match === 'notContains') return !text.includes(rule.text);
            return text === rule.text;
        }
        case 'length':
            return meetsCondition(String(value ?? '').length, rule.condition, rule.values);
        case 'date':
            return typeof value === 'number' && meetsCondition(value, rule.condition, rule.values);
    }
}

function meetsCondition(n: number, condition: ValueCondition, [v1, v2 = v1]: readonly number[]): boolean {
    const inside = n >= Math.min(v1, v2) && n <= Math.max(v1, v2);
    switch (condition) {
        case 'between':
            return inside;
        case 'notBetween':
            return !inside;
        case 'equal':
            return n === v1;
        case 'notEqual':
            return n !== v1;
        case 'greaterThan':
            return n > v1;
        case 'lessThan':
            return n < v1;
        case 'greaterThanOrEqual':
            return n >= v1;
        case 'lessThanOrEqual':
            return n <= v1;
    }
}

// A tick box rule names the value that counts as checked and stores no second flag, so a TRUE that was imported, typed
// or computed shows ticked. These are the engine's own boolean texts, the ones a recalculated formula writes.
export const CHECKBOX_CHECKED_VALUE = booleanDisplay(true);
export const CHECKBOX_UNCHECKED_VALUE = booleanDisplay(false);

export function isCheckboxChecked(rule: TickBoxRule, cellValue: CellValueForValidation): boolean {
    if (isRealNull(cellValue)) return false;
    return String(cellValue).toUpperCase() === rule.checked.toUpperCase();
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
    if (rule?.type !== 'tickBox' || !sheet || sheet.hasFormula(r, c)) return false;
    return cellPassesRule(ctx, rule, sheet.scalar(r, c), sheet.display(r, c));
}

type HintKind = 'invalid' | 'prompt';
// The card a validated cell shows: why its value was rejected, or what to type.
type ValidationHint = { kind: HintKind; text: string; position: CellRect };

export const CONDITION_NAMES: Readonly<Record<ValueCondition, string>> = {
    between: 'between',
    notBetween: 'not between',
    equal: 'equal to',
    notEqual: 'not equal to',
    greaterThan: 'greater than',
    lessThan: 'less than',
    greaterThanOrEqual: 'greater than or equal to',
    lessThanOrEqual: 'less than or equal to',
};

// A date rule compares in the words of time.
export const DATE_CONDITION_NAMES: Readonly<Record<ValueCondition, string>> = {
    ...CONDITION_NAMES,
    greaterThan: 'later than',
    lessThan: 'earlier than',
    greaterThanOrEqual: 'not earlier than',
    lessThanOrEqual: 'not later than',
};

export const TEXT_CONDITION_NAMES: Readonly<Record<TextMatch, string>> = {
    contains: 'contains',
    notContains: 'does not contain',
    exactly: 'is exactly',
};

// Whether a condition compares with two values.
export function isBetween(condition: string): boolean {
    return condition === 'between' || condition === 'notBetween';
}

// A day serial as YYYY-MM-DD, as a date field holds it.
export function dayOf(serial: number): string {
    const { year, month, day } = serialDate(serial);
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

// A rule's date as a person reads it.
export function dayText(serial: number): string {
    return formatDateOnly(dayOf(serial));
}

// "between 1 and 10", "contains ACME", "earlier than 1 Jan 2024"; nothing for a list or a tick box.
export function conditionPhrase(rule: DataValidationRule): string {
    if (rule.type === 'text') return `${TEXT_CONDITION_NAMES[rule.match]} ${rule.text}`;
    if (rule.type !== 'number' && rule.type !== 'length' && rule.type !== 'date') return '';
    const date = rule.type === 'date';
    const shown = (value: number) => (date ? dayText(value) : String(value));
    const [first, second] = rule.values;
    const label = (date ? DATE_CONDITION_NAMES : CONDITION_NAMES)[rule.condition];
    return `${label} ${shown(first)}${second === undefined ? '' : ` and ${shown(second)}`}`;
}

// Each rule type, and each text match, has two sentences: why the value in the cell was rejected, and what to type
// instead. A tick box needs no prompt, so a valid one shows no card.
// biome-ignore-start lint/suspicious/noTemplateCurlyInString: replaceHtml fills these ${name} slots, not JavaScript
const HINT_FRAMES: Record<Exclude<DataValidationRule['type'], 'text'> | TextMatch, Record<HintKind, string>> = {
    list: { invalid: 'Input must be an item on the specified list.', prompt: 'Pick an item from the list.' },
    number: { invalid: 'Input must be ${type} ${condition}.', prompt: 'Enter ${type} ${condition}.' },
    contains: { invalid: 'Text must contain ${value}.', prompt: 'Enter text that contains ${value}.' },
    notContains: { invalid: 'Text must not contain ${value}.', prompt: 'Enter text that does not contain ${value}.' },
    exactly: { invalid: 'Text must be exactly ${value}.', prompt: 'Enter exactly ${value}.' },
    length: { invalid: 'Text length must be ${condition}.', prompt: 'Enter text of length ${condition}.' },
    date: { invalid: 'Date must be ${condition}.', prompt: 'Enter a date ${condition}.' },
    tickBox: { invalid: 'Input must be ${value} or ${unchecked}.', prompt: '' },
};
// biome-ignore-end lint/suspicious/noTemplateCurlyInString: replaceHtml fills these ${name} slots, not JavaScript

export function describeValidationRule(rule: DataValidationRule, kind: HintKind): string {
    const frame = HINT_FRAMES[rule.type === 'text' ? rule.match : rule.type][kind];
    if (!frame) return '';
    // A rule's value comes from a collaborator or an imported file, and String.replace would read a `$&` or `$1` in it
    // as a pattern. replaceHtml puts the value in as plain text.
    return replaceHtml(frame, {
        type: rule.type === 'number' ? (rule.kind === 'whole' ? 'a whole number' : 'a number') : '',
        condition: conditionPhrase(rule),
        value: rule.type === 'text' ? rule.text : rule.type === 'tickBox' ? rule.checked : '',
        unchecked: rule.type === 'tickBox' ? rule.unchecked : '',
    });
}

// What the card says and where, worked out from the focus cell on every render.
export function getValidationHint(ctx: Context, r: number, c: number): ValidationHint | undefined {
    const rule = getCellDataValidation(ctx, r, c);
    if (!rule) return undefined;
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet) return undefined;

    let kind: HintKind | undefined;
    let text = '';
    // One card serves both, and a rejection wins because it is more urgent than the prompt.
    if (!isRealNull(scalarText(sheet, r, c)) && !cellPassesRule(ctx, rule, sheet.scalar(r, c), sheet.display(r, c))) {
        kind = 'invalid';
        text = describeValidationRule(rule, 'invalid');
    } else if (rule.help !== undefined) {
        kind = 'prompt';
        text = rule.help || describeValidationRule(rule, 'prompt');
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
    if (getCellDataValidation(ctx, r, c)?.type !== 'list') return;

    const { top, bottom, left, right } = cellRectAt(ctx, r, c);

    anchor.style.display = 'block';
    anchor.style.maxWidth = `${right - left}px`;
    anchor.style.maxHeight = `${bottom - top}px`;
    anchor.style.left = `${right - LIST_ANCHOR_SIZE}px`;
    anchor.style.top = `${top + (bottom - top - LIST_ANCHOR_SIZE) / 2 - 2}px`;
}
