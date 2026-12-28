// A table's conditional formats and validations. LibreOffice lists a sheet's formats in elements of its own beside the
// maps on the styles of its cells, which are the standard's way and all Excel writes, so the maps count only where the
// list is missing. A validation stands once in the file, and each cell under it names it. A condition is a short text
// of its own around OpenFormula, whose formulas become A1 here.

import type { SheetFinder } from '@workspace/formula/text';
import { parseOpenRange, toA1 } from '@workspace/formula/text';
import { isHexColor } from '@workspace/lib/constants/colors';
import type {
    ConditionalFormatConditionName,
    DataValidationRule,
    RuleLook,
    ScaleStop,
    SingleRange,
    ValueCondition,
} from '@workspace/lib/sheets';
import { coalescedRanges, listOptions, MAX_CONDITIONAL_FORMATS, MAX_RULE_RANGES } from '@workspace/lib/sheets';
import type { Rect } from '@workspace/lib/sheets/ops';
import type { XmlElement } from '../../../core/xml';
import type { Lost } from '../../../document/transform/protocol';
import type { OdfName } from '../../../odf/odf';
import { odfAttr, odfChild, odfChildren, odfElements, odfName, styleNameOf } from '../../../odf/odf';
import type { OdfStyles } from '../../../odf/styles';
import { lookup } from '../../../odf/styles';
import { readTextProperties } from '../../../odf/text';
import type { OutputBudget } from '../book';
import type { Look } from '../grid';
import { cellKey } from '../grid';
import type { ReadCondition, ReadFormat, RuleKey, RuleNote, SheetRules } from '../rules';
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
import { fontLook, PLAIN } from './styles';
import { linesOf } from './values';
import type { WornSpan } from './worn';

type RulesContext = {
    // The sheet's id, which scopes its rules' ids in the book and is the sheet a list's source names when it names none.
    id: string;
    styles: OdfStyles;
    // The looks that hold the maps of formats.
    maps: ReadonlyMap<Look, readonly XmlElement[]>;
    // The file's validations by name.
    validations: ReadonlyMap<string, XmlElement>;
    // Throws past the budget. Each range counts as one cell, and text as its characters.
    charge: OutputBudget['charge'];
    lost: Lost;
    findSheet: SheetFinder;
    // The days from Eigen's day 0 to the file's, and the cells that show a date if there are any, by cellKey.
    epoch: number;
    dates: ReadonlySet<number>;
    // The A1 text of a file's formula with the workbook's names written in, or none for one no A1 text says.
    formula(text: string): string | undefined;
    // The stored key of such a text.
    key: RuleKey;
};

// The cells of the sheet that name a validation, and those whose look holds the maps of a format.
export type WornRules = { validations: readonly WornSpan<string>[]; mapped: readonly WornSpan<Look>[] };

export function readRules(table: XmlElement, worn: WornRules, context: RulesContext): SheetRules {
    const lists = formatLists(table);
    const formats =
        lists.length > 0 ? lists.flatMap((list) => listedFormats(list, context)) : mappedFormats(worn.mapped, context);
    return {
        // The first rule has a cell in OpenDocument and the last in the engine.
        ...placeFormats(context.id, formats.toReversed(), context.lost),
        ...sheetValidations(worn.validations, context),
    };
}

// The file's validations by name. The first of two alike counts.
export function namedValidations(spreadsheet: XmlElement): ReadonlyMap<string, XmlElement> {
    const list = odfChild(spreadsheet, 'table:content-validations');
    const named = list ? odfChildren(list, 'table:content-validation') : [];
    return new Map(named.toReversed().map((element) => [odfAttr(element, 'table:name') ?? '', element]));
}

// The formats LibreOffice lists for a sheet. A sheet with any has no others.
export function formatLists(table: XmlElement): XmlElement[] {
    return odfChildren(table, 'calcext:conditional-formats').flatMap((list) =>
        odfChildren(list, 'calcext:conditional-format'),
    );
}

type StyledFormat = Extract<ReadFormat, { type: 'default' }>;
type Format = { ranges: Rect[]; format: ReadFormat };

function listedFormats(list: XmlElement, context: RulesContext): Format[] {
    const rules = odfElements(list);
    const ranges: Rect[] = [];
    const address = odfAttr(list, 'calcext:target-range-address') ?? '';
    for (const [text] of rules.length > 0 ? address.matchAll(/(?:'[^']*'|[^\s'])+/g) : []) {
        const range = parseOpenRange(text, context.findSheet);
        if (!range) continue;
        // Every rule holds all the ranges.
        context.charge(rules.length, 0);
        ranges.push(range.rect);
    }
    const isPlaced = ranges.length > 0 && ranges.length <= MAX_RULE_RANGES;
    return rules.flatMap((rule) => {
        const format = isPlaced ? listedFormat(rule, ranges[0], context) : undefined;
        if (!format) context.lost('conditional-formats-dropped');
        return format ? [{ ranges, format }] : [];
    });
}

function listedFormat(rule: XmlElement, first: Rect, context: RulesContext): ReadFormat | undefined {
    const colorOf = (element: XmlElement, name: OdfName) => {
        const color = odfAttr(element, name);
        return color && isHexColor(color, [6]) ? color.toUpperCase() : undefined;
    };
    switch (odfName(rule)) {
        case 'calcext:condition':
            return styledFormat(rule, 'calcext:value', { name: 'calcext:apply-style-name', first }, context);
        case 'calcext:date-is': {
            const formula = datePeriod(odfAttr(rule, 'calcext:date') ?? '', toA1(first[0], first[1]));
            const condition = formula && formulaCondition(formula, first, context.key);
            const look = ruleLook(styleNameOf(odfAttr(rule, 'calcext:style') ?? ''), context.styles);
            return condition ? { type: 'default', look, ...condition } : undefined;
        }
        case 'calcext:data-bar': {
            // A data bar is solid, as the editor's presets are.
            const color = colorOf(rule, 'calcext:positive-color');
            return color ? { type: 'dataBar', color } : undefined;
        }
        case 'calcext:color-scale': {
            const entries = odfChildren(rule, 'calcext:color-scale-entry');
            if (entries.length !== 2 && entries.length !== 3) return undefined;
            const stops: ScaleStop[] = [];
            for (const entry of entries) {
                const color = colorOf(entry, 'calcext:color');
                const at = stopPlace(entry, context);
                if (color === undefined || at === undefined) return undefined;
                stops.push({ color, at });
            }
            return { type: 'colorGradation', stops };
        }
        default:
            // Eigen has no icons.
            return undefined;
    }
}

function stopPlace(entry: XmlElement, { formula, key, charge }: RulesContext): ScaleStop['at'] | undefined {
    const type = odfAttr(entry, 'calcext:type') ?? '';
    if (type === 'minimum' || type === 'auto-minimum') return 'min';
    if (type === 'maximum' || type === 'auto-maximum') return 'max';
    const text = formula(odfAttr(entry, 'calcext:value') ?? '');
    if (text === undefined) return undefined;
    charge(0, text.length);
    const at = stopLimit(text, key);
    if (at === undefined) return undefined;
    if (type === 'percent') return { percent: at };
    if (type === 'percentile') return { percentile: at };
    return type === 'number' || type === 'formula' ? { number: at } : undefined;
}

// A rule that gives its cells the look of a style. It counts from its base cell, or else from the first it is on.
function styledFormat(
    rule: XmlElement,
    condition: OdfName,
    { name, first }: { name: OdfName; first: Rect },
    context: RulesContext,
): StyledFormat | undefined {
    const isMap = condition === 'style:condition';
    const base = odfAttr(rule, isMap ? 'style:base-cell-address' : 'calcext:base-cell-address');
    const at = (base && parseOpenRange(base, context.findSheet)?.rect) || first;
    const text = odfAttr(rule, condition) ?? '';
    const read = readCondition(text, at, context);
    if (!read) return undefined;
    context.charge(0, text.length);
    const applied = odfAttr(rule, name) ?? '';
    // The list names a style as people see it, a map as the file does.
    const look = ruleLook(isMap ? applied : styleNameOf(applied), context.styles);
    return { type: 'default', look, ...read };
}

// What a style turns on, past the look every cell has by itself.
function ruleLook(name: string, styles: OdfStyles): RuleLook {
    const chain = styles.chain('table-cell', name).styles.filter((style) => style.name !== PLAIN);
    const stated = lookup(chain.map(({ element }) => element));
    const { fc, bl, it, un, cl } = fontLook(readTextProperties(stated), styles);
    const background = stated.property('style:table-cell-properties', 'fo:background-color');
    return {
        ...(fc && { fc }),
        ...(background && isHexColor(background, [6]) && { bg: background.toUpperCase() }),
        ...(bl && { bl }),
        ...(it && { it }),
        ...(un && { un }),
        ...(cl && { cl }),
    };
}

// The formats on the styles of the cells, each once over all the cells that wear it: Excel repeats a rule on every style
// its cells have. Rules go in the order of the styles, a new one right after the one before it on its own style.
function mappedFormats(worn: WornRules['mapped'], context: RulesContext): Format[] {
    const places = new Map<Look, WornSpan<Look>[]>();
    for (const span of worn) {
        const spans = places.get(span.worn);
        if (spans) spans.push(span);
        else places.set(span.worn, [span]);
    }
    const known = new Map<string, { ranges: SingleRange[]; format: ReadFormat }>();
    const order: string[] = [];
    for (const [look, spans] of places) {
        const [{ rows, columns }] = spans;
        const first: Rect = [rows[0], columns[0], rows[1], columns[1]];
        let at = 0;
        for (const map of context.maps.get(look) ?? []) {
            const applied = 'style:apply-style-name';
            const format = styledFormat(map, 'style:condition', { name: applied, first }, context);
            const key = `${format?.conditionName} ${format?.conditionValue} ${odfAttr(map, applied)}`;
            const found = known.get(key);
            if (!format || (!found && known.size === MAX_CONDITIONAL_FORMATS)) {
                context.lost('conditional-formats-dropped');
                continue;
            }
            const rule = found ?? { ranges: [], format };
            if (!found) {
                known.set(key, rule);
                order.splice(at, 0, key);
            }
            at = order.indexOf(key) + 1;
            // The place is looked for among the others.
            context.charge(spans.length, order.length);
            for (const { rows, columns } of spans) rule.ranges.push({ row: [...rows], column: [...columns] });
        }
    }
    return order.flatMap((key) => {
        const rule = known.get(key);
        return rule ? [{ ranges: coalescedRanges(rule.ranges).map(rectOf), format: rule.format }] : [];
    });
}

// The validations in the order of their first cells.
function sheetValidations(worn: WornRules['validations'], context: RulesContext): SheetRules {
    const places = new Map<string, SingleRange[]>();
    for (const { rows, columns, worn: name } of worn) {
        const range: SingleRange = { row: [...rows], column: [...columns] };
        const ranges = places.get(name);
        if (ranges) ranges.push(range);
        else places.set(name, [range]);
    }
    const placed = placeValidations(context.id, context.lost);
    for (const [name, ranges] of places) {
        const validation = context.validations.get(name);
        const condition = validation && odfAttr(validation, 'table:condition');
        // One without a condition lets everything in, so there is no rule to lose.
        if (!condition) continue;
        const rule = readValidation(condition.replace(PREFIX, ''), noteOf(validation, context.styles), context);
        if (!rule) {
            context.lost('validations-dropped');
            continue;
        }
        context.charge(0, ruleText(rule));
        placed.add(ranges, rule);
    }
    return placed.records();
}

// The error's text is dropped, as an xlsx's is: the editor words its own.
function noteOf(validation: XmlElement, styles: OdfStyles): RuleNote {
    const isShown = (message: XmlElement | undefined) => message && odfAttr(message, 'table:display') === 'true';
    const help = odfChild(validation, 'table:help-message');
    const text = help && isShown(help) ? linesOf(odfChildren(help, 'text:p'), styles) : '';
    const error = odfChild(validation, 'table:error-message');
    const isStopped = error && isShown(error) && (odfAttr(error, 'table:message-type') ?? 'stop') === 'stop';
    return { ...(text !== '' && { help: text }), ...(isStopped && { reject: 1 }) };
}

const PREFIX = /^\s*(?:of|oooc|msoxl):/;
const LIST = /^cell-content-is-in-list\((.*)\)$/s;
const TYPED = /^cell-content-is-(whole-number|decimal-number|date)\(\)\s+and\s+(.*)$/s;
const LENGTH = /^cell-content-text-length\b/;
const FORMULA = /^(?:is-true-formula|formula-is)\((.*)\)$/s;
const BOUNDED = { 'whole-number': 'whole', 'decimal-number': 'decimal', date: 'date' } as const;

function readValidation(condition: string, note: RuleNote, context: RulesContext): DataValidationRule | undefined {
    const [, list] = LIST.exec(condition) ?? [];
    if (list !== undefined) {
        const items = splitArguments(list, ';');
        if (items.length > 1 || list.trim().startsWith('"'))
            return { ...note, type: 'list', options: listOptions(items.map((item) => unquoted(item) ?? item)) };
        const text = context.formula(list);
        return text === undefined ? undefined : listRule(text, note, context);
    }
    const [, type, bounds] = TYPED.exec(condition) ?? [];
    if (type === 'whole-number' || type === 'decimal-number' || type === 'date')
        return bounded(BOUNDED[type], readComparison(bounds), note, context);
    if (LENGTH.test(condition)) return bounded('length', readComparison(condition), note, context);
    const [, formula] = FORMULA.exec(condition) ?? [];
    const length = formula === undefined ? undefined : excelLength(context.formula(formula) ?? '');
    return length && bounded('length', length, note, context);
}

function bounded(
    type: Parameters<typeof boundsRule>[0],
    compared: Comparison | undefined,
    note: RuleNote,
    { formula, epoch }: RulesContext,
): DataValidationRule | undefined {
    return (
        compared &&
        boundsRule(type, compared.name, compared.operands.map(formula), { note, days: type === 'date' ? epoch : 0 })
    );
}

// Excel writes a rule on a text's length as a formula with functions of its own.
const EXCEL_LENGTHS: [ValueCondition, RegExp][] = [
    ['greaterThanOrEqual', /^GTE\(LEN\([^()]*\),\((\d+)\)\)$/],
    ['lessThanOrEqual', /^LTE\(LEN\([^()]*\),\((\d+)\)\)$/],
    ['between', /^AND\(GTE\(LEN\([^()]*\),MIN\(\((\d+)\),\((\d+)\)\)\),LTE\(LEN\([^()]*\),MAX\(\(\d+\),\(\d+\)\)\)\)$/],
];

function excelLength(formula: string): Comparison | undefined {
    for (const [name, shape] of EXCEL_LENGTHS) {
        const match = shape.exec(formula);
        if (match) return { name, operands: match.slice(1) };
    }
    return undefined;
}

type Comparison = { name: ValueCondition; operands: string[] };

const OPERATORS = new Map<string, ValueCondition>([
    ['>', 'greaterThan'],
    ['>=', 'greaterThanOrEqual'],
    ['<', 'lessThan'],
    ['<=', 'lessThanOrEqual'],
    ['=', 'equal'],
    ['!=', 'notEqual'],
]);
const COMPARED = /^(?:cell-content(?:-text-length)?\(\))?\s*([<>!]?=|[<>])(.*)$/s;
const BETWEEN = /^(?:cell-content(?:-text-length)?-is-)?(not-)?between\((.*)\)$/s;

// A comparison of the cell or of its text's length, its operands as the file writes them.
function readComparison(condition: string): Comparison | undefined {
    const [, operator = '', operand] = COMPARED.exec(condition) ?? [];
    const name = OPERATORS.get(operator);
    if (name) return { name, operands: [operand] };
    const [between, not, operands] = BETWEEN.exec(condition) ?? [];
    return between === undefined
        ? undefined
        : { name: not ? 'notBetween' : 'between', operands: splitArguments(operands, ',') };
}

// The rules with a formula of their own in Eigen, of a cell and the text it is asked for.
const TEXT_TESTS = new Map<string, (cell: string, text: string) => string>([
    ['contains-text', (cell, text) => `NOT(ISERROR(SEARCH(${text},${cell})))`],
    ['not-contains-text', (cell, text) => `ISERROR(SEARCH(${text},${cell}))`],
    ['begins-with', (cell, text) => `LEFT(${cell},LEN(${text}))=${text}`],
    ['ends-with', (cell, text) => `RIGHT(${cell},LEN(${text}))=${text}`],
]);
const RANKS = new Map<string, ConditionalFormatConditionName>([
    ['top-elements', 'top10'],
    ['top-percent', 'top10_percent'],
    ['bottom-elements', 'last10'],
    ['bottom-percent', 'last10_percent'],
]);
const PLAIN_TESTS = new Map<string, ReadCondition>([
    ['duplicate', { conditionName: 'duplicateValue', conditionValue: ['0'] }],
    ['unique', { conditionName: 'duplicateValue', conditionValue: ['1'] }],
    ['above-average', { conditionName: 'aboveAverage', conditionValue: [] }],
    ['above-equal-average', { conditionName: 'aboveAverage', conditionValue: [] }],
    ['below-average', { conditionName: 'belowAverage', conditionValue: [] }],
    ['below-equal-average', { conditionName: 'belowAverage', conditionValue: [] }],
]);

function readCondition(written: string, at: Rect, context: RulesContext): ReadCondition | undefined {
    const { formula, key } = context;
    const condition = written.replace(PREFIX, '').trim();
    const compared = readComparison(condition);
    if (compared) {
        const days = context.dates.has(cellKey(at[0], at[1])) ? context.epoch : 0;
        const operands = compared.operands.flatMap((operand) => operandText(operand, context) ?? []);
        return operands.length < compared.operands.length
            ? undefined
            : comparison(compared.name, operands, at, { key, days });
    }
    const [, own] = FORMULA.exec(condition) ?? [];
    const asked = own === undefined ? undefined : formula(own);
    if (asked !== undefined) return formulaCondition(asked, at, key);
    const cell = toA1(at[0], at[1]);
    if (condition === 'is-error') return formulaCondition(`ISERROR(${cell})`, at, key);
    if (condition === 'is-no-error') return formulaCondition(`NOT(ISERROR(${cell}))`, at, key);
    const [, name = '', argument = ''] = /^([a-z-]+)\((.*)\)$/s.exec(condition) ?? [];
    const rank = RANKS.get(name);
    if (rank) return { conditionName: rank, conditionValue: [argument.trim()] };
    const test = TEXT_TESTS.get(name);
    const text = test && operandText(argument, context);
    if (!test || text === undefined) return PLAIN_TESTS.get(condition);
    const literal = name === 'contains-text' ? unquoted(text) : null;
    if (literal !== null) return { conditionName: 'textContains', conditionValue: [literal] };
    return formulaCondition(test(cell, text), at, key);
}

// An operand in A1. LibreOffice doesn't double a quote inside a text, so one that reads as no formula is such a text.
function operandText(operand: string, { formula, key }: RulesContext): string | undefined {
    const text = formula(operand);
    if (text !== undefined && key(text, 0, 0) !== undefined) return text;
    const [, inner] = /^\s*"(.*)"\s*$/s.exec(operand) ?? [];
    return inner === undefined ? undefined : `"${inner.replaceAll('"', '""')}"`;
}

// The arguments of a condition, split where a separator stands outside a text, a reference and a call.
function splitArguments(text: string, separator: ',' | ';'): string[] {
    const parts: string[] = [];
    let depth = 0;
    let from = 0;
    for (const { 0: piece, index } of text.matchAll(/"[^"]*"|'[^']*'|[[({\])},;]/g)) {
        if ('[({'.includes(piece)) depth += 1;
        else if ('])}'.includes(piece)) depth -= 1;
        else if (piece === separator && depth === 0) {
            parts.push(text.slice(from, index));
            from = index + 1;
        }
    }
    parts.push(text.slice(from));
    return parts.map((part) => part.trim());
}

// The days, weeks and months a date-is rule counts from today: from the first to the one after the last.
const DAYS = new Map([
    ['today', [0, 1]],
    ['yesterday', [-1, 0]],
    ['tomorrow', [1, 2]],
    ['last-7-days', [-6, 1]],
]);
const PERIODS = new Map([
    ['last', -1],
    ['this', 0],
    ['next', 1],
]);

// A date rule as the formula Excel has for it. A week starts on Sunday, as Excel's does.
function datePeriod(period: string, cell: string): string | undefined {
    const within = (from: string, to: string) => `AND(${cell}>=${from},${cell}<${to})`;
    const days = DAYS.get(period);
    if (days) return within(`TODAY()+${days[0]}`, `TODAY()+${days[1]}`);
    const [which = '', unit] = period.split('-');
    const step = PERIODS.get(which);
    if (step === undefined) return undefined;
    if (unit === 'week') {
        const sunday = (weeks: number) => `TODAY()-WEEKDAY(TODAY())+${1 + 7 * weeks}`;
        return within(sunday(step), sunday(step + 1));
    }
    if (unit === 'month') {
        const start = (months: number) => `DATE(YEAR(TODAY()),MONTH(TODAY())+${months},1)`;
        return within(start(step), start(step + 1));
    }
    if (unit === 'year') return within(`DATE(YEAR(TODAY())+${step},1,1)`, `DATE(YEAR(TODAY())+${step + 1},1,1)`);
    return undefined;
}
