// Conditional formats as the canvas and the HTML export draw them: a sheet's rules, read from its book, give each cell
// its colors and data bars, the rules applied first to last by their order keys. A rule counts what it needs over its
// ranges once (rangeStylers) and then styles any part of them (styleRange), so a paint styles only what it paints.
// Beside the evaluator sit the range edits a row op, a move or a paste makes to an old rule.

import { hexChannels, parseRgb } from '@workspace/lib/constants/colors';
import type { ConditionalFormatRecord, DefaultRuleRecord, Rect, Scalar } from '@workspace/lib/sheets/ops';
import { intersect } from '@workspace/lib/sheets/rect';
import type { Sheet } from './book/handle';
import { parseCellInput } from './format';
import type { FormulaEngine } from './formula-engine';
import { functionCopy } from './formula-shift';
import type { CellResolver, CompiledFormula, ConditionalFormatRule, SingleRange } from './types';
import { isRealNull } from './validation';

export type DataBar =
    | { valueType: 'minus'; valueLen: number; format: string[]; minusLen: number }
    | { valueType: 'plus'; valueLen: number; format: string[]; plusLen: number; minusLen: number };

export type CellFormatStyle = {
    textColor?: string | null;
    cellColor?: string | null;
    dataBar?: DataBar;
};

export type ComputeMap = Record<string, CellFormatStyle>;

export type ConditionalFormatFormulaEvaluator = (
    formula: string,
    anchorRow: number,
    anchorCol: number,
    targetRow: number,
    targetCol: number,
) => unknown;

// A formula rule runs at every cell of its ranges `within` the part of the grid its reader reads: the grid `evaluate`
// reads, or an export's window. Excel writes a whole-column rule as A1:A1048576, and a rule such as =$A1="" is true on
// every empty cell.
type CfFormulaRules = { evaluate: ConditionalFormatFormulaEvaluator; within: Rect };

// A rule runs at every cell of its ranges, so each formula parses once and resolves its relative refs at the cell's
// offset from the anchor.
export function createCfFormulaEvaluator(
    engine: FormulaEngine,
    resolver: CellResolver,
    sheetId: string,
): ConditionalFormatFormulaEvaluator {
    const compiled = new Map<string, CompiledFormula>();
    return (formula, anchorRow, anchorCol, targetRow, targetCol) => {
        let expression = compiled.get(formula);
        if (!expression) {
            expression = engine.compile(formula);
            compiled.set(formula, expression);
        }
        return engine.evaluateCompiled(expression, sheetId, resolver, targetRow - anchorRow, targetCol - anchorCol)
            .value;
    };
}

// Excel resolves each style property by rule precedence, so a later rule that sets only a fill keeps the text color an
// earlier rule gave the cell.
function applyCellStyle(map: ComputeMap, r: number, c: number, style: CellFormatStyle) {
    const key = `${r}_${c}`;
    const entry = (map[key] ??= {});
    if (style.textColor != null) entry.textColor = style.textColor;
    if (style.cellColor != null) entry.cellColor = style.cellColor;
    if (style.dataBar != null) entry.dataBar = style.dataBar;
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

// The numbers the scales, the bars and the rankings count, over all of `ranges`. A date is a number under a date
// format, and counts as a date only.
function numbersIn(sheet: Sheet, ranges: readonly Rect[]): { r: number; c: number; n: number }[] {
    const numbers: { r: number; c: number; n: number }[] = [];
    for (const range of ranges) {
        for (const { r, c, v } of valuesIn(sheet, range)) {
            if (typeof v === 'number' && sheet.date(r, c) === null) numbers.push({ r, c, n: v });
        }
    }
    return numbers;
}

function extremes(numbers: readonly { n: number }[]): { min: number; max: number } | null {
    if (numbers.length === 0) return null;
    let min = numbers[0].n;
    let max = min;
    for (const { n } of numbers) {
        if (n < min) min = n;
        if (n > max) max = n;
    }
    return { min, max };
}

// A stop's red, green and blue, read from a hex or an rgb(). Its alpha is dropped. A stored stop may be any text that
// starts with '#', so a stop that is no hex color reads as black.
function parseColorChannels(color: string): [number, number, number] {
    const { red, green, blue } = hexChannels(parseRgb(color)?.hex ?? color, [3, 6, 8]) ?? { red: 0, green: 0, blue: 0 };
    return [red, green, blue];
}

function colorBetween(color1: string, color2: string, value1: number, value2: number, value: number) {
    const [r1, g1, b1] = parseColorChannels(color1);
    const [r2, g2, b2] = parseColorChannels(color2);

    const v12 = value1 - value2;
    const v10 = value1 - value;

    const r = Math.round(r1 - ((r1 - r2) / v12) * v10);
    const g = Math.round(g1 - ((g1 - g2) / v12) * v10);
    const b = Math.round(b1 - ((b1 - b2) / v12) * v10);

    return `rgb(${r}, ${g}, ${b})`;
}

// One of a rule's ranges, ready to style its cells: what the rule counts over the range, or over all its ranges, is
// counted once and held in `style`. A formula rule asks every cell, an empty one too; any other only the cells that
// hold a value.
export type RangeStyler = {
    everyCell: boolean;
    style: (
        sheet: Sheet,
        r: number,
        c: number,
        v: Scalar | null,
        evaluate: ConditionalFormatFormulaEvaluator | undefined,
    ) => CellFormatStyle | null;
};

// A rule's stylers, one per range in the rule's order, null for a range the rule styles no cell of.
export function rangeStylers(sheet: Sheet, rule: Readonly<ConditionalFormatRecord>): readonly (RangeStyler | null)[] {
    if (rule.type === 'default') return rule.ranges.map((range) => defaultStyler(sheet, rule, range));
    // A bar and a scale count over all the rule's ranges together.
    const { ranges, format } = rule;
    const styler = rule.type === 'dataBar' ? dataBarStyler(sheet, ranges, format) : scaleStyler(sheet, ranges, format);
    return ranges.map(() => styler);
}

// Adds to `map` the styles a styler gives the cells of `part`, a part of the range it was made for.
export function styleRange(
    map: ComputeMap,
    sheet: Sheet,
    { everyCell, style }: RangeStyler,
    part: Rect,
    evaluate?: ConditionalFormatFormulaEvaluator,
): void {
    if (everyCell) {
        const [top, left, bottom, right] = part;
        for (let r = top; r <= bottom; r += 1) {
            for (let c = left; c <= right; c += 1) {
                const styled = style(sheet, r, c, null, evaluate);
                if (styled) applyCellStyle(map, r, c, styled);
            }
        }
        return;
    }
    for (const { r, c, v } of valuesIn(sheet, part)) {
        const styled = style(sheet, r, c, v, evaluate);
        if (styled) applyCellStyle(map, r, c, styled);
    }
}

// Each cell's colors and data bar, keyed by `${r}_${c}`. Without `formulas` a formula rule is skipped.
export function evaluateConditionalFormat(sheet: Sheet, formulas?: CfFormulaRules): ComputeMap {
    const computeMap: ComputeMap = {};
    for (const [, rule] of sheet.rules('conditionalFormat')) {
        for (const [at, styler] of rangeStylers(sheet, rule).entries()) {
            if (!styler || (styler.everyCell && !formulas)) continue;
            const part = styler.everyCell && formulas ? intersect(rule.ranges[at], formulas.within) : rule.ranges[at];
            if (part) styleRange(computeMap, sheet, styler, part, formulas?.evaluate);
        }
    }
    return computeMap;
}

// A number a scale, a bar or a ranking counts: a date is a number under a date format, and counts as a date only.
function countedNumber(sheet: Sheet, r: number, c: number, v: Scalar | null): number | null {
    return typeof v === 'number' && sheet.date(r, c) === null ? v : null;
}

function dataBarStyler(sheet: Sheet, ranges: readonly Rect[], format: string[]): RangeStyler | null {
    const bounds = extremes(numbersIn(sheet, ranges));
    if (!bounds) return null;
    const { min, max } = bounds;
    const plusLen = min < 0 ? Math.round((max / (max - min)) * 10) / 10 : 1;
    const minusLen = min < 0 ? Math.round((Math.abs(min) / (max - min)) * 10) / 10 : 0;
    return {
        everyCell: false,
        style: (read, r, c, v) => {
            const n = countedNumber(read, r, c, v);
            if (n === null) return null;
            if (min >= 0) {
                const valueLen = max === 0 ? 1 : Math.round((n / max) * 100) / 100;
                return { dataBar: { valueType: 'plus', plusLen, minusLen, valueLen, format } };
            }
            if (n < 0) {
                const valueLen = Math.round((Math.abs(n) / Math.abs(min)) * 100) / 100;
                return { dataBar: { valueType: 'minus', minusLen, valueLen, format } };
            }
            if (n === 0) return null;
            return {
                dataBar: { valueType: 'plus', plusLen, minusLen, valueLen: Math.round((n / max) * 100) / 100, format },
            };
        },
    };
}

function scaleStyler(sheet: Sheet, ranges: readonly Rect[], format: string[]): RangeStyler | null {
    const numbers = numbersIn(sheet, ranges);
    const bounds = extremes(numbers);
    if (!bounds || (format.length !== 2 && format.length !== 3)) return null;
    const { min, max } = bounds;
    const avg = format.length === 3 ? Math.floor(numbers.reduce((sum, { n }) => sum + n, 0) / numbers.length) : 0;
    const stopFor = (n: number): string | null => {
        if (format.length === 3) {
            if (n === min) return format[2];
            if (n < avg) return colorBetween(format[2], format[1], min, avg, n);
            if (n === avg) return format[1];
            if (n < max) return colorBetween(format[1], format[0], avg, max, n);
            if (n === max) return format[0];
            return null;
        }
        if (n === min) return format[1];
        if (n < max) return colorBetween(format[1], format[0], min, max, n);
        if (n === max) return format[0];
        return null;
    };
    return {
        everyCell: false,
        style: (read, r, c, v) => {
            const n = countedNumber(read, r, c, v);
            const cellColor = n === null ? null : stopFor(n);
            return cellColor === null ? null : { cellColor };
        },
    };
}

// duplicateValue, the rankings and the averages count one range at a time.
function defaultStyler(sheet: Sheet, rule: Readonly<DefaultRuleRecord>, range: Rect): RangeStyler | null {
    const { conditionName, conditionValue, format } = rule;
    const [first, second] = conditionValue;
    const styled = { textColor: format.textColor, cellColor: format.cellColor };
    const where = (matches: (v: Scalar, sheet: Sheet, r: number, c: number) => boolean): RangeStyler => ({
        everyCell: false,
        style: (read, r, c, v) => (v !== null && matches(v, read, r, c) ? styled : null),
    });
    // A dialog's threshold is a string. As in Excel, greater and less match only numbers, and equal compares numbers
    // when both sides are numeric, else the exact text.
    const threshold = Number(first);
    const sameNumber = (v: Scalar) => typeof v === 'number' && !Number.isNaN(threshold);
    switch (conditionName) {
        case 'greaterThan':
            return where((v) => !isRealNull(v) && typeof v === 'number' && v > threshold);
        case 'greaterThanOrEqual':
            return where((v) => !isRealNull(v) && typeof v === 'number' && v >= threshold);
        case 'lessThan':
            return where((v) => !isRealNull(v) && typeof v === 'number' && v < threshold);
        case 'lessThanOrEqual':
            return where((v) => !isRealNull(v) && typeof v === 'number' && v <= threshold);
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
            // A rule that takes no value stores an empty list.
            const dates = String(first);
            const [from, to] = dates.includes('-') ? dates.split('-').map((part) => part.trim()) : [dates, dates];
            const earliest = Number(parseCellInput(from)[2]);
            const latest = Number(parseCellInput(to)[2]);
            return where((_v, read, r, c) => {
                const date = read.date(r, c);
                return date !== null && date >= earliest && date <= latest;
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
            const average = counted.reduce((sum, { n }) => sum + n, 0) / counted.length;
            // Counted over the numbers, but a text that reads as a number, such as "30", matches too.
            return where((v) => (conditionName === 'aboveAverage' ? Number(v) > average : Number(v) < average));
        }
        case 'top10':
        case 'top10_percent':
        case 'last10':
        case 'last10_percent': {
            const counted = numbersIn(sheet, [range])
                .map(({ n }) => n)
                .sort((a, b) => b - a);
            const percent = Math.floor((threshold * counted.length) / 100);
            const count = conditionName === 'top10' || conditionName === 'last10' ? threshold : percent;
            const top = conditionName === 'top10' || conditionName === 'top10_percent';
            const winners = new Set(top ? counted.slice(0, count) : counted.slice(counted.length - count));
            return where((v) => winners.has(Number(v)));
        }
        case 'formula': {
            const [anchorRow, anchorColumn] = rule.ranges[0];
            const typed = String(first);
            const formula = typed.startsWith('=') ? typed : `=${typed}`;
            return {
                everyCell: true,
                style: (_read, r, c, _v, evaluate) => {
                    const raw = evaluate?.(formula, anchorRow, anchorColumn, r, c);
                    return (typeof raw === 'boolean' ? raw : !!Number(raw)) ? styled : null;
                },
            };
        }
    }
}

// A formula rule reads relative to its first range's top-left, as in Excel, so moving that corner re-expresses the
// formula and every cell keeps its meaning. The shift is how far a row or column delete moved the new first range.
export function withCfRanges(
    rule: ConditionalFormatRule,
    ranges: SingleRange[],
    rowShift = 0,
    columnShift = 0,
): ConditionalFormatRule {
    if (rule.type !== 'default' || rule.conditionName !== 'formula' || ranges.length === 0) {
        return { ...rule, ranges };
    }
    const rowOffset = ranges[0].row[0] - rowShift - rule.ranges[0].row[0];
    const columnOffset = ranges[0].column[0] - columnShift - rule.ranges[0].column[0];
    if (rowOffset === 0 && columnOffset === 0) return { ...rule, ranges };
    return {
        ...rule,
        ranges,
        conditionValue: [`=${functionCopy(String(rule.conditionValue[0]), rowOffset, columnOffset)}`],
    };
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
