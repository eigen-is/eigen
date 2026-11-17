// Conditional formats as the canvas and the HTML export draw them: a sheet's rules, read from its book, evaluated into
// each cell's colors and data bars, the rules applied first to last by their order keys. Beside the evaluator sit the
// range edits a row op, a move or a paste makes to an old rule, which keep a formula rule's anchor.

import { isDateFormat } from '@workspace/formula/format';
import { hexChannels, parseRgb } from '@workspace/lib/constants/colors';
import { compareRules } from '@workspace/lib/sheets';
import type { Rect } from '@workspace/lib/sheets/ops';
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

// A formula rule runs at every cell of its ranges up to `end`, the last row and column of the grid `evaluate` reads,
// since Excel writes a whole-column rule as A1:A1048576 and a rule such as =$A1="" is true on every empty cell. A
// reader that draws only part of the grid, such as an export's window, starts it at `start` too.
export type CfFormulaRules = {
    evaluate: ConditionalFormatFormulaEvaluator;
    end: { lastRow: number; lastColumn: number };
    start?: { row: number; column: number };
};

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
// earlier rule gave the cell. The xlsx importer emits rules in ascending precedence for this.
function applyCellStyle(map: ComputeMap, r: number, c: number, style: CellFormatStyle) {
    const key = `${r}_${c}`;
    const entry = (map[key] ??= {});
    if (style.textColor != null) entry.textColor = style.textColor;
    if (style.cellColor != null) entry.cellColor = style.cellColor;
    if (style.dataBar != null) entry.dataBar = style.dataBar;
}

type Held = { r: number; c: number; v: number | string | boolean };

// The cells of a range that hold a value, an error as its text, in column order then row order. A cell that holds
// none is blank to every rule but a formula's.
function* valuesIn(sheet: Sheet, range: Rect): Generator<Held> {
    for (const { r, c } of sheet.values(range)) {
        const value = sheet.value(r, c);
        if (value !== null) yield { r, c, v: typeof value === 'object' ? value.text : value };
    }
}

// The numbers the scales, the bars and the rankings count, over all of `ranges`. A date is a number under a date
// format, and counts as a date only.
function numbersIn(sheet: Sheet, ranges: readonly Rect[]): { r: number; c: number; n: number }[] {
    const numbers: { r: number; c: number; n: number }[] = [];
    for (const range of ranges) {
        for (const { r, c, v } of valuesIn(sheet, range)) {
            if (typeof v === 'number' && !isDate(sheet, r, c)) numbers.push({ r, c, n: v });
        }
    }
    return numbers;
}

function isDate(sheet: Sheet, r: number, c: number): boolean {
    const { fa } = sheet.look(r, c);
    return fa !== undefined && isDateFormat(fa);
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

function getColorGradation(color1: string, color2: string, value1: number, value2: number, value: number) {
    const [r1, g1, b1] = parseColorChannels(color1);
    const [r2, g2, b2] = parseColorChannels(color2);

    const v12 = value1 - value2;
    const v10 = value1 - value;

    const r = Math.round(r1 - ((r1 - r2) / v12) * v10);
    const g = Math.round(g1 - ((g1 - g2) / v12) * v10);
    const b = Math.round(b1 - ((b1 - b2) / v12) * v10);

    return `rgb(${r}, ${g}, ${b})`;
}

// Each cell's colors and data bar, keyed by `${r}_${c}`. Without `formulas` a formula rule is skipped.
export function evaluateConditionalFormat(sheet: Sheet, formulas?: CfFormulaRules): ComputeMap {
    const computeMap: ComputeMap = {};
    const rules = [...sheet.records('conditionalFormat')].sort(([idA, a], [idB, b]) =>
        compareRules(a.order, idA, b.order, idB),
    );

    for (const [, rule] of rules) {
        if (rule.type === 'dataBar') {
            const { format } = rule;
            const numbers = numbersIn(sheet, rule.ranges);
            const bounds = extremes(numbers);
            if (!bounds) continue;
            const { min, max } = bounds;
            if (min < 0) {
                const plusLen = Math.round((max / (max - min)) * 10) / 10;
                const minusLen = Math.round((Math.abs(min) / (max - min)) * 10) / 10;
                for (const { r, c, n } of numbers) {
                    if (n < 0) {
                        const valueLen = Math.round((Math.abs(n) / Math.abs(min)) * 100) / 100;
                        applyCellStyle(computeMap, r, c, {
                            dataBar: { valueType: 'minus', minusLen, valueLen, format },
                        });
                    }
                    if (n > 0) {
                        const valueLen = Math.round((n / max) * 100) / 100;
                        applyCellStyle(computeMap, r, c, {
                            dataBar: { valueType: 'plus', plusLen, minusLen, valueLen, format },
                        });
                    }
                }
            } else {
                for (const { r, c, n } of numbers) {
                    const valueLen = max === 0 ? 1 : Math.round((n / max) * 100) / 100;
                    applyCellStyle(computeMap, r, c, {
                        dataBar: { valueType: 'plus', plusLen: 1, minusLen: 0, valueLen, format },
                    });
                }
            }
        } else if (rule.type === 'colorGradation') {
            const { format } = rule;
            const numbers = numbersIn(sheet, rule.ranges);
            const bounds = extremes(numbers);
            if (!bounds || (format.length !== 2 && format.length !== 3)) continue;
            const { min, max } = bounds;
            const avg =
                format.length === 3 ? Math.floor(numbers.reduce((sum, { n }) => sum + n, 0) / numbers.length) : 0;
            const stopFor = (n: number): string | null => {
                if (format.length === 3) {
                    if (n === min) return format[2];
                    if (n < avg) return getColorGradation(format[2], format[1], min, avg, n);
                    if (n === avg) return format[1];
                    if (n < max) return getColorGradation(format[1], format[0], avg, max, n);
                    if (n === max) return format[0];
                    return null;
                }
                if (n === min) return format[1];
                if (n < max) return getColorGradation(format[1], format[0], min, max, n);
                if (n === max) return format[0];
                return null;
            };
            for (const { r, c, n } of numbers) {
                const cellColor = stopFor(n);
                if (cellColor !== null) applyCellStyle(computeMap, r, c, { cellColor });
            }
        } else {
            const { ranges, format, conditionName, conditionValue } = rule;
            const conditionValue0 = conditionValue[0];
            const conditionValue1 = conditionValue[1];
            const { textColor, cellColor } = format;
            const style = { textColor, cellColor };
            // duplicateValue, top10 and the averages look at one range at a time.
            for (const range of ranges) {
                if (
                    conditionName === 'greaterThan' ||
                    conditionName === 'greaterThanOrEqual' ||
                    conditionName === 'lessThan' ||
                    conditionName === 'lessThanOrEqual' ||
                    conditionName === 'equal' ||
                    conditionName === 'notEqual' ||
                    conditionName === 'textContains'
                ) {
                    // A dialog's threshold is a string. As in Excel, greater and less match only numbers, and equal
                    // compares numbers when both sides are numeric, else the exact text.
                    const threshold = Number(conditionValue0);
                    for (const { r, c, v } of valuesIn(sheet, range)) {
                        if (isRealNull(v)) continue;
                        let matches = false;
                        if (conditionName === 'greaterThan') {
                            matches = typeof v === 'number' && v > threshold;
                        } else if (conditionName === 'greaterThanOrEqual') {
                            matches = typeof v === 'number' && v >= threshold;
                        } else if (conditionName === 'lessThan') {
                            matches = typeof v === 'number' && v < threshold;
                        } else if (conditionName === 'lessThanOrEqual') {
                            matches = typeof v === 'number' && v <= threshold;
                        } else if (conditionName === 'equal') {
                            matches =
                                typeof v === 'number' && !Number.isNaN(threshold)
                                    ? v === threshold
                                    : v.toString() === conditionValue0;
                        } else if (conditionName === 'notEqual') {
                            matches =
                                typeof v === 'number' && !Number.isNaN(threshold)
                                    ? v !== threshold
                                    : v.toString() !== conditionValue0;
                        } else if (conditionName === 'textContains') {
                            matches = v.toString().toLowerCase().indexOf(String(conditionValue0).toLowerCase()) !== -1;
                        }
                        if (matches) applyCellStyle(computeMap, r, c, style);
                    }
                } else if (conditionName === 'between' || conditionName === 'notBetween') {
                    const v0 = Number(conditionValue0);
                    const v1 = Number(conditionValue1);
                    const vBig = Math.max(v0, v1);
                    const vSmall = Math.min(v0, v1);
                    for (const { r, c, v } of valuesIn(sheet, range)) {
                        if (typeof v !== 'number') continue;
                        const within = v >= vSmall && v <= vBig;
                        if (conditionName === 'between' ? within : !within) applyCellStyle(computeMap, r, c, style);
                    }
                } else if (conditionName === 'occurrenceDate') {
                    // A rule that takes no value stores an empty list.
                    const dates = String(conditionValue0);
                    const [first, last] =
                        dates.indexOf('-') === -1 ? [dates, dates] : dates.split('-').map((part) => part.trim());
                    const dSmall = Number(parseCellInput(first)[2]);
                    const dBig = Number(parseCellInput(last)[2]);
                    for (const { r, c, v } of valuesIn(sheet, range)) {
                        if (typeof v === 'number' && isDate(sheet, r, c) && v >= dSmall && v <= dBig) {
                            applyCellStyle(computeMap, r, c, style);
                        }
                    }
                } else if (conditionName === 'duplicateValue') {
                    const seen = new Map<string, { r: number; c: number }[]>();
                    for (const { r, c, v } of valuesIn(sheet, range)) {
                        // Excel never highlights blanks, and these rules usually span a mostly empty column.
                        if (isRealNull(v)) continue;
                        const item = String(v);
                        const cells = seen.get(item);
                        if (cells) cells.push({ r, c });
                        else seen.set(item, [{ r, c }]);
                    }
                    for (const cells of seen.values()) {
                        const styled =
                            conditionValue0 === '0' ? cells.length > 1 : conditionValue0 === '1' && cells.length === 1;
                        if (styled) for (const { r, c } of cells) applyCellStyle(computeMap, r, c, style);
                    }
                } else if (
                    conditionName === 'top10' ||
                    conditionName === 'top10_percent' ||
                    conditionName === 'last10' ||
                    conditionName === 'last10_percent' ||
                    conditionName === 'aboveAverage' ||
                    conditionName === 'belowAverage'
                ) {
                    // Counted over the numbers, but a text that reads as a number, such as "30", matches too.
                    const counted = numbersIn(sheet, [range]).map(({ n }) => n);
                    let matches: (n: number) => boolean;
                    if (conditionName === 'aboveAverage' || conditionName === 'belowAverage') {
                        const average = counted.reduce((sum, n) => sum + n, 0) / counted.length;
                        matches = conditionName === 'aboveAverage' ? (n) => n > average : (n) => n < average;
                    } else {
                        counted.sort((a, b) => b - a);
                        const n = Number(conditionValue0);
                        const percent = Math.floor((n * counted.length) / 100);
                        const winners =
                            conditionName === 'top10'
                                ? counted.slice(0, n)
                                : conditionName === 'top10_percent'
                                  ? counted.slice(0, percent)
                                  : conditionName === 'last10'
                                    ? counted.slice(counted.length - n, counted.length)
                                    : counted.slice(counted.length - percent, counted.length);
                        const set = new Set(winners);
                        matches = (value) => set.has(value);
                    }
                    for (const { r, c, v } of valuesIn(sheet, range)) {
                        if (matches(Number(v))) applyCellStyle(computeMap, r, c, style);
                    }
                } else if (conditionName === 'formula' && formulas) {
                    const { evaluate, end, start } = formulas;
                    const [anchorRow, anchorCol] = ranges[0];
                    const formulaSrc = String(conditionValue0);
                    const formulaTxt = formulaSrc.startsWith('=') ? formulaSrc : `=${formulaSrc}`;
                    const [top, left, bottom, right] = range;
                    const lastRow = Math.min(bottom, end.lastRow);
                    const lastColumn = Math.min(right, end.lastColumn);
                    for (let r = Math.max(top, start?.row ?? 0); r <= lastRow; r += 1) {
                        for (let c = Math.max(left, start?.column ?? 0); c <= lastColumn; c += 1) {
                            const raw = evaluate(formulaTxt, anchorRow, anchorCol, r, c);
                            if (typeof raw === 'boolean' ? raw : !!Number(raw)) applyCellStyle(computeMap, r, c, style);
                        }
                    }
                }
            }
        }
    }
    return computeMap;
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
