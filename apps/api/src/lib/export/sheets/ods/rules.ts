// A sheet's conditional formats and validations as LibreOffice writes them, the reader's mirror. A format stands in a
// list beside the sheet's rows, which LibreOffice reads, and those a style can hold go on the styles of their cells too,
// which is all Excel reads. A validation stands once before the sheets, and every cell it is on names it. What the file
// can't hold is dropped and counted.

import { inQuotes, rangeToA1, toA1 } from '@workspace/formula/text';
import type { DataValidationRule, ScaleStop, SingleRange, ValueCondition } from '@workspace/lib/sheets';
import { isRuleNumber, isValueCondition, stopValue, VALUE_COUNT } from '@workspace/lib/sheets';
import type { ConditionalFormatRecord, DefaultRuleRecord, Rect, SheetRef } from '@workspace/lib/sheets/ops';
import { escapeXml } from '@workspace/lib/xml';
import type { Sheet } from '@workspace/sheet/engine';
import { cssColorToHex } from '../../../document/colors';
import { apartValidations } from '../validations';
import type { RuleRow } from './rule-rows';
import { ruleRows } from './rule-rows';
import type { ValueContext } from './values';
import { openFormula, paragraphsXml } from './values';

type RulesContext = ValueContext & {
    // The sheet as the file writes its name.
    name: string;
    // The file's validations, which every sheet adds its own to.
    validations: string[];
};

type SheetRules = {
    // The list of the formats, nothing for a sheet without any.
    formats: string;
    // The cells that name a validation or whose style holds a format.
    rows: readonly RuleRow[];
};

export function sheetRules(sheet: Sheet, context: RulesContext): SheetRules {
    const formats: string[] = [];
    const mapped: { ranges: readonly Rect[]; map: string }[] = [];
    // The last rule has a cell in the engine and the first in OpenDocument.
    for (const [, record] of sheet.rules('conditionalFormat').toReversed()) {
        const written = formatXml(record, context);
        if (!written) {
            context.lost('conditional-formats-dropped');
            continue;
        }
        const ranges = record.ranges.map((rect) => rangeAddress(context.name, rect)).join(' ');
        formats.push(
            `<calcext:conditional-format calcext:target-range-address="${escapeXml(ranges)}">${written.rule}</calcext:conditional-format>`,
        );
        if (written.map) mapped.push({ ranges: record.ranges, map: written.map });
    }
    const named = apartValidations(sheet.rules('validation'), context.lost).flatMap(({ ranges, rule }) => {
        const condition = validationCondition(rule, ranges[0], context);
        if (condition === undefined) {
            context.lost('validations-dropped');
            return [];
        }
        const name = `val${context.validations.length + 1}`;
        const base = cellAddress(context.name, ranges[0].row[0], ranges[0].column[0]);
        context.validations.push(validationXml(name, condition, rule, base));
        return [{ ranges: ranges.map(({ row, column }): Rect => [row[0], column[0], row[1], column[1]]), name }];
    });
    return {
        formats:
            formats.length > 0 ? `<calcext:conditional-formats>${formats.join('')}</calcext:conditional-formats>` : '',
        rows: ruleRows(named, mapped, context.lost),
    };
}

export function validationsXml(validations: readonly string[]): string {
    return validations.length > 0
        ? `<table:content-validations>${validations.join('')}</table:content-validations>`
        : '';
}

// A place with the sheet at both its ends, as LibreOffice writes one.
export function rangeAddress(sheet: string, [top, left, bottom, right]: Rect): string {
    return `${cellAddress(sheet, top, left)}:${cellAddress(sheet, bottom, right)}`;
}

function cellAddress(sheet: string, row: number, column: number): string {
    return `${inQuotes(sheet)}.${toA1(row, column)}`;
}

// The rule of a format, and the map that holds it on a style where one can.
function formatXml(
    record: Readonly<ConditionalFormatRecord>,
    context: RulesContext,
): { rule: string; map?: string } | undefined {
    if (record.type === 'dataBar') {
        const color = cssColorToHex(record.color);
        return color ? { rule: dataBarXml(color) } : undefined;
    }
    if (record.type === 'colorGradation') {
        const entries = record.stops.map(({ color, at }) => {
            const hex = cssColorToHex(color);
            const place = stopAttributes(at, context);
            return hex && place && `<calcext:color-scale-entry${place} calcext:color="#${hex}"/>`;
        });
        return entries.every(Boolean)
            ? { rule: `<calcext:color-scale>${entries.join('')}</calcext:color-scale>` }
            : undefined;
    }
    const condition = conditionOf(record, context);
    if (!condition) return undefined;
    const style = context.styles.conditional(record.look);
    const [[row, column]] = record.ranges;
    const base = escapeXml(cellAddress(context.name, row, column));
    const { listed, mapped } = condition;
    return {
        rule: `<calcext:condition calcext:apply-style-name="${style}" calcext:value="${escapeXml(listed)}" calcext:base-cell-address="${base}"/>`,
        ...(mapped !== undefined && {
            map: `<style:map style:condition="${escapeXml(mapped)}" style:apply-style-name="${style}" style:base-cell-address="${base}"/>`,
        }),
    };
}

// One from the lowest value to the highest, below zero in red, as LibreOffice makes one of an xlsx's.
function dataBarXml(color: string): string {
    const entries = ['minimum', 'maximum'].map(
        (type) => `<calcext:formatting-entry calcext:value="0" calcext:type="${type}"/>`,
    );
    return `<calcext:data-bar calcext:min-length="10" calcext:max-length="90" calcext:positive-color="#${color}" calcext:negative-color="#ff0000" calcext:axis-position="none" calcext:axis-color="#000000">${entries.join('')}</calcext:data-bar>`;
}

// None for a percent or a percentile that is a formula, which LibreOffice has no place for.
function stopAttributes(at: ScaleStop['at'], context: RulesContext): string | undefined {
    const place = (type: string, value: string | number) =>
        ` calcext:value="${escapeXml(String(value))}" calcext:type="${type}"`;
    if (at === 'min' || at === 'max') return place(at === 'min' ? 'minimum' : 'maximum', 0);
    const value = stopValue(at) ?? 0;
    if (typeof value === 'number')
        return place('number' in at ? 'number' : 'percent' in at ? 'percent' : 'percentile', value);
    const formula = 'number' in at ? formulaOf(value, [0, 0, 0, 0], context) : undefined;
    return formula && place('formula', `=${formula}`);
}

// A condition as the list words it, and as a style's map does where it can.
function conditionOf(
    { conditionName: name, conditionValue: values, ranges }: Readonly<DefaultRuleRecord>,
    context: RulesContext,
): { listed: string; mapped?: string } | undefined {
    const formula = (text: string) => ({ listed: `formula-is(${text})`, mapped: `of:is-true-formula(${text})` });
    if (isValueCondition(name)) {
        const operands = values.slice(0, VALUE_COUNT[name]).map(String);
        const texts = operands.map((value) => (isRuleNumber(value) ? value : quoted(value)));
        const listed = comparison(name, texts, { subject: '', between: '' });
        return { listed, mapped: `of:${cellComparison(name, texts)}` };
    }
    switch (name) {
        case 'formula': {
            const text = formulaOf(String(values[0]), ranges[0], context);
            return text === undefined ? undefined : formula(text);
        }
        case 'textContains': {
            const text = quoted(String(values[0]));
            const { mapped } = formula(`NOT(ISERROR(SEARCH(${text};[.${toA1(ranges[0][0], ranges[0][1])}])))`);
            return { listed: `contains-text(${text})`, mapped };
        }
        case 'top10':
            return { listed: `top-elements(${values[0]})` };
        case 'top10_percent':
            return { listed: `top-percent(${values[0]})` };
        case 'last10':
            return { listed: `bottom-elements(${values[0]})` };
        case 'last10_percent':
            return { listed: `bottom-percent(${values[0]})` };
        case 'duplicateValue':
            return { listed: String(values[0]) === '1' ? 'unique' : 'duplicate' };
        case 'aboveAverage':
            return { listed: 'above-average' };
        case 'belowAverage':
            return { listed: 'below-average' };
        case 'occurrenceDate':
            // The editor's own, with no rule in a file.
            return undefined;
        default:
            return name satisfies never;
    }
}

const OPERATORS: Record<Exclude<ValueCondition, 'between' | 'notBetween'>, string> = {
    greaterThan: '>',
    greaterThanOrEqual: '>=',
    lessThan: '<',
    lessThanOrEqual: '<=',
    equal: '=',
    notEqual: '!=',
};

// A comparison of what `subject` calls, whose name in a comparison with two operands is `between`.
function comparison(
    name: ValueCondition,
    operands: readonly (string | number)[],
    { subject, between }: { subject: string; between: string },
): string {
    if (name === 'between') return `${between}between(${operands.join(',')})`;
    if (name === 'notBetween') return `${between}not-between(${operands.join(',')})`;
    return `${subject}${OPERATORS[name]}${operands[0]}`;
}

function cellComparison(name: ValueCondition, operands: readonly (string | number)[]): string {
    return comparison(name, operands, { subject: 'cell-content()', between: 'cell-content-is-' });
}

// None for a formula OpenDocument can't hold.
function formulaOf(stored: string, [row, column]: Rect, { sheetName }: RulesContext): string | undefined {
    return openFormula(stored, row, column, sheetName).text?.replace(/^of:=/, '');
}

function quoted(text: string): string {
    return `"${text.replaceAll('"', '""')}"`;
}

// None for a tick box, which is the editor's own, and for a list Excel can't open.
function validationCondition(
    rule: DataValidationRule,
    { row, column }: SingleRange,
    { sheetName }: RulesContext,
): string | undefined {
    const cell = `[.${toA1(row[0], column[0])}]`;
    switch (rule.type) {
        case 'list': {
            // Excel opens the file repaired and read-only for an option with a quote in it, in LibreOffice's file too.
            if ('options' in rule && rule.options.some(({ text }) => text.includes('"'))) return undefined;
            const items =
                'options' in rule
                    ? rule.options.map(({ text }) => quoted(text)).join(';')
                    : sourceText(rule.source, sheetName);
            return `cell-content-is-in-list(${items})`;
        }
        case 'text': {
            // The spec has no text rule, so it is a formula, as an xlsx has one.
            const text = quoted(rule.text);
            const formula = {
                contains: `ISNUMBER(SEARCH(${text};${cell}))`,
                notContains: `NOT(ISNUMBER(SEARCH(${text};${cell})))`,
                exactly: `EXACT(${cell};${text})`,
            }[rule.match];
            return `is-true-formula(${formula})`;
        }
        case 'length': {
            const subject = 'cell-content-text-length';
            return comparison(rule.condition, rule.values, { subject: `${subject}()`, between: `${subject}-is-` });
        }
        case 'number': {
            const kind = rule.kind === 'whole' ? 'whole-number' : 'decimal-number';
            return `cell-content-is-${kind}() and ${cellComparison(rule.condition, rule.values)}`;
        }
        case 'date':
            return `cell-content-is-date() and ${cellComparison(rule.condition, rule.values)}`;
        case 'tickBox':
            return undefined;
        default:
            return rule satisfies never;
    }
}

// A list's cells, absolute because the engine reads the same list for every cell.
function sourceText(source: SheetRef | null, sheetName: ValueContext['sheetName']): string {
    const name = source ? sheetName(source.sheet) : undefined;
    if (!source || name === undefined) return '#REF!';
    const [top, left, bottom, right] = source.rect;
    const range = rangeToA1({ row: [top, bottom], column: [left, right] }, true);
    return `[$${inQuotes(name)}.${range.replace(':', ':.')}]`;
}

function validationXml(name: string, condition: string, rule: DataValidationRule, base: string): string {
    const attributes = `table:name="${name}" table:condition="${escapeXml(`of:${condition}`)}" table:allow-empty-cell="true"${rule.type === 'list' ? ' table:display-list="unsorted"' : ''} table:base-cell-address="${escapeXml(base)}"`;
    const help = rule.help
        ? `<table:help-message table:display="true">${paragraphsXml([{ text: rule.help }], undefined)}</table:help-message>`
        : '';
    const error = rule.reject ? '<table:error-message table:message-type="stop" table:display="true"/>' : '';
    return `<table:content-validation ${attributes}>${help}${error}</table:content-validation>`;
}
