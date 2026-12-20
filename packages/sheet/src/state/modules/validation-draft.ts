// A validation rule as the plain fields an editor shows, such as a drop-down's options one by one, and the rule those
// fields make. validationDraft reads a stored rule into a draft and validationRule builds the rule back, or says why it
// can't, so an editor has one check. What the person left as it was is stored as it was, so new help text leaves
// imported values alone. A new rule's options come from the cells, and misfits finds the cells a rule refuses.

import { dateSerial } from '@workspace/formula/text';
import { isCalendarDay } from '@workspace/lib/date';
import type { DataValidationRule, ListOption } from '@workspace/lib/sheets';
import { isValueCondition, VALUE_COUNT } from '@workspace/lib/sheets';
import { MAX_SHORT_TEXT } from '@workspace/lib/sheets/limits';
import type { Rect, ValidationRecord } from '@workspace/lib/sheets/ops';
import { isEqual } from 'es-toolkit';
import { isRealNull } from '../../engine/validation';
import type { Context } from '../context';
import { byRow } from '../utils';
import { scalarText } from './cell';
import type { RuleProblem } from './condition-draft';
import { valueProblem } from './condition-draft';
import type { TextMatch } from './data-validation';
import { cellPassesRule, dayOf, TEXT_CONDITION_NAMES } from './data-validation';
import { NO_RANGE_MESSAGE, rangesText, refText, ruleRanges, typedRef } from './rule-ranges';

export type ValidationKind = DataValidationRule['type'] | 'whole';

// The book, and the sheet the rule is on, which the grid may have left.
type RuleSheet = Pick<Context, 'book' | 'currentSheetId'>;

// `type` is a rule's type, but a list from a range is a 'range' and a whole number a 'whole', `type2` a
// condition or a text match. A date is YYYY-MM-DD, as a date field holds it.
export type ValidationDraft = {
    ranges: string;
    type: string;
    type2: string;
    value1: string;
    value2: string;
    options: readonly ListOption[];
    several: boolean;
    prohibitInput: boolean;
    hintShow: boolean;
    hintValue: string;
};

export const COMMA_MESSAGE = "An option can't contain a comma";

// Why the values of a condition are refused.
const VALUE_REFUSALS = {
    both: 'Enter both values',
    number: 'Enter a number',
    length: 'Enter a whole number, 0 or more',
    text: 'Enter some text',
    date: 'Select a date',
    order: 'The second value must be at least the first',
    dateOrder: 'The second date must not be before the first',
} as const;

const MAX_OPTIONS = 50;
const MAX_MISFITS = 1000;
// What one look over a rule's cells reads, as a rule may cover a column of a million.
const MAX_CELLS_READ = 100_000;

// A drop-down of the texts the ranges' cells show.
export function newValidationDraft(ctx: RuleSheet, ranges: string): ValidationDraft {
    return {
        ranges,
        type: 'list',
        type2: '',
        value1: '',
        value2: '',
        options: cellOptions(ctx, ruleRanges(ranges) ?? []),
        several: false,
        prohibitInput: false,
        hintShow: false,
        hintValue: '',
    };
}

export function cellOptions(ctx: RuleSheet, ranges: readonly Rect[]): ListOption[] {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    const options = new Set<string>();
    const listed = () => [...options].map((text) => ({ text }));
    if (!sheet) return [];
    let left = MAX_CELLS_READ;
    for (const range of ranges) {
        const held: { r: number; c: number }[] = [];
        for (const cell of sheet.values(range)) {
            if (left === 0) break;
            left -= 1;
            held.push(cell);
        }
        // Row by row, as a person reads them: the book walks its cells a column at a time.
        for (const { r, c } of held.sort(byRow)) {
            const text = sheet.display(r, c);
            if (!isRealNull(text) && !text.includes(',') && text.length <= MAX_SHORT_TEXT) options.add(text);
            if (options.size === MAX_OPTIONS) return listed();
        }
    }
    return listed();
}

export function validationDraft({ book }: RuleSheet, { ranges, rule }: Readonly<ValidationRecord>): ValidationDraft {
    const draft = {
        ranges: rangesText(ranges),
        type: rule.type,
        type2: '',
        value1: '',
        value2: '',
        options: [],
        several: false,
        prohibitInput: rule.reject === 1,
        hintShow: rule.help !== undefined,
        hintValue: rule.help ?? '',
    };
    switch (rule.type) {
        case 'list':
            if ('options' in rule) return { ...draft, options: rule.options, several: rule.several === 1 };
            return { ...draft, type: 'range', value1: refText(book, rule.source), several: rule.several === 1 };
        case 'tickBox':
            return { ...draft, value1: rule.checked, value2: rule.unchecked };
        case 'text':
            return { ...draft, type2: rule.match, value1: rule.text };
        case 'number':
        case 'length':
        case 'date': {
            const text = rule.type === 'date' ? dayOf : String;
            const [first, second] = rule.values;
            return {
                ...draft,
                type: validationKind(rule),
                type2: rule.condition,
                value1: text(first),
                value2: second === undefined ? '' : text(second),
            };
        }
    }
}

// A rule's type as a draft names it, a whole number by its kind.
export function validationKind(rule: Readonly<DataValidationRule>): ValidationKind {
    return rule.type === 'number' ? (rule.kind ?? 'number') : rule.type;
}

// The rule a draft makes on its sheet, or why it can't be saved. `held` is the rule the draft edits.
export function validationRule(
    ctx: RuleSheet,
    draft: ValidationDraft,
    held?: Readonly<ValidationRecord>,
): { ranges: Rect[]; rule: DataValidationRule } | RuleProblem {
    const { prohibitInput, hintShow, hintValue } = draft;
    const ranges = ruleRanges(draft.ranges);
    if (!ranges) return { field: 'ranges', message: NO_RANGE_MESSAGE };
    // An import holds values the check refuses or rewrites, such as options with spaces around them.
    const sameValues =
        held &&
        isEqual({ ...validationDraft(ctx, held), ranges: draft.ranges, prohibitInput, hintShow, hintValue }, draft);
    const checked = sameValues ? withoutNote(held.rule) : typedRule(ctx, draft);
    if ('message' in checked) return checked;
    return { ranges, rule: { ...checked, ...(hintShow && { help: hintValue }), ...(prohibitInput && { reject: 1 }) } };
}

// The cells that hold a value the rule refuses, and whether there may be more than it gives.
export function misfits(
    ctx: RuleSheet,
    ranges: readonly Rect[],
    rule: DataValidationRule,
): { cells: readonly { r: number; c: number }[]; more: boolean } {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    const cells: { r: number; c: number }[] = [];
    if (!sheet) return { cells, more: false };
    let read = 0;
    for (const range of ranges) {
        for (const { r, c } of sheet.values(range)) {
            if (read === MAX_CELLS_READ) return { cells, more: true };
            read += 1;
            if (isRealNull(scalarText(sheet, r, c))) continue;
            if (cellPassesRule(ctx, rule, sheet.scalar(r, c), sheet.display(r, c))) continue;
            if (cells.length === MAX_MISFITS) return { cells, more: true };
            cells.push({ r, c });
        }
    }
    return { cells, more: false };
}

// A rule without its help and reject, which the draft sets on their own.
function withoutNote({ help, reject, ...rule }: DataValidationRule): DataValidationRule {
    return rule;
}

// The rule a draft's fields make, or why they make none.
function typedRule(ctx: RuleSheet, draft: ValidationDraft): DataValidationRule | RuleProblem {
    const { type, type2, value1, value2, options, several } = draft;
    const picks = several ? { several: 1 as const } : {};
    switch (type) {
        case 'range': {
            const source = typedRef(ctx.book, value1, ctx.currentSheetId);
            return source ? { type: 'list', source, ...picks } : valueProblem(NO_RANGE_MESSAGE);
        }
        case 'list': {
            const named = new Map<string, ListOption>();
            for (const option of options) {
                const text = option.text.trim();
                if (text !== '' && !named.has(text)) named.set(text, { ...option, text });
            }
            if (named.size === 0) return valueProblem('Add at least one option');
            if (several && [...named.keys()].some((text) => text.includes(','))) return valueProblem(COMMA_MESSAGE);
            return { type: 'list', options: [...named.values()], ...picks };
        }
        case 'tickBox':
            return value1 === '' || value2 === ''
                ? valueProblem(VALUE_REFUSALS.both, value1 === '' ? 0 : 1)
                : { type, checked: value1, unchecked: value2 };
        case 'text':
            return isTextMatch(type2) && value1 !== ''
                ? { type, match: type2, text: value1 }
                : valueProblem(VALUE_REFUSALS.text);
    }
    if (!isValueCondition(type2)) return valueProblem(VALUE_REFUSALS.number);
    const condition = type2;
    const date = type === 'date';
    const length = type === 'length';
    const read = (VALUE_COUNT[condition] === 2 ? [value1, value2] : [value1]).map(date ? daySerial : numberOf);
    const at = read.findIndex((n) => !Number.isFinite(n) || (length && !(Number.isInteger(n) && n >= 0)));
    if (at >= 0) {
        return valueProblem(date ? VALUE_REFUSALS.date : length ? VALUE_REFUSALS.length : VALUE_REFUSALS.number, at);
    }
    const values = ordered(read, date ? VALUE_REFUSALS.dateOrder : VALUE_REFUSALS.order);
    if ('message' in values) return values;
    if (date) return { type: 'date', condition, values };
    if (length) return { type: 'length', condition, values };
    return { type: 'number', ...(type === 'whole' && { kind: type }), condition, values };
}

// The one or two values a rule compares with, or why the second falls before the first.
function ordered(values: readonly number[], order: string): [number] | [number, number] | RuleProblem {
    const [first, second] = values;
    if (second === undefined) return [first];
    return second < first ? valueProblem(order, 1) : [first, second];
}

function numberOf(text: string): number {
    return text.trim() === '' ? Number.NaN : Number(text);
}

// A YYYY-MM-DD day's serial, NaN for one that is no day or falls before the first serial a rule holds.
function daySerial(text: string): number {
    if (!isCalendarDay(text)) return Number.NaN;
    const [year, month, day] = text.split('-').map(Number);
    const serial = dateSerial(year, month, day);
    return serial >= 0 ? serial : Number.NaN;
}

function isTextMatch(value: string): value is TextMatch {
    return Object.hasOwn(TEXT_CONDITION_NAMES, value);
}
