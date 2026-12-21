// A conditional format as the plain fields an editor shows, such as its kind, its condition and its two values, and the
// record those fields make. conditionDraft reads a stored rule into a draft and conditionRule builds the rule back, or
// says why it can't, so the editor, its preview and its save share one check. What the person left as it was is stored
// as it was, so a new color leaves an imported value alone. The ready styles, color scales and data bars are here too.

import { parseA1, parseStored, pinReferences, printA1, sheetFinder, storedKey, toA1 } from '@workspace/formula/text';
import { dullColor, mixOklab, softHex } from '@workspace/lib/background';
import { eigenColor } from '@workspace/lib/constants/colors';
import type { ConditionalFormatConditionName, RuleLook, ScaleStop } from '@workspace/lib/sheets';
import { stopValue } from '@workspace/lib/sheets';
import type { ConditionalFormatRecord, DefaultRuleRecord, Rect } from '@workspace/lib/sheets/ops';
import { isEqual } from 'es-toolkit';
import type { Book } from '../../engine/book/handle';
import { sheetNames } from '../../engine/book/handle';
import { resolveCellRange } from '../../engine/formula-utils';
import { isPlainNumber, isRealNum } from '../../engine/validation';
import type { Context } from '../context';
import { TOO_LONG } from '../writers/typing';
import { NO_RANGE_MESSAGE, rangesText, ruleRanges } from './rule-ranges';

export type ConditionKind = 'highlight' | 'ranking' | 'scale' | 'bar' | 'formula';

export type ScalePointName = 'minpoint' | 'midpoint' | 'maxpoint';

// Where a color scale's point stands, with the value its type takes. A midpoint of type none is left out.
export type ScalePlace = { type: 'none' | PlaceType; value: string };

// A scale's places and its colors are fields apart, so a place nobody touched follows the stored rule.
export type ConditionDraft = Record<ScalePointName, ScalePlace> & {
    ranges: string;
    kind: ConditionKind;
    // Left at its default for a scale or a bar, which have none.
    condition: ConditionalFormatConditionName;
    value1: string;
    value2: string;
    look: RuleLook;
    // Stop if true: the rules before this one leave a cell it formats alone.
    stop: boolean;
    // Of a color scale's three points, the midpoint's kept for when it comes back.
    colors: readonly string[];
    barColor: string;
};

// A stop's place by name: 'min' or 'max', or the key of the value it holds, such as 'percent'.
type PlaceType<Place = ScaleStop['at']> = Place extends string ? Place : keyof Place;

export type RuleProblem = { field: 'ranges' | 'value1' | 'value2' | ScalePointName; message: string };

type Condition = Pick<DefaultRuleRecord, 'conditionName' | 'conditionValue'>;

const WHITE = '#ffffff';
// A scale's ends are the color picker's dull row, as calm as Google's scales.
const RED = dullColor('red');
const YELLOW = dullColor('yellow');
const GREEN = dullColor('emerald');
const BLUE = dullColor('blue');

type StylePreset = { label: string; look: RuleLook };
// A scale's colors, the lowest value's first.
type ScalePreset = { label: string; colors: readonly string[] };
type BarPreset = { label: string; color: string };

const FIRST_STYLE: StylePreset = {
    label: 'Green fill with dark green text',
    look: { fc: eigenColor('emerald', 800), bg: softHex(eigenColor('emerald', 500)) },
};

export const STYLE_PRESETS: readonly StylePreset[] = [
    FIRST_STYLE,
    {
        label: 'Orange fill with dark orange text',
        look: { fc: eigenColor('amber', 800), bg: softHex(eigenColor('amber', 500)) },
    },
    { label: 'Red fill with dark red text', look: { fc: eigenColor('red', 800), bg: softHex(eigenColor('red', 500)) } },
    { label: 'Green text', look: { fc: eigenColor('emerald', 600) } },
    { label: 'Orange text', look: { fc: eigenColor('amber', 600) } },
    { label: 'Red text', look: { fc: eigenColor('red', 600) } },
];

// The scales Excel offers.
export const SCALE_PRESETS: readonly ScalePreset[] = [
    { label: 'Green to yellow to red', colors: [GREEN, YELLOW, RED] },
    { label: 'Red to yellow to green', colors: [RED, YELLOW, GREEN] },
    { label: 'Green to white to red', colors: [GREEN, WHITE, RED] },
    { label: 'Red to white to green', colors: [RED, WHITE, GREEN] },
    { label: 'Blue to white to red', colors: [BLUE, WHITE, RED] },
    { label: 'Red to white to blue', colors: [RED, WHITE, BLUE] },
    { label: 'White to red', colors: [WHITE, RED] },
    { label: 'Red to white', colors: [RED, WHITE] },
    { label: 'Green to white', colors: [GREEN, WHITE] },
    { label: 'White to green', colors: [WHITE, GREEN] },
    { label: 'Green to yellow', colors: [GREEN, YELLOW] },
    { label: 'Yellow to green', colors: [YELLOW, GREEN] },
];

// A negative value's bar is red whatever the color.
export const BAR_PRESETS: readonly BarPreset[] = [
    { label: 'Blue data bar', color: barFill(eigenColor('blue', 600)) },
    { label: 'Green data bar', color: barFill(eigenColor('emerald', 600)) },
    { label: 'Red data bar', color: barFill(eigenColor('red', 600)) },
    { label: 'Orange data bar', color: barFill(eigenColor('amber', 400)) },
    { label: 'Light blue data bar', color: dullColor('blue') },
    { label: 'Purple data bar', color: barFill(eigenColor('violet', 600)) },
];

// A data bar mixes a family's 600, or amber's 400, at 55% over white; the light blue bar is the dull blue instead.
function barFill(color: string): string {
    return mixOklab(WHITE, color, 0.55);
}

export const SCALE_POINT_NAMES: readonly ScalePointName[] = ['minpoint', 'midpoint', 'maxpoint'];

// A scale from white at the lowest value to green at the highest, its midpoint yellow once it has one, as in Excel.
const DEFAULT_SCALE: Pick<ConditionDraft, ScalePointName | 'colors'> = {
    minpoint: { type: 'min', value: '' },
    midpoint: { type: 'none', value: '' },
    maxpoint: { type: 'max', value: '' },
    colors: [WHITE, YELLOW, GREEN],
};

// Where a midpoint stands that a ready scale of three colors brings.
const MEDIAN: ScalePlace = { type: 'percentile', value: '50' };

const KIND_DEFAULTS: Record<ConditionKind, Pick<ConditionDraft, 'condition' | 'value1' | 'value2'>> = {
    highlight: { condition: 'greaterThan', value1: '', value2: '' },
    ranking: { condition: 'top10', value1: '10', value2: '' },
    scale: { condition: 'greaterThan', value1: '', value2: '' },
    bar: { condition: 'greaterThan', value1: '', value2: '' },
    formula: { condition: 'formula', value1: '', value2: '' },
};

export const RANKING_CONDITIONS: readonly ConditionalFormatConditionName[] = [
    'top10',
    'top10_percent',
    'last10',
    'last10_percent',
    'aboveAverage',
    'belowAverage',
];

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
    percent: 'Enter a number from 0 to 100, or a cell such as =A1',
} as const;

export function newConditionDraft(ranges: string): ConditionDraft {
    return {
        ranges,
        kind: 'highlight',
        ...KIND_DEFAULTS.highlight,
        look: FIRST_STYLE.look,
        stop: false,
        ...DEFAULT_SCALE,
        barColor: BAR_PRESETS[0].color,
    };
}

export function withKind(draft: ConditionDraft, kind: ConditionKind): ConditionDraft {
    return { ...draft, kind, ...KIND_DEFAULTS[kind] };
}

// The draft of a stored rule, laid over `ranges`: a formula keeps its key, and reads as at their first cell.
export function conditionDraft(
    book: Book,
    rule: Readonly<ConditionalFormatRecord>,
    ranges = rule.ranges,
): ConditionDraft {
    const draft = newConditionDraft(rangesText(ranges));
    if (rule.type === 'dataBar') return { ...withKind(draft, 'bar'), barColor: rule.color };
    if (rule.type === 'colorGradation') {
        const [low, middle, high] = rule.stops.map(({ at }) => scalePlace(book, at));
        const colors = rule.stops.map(({ color }) => color);
        const scale = withKind(draft, 'scale');
        return high
            ? { ...scale, minpoint: low, midpoint: middle, maxpoint: high, colors }
            : { ...scale, minpoint: low, maxpoint: middle, colors: [colors[0], YELLOW, colors[1]] };
    }
    const { conditionName, conditionValue, look } = rule;
    const [first = '', second = ''] = conditionValue;
    return {
        ...draft,
        kind: kindOf(conditionName),
        condition: conditionName,
        value1: conditionName === 'formula' ? ruleFormula({ book }, { ...rule, ranges }) : String(first),
        value2: String(second),
        look,
        stop: rule.stop === 1,
    };
}

// A ready scale's colors on a scale's points: three colors bring a midpoint at the median unless it stands elsewhere,
// and two leave it out.
export function withScaleColors(
    { midpoint, colors: [, kept] }: ConditionDraft,
    colors: readonly string[],
): Pick<ConditionDraft, 'midpoint' | 'colors'> {
    if (colors.length === 3) return { midpoint: midpoint.type === 'none' ? MEDIAN : midpoint, colors };
    return { midpoint: DEFAULT_SCALE.midpoint, colors: [colors[0], kept, colors[1]] };
}

// A place of another type, without the value typed for the old one. A midpoint back from none at a percentile stands
// at the median, as a ready scale of three colors puts it.
export function withPlaceType(place: ScalePlace, type: ScalePlace['type']): ScalePlace {
    return place.type === 'none' && type === MEDIAN.type ? MEDIAN : { type, value: '' };
}

// The colors a scale paints, the lowest value's first.
export function scaleColors({ midpoint, colors }: ConditionDraft): readonly string[] {
    return midpoint.type === 'none' ? [colors[0], colors[2]] : colors;
}

// A formula rule's formula, with its =, as it reads at the rule's first cell. Text that never parsed is as it was
// typed.
export function ruleFormula(
    { book }: Pick<Context, 'book'>,
    { ranges, conditionValue }: Readonly<DefaultRuleRecord>,
): string {
    const [[row, column]] = ranges;
    return shownFormula(book, String(conditionValue[0]), row, column);
}

function shownFormula(book: Book, key: string, row: number, column: number): string {
    const tree = parseStored(key);
    return 'reason' in tree ? key.slice(1) : printA1(tree, row, column, (id) => book.sheet(id)?.fields.name);
}

// The rule a draft makes, or why it can't be saved. `held` is the rule the draft edits.
export function conditionRule(
    book: Book,
    draft: ConditionDraft,
    order: string,
    held?: Readonly<ConditionalFormatRecord>,
): ConditionalFormatRecord | RuleProblem {
    const { kind } = draft;
    const ranges = ruleRanges(draft.ranges);
    if (!ranges) return { field: 'ranges', message: NO_RANGE_MESSAGE };
    if (kind === 'scale') {
        const stops = scaleStops(book, draft, held);
        return 'message' in stops ? stops : { type: 'colorGradation', ranges, order, stops };
    }
    if (kind === 'bar') return { type: 'dataBar', ranges, order, color: draft.barColor };

    const before = held?.type === 'default' ? held : undefined;
    const shown = before && conditionDraft(book, before, ranges);
    const sameCondition =
        shown?.condition === draft.condition && shown.value1 === draft.value1 && shown.value2 === draft.value2;
    const condition = before && sameCondition ? before : typedCondition(book, draft, ranges[0]);
    if ('message' in condition) return condition;
    return {
        type: 'default',
        ranges,
        order,
        look: draft.look,
        ...(draft.stop && { stop: 1 }),
        conditionName: condition.conditionName,
        conditionValue: condition.conditionValue,
    };
}

// Why the first value of a rule is refused, or its second.
export function valueProblem(message: string, at = 0): RuleProblem {
    return { field: at === 0 ? 'value1' : 'value2', message };
}

// A stop's place as an editor shows it: a limit that is a formula reads as at A1, the one place it is read.
function scalePlace(book: Book, at: ScaleStop['at']): ScalePlace {
    if (typeof at === 'string') return { type: at, value: '' };
    const type = 'number' in at ? 'number' : 'percent' in at ? 'percent' : 'percentile';
    const value = stopValue(at);
    return { type, value: typeof value === 'string' ? shownFormula(book, value, 0, 0) : String(value) };
}

// A scale's stops, the lowest first, or why a point's value is refused. A point that reads as the held rule's stands
// where that one does.
function scaleStops(
    book: Book,
    draft: ConditionDraft,
    held: Readonly<ConditionalFormatRecord> | undefined,
): ScaleStop[] | RuleProblem {
    const before = held?.type === 'colorGradation' ? held.stops : [];
    // Two stops are the minpoint's and the maxpoint's.
    const heldAt = before.length === 2 ? [before[0], undefined, before[1]] : before;
    const stops: ScaleStop[] = [];
    for (const [index, name] of SCALE_POINT_NAMES.entries()) {
        const { type, value } = draft[name];
        if (type === 'none') continue;
        const color = draft.colors[index];
        const stop = heldAt[index];
        if (stop && isEqual(scalePlace(book, stop.at), draft[name])) {
            stops.push({ color, at: stop.at });
            continue;
        }
        const at = typedPlace(book, type, value);
        if (typeof at === 'object' && 'message' in at) return { field: name, ...at };
        stops.push({ color, at });
    }
    return stops;
}

// Where a typed point stands, or why its value is refused.
function typedPlace(book: Book, type: PlaceType, value: string): ScaleStop['at'] | Pick<RuleProblem, 'message'> {
    if (type === 'min' || type === 'max') return type;
    const refusal = type === 'number' ? VALUE_REFUSALS.number : VALUE_REFUSALS.percent;
    const placeAt = (limit: number | string): ScaleStop['at'] => {
        if (type === 'number') return { number: limit };
        return type === 'percent' ? { percent: limit } : { percentile: limit };
    };
    if (value.startsWith('=')) {
        const key = typedKey(book, value, 0, 0, refusal, true);
        return typeof key === 'string' ? placeAt(key) : key;
    }
    const limit = Number(value);
    const taken = isPlainNumber(value) && (type === 'number' || (limit >= 0 && limit <= 100));
    return taken ? placeAt(limit) : { message: refusal };
}

// The stored key of a formula typed at a cell, or why it is refused: `refusal` when it does not parse. A `pinned` one
// names the cells typed from wherever it is read, as a scale's limit does.
function typedKey(
    book: Book,
    typed: string,
    row: number,
    column: number,
    refusal: string,
    pinned = false,
): string | Pick<RuleProblem, 'message'> {
    const tree = parseA1(typed, row, column, sheetFinder(sheetNames(book)));
    if ('reason' in tree) return { message: refusal };
    const key = storedKey(pinned ? pinReferences(tree) : tree);
    return typeof key === 'string' ? key : { message: TOO_LONG.formula };
}

function kindOf(condition: ConditionalFormatConditionName): ConditionKind {
    if (condition === 'formula') return 'formula';
    return RANKING_CONDITIONS.includes(condition) ? 'ranking' : 'highlight';
}

// The condition a draft's fields make at the rule's first cell, or why they make none.
function typedCondition(
    book: Book,
    { condition, value1, value2 }: ConditionDraft,
    first: Rect,
): Condition | RuleProblem {
    const { number, value, date, count, formula } = VALUE_REFUSALS;
    const literal: Condition = { conditionName: condition, conditionValue: [value1] };
    switch (condition) {
        case 'greaterThan':
        case 'greaterThanOrEqual':
        case 'lessThan':
        case 'lessThanOrEqual':
            return comparison(book, condition, [value1], first, isRealNum, number);
        case 'between':
        case 'notBetween':
            return comparison(book, condition, [value1, value2], first, isRealNum, number);
        // These also compare text, so only an empty value is refused.
        case 'equal':
        case 'notEqual':
        case 'textContains':
            return comparison(book, condition, [value1], first, (typed) => typed !== '', value);
        case 'occurrenceDate':
            return value1 ? literal : valueProblem(date);
        case 'duplicateValue':
            return literal;
        case 'top10':
        case 'top10_percent':
        case 'last10':
        case 'last10_percent': {
            const n = parseInt(value1, 10);
            return n.toString() === value1 && n >= 1 && n <= 1000 ? literal : valueProblem(count);
        }
        case 'aboveAverage':
        case 'belowAverage':
            return { conditionName: condition, conditionValue: [] };
        case 'formula':
            return value1.startsWith('=') ? formulaCondition(book, value1, first, formula) : valueProblem(formula);
    }
}

// As in Excel and Google Sheets, a value that starts with = names one cell, such as =A1 or =Data!A1. Any other value,
// FY2024 included, is the value itself, and `accepts` decides whether the rule takes it.
function comparison(
    book: Book,
    condition: ConditionalFormatConditionName,
    values: string[],
    first: Rect,
    accepts: (value: string) => boolean,
    refusal: string,
): Condition | RuleProblem {
    for (const [at, value] of values.entries()) {
        if (value.startsWith('=')) {
            if (!isOneCell(book, value.slice(1))) return valueProblem(VALUE_REFUSALS.cell, at);
        } else if (!accepts(value)) return valueProblem(refusal, at);
    }
    const written = REFERENCE_FORMULAS[condition];
    if (!written || !values.some((value) => value.startsWith('='))) {
        return { conditionName: condition, conditionValue: values };
    }
    const operands = values.map((value) => value.replace(/^=/, ''));
    return formulaCondition(book, `=${written(toA1(first[0], first[1]), operands)}`, first, refusal);
}

function isOneCell(book: Book, reference: string): boolean {
    const range = resolveCellRange(sheetFinder(sheetNames(book)), reference, '');
    return range !== null && range.row[0] === range.row[1] && range.column[0] === range.column[1];
}

// A typed formula as a condition, its key made at the rule's first cell, as Excel reads it.
function formulaCondition(book: Book, typed: string, [row, column]: Rect, refusal: string): Condition | RuleProblem {
    const key = typedKey(book, typed, row, column, refusal);
    return typeof key === 'string' ? { conditionName: 'formula', conditionValue: [key] } : valueProblem(key.message);
}
