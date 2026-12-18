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
import { cellPassesRule } from './data-validation';
import { NO_RANGE_MESSAGE, rangesText, ruleRanges } from './rule-ranges';

export type ValidationDraft = {
    ranges: string;
    // A drop-down whose options are the cells value1 names is a 'range' here, and a 'dropdown' once stored.
    type: DataValidationRule['type'] | 'range';
    type2: string;
    value1: string;
    value2: string;
    options: readonly string[];
    several: boolean;
    prohibitInput: boolean;
    hintShow: boolean;
    hintValue: string;
};

const MAX_OPTIONS = 50;
const MAX_MISFITS = 1000;
// What one look over a rule's cells reads, as a rule may cover a column of a million.
const MAX_CELLS_READ = 100_000;

// A drop-down of the texts the ranges' cells show.
export function newValidationDraft(ctx: Context, ranges: string): ValidationDraft {
    return {
        ranges,
        type: 'dropdown',
        type2: '',
        value1: '',
        value2: '',
        options: cellOptions(ctx, ruleRanges(ctx, ranges) ?? []),
        several: false,
        prohibitInput: false,
        hintShow: false,
        hintValue: '',
    };
}

export function cellOptions(ctx: Context, ranges: readonly Rect[]): string[] {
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

// The rule a draft makes on the context's sheet, or why it can't be saved. `held` is the rule the draft edits.
export function validationRule(
    ctx: Context,
    draft: ValidationDraft,
    held?: Readonly<ValidationRecord>,
): { ranges: Rect[]; rule: DataValidationRule } | RuleProblem {
    const { prohibitInput, hintShow, hintValue } = draft;
    const ranges = ruleRanges(ctx, draft.ranges);
    if (!ranges) return { field: 'ranges', message: NO_RANGE_MESSAGE };
    // An import, or a list typed with spaces, holds values the check refuses or rewrites.
    const sameValues =
        held && isEqual({ ...validationDraft(held), ranges: draft.ranges, prohibitInput, hintShow, hintValue }, draft);
    const checked = sameValues ? held.rule : typedRule(ctx, draft);
    if (typeof checked === 'string') return { field: 'value', message: checked };
    return { ranges, rule: { ...checked, prohibitInput, hintShow, hintValue } };
}

// The cells that hold a value the rule refuses, and whether there may be more than it gives.
export function misfits(
    ctx: Context,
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
    ctx: Context,
    { type, type2, value1, value2, options, several }: ValidationDraft,
): DataValidationRule | string {
    if (type === 'range') {
        const source = value1.trim();
        return referenceRange(ctx, source) ? listOf(source, several) : NO_RANGE_MESSAGE;
    }
    if (type === 'dropdown') {
        const named = new Set(options.map((option) => option.trim()).filter((option) => option !== ''));
        if (named.size === 0) return 'Add at least one option';
        const list = [...named].join(',');
        if (options.some((option) => option.includes(','))) return "An option can't contain a comma";
        return iscelldata(list) ? "An option can't be a cell, such as A1" : listOf(list, several);
    }
    const rule = { type, type2, value1, value2 };
    return validationValueProblem(rule) ?? rule;
}

function listOf(value1: string, several: boolean): DataValidationRule {
    return { type: 'dropdown', type2: several ? 'true' : '', value1, value2: '' };
}

// What is wrong with the values a rule compares against, such as a text to include that is empty or a range that ends
// below its start, or undefined when the rule can be saved.
export function validationValueProblem({ type, type2, value1, value2 }: DataValidationRule): string | undefined {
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
