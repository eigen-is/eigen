// A worksheet's conditional formats and data validations, read from the part beside its grid. Excel 2010 writes what
// the 2007 schema can't hold, a rule or a list over another sheet, into the extension list, read here too. What a rule
// emits is charged before it is built: the ranges a format or a validation holds, and their text.

import { toA1 } from '@workspace/formula/text';
import type { ConditionalFormatConditionName, DataValidationRule, SingleRange } from '@workspace/lib/sheets';
import {
    coalescedRanges,
    columnLabelToIndex,
    MAX_CONDITIONAL_FORMATS,
    MAX_RULE_RANGES,
    MAX_VALIDATIONS,
    nextRuleOrder,
    REFERENCE_COLUMN_COUNT,
    REFERENCE_ROW_COUNT,
} from '@workspace/lib/sheets';
import type { ConditionalFormatRecord, DefaultRuleRecord, Rect, SheetContent } from '@workspace/lib/sheets/ops';
import type { XmlElement } from '../../core/xml';
import { xmlAttr, xmlChild, xmlChildren, xmlText } from '../../core/xml';
import type { Lost } from '../../document/transform/protocol';
import { isOn, SML_NS, X14_NS, XM_NS } from '../../ooxml/ooxml';
import {
    CF_CELL_IS_CONDITION,
    DAY_MS,
    DAYS_1904,
    DUPLICATE_RULE,
    DV_DATE_OPERATOR,
    DV_OPERATOR,
    DV_TYPE,
    EXCEL_EPOCH_MS,
    NUMERIC,
    TOP10_CONDITION,
} from '../../ooxml/spreadsheetml';
import { cellKey } from './cells';
import { isReferenceText } from './names';
import type { DxfLook, ThemePalette } from './styles';
import { dxfLook, resolveColor } from './styles';

type RulesContext = {
    // The sheet's id, which scopes its rules' ids in the book.
    id: string;
    dxfs: readonly DxfLook[];
    palette: ThemePalette;
    date1904: boolean;
    // A 1904 workbook's date cells, by cellKey.
    dates: ReadonlySet<number>;
    // Throws past the budget. Each range counts as one cell, and text as its characters.
    charge(cells: number, text: number): void;
    // Called with each reference of a sqref before it is parsed, whatever it emits; throws past the budget.
    chargeElements(count: number): void;
    // Counts a rule left out: a conditional format or a validation the engine has no rule for, a conditional format
    // over no range of the grid, or a rule over more ranges than a rule may hold or past the rules a sheet may hold.
    lost: Lost;
    // Writes the workbook's defined names into a list's or a bound's formula, so a list from a name reads the name's
    // range, and the sheets' names the reader repaired into a formula or a range; none for one past Excel's length.
    formula(text: string): string | undefined;
    // The stored key of a conditional format's formula as the file writes it, read at a cell with the workbook's
    // names written in, or undefined when it can't be stored.
    key(text: string, row: number, column: number): string | undefined;
};

// A conditional format as the file has it, before its place among the sheet's rules is known. Omit on all rules at
// once would keep only the fields every kind shares, so the kinds with their own fields go apart.
type ScaleRule = Extract<ConditionalFormatRecord, { type: 'dataBar' | 'colorGradation' }>;
type ReadFormat = Omit<DefaultRuleRecord, 'order' | 'ranges'> | Omit<ScaleRule, 'order' | 'ranges'>;

type Rules = Pick<SheetContent['records'], 'conditionalFormat' | 'validation'>;

export function readRules(rest: XmlElement | undefined, context: RulesContext): Rules {
    if (!rest) return {};
    const extensions = (name: string) =>
        xmlChildren(rest, SML_NS, 'extLst')
            .flatMap((list) => xmlChildren(list, SML_NS, 'ext'))
            .flatMap((ext) => xmlChildren(ext, X14_NS, name));
    const elementText = (element: XmlElement | undefined) => (element ? xmlText(element) : undefined);
    const written = (formula: string | undefined) => (formula === undefined ? undefined : context.formula(formula));

    // The 2007 schema's elements and Excel 2010's, which hold the same rules in their own names; read lazily, as a
    // flood of rules costs only what is charged.
    const formatLists = [
        {
            blocks: xmlChildren(rest, SML_NS, 'conditionalFormatting'),
            sqrefOf: (block: XmlElement) => xmlAttr(block, '', 'sqref'),
            rulesOf: (block: XmlElement) => xmlChildren(block, SML_NS, 'cfRule'),
            formulasOf: (rule: XmlElement) => xmlChildren(rule, SML_NS, 'formula'),
            lookOf: (rule: XmlElement) => context.dxfs[Number(xmlAttr(rule, '', 'dxfId'))],
        },
        {
            blocks: extensions('conditionalFormattings').flatMap((list) =>
                xmlChildren(list, X14_NS, 'conditionalFormatting'),
            ),
            sqrefOf: (block: XmlElement) => elementText(xmlChild(block, XM_NS, 'sqref')),
            rulesOf: (block: XmlElement) => xmlChildren(block, X14_NS, 'cfRule'),
            formulasOf: (rule: XmlElement) => xmlChildren(rule, XM_NS, 'f'),
            lookOf: (rule: XmlElement) => dxfLook(xmlChild(rule, X14_NS, 'dxf'), context.palette),
        },
    ];
    const formats: { priority: number; ranges: Rect[]; format: ReadFormat }[] = [];
    for (const { blocks, sqrefOf, rulesOf, formulasOf, lookOf } of formatLists) {
        for (const block of blocks) {
            const rules = rulesOf(block);
            if (rules.length === 0) continue;
            // Every rule holds all the block's ranges, which a sqref can repeat by the million: a range is charged once
            // for each rule before it is built.
            const ranges: SingleRange[] = [];
            for (const range of rangesOf(sqrefOf(block) ?? '', context)) {
                context.charge(rules.length, 0);
                ranges.push(range);
            }
            if (ranges.length === 0 || ranges.length > MAX_RULE_RANGES) {
                for (const _ of rules) context.lost('conditional-formats-dropped');
                continue;
            }
            for (const rule of rules) {
                const formulas = formulasOf(rule).map(xmlText);
                context.charge(
                    0,
                    formulas.reduce((text, formula) => text + formula.length, 0),
                );
                // A comparison with a date in a 1904 workbook counts from 1904, as its cells' serials did.
                const days = context.dates.has(cellKey(ranges[0].row[0], ranges[0].column[0])) ? DAYS_1904 : 0;
                const format = mapCfRule(rule, formulas, lookOf(rule), ranges, context, days);
                if (format)
                    formats.push({
                        priority: Number.parseInt(xmlAttr(rule, '', 'priority') ?? '', 10) || 0,
                        ranges: ranges.map(rectOf),
                        format,
                    });
                else context.lost('conditional-formats-dropped');
            }
        }
    }
    // In Excel the lowest priority number wins a property two rules set, and in the engine the last rule does, so
    // the rules come highest number first. Past the rules a sheet may hold, the ones Excel ranks lowest go.
    formats.sort((a, b) => b.priority - a.priority);
    const conditionalFormat: NonNullable<Rules['conditionalFormat']> = {};
    for (const [i, { ranges, format }] of formats.entries()) {
        if (i < formats.length - MAX_CONDITIONAL_FORMATS) context.lost('conditional-formats-dropped');
        else
            conditionalFormat[`${context.id}/format-${i + 1}`] = {
                ...format,
                ranges,
                order: nextRuleOrder(conditionalFormat),
            };
    }

    const validationLists = [
        {
            validations: xmlChildren(rest, SML_NS, 'dataValidations').flatMap((list) =>
                xmlChildren(list, SML_NS, 'dataValidation'),
            ),
            sqrefOf: (validation: XmlElement) => xmlAttr(validation, '', 'sqref'),
            formulaOf: (validation: XmlElement, name: string) => elementText(xmlChild(validation, SML_NS, name)),
        },
        {
            validations: extensions('dataValidations').flatMap((list) => xmlChildren(list, X14_NS, 'dataValidation')),
            sqrefOf: (validation: XmlElement) => elementText(xmlChild(validation, XM_NS, 'sqref')),
            formulaOf: (validation: XmlElement, name: string) => {
                const formula = xmlChild(validation, X14_NS, name);
                return elementText(formula && xmlChild(formula, XM_NS, 'f'));
            },
        },
    ];
    const validation: NonNullable<Rules['validation']> = {};
    let count = 0;
    for (const { validations, sqrefOf, formulaOf } of validationLists) {
        for (const element of validations) {
            const rule = mapDataValidation(
                element,
                written(formulaOf(element, 'formula1')),
                written(formulaOf(element, 'formula2')),
                context.date1904,
            );
            if (!rule) {
                // Excel's "Any value" lets everything in, so there is no rule to lose; its prompt alone goes.
                if ((xmlAttr(element, '', 'type') ?? 'none') !== 'none') context.lost('validations-dropped');
                continue;
            }
            // A rule is stored once over its ranges, so its text is charged once, and each range as one cell.
            context.charge(0, rule.value1.length + rule.value2.length + (rule.hintValue ?? '').length);
            const ranges: SingleRange[] = [];
            for (const range of rangesOf(sqrefOf(element) ?? '', context)) {
                context.charge(1, 0);
                ranges.push(range);
            }
            if (ranges.length === 0) continue;
            // A sqref may repeat or stack its ranges, so the rule keeps the fewest that cover the same cells. More
            // than a rule may hold leaves the rule out, as a peer's would be.
            const covered = coalescedRanges(ranges);
            if (covered.length > MAX_RULE_RANGES || count >= MAX_VALIDATIONS) {
                context.lost('validations-dropped');
                continue;
            }
            // Numbered and ordered as the file has them: a fresh sheet holds no other rule.
            count += 1;
            validation[`${context.id}/validation-${count}`] = {
                ranges: covered.map(rectOf),
                order: nextRuleOrder(validation),
                rule,
            };
        }
    }
    return {
        ...(Object.keys(conditionalFormat).length > 0 && { conditionalFormat }),
        ...(count > 0 && { validation }),
    };
}

function rectOf({ row, column }: SingleRange): Rect {
    return [row[0], column[0], row[1], column[1]];
}

// A cell or a rectangle, a sheet before it or none, its corners in any order and either past the grid.
const SQREF_RANGE =
    /^(?:(?:[A-Za-z0-9_\u00C0-\u02AF]+|'(?:(?!').|'')*')!)?\$?([A-Za-z]+)\$?([0-9]+)(?::\$?([A-Za-z]+)\$?([0-9]+))?$/;

// A sqref's ranges, corners in order and cut to the grid; a piece that is no reference, or starts past the grid, is
// skipped. A corner past the grid is read here, which parseA1Range refuses.
function* rangesOf(sqref: string, context: RulesContext): Generator<SingleRange> {
    for (const [reference] of sqref.matchAll(/\S+/g)) {
        context.chargeElements(1);
        const match = SQREF_RANGE.exec(reference);
        if (!match) continue;
        const [, startColumn, startRow, endColumn = startColumn, endRow = startRow] = match;
        const columns = [columnLabelToIndex(startColumn), columnLabelToIndex(endColumn)];
        const rows = [Number(startRow) - 1, Number(endRow) - 1];
        const top = Math.min(...rows);
        const left = Math.min(...columns);
        if (top < 0 || left < 0 || top >= REFERENCE_ROW_COUNT || left >= REFERENCE_COLUMN_COUNT) continue;
        yield {
            row: [top, Math.min(Math.max(...rows), REFERENCE_ROW_COUNT - 1)],
            column: [left, Math.min(Math.max(...columns), REFERENCE_COLUMN_COUNT - 1)],
        };
    }
}

const CELL_IS_FORMULA_OP = new Map([
    ['greaterThan', '>'],
    ['greaterThanOrEqual', '>='],
    ['lessThan', '<'],
    ['lessThanOrEqual', '<='],
    ['equal', '='],
    ['notEqual', '<>'],
]);

// The rules Excel stores a formula for beside their own attributes: evaluated through the engine's formula rule.
const FORMULA_BACKED_CF_TYPES = new Set([
    'expression',
    'containsText',
    'notContainsText',
    'beginsWith',
    'endsWith',
    'timePeriod',
    'containsBlanks',
    'notContainsBlanks',
    'containsErrors',
    'notContainsErrors',
]);

function mapCfRule(
    rule: XmlElement,
    formulas: string[],
    look: DxfLook | undefined,
    ranges: SingleRange[],
    { palette, key }: RulesContext,
    days: number,
): ReadFormat | undefined {
    const type = xmlAttr(rule, '', 'type') ?? '';
    const flag = (name: string) => isOn(xmlAttr(rule, '', name));
    if (type === 'colorScale' || type === 'dataBar') {
        const scale = xmlChild(rule, SML_NS, type);
        const stops = scale ? xmlChildren(scale, SML_NS, 'color') : [];
        const colors = stops.map((stop) => resolveColor(stop, palette)).filter((color) => color !== null);
        // A data bar is solid, as the editor's presets are.
        if (type === 'dataBar') return colors.length > 0 ? { type, format: [colors[0]] } : undefined;
        if (colors.length !== stops.length || (colors.length !== 2 && colors.length !== 3)) return undefined;
        // Excel lists a scale's stops from the minimum, the engine from the maximum.
        return { type: 'colorGradation', format: colors.reverse() };
    }

    const format = { ...(look ?? { textColor: null, cellColor: null }) };
    const condition = (conditionName: ConditionalFormatConditionName, conditionValue: string[]) => ({
        type: 'default' as const,
        format,
        conditionName,
        conditionValue,
    });
    // Excel reads a formula's relative references from the first range's top-left cell, where its key is made.
    const {
        row: [row],
        column: [column],
    } = ranges[0];
    const formulaRule = (formula: string): ReadFormat | undefined => {
        const stored = key(formula, row, column);
        return stored === undefined ? undefined : condition('formula', [stored]);
    };
    const operator = xmlAttr(rule, '', 'operator') ?? '';
    const comparison = CF_CELL_IS_CONDITION.get(operator);
    if (type === 'cellIs' && comparison) {
        if (formulas.length === 0) return undefined;
        const literals = formulas.map(parseCfLiteral);
        if (literals.every((value) => value !== null))
            return condition(
                comparison,
                literals.map((value) => (days > 0 && NUMERIC.test(value) ? String(Number(value) + days) : value)),
            );
        // The engine's comparisons hold literals only, so a reference compares in a formula.
        const tl = toA1(row, column);
        if (operator === 'between' || operator === 'notBetween') {
            if (formulas.length < 2) return undefined;
            const within = `AND(${tl}>=${formulas[0]},${tl}<=${formulas[1]})`;
            return formulaRule(operator === 'between' ? within : `NOT(${within})`);
        }
        return formulaRule(`${tl}${CELL_IS_FORMULA_OP.get(operator)}${formulas[0]}`);
    }
    if (type === 'containsText') {
        const text = extractSearchText(formulas[0]);
        if (text !== null) return condition('textContains', [text]);
    }
    if (FORMULA_BACKED_CF_TYPES.has(type)) return formulas.length > 0 ? formulaRule(formulas[0]) : undefined;
    if (type === 'top10') {
        const bottom = flag('bottom') === true;
        const percent = flag('percent') === true;
        const rank = xmlAttr(rule, '', 'rank');
        const top = [...TOP10_CONDITION].find(([, flags]) => flags.percent === percent && flags.bottom === bottom);
        if (top) return condition(top[0], [String(rank === undefined ? 10 : Number.parseInt(rank, 10))]);
    }
    // aboveAverage is on unless written off.
    if (type === 'aboveAverage') return condition(flag('aboveAverage') === false ? 'belowAverage' : 'aboveAverage', []);
    const duplicate = DUPLICATE_RULE.get(type);
    if (duplicate) return condition('duplicateValue', [duplicate]);
    // An icon set has no evaluator, a blank or error rule without its formula nothing to evaluate: a dropped rule is
    // honest, a wrong one is not.
    return undefined;
}

// Excel wraps a string literal in double quotes and doubles the quotes inside it ('"say ""hi"""'). This gives the text
// inside, or null for an operand that is no quoted literal.
function unquoteXlsxLiteral(txt: string): string | null {
    if (!(txt.startsWith('"') && txt.endsWith('"') && txt.length >= 2)) return null;
    return txt.slice(1, -1).replace(/""/g, '"');
}

// A cellIs operand's literal, a number or a quoted string; null for a reference or a function, which compares in a
// formula. A quoted percent ("5%"), as Google Sheets writes a percent threshold, is the number the engine compares.
function parseCfLiteral(operand: string): string | null {
    const txt = operand.trim();
    if (NUMERIC.test(txt)) return txt;
    const inner = unquoteXlsxLiteral(txt);
    if (inner === null) return null;
    const pct = inner.match(/^(-?\d+(?:\.\d+)?)%$/);
    return pct ? String(Number(pct[1]) / 100) : inner;
}

// A containsText rule's text, from the formula Excel stores for it: NOT(ISERROR(SEARCH("<text>",<topLeftRef>))).
function extractSearchText(formula: string | undefined): string | null {
    if (formula === undefined) return null;
    const match = formula.match(/^NOT\(ISERROR\(SEARCH\("(.*)",/);
    return match ? match[1].replace(/""/g, '"') : null;
}

// A validation's bound as Excel writes a number, such as 1E-7. Anything beside the number makes it a calculation.
const DV_LITERAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?$/;

function mapDataValidation(
    validation: XmlElement,
    formula1: string | undefined,
    formula2: string | undefined,
    date1904: boolean,
): DataValidationRule | undefined {
    const type = DV_TYPE.get(xmlAttr(validation, '', 'type') ?? '');
    if (!type) return undefined;
    const flag = (name: string) => isOn(xmlAttr(validation, '', name)) === true;
    const errorStyle = xmlAttr(validation, '', 'errorStyle');
    const prompt = flag('showInputMessage') ? (xmlAttr(validation, '', 'prompt') ?? '') : '';
    const rule: DataValidationRule = {
        type,
        type2: '',
        value1: '',
        value2: '',
        // Excel's default stop style blocks invalid input, a warning or information lets it through. The error's text
        // is dropped: the engine words its own.
        prohibitInput: flag('showErrorMessage') && (errorStyle === undefined || errorStyle === 'stop'),
        hintShow: prompt !== '',
        hintValue: prompt,
    };

    if (type === 'dropdown') {
        // type2 '' lets a person pick one option, as an Excel dropdown always does.
        const source = listSource(formula1);
        if (source === null) return undefined;
        rule.value1 = source;
        return rule;
    }

    const operator = xmlAttr(validation, '', 'operator') ?? 'between';
    const type2 = (type === 'date' ? DV_DATE_OPERATOR : DV_OPERATOR).get(operator);
    if (!type2) return undefined;
    rule.type2 = type2;
    // A literal: a whole number or length to its integer, a date serial to the YYYY-MM-DD the editor's check reads.
    // A reference or a calculation has no literal to validate against, so the rule goes.
    const operand = (text: string | undefined): string | null => {
        const literal = text?.trim() ?? '';
        if (!DV_LITERAL.test(literal)) return null;
        const value = Number(literal);
        if (type === 'date') {
            const serial = value + (date1904 ? DAYS_1904 : 0);
            const date = new Date(Math.round(serial * DAY_MS + EXCEL_EPOCH_MS));
            return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
        }
        return String(type === 'number' ? value : Math.trunc(value));
    };
    const value1 = operand(formula1);
    if (value1 === null) return undefined;
    rule.value1 = value1;
    if (operator === 'between' || operator === 'notBetween') {
        const value2 = operand(formula2);
        if (value2 === null) return undefined;
        rule.value2 = value2;
    }
    return rule;
}

// A quoted literal ('"Red,Green,Blue"') becomes the engine's comma-separated list, and a valid range reference stays
// one, so an edit to its cells still changes the list. Any other text would make a one-option list, so the rule goes.
function listSource(raw: string | undefined): string | null {
    if (!raw) return null;
    const inner = unquoteXlsxLiteral(raw);
    if (inner !== null) return inner.length > 0 ? inner : null;
    const ref = raw.startsWith('=') ? raw.slice(1) : raw;
    return isReferenceText(ref) ? ref : null;
}
