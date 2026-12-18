// A conditional format as the plain fields an editor shows, such as its kind, its condition and its two values, and the
// record those fields make. conditionDraft reads a stored rule into a draft and conditionRule builds the rule back, or
// says why it can't, so the editor, its preview and its save share one check. What the person left as it was is stored
// as it was, so a new color leaves an imported value alone. The ready styles, color scales and data bars are here too.

import { parseA1, parseStored, printA1, sheetFinder, storedKey, toA1 } from '@workspace/formula/text';
import { eigenColor } from '@workspace/lib/constants/colors';
import type { ConditionalFormatConditionName } from '@workspace/lib/sheets';
import type { ConditionalFormatRecord, DefaultRuleRecord, Rect } from '@workspace/lib/sheets/ops';
import { sheetNames } from '../../engine/book/handle';
import { resolveCellRange } from '../../engine/formula-utils';
import { isRealNum } from '../../engine/validation';
import type { Context } from '../context';
import { TOO_LONG } from '../writers/typing';
import { NO_RANGE_MESSAGE, rangesText, ruleRanges } from './rule-ranges';

export type ConditionKind = 'highlight' | 'ranking' | 'scale' | 'bar' | 'formula';

export type ConditionDraft = {
    ranges: string;
    kind: ConditionKind;
    // Left at its default for a scale or a bar, which have none.
    condition: ConditionalFormatConditionName;
    value1: string;
    value2: string;
    textColor: string | null;
    cellColor: string | null;
    // A scale's stops, the color of the highest value first, or a bar's one color.
    colors: readonly string[];
};

export type RuleProblem = { field: 'ranges' | 'value'; message: string };

type Condition = Pick<DefaultRuleRecord, 'conditionName' | 'conditionValue'>;

const RED = eigenColor('red', 400);
const YELLOW = eigenColor('yellow', 200);
const GREEN = eigenColor('emerald', 400);
const BLUE = eigenColor('blue', 400);
const WHITE = '#ffffff';

type StylePreset = { label: string } & Pick<ConditionDraft, 'textColor' | 'cellColor'>;
type ColorsPreset = { label: string } & Pick<ConditionDraft, 'colors'>;

const FIRST_STYLE: StylePreset = {
    label: 'Green fill with dark green text',
    textColor: eigenColor('emerald', 800),
    cellColor: eigenColor('emerald', 100),
};

export const STYLE_PRESETS: readonly StylePreset[] = [
    FIRST_STYLE,
    {
        label: 'Orange fill with dark orange text',
        textColor: eigenColor('amber', 800),
        cellColor: eigenColor('amber', 100),
    },
    { label: 'Red fill with dark red text', textColor: eigenColor('red', 800), cellColor: eigenColor('red', 100) },
    { label: 'Green text', textColor: eigenColor('emerald', 600), cellColor: null },
    { label: 'Orange text', textColor: eigenColor('amber', 600), cellColor: null },
    { label: 'Red text', textColor: eigenColor('red', 600), cellColor: null },
];

// The Eigen colors closest to Excel's presets. A label names the stops as they are stored, the highest value's first.
export const SCALE_PRESETS: readonly ColorsPreset[] = [
    { label: 'Red-yellow-green color gradation', colors: [RED, YELLOW, GREEN] },
    { label: 'Green-yellow-red color gradation', colors: [GREEN, YELLOW, RED] },
    { label: 'Red-white-green color gradation', colors: [RED, WHITE, GREEN] },
    { label: 'Green-white-red color gradation', colors: [GREEN, WHITE, RED] },
    { label: 'Red-white-blue color gradation', colors: [RED, WHITE, BLUE] },
    { label: 'Blue-white-red color gradation', colors: [BLUE, WHITE, RED] },
    { label: 'Red-white color gradation', colors: [RED, WHITE] },
    { label: 'White-red color gradation', colors: [WHITE, RED] },
    { label: 'White-green color gradation', colors: [WHITE, GREEN] },
    { label: 'Green-white color gradation', colors: [GREEN, WHITE] },
    { label: 'Yellow-green color gradation', colors: [YELLOW, GREEN] },
    { label: 'Green-yellow color gradation', colors: [GREEN, YELLOW] },
];

// A negative value's bar is red whatever the color.
export const BAR_PRESETS: readonly ColorsPreset[] = [
    { label: 'Blue data bar', colors: [BLUE] },
    { label: 'Green data bar', colors: [GREEN] },
    { label: 'Red data bar', colors: [RED] },
    { label: 'Orange data bar', colors: [eigenColor('amber', 400)] },
    { label: 'Light blue data bar', colors: [eigenColor('blue', 300)] },
    { label: 'Purple data bar', colors: [eigenColor('violet', 400)] },
];

const KIND_DEFAULTS: Record<ConditionKind, Pick<ConditionDraft, 'condition' | 'value1' | 'value2' | 'colors'>> = {
    highlight: { condition: 'greaterThan', value1: '', value2: '', colors: [] },
    ranking: { condition: 'top10', value1: '10', value2: '', colors: [] },
    // White at the lowest value.
    scale: { condition: 'greaterThan', value1: '', value2: '', colors: [GREEN, WHITE] },
    bar: { condition: 'greaterThan', value1: '', value2: '', colors: [BLUE] },
    formula: { condition: 'formula', value1: '', value2: '', colors: [] },
};

// The formulas Excel writes for a rule whose value reads a cell, with the rule's top-left cell and its typed values.
// The engine's comparisons hold literals only, so such a rule is a formula rule, which reads the cell as it paints.
const REFERENCE_FORMULAS: Partial<
    Record<ConditionalFormatConditionName, (cell: string, values: readonly string[]) => string>
> = {
    greaterThan: (cell, [value]) => `${cell}>${value}`,
    greaterThanOrEqual: (cell, [value]) => `${cell}>=${value}`,
    lessThan: (cell, [value]) => `${cell}<${value}`,
    lessThanOrEqual: (cell, [value]) => `${cell}<=${value}`,
    equal: (cell, [value]) => `${cell}=${value}`,
    notEqual: (cell, [value]) => `${cell}<>${value}`,
    textContains: (cell, [value]) => `NOT(ISERROR(SEARCH(${value},${cell})))`,
    between: (cell, [lower, upper]) => `AND(${cell}>=${lower},${cell}<=${upper})`,
    notBetween: (cell, [lower, upper]) => `OR(${cell}<${lower},${cell}>${upper})`,
};

// Why a rule's value is refused, as a form shows it under the field.
const VALUE_REFUSALS = {
    cell: 'Enter a single cell, such as =A1',
    number: 'Enter a number, or a cell such as =A1',
    value: 'Enter a value, or a cell such as =A1',
    date: 'Select a date',
    count: 'Enter a whole number from 1 to 1000',
    formula: 'Enter a formula, such as =$A1>10',
} as const;

export function newConditionDraft(ranges: string): ConditionDraft {
    const { textColor, cellColor } = FIRST_STYLE;
    return { ranges, kind: 'highlight', ...KIND_DEFAULTS.highlight, textColor, cellColor };
}

export function withKind(draft: ConditionDraft, kind: ConditionKind): ConditionDraft {
    return { ...draft, kind, ...KIND_DEFAULTS[kind] };
}

export function conditionDraft(ctx: Context, rule: Readonly<ConditionalFormatRecord>): ConditionDraft {
    const draft = newConditionDraft(rangesText(rule.ranges));
    if (rule.type !== 'default') {
        return { ...withKind(draft, rule.type === 'dataBar' ? 'bar' : 'scale'), colors: rule.format };
    }
    const { conditionName, conditionValue, format } = rule;
    const [first = '', second = ''] = conditionValue;
    return {
        ...draft,
        kind: kindOf(conditionName),
        condition: conditionName,
        value1: conditionName === 'formula' ? ruleFormula(ctx, rule) : String(first),
        value2: String(second),
        textColor: format.textColor ?? null,
        cellColor: format.cellColor ?? null,
    };
}

// A formula rule's formula, with its =, as it reads at the rule's first cell. Text that never parsed is as it was typed.
export function ruleFormula(
    { book }: Pick<Context, 'book'>,
    { ranges, conditionValue }: Readonly<DefaultRuleRecord>,
): string {
    const key = String(conditionValue[0]);
    const tree = parseStored(key);
    const [[row, column]] = ranges;
    return 'reason' in tree ? key.slice(1) : printA1(tree, row, column, (id) => book.sheet(id)?.fields.name);
}

// The rule a draft makes on the context's sheet, or why it can't be saved. `held` is the rule the draft edits.
export function conditionRule(
    ctx: Context,
    draft: ConditionDraft,
    order: string,
    held?: Readonly<ConditionalFormatRecord>,
): ConditionalFormatRecord | RuleProblem {
    const { kind, colors, textColor, cellColor } = draft;
    const ranges = ruleRanges(ctx, draft.ranges);
    if (!ranges) return { field: 'ranges', message: NO_RANGE_MESSAGE };
    if (kind === 'scale') return { type: 'colorGradation', ranges, order, format: [...colors] };
    if (kind === 'bar') return { type: 'dataBar', ranges, order, format: [...colors] };

    const before = held?.type === 'default' ? held : undefined;
    // A formula reads from the rule's first cell, so the held one is compared as it reads over the draft's ranges.
    const shown = before && conditionDraft(ctx, { ...before, ranges });
    const sameCondition =
        shown?.condition === draft.condition && shown.value1 === draft.value1 && shown.value2 === draft.value2;
    const sameColors = shown?.textColor === textColor && shown.cellColor === cellColor;
    const condition = before && sameCondition ? before : typedCondition(ctx, draft, ranges[0]);
    if (typeof condition === 'string') return { field: 'value', message: condition };
    return {
        type: 'default',
        ranges,
        order,
        format: before && sameColors ? before.format : { textColor, cellColor },
        conditionName: condition.conditionName,
        conditionValue: condition.conditionValue,
    };
}

function kindOf(condition: ConditionalFormatConditionName): ConditionKind {
    switch (condition) {
        case 'formula':
            return 'formula';
        case 'top10':
        case 'top10_percent':
        case 'last10':
        case 'last10_percent':
        case 'aboveAverage':
        case 'belowAverage':
            return 'ranking';
        default:
            return 'highlight';
    }
}

// The condition a draft's fields make at the rule's first cell, or why they make none.
function typedCondition(ctx: Context, { condition, value1, value2 }: ConditionDraft, first: Rect): Condition | string {
    const { number, value, date, count, formula } = VALUE_REFUSALS;
    const literal: Condition = { conditionName: condition, conditionValue: [value1] };
    switch (condition) {
        case 'greaterThan':
        case 'greaterThanOrEqual':
        case 'lessThan':
        case 'lessThanOrEqual':
            return comparison(ctx, condition, [value1], first, isRealNum, number);
        case 'between':
        case 'notBetween':
            return comparison(ctx, condition, [value1, value2], first, isRealNum, number);
        // These also compare text, so only an empty value is refused.
        case 'equal':
        case 'notEqual':
        case 'textContains':
            return comparison(ctx, condition, [value1], first, (typed) => typed !== '', value);
        case 'occurrenceDate':
            return value1 ? literal : date;
        case 'duplicateValue':
            return literal;
        case 'top10':
        case 'top10_percent':
        case 'last10':
        case 'last10_percent': {
            const n = parseInt(value1, 10);
            return n.toString() === value1 && n >= 1 && n <= 1000 ? literal : count;
        }
        case 'aboveAverage':
        case 'belowAverage':
            return { conditionName: condition, conditionValue: [] };
        case 'formula':
            return value1.startsWith('=') ? formulaCondition(ctx, value1, first, formula) : formula;
    }
}

// As in Excel and Google Sheets, a value that starts with = names one cell, such as =A1 or =Data!A1. Any other value,
// FY2024 included, is the value itself, and `accepts` decides whether the rule takes it.
function comparison(
    ctx: Context,
    condition: ConditionalFormatConditionName,
    values: string[],
    first: Rect,
    accepts: (value: string) => boolean,
    refusal: string,
): Condition | string {
    for (const value of values) {
        if (value.startsWith('=')) {
            if (!isOneCell(ctx, value.slice(1))) return VALUE_REFUSALS.cell;
        } else if (!accepts(value)) return refusal;
    }
    const written = REFERENCE_FORMULAS[condition];
    if (!written || !values.some((value) => value.startsWith('='))) {
        return { conditionName: condition, conditionValue: values };
    }
    const operands = values.map((value) => value.replace(/^=/, ''));
    return formulaCondition(ctx, `=${written(toA1(first[0], first[1]), operands)}`, first, refusal);
}

function isOneCell(ctx: Context, reference: string): boolean {
    const range = resolveCellRange(sheetFinder(sheetNames(ctx.book)), reference, ctx.currentSheetId);
    return range !== null && range.row[0] === range.row[1] && range.column[0] === range.column[1];
}

// A typed formula as a condition, its key made at the rule's first cell, as Excel reads it, or `refusal` when it does
// not parse.
function formulaCondition(ctx: Context, typed: string, [row, column]: Rect, refusal: string): Condition | string {
    const tree = parseA1(typed, row, column, sheetFinder(sheetNames(ctx.book)));
    if ('reason' in tree) return refusal;
    const key = storedKey(tree);
    return typeof key === 'string' ? { conditionName: 'formula', conditionValue: [key] } : TOO_LONG.formula;
}
