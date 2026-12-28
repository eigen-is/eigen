// A sheet's conditional formats and data validations as the xlsx writer writes them, the reader's mirror: each rule in
// the 2007 schema's form, which the reader reads as the rule it was. What Excel can't hold is dropped and counted.

import { quoteSheetName, rangeToA1, toA1 } from '@workspace/formula/text';
import type { DataValidationRule, RuleLook, ScaleStop } from '@workspace/lib/sheets';
import { isRuleNumber, isValueCondition, stopValue, VALUE_COUNT } from '@workspace/lib/sheets';
import type { ConditionalFormatRecord, SheetRef, ValidationRecord } from '@workspace/lib/sheets/ops';
import { truncateText } from '@workspace/lib/validation';
import { escapeXml } from '@workspace/lib/xml';
import type { Sheet } from '@workspace/sheet/engine';
import {
    DUPLICATE_XLSX_RULE,
    MAX_FORMULA_LENGTH,
    MAX_FORMULA_STRING_LENGTH,
    MAX_PROMPT_LENGTH,
    TOP10_CONDITION,
} from '../../../ooxml/spreadsheetml';
import { apartValidations } from '../validations';
import type { GridContext } from './cells';
import { formulaText, rectToA1 } from './cells';
import { argbOf } from './styles';

// A sheet's conditional formats and data validations: the slot CT_Worksheet keeps for them after mergeCells. A text
// naming a sheet names it as the workbook writes it.
export function rulesXml(sheet: Sheet, context: GridContext): string {
    return (
        conditionalFormattingXml(sheet.rules('conditionalFormat'), context) +
        dataValidationsXml(sheet.rules('validation'), context)
    );
}

type CfRule = {
    type: string;
    attributes?: string;
    formulas?: string[];
    body?: string;
};

function conditionalFormattingXml(
    rules: readonly [string, Readonly<ConditionalFormatRecord>][],
    { styles, lost, sheetName }: GridContext,
): string {
    const written: { sqref: string; rule: CfRule; look?: RuleLook; stop?: 1 }[] = [];
    for (const [, rule] of rules) {
        const cfRule = cfRuleOf(rule, sheetName);
        if (!cfRule) {
            lost('conditional-formats-dropped');
            continue;
        }
        const styled = rule.type === 'default' ? rule : undefined;
        const sqref = rule.ranges.map((range) => rectToA1(range)).join(' ');
        written.push({ sqref, rule: cfRule, look: styled?.look, stop: styled?.stop });
    }
    // Excel resolves overlapping rules by the lowest priority number, the engine by the last rule in order, so the
    // last rule gets priority 1. Excel keeps the rules of one range in one block.
    const blocks = new Map<string, string[]>();
    for (const [index, { sqref, rule, look, stop }] of written.entries()) {
        const { type, attributes = '', formulas = [], body = '' } = rule;
        const dxf = look && Object.keys(look).length > 0 ? ` dxfId="${styles.dxf(look)}"` : '';
        const content = body + formulas.map((formula) => `<formula>${escapeXml(formula)}</formula>`).join('');
        const open = `<cfRule type="${type}"${dxf} priority="${written.length - index}"${stop ? ' stopIfTrue="1"' : ''}${attributes}`;
        const xml = content ? `${open}>${content}</cfRule>` : `${open}/>`;
        const block = blocks.get(sqref);
        if (block) block.push(xml);
        else blocks.set(sqref, [xml]);
    }
    return [...blocks]
        .map(([sqref, xml]) => `<conditionalFormatting sqref="${sqref}">${xml.join('')}</conditionalFormatting>`)
        .join('');
}

function cfRuleOf(rule: Readonly<ConditionalFormatRecord>, sheetName: GridContext['sheetName']): CfRule | undefined {
    if (rule.type === 'dataBar') {
        const color = argbOf(rule.color);
        return color
            ? {
                  type: 'dataBar',
                  body: `<dataBar><cfvo type="min"/><cfvo type="max"/><color rgb="${color}"/></dataBar>`,
              }
            : undefined;
    }
    if (rule.type === 'colorGradation') {
        const colors = rule.stops.map(({ color }) => argbOf(color));
        const cfvos = rule.stops.map(({ at }) => cfvoXml(at, sheetName));
        if (colors.includes(undefined) || cfvos.includes(undefined)) return undefined;
        const stops = colors.map((color) => `<color rgb="${color}"/>`).join('');
        return { type: 'colorScale', body: `<colorScale>${cfvos.join('')}${stops}</colorScale>` };
    }

    const { conditionName: name, conditionValue: values } = rule;
    const fits = (cfRule: CfRule) => ((cfRule.formulas ?? []).every(fitsExcel) ? cfRule : undefined);
    if (isValueCondition(name)) {
        const operands = values.slice(0, VALUE_COUNT[name]).map(String);
        // A number as Excel holds it; anything else a quoted string, as the reader's parseCfLiteral reads them.
        const formulas = operands.map((value) => (isRuleNumber(value) ? value : quoted(value)));
        return fits({ type: 'cellIs', attributes: ` operator="${name}"`, formulas });
    }
    if (name === 'textContains') {
        const text = String(values[0]);
        const anchor = toA1(rule.ranges[0][0], rule.ranges[0][1]);
        return fits({
            type: 'containsText',
            attributes: ` operator="containsText" text="${escapeXml(text)}"`,
            formulas: [`NOT(ISERROR(SEARCH(${quoted(text)},${anchor})))`],
        });
    }
    if (name === 'formula') {
        // Excel reads relative references from the first range's top-left cell, so the key is printed there.
        const [row, column] = rule.ranges[0];
        return fits({
            type: 'expression',
            formulas: [formulaText(String(values[0]), row, column, sheetName).text],
        });
    }
    const top = TOP10_CONDITION.get(name);
    if (top) {
        const { percent, bottom } = top;
        const rank = Number(values[0]);
        // Excel's ranks: 1 to 1000 items, or 1 to 100 percent.
        if (!Number.isInteger(rank) || rank < 1 || rank > (percent ? 100 : 1000)) return undefined;
        return {
            type: 'top10',
            attributes: `${percent ? ' percent="1"' : ''}${bottom ? ' bottom="1"' : ''} rank="${rank}"`,
        };
    }
    if (name === 'aboveAverage' || name === 'belowAverage')
        return { type: 'aboveAverage', attributes: name === 'belowAverage' ? ' aboveAverage="0"' : '' };
    if (name === 'duplicateValue') {
        const type = DUPLICATE_XLSX_RULE.get(String(values[0]));
        return type ? { type } : undefined;
    }
    // occurrenceDate: the editor's own, with no Excel rule.
    return undefined;
}

// A scale's stop, or undefined when its limit is a formula Excel can't hold. Such a limit is read at A1.
function cfvoXml(at: ScaleStop['at'], sheetName: GridContext['sheetName']): string | undefined {
    if (at === 'min' || at === 'max') return `<cfvo type="${at}"/>`;
    const type = 'number' in at ? 'num' : 'percent' in at ? 'percent' : 'percentile';
    const value = stopValue(at);
    const text = typeof value === 'string' ? formulaText(value, 0, 0, sheetName).text : String(value);
    return fitsExcel(text) ? `<cfvo type="${type}" val="${escapeXml(text)}"/>` : undefined;
}

function dataValidationsXml(
    rules: readonly [string, Readonly<ValidationRecord>][],
    { lost, sheetName }: GridContext,
): string {
    const validations: string[] = [];
    for (const { rule, ranges } of apartValidations(rules, lost)) {
        // Excel reads a relative reference from the first range's top-left cell.
        const validation = validationOf(rule, toA1(ranges[0].row[0], ranges[0].column[0]), sheetName);
        if (!validation) {
            lost('validations-dropped');
            continue;
        }
        let prompt = rule.help ?? '';
        if (prompt.length > MAX_PROMPT_LENGTH) {
            prompt = truncateText(prompt, MAX_PROMPT_LENGTH);
            lost('validation-prompts-cut');
        }
        const { type, operator, formulas } = validation;
        const sqref = ranges.map((range) => rangeToA1(range)).join(' ');
        validations.push(
            `<dataValidation type="${type}"${operator ? ` operator="${operator}"` : ''} allowBlank="1"` +
                `${prompt ? ' showInputMessage="1"' : ''}${rule.reject ? ' showErrorMessage="1"' : ''}` +
                `${prompt ? ` prompt="${escapeXml(prompt)}"` : ''} sqref="${sqref}">` +
                formulas
                    .map((formula, index) => `<formula${index + 1}>${escapeXml(formula)}</formula${index + 1}>`)
                    .join('') +
                '</dataValidation>',
        );
    }
    return validations.length > 0
        ? `<dataValidations count="${validations.length}">${validations.join('')}</dataValidations>`
        : '';
}

// A validation's type, its operator when not Excel's default between, and its formulas; relative references read
// from the anchor, its first cell.
function validationOf(
    rule: DataValidationRule,
    anchor: string,
    sheetName: GridContext['sheetName'],
): { type: string; operator?: string; formulas: string[] } | undefined {
    if (rule.type === 'list') {
        // Excel splits a list's literal at every comma, so an option holding one would read as two.
        if ('options' in rule && rule.options.some(({ text }) => text.includes(','))) return undefined;
        const source =
            'options' in rule
                ? quoted(rule.options.map(({ text }) => text).join(','))
                : sourceText(rule.source, sheetName);
        return fitsExcel(source) ? { type: 'list', formulas: [source] } : undefined;
    }
    if (rule.type === 'text') {
        // Excel has no text rule; Google Sheets writes one as this custom formula, which the reader drops.
        const text = quoted(rule.text);
        const formula = {
            contains: `ISNUMBER(SEARCH(${text},${anchor}))`,
            notContains: `NOT(ISNUMBER(SEARCH(${text},${anchor})))`,
            exactly: `EXACT(${anchor},${text})`,
        }[rule.match];
        return fitsExcel(formula) ? { type: 'custom', formulas: [formula] } : undefined;
    }
    // A tick box is the editor's own.
    if (rule.type === 'tickBox') return undefined;
    // Excel's decimal admits any number, as a number rule without a kind does.
    const type = rule.type === 'number' ? (rule.kind ?? 'decimal') : rule.type === 'length' ? 'textLength' : 'date';
    const { condition, values } = rule;
    return { type, ...(condition !== 'between' && { operator: condition }), formulas: values.map(String) };
}

// A list's cells, absolute because the engine reads the same list for every cell where Excel would shift a relative
// one. Cells that are gone, or on a sheet that is, are Excel's #REF!.
function sourceText(source: SheetRef | null, sheetName: GridContext['sheetName']): string {
    const name = source ? sheetName(source.sheet) : undefined;
    return source && name !== undefined ? `${quoteSheetName(name)}!${rectToA1(source.rect, true)}` : '#REF!';
}

function quoted(text: string): string {
    return `"${text.replace(/"/g, '""')}"`;
}

// Excel refuses a formula past its length, or one quoting a string past its own.
function fitsExcel(formula: string): boolean {
    if (formula.length > MAX_FORMULA_LENGTH) return false;
    for (const [, text] of formula.matchAll(/"((?:[^"]|"")*)"/g))
        if (text.replace(/""/g, '"').length > MAX_FORMULA_STRING_LENGTH) return false;
    return true;
}
