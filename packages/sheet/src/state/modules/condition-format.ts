// Conditional formats in the editor: the styles the rules give the cells of a rectangle, which a paint asks for over
// what it paints, the check and the write of the rule the dialog builds for the selection, and the color-scale and
// data-bar presets. A formula rule's answers are held cell by cell, so a rule too slow for one frame colors its cells
// over the next ones. A sheet keeps its rules by id, so every write here adds or deletes one rule under its own id.
// The evaluation itself lives in the engine, which the server export shares.

import { GRID_COLUMNS, GRID_ROWS } from '@workspace/formula/text';
import { eigenColor } from '@workspace/lib/constants/colors';
import type { ConditionalFormatConditionName, ConditionalFormatRule } from '@workspace/lib/sheets';
import { MAX_CONDITIONAL_FORMATS, nextRuleOrder } from '@workspace/lib/sheets';
import type { ConditionalFormatRecord, Rect } from '@workspace/lib/sheets/ops';
import { intersect } from '@workspace/lib/sheets/rect';
import { toA1 } from '../../engine/a1-notation';
import type { Book, Literal, Sheet } from '../../engine/book/handle';
import { oldId } from '../../engine/book/old-sheets';
import type { CellFormatStyle, ComputeMap, RangeStyler } from '../../engine/conditional-format';
import { rangeStylers, styleRange } from '../../engine/conditional-format';
import { getSheet } from '../api/common';
import type { Context } from '../context';
import type { ConditionRulesProps } from '../types';
import type { Changed } from '../view';
import { getRangeByTxt } from './cell';
import { isRealNum } from './validation';

// The rules the conditional formatting dialog makes. The others, such as a formula rule, come from a file or from a
// value that reads a cell.
export type ConditionRuleType = Exclude<
    ConditionalFormatConditionName,
    'greaterThanOrEqual' | 'lessThanOrEqual' | 'notEqual' | 'notBetween' | 'formula'
>;

const SINGLE_CELL = 'Enter a single cell, such as =A1';
const NUMBER_OR_CELL = 'Enter a number, or a cell such as =A1';
const VALUE_OR_CELL = 'Enter a value, or a cell such as =A1';

// The color scales and data bars the Format menu offers, by its preset keys, in the Eigen colors closest to Excel's
// presets. A scale's stops run from the highest value to the lowest, and a rule keeps the colors it was made with.
const RED = eigenColor('red', 400);
const YELLOW = eigenColor('yellow', 200);
const GREEN = eigenColor('emerald', 400);
const BLUE = eigenColor('blue', 400);
const WHITE = '#ffffff';

export const CF_PRESETS: Record<string, string[]> = {
    colorGradation_1: [RED, YELLOW, GREEN],
    colorGradation_2: [GREEN, YELLOW, RED],
    colorGradation_3: [RED, WHITE, GREEN],
    colorGradation_4: [GREEN, WHITE, RED],
    colorGradation_5: [RED, WHITE, BLUE],
    colorGradation_6: [BLUE, WHITE, RED],
    colorGradation_7: [RED, WHITE],
    colorGradation_8: [WHITE, RED],
    colorGradation_9: [WHITE, GREEN],
    colorGradation_10: [GREEN, WHITE],
    colorGradation_11: [YELLOW, GREEN],
    colorGradation_12: [GREEN, YELLOW],
    // A data bar has one color. A negative value's bar is always red.
    solidColorDataBar_1: [BLUE],
    solidColorDataBar_2: [GREEN],
    solidColorDataBar_3: [RED],
    solidColorDataBar_4: [eigenColor('amber', 400)],
    solidColorDataBar_5: [eigenColor('blue', 300)],
    solidColorDataBar_6: [eigenColor('violet', 400)],
};

// The formulas Excel writes for a rule whose value reads a cell, with the rule's top-left cell and its typed values.
// Like the xlsx import, the editor stores such a rule as a formula rule, so it reads the cell each time it paints.
const REFERENCE_FORMULAS: Partial<Record<ConditionRuleType, (cell: string, values: string[]) => string>> = {
    greaterThan: (cell, [value]) => `${cell}>${value}`,
    lessThan: (cell, [value]) => `${cell}<${value}`,
    equal: (cell, [value]) => `${cell}=${value}`,
    textContains: (cell, [value]) => `NOT(ISERROR(SEARCH(${value},${cell})))`,
    between: (cell, [lower, upper]) => `AND(${cell}>=${lower},${cell}<=${upper})`,
};

// Why the dialog's rule can't be saved, or undefined when it can. The dialog shows the reason under its fields and
// stays open, so the check runs before addConditionRule.
export function conditionRuleError(ctx: Context, rules: ConditionRulesProps): string | undefined {
    const values = readRuleValues(ctx, rules);
    return typeof values === 'string' ? values : undefined;
}

// Adds the dialog's rule over the selection, unless conditionRuleError refuses it.
export function addConditionRule(ctx: Context, rules: ConditionRulesProps) {
    const values = readRuleValues(ctx, rules);
    const ranges = ctx.selections ?? [];
    const [anchor] = ranges;
    if (typeof values === 'string' || !anchor) return;

    const formula = REFERENCE_FORMULAS[rules.rulesType];
    const readsCell = formula && values.some(isCellReference);
    const topLeft = toA1(anchor.row[0], anchor.column[0]);
    const operands = values.map((value) => value.replace(/^=/, ''));
    addRule(ctx, {
        type: 'default',
        ranges,
        order: lastOrder(ctx),
        format: {
            textColor: rules.textColor.check ? rules.textColor.color : null,
            cellColor: rules.cellColor.check ? rules.cellColor.color : null,
        },
        conditionName: readsCell ? 'formula' : rules.rulesType,
        conditionRange: [],
        conditionValue: readsCell ? [`=${formula(topLeft, operands)}`] : values,
    });
}

// The rule's values as the dialog typed them, or the message that refuses them.
function readRuleValues(ctx: Context, rules: ConditionRulesProps): string[] | string {
    switch (rules.rulesType) {
        case 'greaterThan':
        case 'lessThan':
            return checkTypedValues(ctx, [rules.rulesValue], isRealNum, NUMBER_OR_CELL);
        // These also compare text, so only an empty value is refused.
        case 'equal':
        case 'textContains':
            return checkTypedValues(ctx, [rules.rulesValue], (v) => v !== '', VALUE_OR_CELL);
        case 'between':
            return checkTypedValues(
                ctx,
                [rules.betweenValue.value1, rules.betweenValue.value2],
                isRealNum,
                NUMBER_OR_CELL,
            );
        case 'occurrenceDate':
            if (!rules.dateValue) return 'Select a date';
            return [rules.dateValue];
        case 'duplicateValue':
            return [rules.repeatValue];
        case 'top10':
        case 'top10_percent':
        case 'last10':
        case 'last10_percent': {
            const n = parseInt(rules.projectValue, 10);
            if (n.toString() !== rules.projectValue || n < 1 || n > 1000) {
                return 'Enter a whole number from 1 to 1000';
            }
            return [rules.projectValue];
        }
        default:
            return [];
    }
}

// As in Excel and Google Sheets, a value that starts with = names one cell, such as =A1 or =Data!A1. Any other value,
// FY2024 included, is the value itself, and `accepts` decides whether the rule takes it.
function checkTypedValues(
    ctx: Context,
    typed: string[],
    accepts: (value: string) => boolean,
    refusal: string,
): string[] | string {
    for (const value of typed) {
        if (!isCellReference(value)) {
            if (!accepts(value)) return refusal;
            continue;
        }
        const ranges = getRangeByTxt(ctx, value.slice(1));
        const [range] = ranges;
        if (ranges.length !== 1 || !range || range.row[0] !== range.row[1] || range.column[0] !== range.column[1]) {
            return SINGLE_CELL;
        }
    }
    return typed;
}

function isCellReference(value: string): boolean {
    return value.startsWith('=');
}

// What each rule counted over its ranges, such as the largest number or the values that repeat, kept from version
// to version of the book: a rule keeps its record while nobody changes it, and forgetRules drops the counts of a rule
// when a version changed a cell in its ranges.
const counts = new WeakMap<Readonly<ConditionalFormatRecord>, readonly (RangeStyler | null)[]>();
// Each formula rule compiled once. An ask stays true through every edit, so it is kept as long as the rule is.
const asks = new WeakMap<Readonly<ConditionalFormatRecord>, (row: number, column: number) => Literal | null>();

// What a formula rule answered at the cells asked so far: a byte a cell, in blocks of up to BLOCK_ROWS rows by
// BLOCK_COLUMNS columns of one of its ranges, made as cells are asked. An answer is FRESH when the sheet handle its
// block names asked it, the handle of one version. A version that changed values alone leaves the answers of the last
// one, which a cell shows until it is asked again; forgetRules drops them all when cells may have moved. `cost` is
// the milliseconds an ask took when last timed.
type Answers = { cost: number; blocks: Map<number, { sheet: Sheet; bytes: Uint8Array }> };
let answers = new WeakMap<Readonly<ConditionalFormatRecord>, Answers>();
const BLOCK_ROWS = 64;
const BLOCK_COLUMNS = 64;
const TRUE = 1;
const KNOWN = 2;
const FRESH = 4;
// The bytes all answers may hold, a block counted with what its array, stamp and key cost beside its cells (measured,
// about 210 bytes). 200 rules over 20 columns hold 4.5 KB a row scrolled past, and a forged sheet of 1,024 rules over
// the whole grid 18 MB a screen. Past the cap a paint keeps the blocks it reads and the others go.
const ANSWERS_CAP_BYTES = 64 * 1024 * 1024;
const BLOCK_OVERHEAD_BYTES = 210;
let answerBytes = 0;

// The time the formula rules get in one frame, which every paint of the frame shares.
const ASK_BUDGET_MS = 8;
// The time they get from a copy or a filter by color, which reads every cell at once and passes a frame that ends then.
export const READ_BUDGET_MS = 1000;
// The clock is read before every 8th ask of a rule, so a cheap rule pays little for it and a frame runs at most 8 asks
// past its time.
const CLOCK_STRIDE = 8;

// One frame's asking of formula rules: `until` is when its time is up, 0 before its first ask, and `late` says a
// painted cell is still to ask, so the view paints again next frame.
export type RuleFrame = { until: number; late: boolean };

// One block of a rule's answers, from its top-left cell, with the cells of it a paint reads.
type Block = { key: number; bytes: Uint8Array; top: number; left: number; width: number; cells: Rect };

// The styles the current sheet's rules give the cells of `rects`, on each cell the rules applied first to last. A
// formula rule styles a cell by the answer held for it, and is asked first wherever this version has none: the rule
// that was cheapest when last timed first, and within a rule the cells that never had an answer. A paint passes its
// `frame`, its time starting at its first ask, and a copy or a filter by color one whose `until` it set. Once the time
// is up the cells left keep what they held and the frame is late; a caller without one asks every cell before it
// returns.
export function conditionalStyles(ctx: Context, rects: readonly Rect[], frame?: RuleFrame): ComputeMap {
    const map: ComputeMap = {};
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet) return map;
    const parts: { styler: RangeStyler; part: Rect; blocks: Block[] }[] = [];
    const formulas: { rule: Readonly<ConditionalFormatRecord>; held: Answers; styler: RangeStyler; blocks: Block[] }[] =
        [];
    for (const rect of rects) {
        for (const { rule, ranges } of sheet.rulesIn('conditionalFormat', rect)) {
            const stylers = counts.get(rule) ?? rangeStylers(sheet, rule);
            counts.set(rule, stylers);
            for (const range of ranges) {
                const at = rule.ranges.indexOf(range);
                const styler = stylers[at];
                const part = intersect(range, rect);
                if (!styler || !part) continue;
                if (!styler.everyCell) {
                    parts.push({ styler, part, blocks: [] });
                    continue;
                }
                const held: Answers = answers.get(rule) ?? { cost: 0, blocks: new Map() };
                answers.set(rule, held);
                const blocks: Block[] = [];
                const [top, left, bottom, right] = range;
                for (let first = part[0] - ((part[0] - top) % BLOCK_ROWS); first <= part[2]; first += BLOCK_ROWS) {
                    const height = Math.min(BLOCK_ROWS, bottom - first + 1);
                    for (
                        let start = part[1] - ((part[1] - left) % BLOCK_COLUMNS);
                        start <= part[3];
                        start += BLOCK_COLUMNS
                    ) {
                        const width = Math.min(BLOCK_COLUMNS, right - start + 1);
                        const key = (at * GRID_ROWS + first) * GRID_COLUMNS + start;
                        let block = held.blocks.get(key);
                        if (!block) {
                            block = { sheet, bytes: new Uint8Array(height * width) };
                            held.blocks.set(key, block);
                            answerBytes += block.bytes.length + BLOCK_OVERHEAD_BYTES;
                        }
                        const { bytes } = block;
                        if (block.sheet !== sheet) {
                            for (let i = 0; i < bytes.length; i += 1) bytes[i] &= ~FRESH;
                            block.sheet = sheet;
                        }
                        const cells: Rect = [
                            Math.max(first, part[0]),
                            Math.max(start, part[1]),
                            Math.min(first + height - 1, part[2]),
                            Math.min(start + width - 1, part[3]),
                        ];
                        blocks.push({ key, bytes, top: first, left: start, width, cells });
                    }
                }
                parts.push({ styler, part, blocks });
                formulas.push({ rule, held, styler, blocks });
            }
        }
    }
    // Dropping only what this paint does not read lets a screen that alone passes the cap settle.
    if (answerBytes > ANSWERS_CAP_BYTES) {
        answers = new WeakMap();
        answerBytes = 0;
        for (const { rule, held, blocks } of formulas) {
            if (!answers.has(rule)) held.blocks = new Map();
            answers.set(rule, held);
            for (const { key, bytes } of blocks) {
                if (held.blocks.has(key)) continue;
                held.blocks.set(key, { sheet, bytes });
                answerBytes += bytes.length + BLOCK_OVERHEAD_BYTES;
            }
        }
    }

    for (const { rule, held, styler, blocks } of formulas.sort((a, b) => a.held.cost - b.held.cost)) {
        let compiled = asks.get(rule);
        const ask = (formula: string, anchorRow: number, anchorColumn: number, r: number, c: number) => {
            if (!compiled) {
                compiled = sheet.ask(formula, anchorRow, anchorColumn);
                asks.set(rule, compiled);
            }
            return compiled(r, c);
        };
        let started = 0;
        let asked = 0;
        // The cells that never had an answer come before those that show their last one.
        asking: for (const below of [KNOWN, FRESH]) {
            for (const { bytes, top, left, width, cells } of blocks) {
                for (let r = cells[0]; r <= cells[2]; r += 1) {
                    for (let c = cells[1]; c <= cells[3]; c += 1) {
                        const i = (r - top) * width + c - left;
                        if (bytes[i] >= below) continue;
                        if (frame && asked % CLOCK_STRIDE === 0) {
                            const now = performance.now();
                            // The frame's first ask starts its time, so every frame asks at least one cell.
                            frame.until ||= now + ASK_BUDGET_MS;
                            if (now > frame.until) {
                                frame.late = true;
                                break asking;
                            }
                            if (asked === 0) started = now;
                        }
                        bytes[i] = FRESH | KNOWN | (styler.style(sheet, r, c, null, ask) ? TRUE : 0);
                        asked += 1;
                    }
                }
            }
        }
        if (frame && asked > 0) held.cost = (performance.now() - started) / asked;
    }

    for (const { styler, part, blocks } of parts) {
        if (!styler.everyCell) styleRange(map, sheet, styler, part);
        for (const { bytes, top, left, width, cells } of blocks) {
            styleRange(map, sheet, styler, cells, (_formula, _anchorRow, _anchorColumn, r, c) => {
                return (bytes[(r - top) * width + c - left] & TRUE) !== 0;
            });
        }
    }
    return map;
}

// A version that names the cells whose value it changed drops the counts of the rules over them and leaves every
// answer, which the next paint asks again. Any other version may have moved cells, as a line insert, a sort or a
// change of the sheet list does, and a kept answer would color another row's cell: every answer goes.
export function forgetRules(book: Book, changed: Changed): void {
    if (changed === 'all') {
        for (const sheet of book.sheets()) {
            for (const rule of sheet.records('conditionalFormat').values()) counts.delete(rule);
        }
        answers = new WeakMap();
        answerBytes = 0;
        return;
    }
    for (const [id, rect] of changed) {
        for (const { rule } of book.sheet(id)?.rulesIn('conditionalFormat', rect) ?? []) counts.delete(rule);
    }
}

export function checkCF(r: number, c: number, computeMap: ComputeMap | null): CellFormatStyle | null {
    return computeMap?.[`${r}_${c}`] ?? null;
}

// Each rule goes under its own id, so a rule a peer added at the same time stays.
export function clearSheetRules(ctx: Context) {
    const rules = getSheet(ctx).conditionalFormats ?? {};
    for (const id of Object.keys(rules)) delete rules[id];
}

// The id the book lists the rule under, which the old state keeps as its old id.
export function deleteSheetRule(ctx: Context, id: string) {
    delete getSheet(ctx).conditionalFormats?.[oldId(id)];
}

export function applyColorScalePreset(ctx: Context, presetKey: string) {
    const format = CF_PRESETS[presetKey];
    if (!format) return;
    addRule(ctx, { type: 'colorGradation', ranges: ctx.selections ?? [], order: lastOrder(ctx), format });
}

export function applyDataBarPreset(ctx: Context, presetKey: string) {
    const format = CF_PRESETS[presetKey];
    if (!format) return;
    addRule(ctx, { type: 'dataBar', ranges: ctx.selections ?? [], order: lastOrder(ctx), format });
}

// A new rule goes last, so it wins the cells it shares with the rules before it.
function lastOrder(ctx: Context): string {
    return nextRuleOrder(getSheet(ctx).conditionalFormats);
}

// Every peer, the server and a reload drop a rule past the cap or over no range, so none is written.
function addRule(ctx: Context, rule: ConditionalFormatRule) {
    const rules = (getSheet(ctx).conditionalFormats ??= {});
    if (rule.ranges.length === 0 || Object.keys(rules).length >= MAX_CONDITIONAL_FORMATS) return;
    rules[crypto.randomUUID()] = rule;
}
