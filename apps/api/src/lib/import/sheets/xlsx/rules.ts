// A worksheet's conditional formats and data validations, read from the part beside its grid. Excel 2010 writes what
// the 2007 schema can't hold, a rule or a list over another sheet, into the extension list, read here too. What a rule
// emits is charged before it is built: the ranges a format or a validation holds, and their text.

import type { SheetFinder } from '@workspace/formula/text';
import type { DataValidationRule, RuleLook, ScaleStop, SingleRange } from '@workspace/lib/sheets';
import {
    columnLabelToIndex,
    isValueCondition,
    listOptions,
    MAX_RULE_RANGES,
    REFERENCE_COLUMN_COUNT,
    REFERENCE_ROW_COUNT,
} from '@workspace/lib/sheets';
import type { Rect } from '@workspace/lib/sheets/ops';
import type { XmlElement } from '../../../core/xml';
import { xmlAttr, xmlChild, xmlChildren, xmlText } from '../../../core/xml';
import type { Lost } from '../../../document/transform/protocol';
import { isOn, SML_NS, X14_NS, XM_NS } from '../../../ooxml/ooxml';
import { DAYS_1904, DUPLICATE_RULE, TOP10_CONDITION } from '../../../ooxml/spreadsheetml';
import type { OutputBudget } from '../book';
import { cellKey } from '../grid';
import type { ReadCondition, ReadFormat, RuleKey, SheetRules } from '../rules';
import {
    boundsRule,
    comparison,
    formulaCondition,
    listRule,
    placeFormats,
    placeValidations,
    rectOf,
    ruleText,
    stopLimit,
    unquoted,
} from '../rules';
import type { ThemePalette } from './styles';
import { dxfLook, resolveColor } from './styles';

type RulesContext = {
    // The sheet's id, which scopes its rules' ids in the book and is the sheet a list's source names when it names none.
    id: string;
    dxfs: readonly RuleLook[];
    palette: ThemePalette;
    date1904: boolean;
    // A 1904 workbook's date cells, by cellKey.
    dates: ReadonlySet<number>;
    // Throws past the budget. Each range counts as one cell, and text as its characters.
    charge: OutputBudget['charge'];
    // Called with each reference of a sqref before it is parsed, whatever it emits; throws past the budget.
    chargeElements(count: number): void;
    // Counts a rule left out, such as one the engine has no rule for or one past the rules a sheet may hold.
    lost: Lost;
    // A sheet by the name the file writes, which a list's source names.
    findSheet: SheetFinder;
    // Writes the workbook's defined names into a list's or a bound's formula, so a list from a name reads the name's
    // range; none for one past Excel's length.
    formula(text: string): string | undefined;
    key: RuleKey;
};

// A color scale as the file has it: each stop's type and value, and the colors beside them.
type ReadScale = { stops: { type?: string; value: string }[]; colors: XmlElement[] };

export function readRules(rest: XmlElement | undefined, context: RulesContext): SheetRules {
    if (!rest) return {};
    const extensions = (element: XmlElement, name: string) =>
        xmlChildren(element, SML_NS, 'extLst')
            .flatMap((list) => xmlChildren(list, SML_NS, 'ext'))
            .flatMap((ext) => xmlChildren(ext, X14_NS, name));
    const elementText = (element: XmlElement | undefined) => (element ? xmlText(element) : undefined);
    const scaleIn = (rule: XmlElement, ns: string, textOf: (cfvo: XmlElement) => string | undefined): ReadScale => {
        const scale = xmlChild(rule, ns, 'colorScale');
        return {
            stops: (scale ? xmlChildren(scale, ns, 'cfvo') : []).map((cfvo) => ({
                type: xmlAttr(cfvo, '', 'type'),
                value: textOf(cfvo)?.trim() ?? '',
            })),
            colors: scale ? xmlChildren(scale, ns, 'color') : [],
        };
    };
    const written = (formula: string | undefined) => (formula === undefined ? undefined : context.formula(formula));

    const isDataBar = (rule: XmlElement) => xmlAttr(rule, '', 'type') === 'dataBar';
    // Excel 2010 writes one data bar in both lists, the 2007 one naming the other's id. The other adds only looks the
    // engine doesn't draw, so it is left out uncounted, once for each id.
    const pairedBars = new Set<string | undefined>(
        xmlChildren(rest, SML_NS, 'conditionalFormatting')
            .flatMap((block) => xmlChildren(block, SML_NS, 'cfRule'))
            .filter(isDataBar)
            .flatMap((rule) => extensions(rule, 'id').map(xmlText)),
    );

    // The 2007 schema's elements and Excel 2010's, which hold the same rules in their own names; read lazily, as a
    // flood of rules costs only what is charged.
    const formatLists = [
        {
            blocks: xmlChildren(rest, SML_NS, 'conditionalFormatting'),
            sqrefOf: (block: XmlElement) => xmlAttr(block, '', 'sqref'),
            rulesOf: (block: XmlElement) => xmlChildren(block, SML_NS, 'cfRule'),
            formulasOf: (rule: XmlElement) => xmlChildren(rule, SML_NS, 'formula'),
            lookOf: (rule: XmlElement) => context.dxfs[Number(xmlAttr(rule, '', 'dxfId'))],
            scaleOf: (rule: XmlElement) => scaleIn(rule, SML_NS, (cfvo) => xmlAttr(cfvo, '', 'val')),
        },
        {
            blocks: extensions(rest, 'conditionalFormattings').flatMap((list) =>
                xmlChildren(list, X14_NS, 'conditionalFormatting'),
            ),
            sqrefOf: (block: XmlElement) => elementText(xmlChild(block, XM_NS, 'sqref')),
            rulesOf: (block: XmlElement) =>
                xmlChildren(block, X14_NS, 'cfRule').filter(
                    (rule) => !(isDataBar(rule) && pairedBars.delete(xmlAttr(rule, '', 'id'))),
                ),
            formulasOf: (rule: XmlElement) => xmlChildren(rule, XM_NS, 'f'),
            lookOf: (rule: XmlElement) => dxfLook(xmlChild(rule, X14_NS, 'dxf'), context.palette),
            scaleOf: (rule: XmlElement) => scaleIn(rule, X14_NS, (cfvo) => elementText(xmlChild(cfvo, XM_NS, 'f'))),
        },
    ];
    const formats: { priority: number; ranges: Rect[]; format: ReadFormat }[] = [];
    for (const { blocks, sqrefOf, rulesOf, formulasOf, lookOf, scaleOf } of formatLists) {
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
                const scale = scaleOf(rule);
                const texts = [...formulas, ...scale.stops.map(({ value }) => value)];
                context.charge(
                    0,
                    texts.reduce((length, text) => length + text.length, 0),
                );
                // A comparison with a date in a 1904 workbook counts from 1904, as its cells' serials did.
                const days = context.dates.has(cellKey(ranges[0].row[0], ranges[0].column[0])) ? DAYS_1904 : 0;
                const format = mapCfRule(rule, formulas, scale, lookOf(rule), ranges, context, days);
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
    // The lowest priority number wins in Excel, so the highest number comes first.
    formats.sort((a, b) => b.priority - a.priority);
    const validationLists = [
        {
            validations: xmlChildren(rest, SML_NS, 'dataValidations').flatMap((list) =>
                xmlChildren(list, SML_NS, 'dataValidation'),
            ),
            sqrefOf: (validation: XmlElement) => xmlAttr(validation, '', 'sqref'),
            formulaOf: (validation: XmlElement, name: string) => elementText(xmlChild(validation, SML_NS, name)),
        },
        {
            validations: extensions(rest, 'dataValidations').flatMap((list) =>
                xmlChildren(list, X14_NS, 'dataValidation'),
            ),
            sqrefOf: (validation: XmlElement) => elementText(xmlChild(validation, XM_NS, 'sqref')),
            formulaOf: (validation: XmlElement, name: string) => {
                const formula = xmlChild(validation, X14_NS, name);
                return elementText(formula && xmlChild(formula, XM_NS, 'f'));
            },
        },
    ];
    const placed = placeValidations(context.id, context.lost);
    for (const { validations, sqrefOf, formulaOf } of validationLists) {
        for (const element of validations) {
            const rule = mapDataValidation(
                element,
                written(formulaOf(element, 'formula1')),
                written(formulaOf(element, 'formula2')),
                context,
            );
            if (!rule) {
                // Excel's "Any value" lets everything in, so there is no rule to lose; its prompt alone goes.
                if ((xmlAttr(element, '', 'type') ?? 'none') !== 'none') context.lost('validations-dropped');
                continue;
            }
            // A rule is stored once over its ranges, so its text is charged once, and each range as one cell.
            context.charge(0, ruleText(rule));
            const ranges: SingleRange[] = [];
            for (const range of rangesOf(sqrefOf(element) ?? '', context)) {
                context.charge(1, 0);
                ranges.push(range);
            }
            if (ranges.length > 0) placed.add(ranges, rule);
        }
    }
    return { ...placeFormats(context.id, formats, context.lost), ...placed.records() };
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
    scale: ReadScale,
    look: RuleLook | undefined,
    ranges: SingleRange[],
    { palette, key }: RulesContext,
    days: number,
): ReadFormat | undefined {
    const type = xmlAttr(rule, '', 'type') ?? '';
    const flag = (name: string) => isOn(xmlAttr(rule, '', name));
    if (type === 'dataBar') {
        // A data bar is solid, as the editor's presets are.
        const bar = xmlChild(rule, SML_NS, type);
        const color = (bar ? xmlChildren(bar, SML_NS, 'color') : [])
            .map((color) => resolveColor(color, palette))
            .find((color) => color !== null);
        return color ? { type, color } : undefined;
    }
    if (type === 'colorScale') {
        const { colors } = scale;
        if (scale.stops.length !== colors.length || (colors.length !== 2 && colors.length !== 3)) return undefined;
        const stops: ScaleStop[] = [];
        for (const [index, stop] of scale.stops.entries()) {
            const color = resolveColor(colors[index], palette);
            const at = stopPlace(stop, key);
            if (at === undefined || color === null) return undefined;
            stops.push({ color, at });
        }
        return { type: 'colorGradation', stops };
    }

    const styled = (condition: ReadCondition | undefined): ReadFormat | undefined =>
        condition && { type: 'default', look: { ...look }, ...(flag('stopIfTrue') && { stop: 1 }), ...condition };
    const first = rectOf(ranges[0]);
    const operator = xmlAttr(rule, '', 'operator') ?? '';
    if (type === 'cellIs' && isValueCondition(operator))
        return styled(comparison(operator, formulas, first, { key, days }));
    if (type === 'containsText') {
        const text = extractSearchText(formulas[0]);
        if (text !== null) return styled({ conditionName: 'textContains', conditionValue: [text] });
    }
    if (FORMULA_BACKED_CF_TYPES.has(type))
        return formulas.length > 0 ? styled(formulaCondition(formulas[0], first, key)) : undefined;
    if (type === 'top10') {
        const bottom = flag('bottom') === true;
        const percent = flag('percent') === true;
        const rank = xmlAttr(rule, '', 'rank');
        const top = [...TOP10_CONDITION].find(([, flags]) => flags.percent === percent && flags.bottom === bottom);
        if (top)
            return styled({
                conditionName: top[0],
                conditionValue: [String(rank === undefined ? 10 : Number.parseInt(rank, 10))],
            });
    }
    // aboveAverage is on unless written off.
    if (type === 'aboveAverage') {
        const conditionName = flag('aboveAverage') === false ? 'belowAverage' : 'aboveAverage';
        return styled({ conditionName, conditionValue: [] });
    }
    const duplicate = DUPLICATE_RULE.get(type);
    if (duplicate) return styled({ conditionName: 'duplicateValue', conditionValue: [duplicate] });
    // An icon set has no evaluator, a blank or error rule without its formula nothing to evaluate: a dropped rule is
    // honest, a wrong one is not.
    return undefined;
}

// A containsText rule's text, from the formula Excel stores for it: NOT(ISERROR(SEARCH("<text>",<topLeftRef>))).
function extractSearchText(formula: string | undefined): string | null {
    if (formula === undefined) return null;
    const match = formula.match(/^NOT\(ISERROR\(SEARCH\("(.*)",/);
    return match ? match[1].replace(/""/g, '"') : null;
}

// Where a scale's stop stands: the lowest or highest value, or a number, a percent or a percentile, each a number or a
// formula. A percent off the scale is left for the book to refuse.
function stopPlace({ type, value }: ReadScale['stops'][number], key: RuleKey): ScaleStop['at'] | undefined {
    if (type === 'min' || type === 'max') return type;
    if (type !== 'num' && type !== 'formula' && type !== 'percent' && type !== 'percentile') return undefined;
    const at = stopLimit(value, key);
    if (at === undefined) return undefined;
    if (type === 'percent') return { percent: at };
    return type === 'percentile' ? { percentile: at } : { number: at };
}

// Excel's whole and decimal are a number rule, a whole one by its kind; Excel's decimal takes any number, as a number
// rule without a kind does. A rule the book would refuse, such as a date before 1900, is left for the caller to drop.
function mapDataValidation(
    validation: XmlElement,
    formula1: string | undefined,
    formula2: string | undefined,
    { id, findSheet, date1904 }: RulesContext,
): DataValidationRule | undefined {
    const type = xmlAttr(validation, '', 'type') ?? '';
    const flag = (name: string) => isOn(xmlAttr(validation, '', name)) === true;
    const errorStyle = xmlAttr(validation, '', 'errorStyle');
    const prompt = flag('showInputMessage') ? (xmlAttr(validation, '', 'prompt') ?? '') : '';
    // Excel's default stop style blocks invalid input, a warning or information lets it through. The error's text is
    // dropped: the editor words its own.
    const note = {
        ...(prompt !== '' && { help: prompt }),
        ...(flag('showErrorMessage') && (errorStyle === undefined || errorStyle === 'stop') && { reject: 1 as const }),
    };

    if (type === 'list') {
        if (!formula1) return undefined;
        const literal = unquoted(formula1);
        if (literal !== null) return { ...note, type, options: listOptions(literal.split(',')) };
        return listRule(formula1.startsWith('=') ? formula1.slice(1) : formula1, note, { id, findSheet });
    }

    if (type !== 'whole' && type !== 'decimal' && type !== 'textLength' && type !== 'date') return undefined;
    const condition = xmlAttr(validation, '', 'operator') ?? 'between';
    if (!isValueCondition(condition)) return undefined;
    const days = type === 'date' && date1904 ? DAYS_1904 : 0;
    return boundsRule(type === 'textLength' ? 'length' : type, condition, [formula1, formula2], { note, days });
}
