// Conditional formats as the canvas and the HTML export draw them: a sheet's rules, read from its book, give each cell
// its look keys and data bars, and withRuleLook lays those keys over the cell's own look. A rule counts what it needs
// over its ranges once (rangeStylers) and then styles any part of them (styleRange), so a paint styles only what it
// paints. Beside the evaluator sits the cut of a range around an area (rangeWithout), which the xlsx export's rules use.

import { hexChannels, parseRgb } from '@workspace/lib/constants/colors';
import type { RuleLook, ScaleStop } from '@workspace/lib/sheets';
import { stopValue, withStopValue } from '@workspace/lib/sheets';
import type { CellAttrs, ConditionalFormatRecord, DefaultRuleRecord, Rect, Scalar } from '@workspace/lib/sheets/ops';
import { intersect } from '@workspace/lib/sheets/rect';
import type { Sheet } from './book/handle';
import { limitNumber, ruleHolds } from './book/handle';
import { parseCellInput } from './format';
import type { SingleRange } from './types';
import { isRealNull } from './validation';

export type DataBar =
    | { valueType: 'minus'; valueLen: number; color: string; minusLen: number }
    | { valueType: 'plus'; valueLen: number; color: string; plusLen: number; minusLen: number };

export type CellFormatStyle = RuleLook & { dataBar?: DataBar };

// The cells' styles by row and then column, with a hole where no rule styles a cell.
export type ComputeMap = ((Readonly<CellFormatStyle> | undefined)[] | undefined)[];

// A cell's look with its rules' over it, which the canvas and the HTML export draw: each key a rule sets wins.
export function withRuleLook(
    look: Readonly<CellAttrs>,
    style: Readonly<CellFormatStyle> | undefined,
): Readonly<CellAttrs> {
    if (!style) return look;
    const { dataBar: _, ...ruleLook } = style;
    return { ...look, ...ruleLook };
}

// A formula rule's stored key holds its references as offsets, so a cell asks it with no anchor. A scale's limit is
// asked at A1.
export type ConditionalFormatFormulaEvaluator = (key: string, row: number, column: number) => unknown;

// A formula rule runs at every cell of its ranges `within` the part of the grid its reader reads, since Excel writes a
// whole-column rule as A1:A1048576 and a rule such as =$A1="" is true on every empty cell.
type CfFormulaRules = { evaluate: ConditionalFormatFormulaEvaluator; within: Rect };

// Excel resolves each style property by rule precedence, so a later rule that sets only a fill keeps the text color an
// earlier rule gave the cell. A stop rule takes the cell from the rules before it.
function applyCellStyle(
    map: ComputeMap,
    r: number,
    c: number,
    style: Readonly<CellFormatStyle>,
    stop: RangeStyler['stop'],
) {
    const row = (map[r] ??= []);
    const held = row[c];
    row[c] = held && !stop ? { ...held, ...style } : style;
}

type Held = { r: number; c: number; v: Scalar };

// The cells of a range that hold a value, an error as its text, in column order then row order. A cell that holds
// none is blank to every rule but a formula's.
function* valuesIn(sheet: Sheet, range: Rect): Generator<Held> {
    for (const { r, c } of sheet.values(range)) {
        const v = sheet.scalar(r, c);
        if (v !== null) yield { r, c, v };
    }
}

// The numbers the scales, the bars and the rankings count, over all of `ranges`.
function numbersIn(sheet: Sheet, ranges: readonly Rect[]): number[] {
    const numbers: number[] = [];
    for (const range of ranges) {
        for (const { r, c, v } of valuesIn(sheet, range)) {
            const n = countedNumber(sheet, r, c, v);
            if (n !== null) numbers.push(n);
        }
    }
    return numbers;
}

function extremes(numbers: readonly number[]): { min: number; max: number } | null {
    if (numbers.length === 0) return null;
    let min = numbers[0];
    let max = min;
    for (const n of numbers) {
        if (n < min) min = n;
        if (n > max) max = n;
    }
    return { min, max };
}

type Channels = readonly [red: number, green: number, blue: number];

// A stop's red, green and blue, read from a hex or an rgb(), its alpha dropped.
function parseColorChannels(color: string): Channels {
    const { red, green, blue } = hexChannels(parseRgb(color)?.hex ?? color, [3, 4, 6, 8]) ?? {
        red: 0,
        green: 0,
        blue: 0,
    };
    return [red, green, blue];
}

function colorBetween(
    [r1, g1, b1]: Channels,
    [r2, g2, b2]: Channels,
    value1: number,
    value2: number,
    value: number,
): string {
    const v12 = value1 - value2;
    const v10 = value1 - value;

    const r = Math.round(r1 - ((r1 - r2) / v12) * v10);
    const g = Math.round(g1 - ((g1 - g2) / v12) * v10);
    const b = Math.round(b1 - ((b1 - b2) / v12) * v10);

    return `rgb(${r}, ${g}, ${b})`;
}

type ScaleRecord = Extract<ConditionalFormatRecord, { type: 'colorGradation' }>;
// A rule whose scale limits are all numbers.
export type NumberedRule =
    | Exclude<ConditionalFormatRecord, ScaleRecord>
    | (Omit<ScaleRecord, 'stops'> & { stops: ScaleStop<number>[] });

// The rule with each limit that is a formula at the number `limitOf` gives for its key, and null when a limit has no
// number or is a percentile outside 0 to 100. A percent may lie off the scale, as in Excel.
export function withLimits(
    rule: Readonly<ConditionalFormatRecord>,
    limitOf: (key: string) => number | null,
): Readonly<NumberedRule> | null {
    if (rule.type !== 'colorGradation') return rule;
    // Every limit is read before one is refused, so an editor asks its worker for all of them at once.
    const stops = rule.stops.map(({ color, at }): ScaleStop<number> | null => {
        if (at === 'min' || at === 'max') return { color, at };
        const value = stopValue(at);
        const limit = typeof value === 'string' ? limitOf(value) : value;
        if (typeof limit !== 'number' || ('percentile' in at && (limit < 0 || limit > 100))) return null;
        return { color, at: withStopValue(at, limit) };
    });
    return stops.every((stop) => stop !== null) ? { ...rule, stops } : null;
}

// One of a rule's ranges, ready to style its cells: what the rule counts is counted once and held in `style`. A formula
// rule has its stored key in `formula` and asks every cell, an empty one too; any other only the cells with a value.
export type RangeStyler = {
    formula?: string;
    stop?: true;
    style: (
        sheet: Sheet,
        r: number,
        c: number,
        v: Scalar | null,
        evaluate: ConditionalFormatFormulaEvaluator | undefined,
    ) => Readonly<CellFormatStyle> | null;
};

// A rule's stylers, one per range in the rule's order, null for a range the rule styles no cell of.
export function rangeStylers(sheet: Sheet, rule: Readonly<NumberedRule>): readonly (RangeStyler | null)[] {
    if (rule.type === 'default') return rule.ranges.map((range) => defaultStyler(sheet, rule, range));
    // A bar and a scale count over all the rule's ranges together.
    const { ranges } = rule;
    const styler =
        rule.type === 'dataBar' ? dataBarStyler(sheet, ranges, rule.color) : scaleStyler(sheet, ranges, rule.stops);
    return ranges.map(() => styler);
}

// Adds to `map` the styles a styler gives the cells of `part`, a part of the range it was made for.
export function styleRange(
    map: ComputeMap,
    sheet: Sheet,
    { formula, stop, style }: RangeStyler,
    part: Rect,
    evaluate?: ConditionalFormatFormulaEvaluator,
): void {
    if (formula !== undefined) {
        const [top, left, bottom, right] = part;
        for (let r = top; r <= bottom; r += 1) {
            for (let c = left; c <= right; c += 1) {
                const styled = style(sheet, r, c, null, evaluate);
                if (styled) applyCellStyle(map, r, c, styled, stop);
            }
        }
        return;
    }
    for (const { r, c, v } of valuesIn(sheet, part)) {
        const styled = style(sheet, r, c, v, evaluate);
        if (styled) applyCellStyle(map, r, c, styled, stop);
    }
}

// Each cell's look keys and data bar. Without `formulas` a formula rule is skipped, and so is a
// scale with a limit that is a formula.
export function evaluateConditionalFormat(sheet: Sheet, formulas?: CfFormulaRules): ComputeMap {
    const computeMap: ComputeMap = [];
    for (const [, stored] of sheet.rules('conditionalFormat')) {
        const rule = withLimits(stored, (key) => (formulas ? limitNumber(formulas.evaluate(key, 0, 0)) : null));
        if (!rule) continue;
        for (const [at, styler] of rangeStylers(sheet, rule).entries()) {
            if (!styler) continue;
            const range = rule.ranges[at];
            const part = styler.formula === undefined ? range : formulas && intersect(range, formulas.within);
            if (part) styleRange(computeMap, sheet, styler, part, formulas?.evaluate);
        }
    }
    return computeMap;
}

// A number a scale, a bar or a ranking counts: a date is a number under a date format, and counts as a date only.
function countedNumber(sheet: Sheet, r: number, c: number, v: Scalar | null): number | null {
    return typeof v === 'number' && sheet.date(r, c) === null ? v : null;
}

function dataBarStyler(sheet: Sheet, ranges: readonly Rect[], color: string): RangeStyler | null {
    const bounds = extremes(numbersIn(sheet, ranges));
    if (!bounds) return null;
    const { min } = bounds;
    // The axis is at 0, also where every number lies below it.
    const max = Math.max(bounds.max, 0);
    const plusLen = min < 0 ? Math.round((max / (max - min)) * 10) / 10 : 1;
    const minusLen = min < 0 ? Math.round((Math.abs(min) / (max - min)) * 10) / 10 : 0;
    return {
        style: (read, r, c, v) => {
            const n = countedNumber(read, r, c, v);
            if (n === null) return null;
            if (min >= 0) {
                const valueLen = max === 0 ? 1 : Math.round((n / max) * 100) / 100;
                return { dataBar: { valueType: 'plus', plusLen, minusLen, valueLen, color } };
            }
            if (n < 0) {
                const valueLen = Math.round((Math.abs(n) / Math.abs(min)) * 100) / 100;
                return { dataBar: { valueType: 'minus', minusLen, valueLen, color } };
            }
            if (n === 0) return null;
            return {
                dataBar: { valueType: 'plus', plusLen, minusLen, valueLen: Math.round((n / max) * 100) / 100, color },
            };
        },
    };
}

// A value past the first or the last stop takes that stop's color, and one between two stops a color between theirs.
// Places out of order are sorted and the colors stay in theirs, as Excel draws them.
function scaleStyler(sheet: Sheet, ranges: readonly Rect[], stops: readonly ScaleStop<number>[]): RangeStyler {
    // A count reads every cell, and a stop at a plain number needs none.
    const counts = stops.some(isCounted);
    const numbers = counts ? numbersIn(sheet, ranges) : [];
    const { min, max } = extremes(numbers) ?? { min: 0, max: 0 };
    let sorted: number[] | undefined;
    const places = stops.map(({ at }) => {
        if (at === 'min') return min;
        if (at === 'max') return max;
        if ('number' in at) return at.number;
        if ('percent' in at) return min + ((max - min) * at.percent) / 100;
        sorted ??= numbers.toSorted((a, b) => a - b);
        return percentile(sorted, at.percentile);
    });
    places.sort((a, b) => a - b);
    const channels = stops.map(({ color }) => parseColorChannels(color));
    const colorOf = (n: number): string => {
        if (n <= places[0]) return stops[0].color;
        for (let i = 1; i < stops.length; i += 1) {
            if (n === places[i]) return stops[i].color;
            if (n < places[i]) return colorBetween(channels[i - 1], channels[i], places[i - 1], places[i], n);
        }
        return stops[stops.length - 1].color;
    };
    return {
        style: (read, r, c, v) => {
            const n = countedNumber(read, r, c, v);
            return n === null ? null : { bg: colorOf(n) };
        },
    };
}

// Excel's PERCENTILE.INC of numbers sorted lowest first, which takes the median as its 50th percentile.
function percentile(sorted: readonly number[], percent: number): number {
    const rank = ((sorted.length - 1) * percent) / 100;
    const below = Math.floor(rank);
    const above = Math.min(below + 1, sorted.length - 1);
    return sorted[below] + (sorted[above] - sorted[below]) * (rank - below);
}

// Whether a scale's stop stands at a place among the values, such as their middle, and not at a number of its own.
function isCounted({ at }: ScaleStop): boolean {
    return typeof at === 'string' || !('number' in at);
}

// The stored key of a rule whose condition is a formula, which its answers are asked and held by.
export function formulaKey({ conditionValue }: Readonly<DefaultRuleRecord>): string {
    return String(conditionValue[0]);
}

// Whether the rule styles a cell by the other cells of its ranges too, such as their largest value or their average.
export function countsRanges(rule: Readonly<ConditionalFormatRecord>): boolean {
    if (rule.type === 'dataBar') return true;
    if (rule.type === 'colorGradation') return rule.stops.some(isCounted);
    switch (rule.conditionName) {
        case 'duplicateValue':
        case 'aboveAverage':
        case 'belowAverage':
        case 'top10':
        case 'top10_percent':
        case 'last10':
        case 'last10_percent':
            return true;
        case 'greaterThan':
        case 'greaterThanOrEqual':
        case 'lessThan':
        case 'lessThanOrEqual':
        case 'equal':
        case 'notEqual':
        case 'textContains':
        case 'between':
        case 'notBetween':
        case 'occurrenceDate':
        case 'formula':
            return false;
    }
}

// duplicateValue, the rankings and the averages count one range at a time.
function defaultStyler(sheet: Sheet, rule: Readonly<DefaultRuleRecord>, range: Rect): RangeStyler | null {
    const { conditionName, conditionValue, look } = rule;
    const stop = rule.stop === 1 || undefined;
    const [first, second] = conditionValue;
    const where = (matches: (v: Scalar, sheet: Sheet, r: number, c: number) => boolean): RangeStyler => ({
        stop,
        style: (read, r, c, v) => (v !== null && matches(v, read, r, c) ? look : null),
    });
    // A typed threshold is a string. As in Excel, greater and less match only numbers, and equal compares numbers
    // when both sides are numeric, else the exact text.
    const threshold = Number(first);
    const sameNumber = (v: Scalar) => typeof v === 'number' && !Number.isNaN(threshold);
    switch (conditionName) {
        case 'greaterThan':
            return where((v) => typeof v === 'number' && v > threshold);
        case 'greaterThanOrEqual':
            return where((v) => typeof v === 'number' && v >= threshold);
        case 'lessThan':
            return where((v) => typeof v === 'number' && v < threshold);
        case 'lessThanOrEqual':
            return where((v) => typeof v === 'number' && v <= threshold);
        case 'equal':
            return where((v) => !isRealNull(v) && (sameNumber(v) ? v === threshold : v.toString() === first));
        case 'notEqual':
            return where((v) => !isRealNull(v) && (sameNumber(v) ? v !== threshold : v.toString() !== first));
        case 'textContains': {
            const text = String(first).toLowerCase();
            return where((v) => !isRealNull(v) && v.toString().toLowerCase().includes(text));
        }
        case 'between':
        case 'notBetween': {
            const low = Math.min(threshold, Number(second));
            const high = Math.max(threshold, Number(second));
            const inside = conditionName === 'between';
            return where((v) => typeof v === 'number' && (v >= low && v <= high) === inside);
        }
        case 'occurrenceDate': {
            const { value: day } = parseCellInput(String(first));
            return where((_v, read, r, c) => {
                const date = read.date(r, c);
                return date !== null && Math.floor(date) === day;
            });
        }
        case 'duplicateValue': {
            // Excel never highlights blanks, and these rules usually span a mostly empty column.
            if (first !== '0' && first !== '1') return null;
            const seen = new Map<string, number>();
            for (const { v } of valuesIn(sheet, range)) {
                if (!isRealNull(v)) seen.set(String(v), (seen.get(String(v)) ?? 0) + 1);
            }
            const repeated = first === '0';
            return where((v) => !isRealNull(v) && (seen.get(String(v)) ?? 0) > 1 === repeated);
        }
        case 'aboveAverage':
        case 'belowAverage': {
            const counted = numbersIn(sheet, [range]);
            const average = counted.reduce((sum, n) => sum + n, 0) / counted.length;
            // Counted over the numbers, but a text that reads as a number, such as "30", matches too.
            return where((v) => (conditionName === 'aboveAverage' ? Number(v) > average : Number(v) < average));
        }
        case 'top10':
        case 'top10_percent':
        case 'last10':
        case 'last10_percent': {
            const counted = numbersIn(sheet, [range]).sort((a, b) => b - a);
            const percent = Math.floor((threshold * counted.length) / 100);
            const count = conditionName === 'top10' || conditionName === 'last10' ? threshold : percent;
            const top = conditionName === 'top10' || conditionName === 'top10_percent';
            const winners = new Set(top ? counted.slice(0, count) : counted.slice(Math.max(0, counted.length - count)));
            return where((v) => winners.has(Number(v)));
        }
        case 'formula': {
            const formula = formulaKey(rule);
            return {
                formula,
                stop,
                style: (_read, r, c, _v, evaluate) => (ruleHolds(evaluate?.(formula, r, c)) ? look : null),
            };
        }
    }
}

// What is left of a range once an area is taken out of it: the strips above, left, right and below the overlap.
export function rangeWithout(range: SingleRange, area: SingleRange): SingleRange[] {
    const [r1, r2] = range.row;
    const [c1, c2] = range.column;
    const top = Math.max(r1, area.row[0]);
    const bottom = Math.min(r2, area.row[1]);
    const left = Math.max(c1, area.column[0]);
    const right = Math.min(c2, area.column[1]);
    if (top > bottom || left > right) return [range];

    const rest: SingleRange[] = [];
    if (top > r1) rest.push({ row: [r1, top - 1], column: [c1, c2] });
    if (left > c1) rest.push({ row: [top, bottom], column: [c1, left - 1] });
    if (right < c2) rest.push({ row: [top, bottom], column: [right + 1, c2] });
    if (bottom < r2) rest.push({ row: [bottom + 1, r2], column: [c1, c2] });
    return rest;
}
