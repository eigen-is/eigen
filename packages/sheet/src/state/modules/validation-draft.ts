// A validation rule as the plain fields an editor shows, such as a drop-down's options one by one, and the rule those
// fields make. validationDraft reads a stored rule into a draft and validationRule builds the rule back, or says why it
// can't, so an editor has one check. What the person left as it was is stored as it was, so new help text leaves
// imported values alone. A new rule's options come from the cells, and misfits finds the cells a rule refuses.

import type { DataValidationRule } from '@workspace/lib/sheets';
import type { Rect, ValidationRecord } from '@workspace/lib/sheets/ops';
import dayjs from 'dayjs';
import { isEqual } from 'es-toolkit';
import { iscelldata } from '../../engine/formula-utils';
import { isdatetime, isRealNull } from '../../engine/validation';
import type { Context } from '../context';
import { referenceRange, scalarText } from './cell';
import type { RuleProblem } from './condition-draft';
import { valueProblem } from './condition-draft';
import { cellPassesRule } from './data-validation';
import { NO_RANGE_MESSAGE, rangesText, ruleRanges } from './rule-ranges';

// The book, and the sheet the rule is on, which the grid may have left.
type RuleSheet = Pick<Context, 'book' | 'currentSheetId'>;

export type ValidationDraft = {
    ranges: string;
    // A drop-down whose options are the cells value1 names is a 'range' here, and a 'dropdown' once stored.
    type: string;
    type2: string;
    value1: string;
    value2: string;
    options: readonly string[];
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
        type: 'dropdown',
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

export function cellOptions(ctx: RuleSheet, ranges: readonly Rect[]): string[] {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    const options = new Set<string>();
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
        for (const { r, c } of held.sort((a, b) => a.r - b.r || a.c - b.c)) {
            const text = sheet.display(r, c);
            if (!isRealNull(text) && !text.includes(',')) options.add(text);
            if (options.size === MAX_OPTIONS) return [...options];
        }
    }
    return [...options];
}

export function validationDraft({ ranges, rule }: Readonly<ValidationRecord>): ValidationDraft {
    const { type, type2, value1, value2, prohibitInput = false, hintShow = false, hintValue = '' } = rule;
    const draft = {
        ranges: rangesText(ranges),
        type,
        type2,
        value1,
        value2,
        options: [],
        several: false,
        prohibitInput,
        hintShow,
        hintValue,
    };
    if (type !== 'dropdown') return draft;
    const several = type2 === 'true';
    if (iscelldata(value1)) return { ...draft, type: 'range', type2: '', several };
    return { ...draft, type2: '', value1: '', options: value1.split(',').filter((option) => option !== ''), several };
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
    // An import, or a list typed with spaces, holds values the check refuses or rewrites.
    const sameValues =
        held && isEqual({ ...validationDraft(held), ranges: draft.ranges, prohibitInput, hintShow, hintValue }, draft);
    const checked = sameValues ? held.rule : typedRule(ctx, draft);
    if ('message' in checked) return checked;
    return { ranges, rule: { ...checked, prohibitInput, hintShow, hintValue } };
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

// The type and values a draft's fields make, or why they make none.
function typedRule(
    ctx: RuleSheet,
    { type, type2, value1, value2, options, several }: ValidationDraft,
): DataValidationRule | RuleProblem {
    if (type === 'range') {
        const source = value1.trim();
        return referenceRange(ctx, source) ? listOf(source, several) : valueProblem(NO_RANGE_MESSAGE);
    }
    if (type === 'dropdown') {
        const named = new Set(options.map((option) => option.trim()).filter((option) => option !== ''));
        if (named.size === 0) return valueProblem('Add at least one option');
        const list = [...named].join(',');
        if (options.some((option) => option.includes(','))) return valueProblem(COMMA_MESSAGE);
        return iscelldata(list) ? valueProblem("An option can't be a cell, such as A1") : listOf(list, several);
    }
    const rule = { type, type2, value1, value2 };
    return typedProblem(rule) ?? rule;
}

function listOf(value1: string, several: boolean): DataValidationRule {
    return { type: 'dropdown', type2: several ? 'true' : '', value1, value2: '' };
}

// What is wrong with the values a rule compares against, such as a text to include that is empty or a range that ends
// below its start, or undefined when the rule can be saved.
function typedProblem({ type, type2, value1, value2 }: DataValidationRule): RuleProblem | undefined {
    const { both, number, length, text, date, order, dateOrder } = VALUE_REFUSALS;
    const between = type2 === 'between' || type2 === 'notBetween';
    const values = between || type === 'checkbox' ? [value1, value2] : [value1];
    const refused = (message: string, accepts: (value: string) => boolean) => {
        const at = values.findIndex((value) => !accepts(value));
        return at < 0 ? undefined : valueProblem(message, at);
    };
    const reversed = () => (between && Number(value2) < Number(value1) ? valueProblem(order, 1) : undefined);
    switch (type) {
        case 'checkbox':
            return refused(both, isFilled);
        case 'text_content':
            return refused(text, isFilled);
        case 'number':
        case 'number_integer':
        case 'number_decimal':
            return refused(number, startsWithNumber) ?? reversed();
        case 'text_length':
            return refused(length, isLength) ?? reversed();
        case 'date':
            return (
                refused(date, (value) => isdatetime(value)) ??
                (between && dayjs(value1).isAfter(value2) ? valueProblem(dateOrder, 1) : undefined)
            );
    }
}

const isFilled = (value: string) => value !== '';
const startsWithNumber = (value: string) => !Number.isNaN(parseFloat(value));
const isLength = (value: string) => startsWithNumber(value) && Number.isInteger(Number(value)) && Number(value) >= 0;
