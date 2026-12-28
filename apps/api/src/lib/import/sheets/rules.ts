// The conditional formats and validations of a sheet as Eigen holds them, from what a file's reader has read of a rule:
// its operands and formulas in A1 text, its ranges and its look. A rule the engine has no words for is none, and one the
// book would refuse, as it refuses a peer's, is left out and counted.

import type { SheetFinder } from '@workspace/formula/text';
import { parseRangeText, parseStored, pinReferences, storedKey, toA1 } from '@workspace/formula/text';
import type { DataValidationRule, SingleRange, ValueCondition } from '@workspace/lib/sheets';
import {
    coalescedRanges,
    isRuleNumber,
    MAX_CONDITIONAL_FORMATS,
    MAX_VALIDATIONS,
    nextRuleOrder,
    VALUE_COUNT,
} from '@workspace/lib/sheets';
import type { ConditionalFormatRecord, DefaultRuleRecord, Rect, SheetContent } from '@workspace/lib/sheets/ops';
import { isWholeRecord } from '@workspace/lib/sheets/ops-validate';
import type { Lost } from '../../document/transform/protocol';

export type SheetRules = Pick<SheetContent['records'], 'conditionalFormat' | 'validation'>;

// A conditional format before its place among the sheet's rules is known. Omit on all kinds at once would keep only the
// fields every kind shares, so it is taken kind by kind.
type Unplaced<R> = R extends unknown ? Omit<R, 'order' | 'ranges'> : never;
export type ReadFormat = Unplaced<ConditionalFormatRecord>;
export type ReadCondition = Pick<DefaultRuleRecord, 'conditionName' | 'conditionValue'>;

// The stored key of a rule's A1 formula, read at a cell with the workbook's names written in, or undefined when it can't
// be stored.
export type RuleKey = (text: string, row: number, column: number) => string | undefined;

const COMPARISONS: Record<Exclude<ValueCondition, 'between' | 'notBetween'>, string> = {
    greaterThan: '>',
    greaterThanOrEqual: '>=',
    lessThan: '<',
    lessThanOrEqual: '<=',
    equal: '=',
    notEqual: '<>',
};

// A comparison of a cell with its operands. The engine's comparisons hold literals only, so a reference or a function
// compares in a formula, read at the first range's top-left cell. `days` shifts a number that counts from another year.
export function comparison(
    name: ValueCondition,
    operands: readonly string[],
    [row, column]: Rect,
    { key, days = 0 }: { key: RuleKey; days?: number },
): ReadCondition | undefined {
    if (operands.length === 0) return undefined;
    const literals = operands.map(literalOf);
    if (literals.every((value) => value !== null)) {
        const values = literals.map((value) =>
            days > 0 && isRuleNumber(value) ? String(Number(value) + days) : value,
        );
        return { conditionName: name, conditionValue: values };
    }
    const cell = toA1(row, column);
    if (name !== 'between' && name !== 'notBetween')
        return formulaCondition(`${cell}${COMPARISONS[name]}${operands[0]}`, [row, column], key);
    if (operands.length < 2) return undefined;
    const within = `AND(${cell}>=${operands[0]},${cell}<=${operands[1]})`;
    return formulaCondition(name === 'between' ? within : `NOT(${within})`, [row, column], key);
}

// A formula's relative references are read from the first range's top-left cell, where its key is made.
export function formulaCondition(
    formula: string,
    [row, column]: readonly [row: number, column: number, ...rest: number[]],
    key: RuleKey,
): ReadCondition | undefined {
    const stored = key(formula, row, column);
    return stored === undefined ? undefined : { conditionName: 'formula', conditionValue: [stored] };
}

// The text inside a quoted literal, whose quotes are doubled ('"say ""hi"""'), or null for an operand that is none.
export function unquoted(text: string): string | null {
    if (!(text.startsWith('"') && text.endsWith('"') && text.length >= 2)) return null;
    return text.slice(1, -1).replace(/""/g, '"');
}

// An operand's literal, a number or a quoted string; null for a reference or a function. A quoted percent ("5%"), as
// Google Sheets writes a percent threshold, is the number the engine compares.
function literalOf(operand: string): string | null {
    const text = operand.trim();
    if (isRuleNumber(text)) return text;
    const inner = unquoted(text);
    if (inner === null) return null;
    const percent = inner.match(/^(-?\d+(?:\.\d+)?)%$/);
    return percent ? String(Number(percent[1]) / 100) : inner;
}

// A number as a file writes one in a validation's bound or a scale's stop, such as 1E-7. Anything beside the number
// makes it a calculation.
const NUMBER_LITERAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?$/;

// The value of a scale's stop, a number or a formula. A formula is one value for all the scale's cells: its key is read
// at A1 with every reference absolute. None for a text that is no formula, whose scale could never be drawn.
export function stopLimit(text: string, key: RuleKey): number | string | undefined {
    if (NUMBER_LITERAL.test(text)) return Number(text);
    const tree = parseStored(key(text, 0, 0) ?? '');
    if ('reason' in tree) return undefined;
    const pinned = storedKey(pinReferences(tree));
    return typeof pinned === 'string' ? pinned : undefined;
}

// The formats of a sheet as its records, given lowest priority first: the engine's last rule wins. Past the rules a
// sheet may hold, the lowest go.
export function placeFormats(
    id: string,
    formats: readonly { ranges: Rect[]; format: ReadFormat }[],
    lost: Lost,
): SheetRules {
    const conditionalFormat: NonNullable<SheetRules['conditionalFormat']> = {};
    for (const [i, { ranges, format }] of formats.entries()) {
        const record =
            i < formats.length - MAX_CONDITIONAL_FORMATS
                ? undefined
                : { ...format, ranges, order: nextRuleOrder(conditionalFormat) };
        if (record && isWholeRecord('conditionalFormat', record)) conditionalFormat[`${id}/format-${i + 1}`] = record;
        else lost('conditional-formats-dropped');
    }
    return Object.keys(conditionalFormat).length > 0 ? { conditionalFormat } : {};
}

// The validations of a sheet as its records, numbered and ordered as they are added: a fresh sheet holds no other rule.
export function placeValidations(id: string, lost: Lost) {
    const validation: NonNullable<SheetRules['validation']> = {};
    let count = 0;
    return {
        // A file may repeat or stack a rule's ranges, so the rule keeps the fewest that cover the same cells.
        add: (ranges: SingleRange[], rule: DataValidationRule): void => {
            const record =
                count < MAX_VALIDATIONS
                    ? { ranges: coalescedRanges(ranges).map(rectOf), order: nextRuleOrder(validation), rule }
                    : undefined;
            if (!record || !isWholeRecord('validation', record)) {
                lost('validations-dropped');
                return;
            }
            count += 1;
            validation[`${id}/validation-${count}`] = record;
        },
        records: (): SheetRules => (count > 0 ? { validation } : {}),
    };
}

// What a validation takes whatever kind it is.
export type RuleNote = Pick<DataValidationRule, 'help' | 'reject'>;

// A list from cells, whose range the A1 text names. One whose cells are gone has a source of none.
export function listRule(
    text: string,
    note: RuleNote,
    { id, findSheet }: { id: string; findSheet: SheetFinder },
): DataValidationRule | undefined {
    const range = parseRangeText(text, findSheet);
    if (range === null) return undefined;
    const source = range.missing === undefined ? { sheet: range.sheet ?? id, rect: range.rect } : null;
    return { ...note, type: 'list', source };
}

// A rule on a number, a length or a date by its bounds, whose text is a literal: a whole number, a length and a date to
// its integer. A reference or a calculation has no literal to validate against, so the rule goes. A rule the book would
// refuse, such as a date before 1900, is left for the caller to drop. `shift` is the days a date counts from 1900.
export function boundsRule(
    type: 'whole' | 'decimal' | 'length' | 'date',
    condition: ValueCondition,
    bounds: readonly (string | undefined)[],
    { note, shift = 0 }: { note: RuleNote; shift?: number },
): DataValidationRule | undefined {
    const bound = (text: string | undefined) => {
        const literal = text?.trim() ?? '';
        if (!NUMBER_LITERAL.test(literal)) return undefined;
        const value = Number(literal) + shift;
        return type === 'decimal' ? value : Math.trunc(value);
    };
    const first = bound(bounds[0]);
    const second = VALUE_COUNT[condition] === 2 ? bound(bounds[1]) : null;
    if (first === undefined || second === undefined) return undefined;
    const values: [number] | [number, number] = second === null ? [first] : [first, second];
    if (type === 'whole') return { ...note, type: 'number', kind: 'whole', condition, values };
    if (type === 'decimal') return { ...note, type: 'number', condition, values };
    return type === 'date' ? { ...note, type, condition, values } : { ...note, type, condition, values };
}

// The text a validation holds: its help, its options and its values as written.
export function ruleText(rule: DataValidationRule): number {
    const held = 'options' in rule ? rule.options.map(({ text }) => text) : 'values' in rule ? rule.values : [];
    return (rule.help?.length ?? 0) + held.join('').length;
}

export function rectOf({ row, column }: SingleRange): Rect {
    return [row[0], column[0], row[1], column[1]];
}
