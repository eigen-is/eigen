// The reading of a workbook stored as `eigensheets/3`, from before a drop-down's source and a link named their cells by
// sheet id and before a rule held one shape per type. The snapshot decoder runs it on such a text's sheets before its
// guard, so every reader, such as a load, a version restore or the media sweep, opens an old snapshot, and the next
// fold writes the new format. It never throws: a rule or link that does not convert is left out and the book opens,
// and whatever is no book is left for the guard to refuse.

import { dateSerial, parseRangeText, serialDate, sheetFinder } from '@workspace/formula/text';
import { isRecord } from '../core/guards';
import { truncateText } from '../validation/text';
import { MAX_HELP_TEXT, MAX_LIST_OPTIONS, MAX_SHORT_TEXT } from './limits';
import { keepsRecord } from './ops';
import { isCellLink, isWholeRecord } from './ops-validate';
import type { CellLink, DataValidationRule, ListOption, ScaleStop, ValueCondition } from './types';
import { listOptions, VALUE_COUNT } from './types';

type Find = ReturnType<typeof sheetFinder<{ id: string; name: string }>>;

export function upgradeSheets3(sheets: unknown): unknown {
    if (!Array.isArray(sheets)) return sheets;
    const named = sheets.flatMap((sheet) => {
        const id = isRecord(sheet) && sheet['id'];
        const name = isRecord(sheet) && isRecord(sheet['fields']) && sheet['fields']['name'];
        return typeof id === 'string' && typeof name === 'string' ? [{ id, name }] : [];
    });
    const find = sheetFinder(named);
    return sheets.map((sheet) => (isRecord(sheet) ? upgradeSheet(sheet, find) : sheet));
}

// An unqualified range in a rule or a link reads the sheet that holds it.
function upgradeSheet(sheet: Record<string, unknown>, find: Find): Record<string, unknown> {
    const { id, cells, records } = sheet;
    if (typeof id !== 'string') return sheet;
    const upgraded = { ...sheet };
    if (Array.isArray(cells)) upgraded['cells'] = cells.flatMap((run) => linkedRuns(run, id, find));
    if (!isRecord(records)) return upgraded;
    const { validation, conditionalFormat } = records;
    upgraded['records'] = {
        ...records,
        ...(isRecord(validation) && {
            validation: converted(validation, 'validation', ({ rule, ...rest }) => ({
                ...rest,
                rule: ruleOf(rule, id, find),
            })),
        }),
        ...(isRecord(conditionalFormat) && {
            conditionalFormat: converted(conditionalFormat, 'conditionalFormat', formatOf),
        }),
    };
    return upgraded;
}

// The records each converted, the ones that convert to no whole record of their type left out.
function converted(
    records: Record<string, unknown>,
    type: 'validation' | 'conditionalFormat',
    convert: (record: Record<string, unknown>) => unknown,
): Record<string, unknown> {
    return Object.fromEntries(
        Object.entries(records).flatMap(([id, record]) => {
            const upgraded = isRecord(record) ? convert(record) : record;
            return isWholeRecord(type, upgraded) ? [[id, upgraded]] : [];
        }),
    );
}

const CONDITIONS: ReadonlyMap<string, ValueCondition> = new Map([
    ['between', 'between'],
    ['notBetween', 'notBetween'],
    ['equal', 'equal'],
    ['notEqualTo', 'notEqual'],
    ['moreThanThe', 'greaterThan'],
    ['laterThan', 'greaterThan'],
    ['lessThan', 'lessThan'],
    ['earlierThan', 'lessThan'],
    ['greaterOrEqualTo', 'greaterThanOrEqual'],
    ['noEarlierThan', 'greaterThanOrEqual'],
    ['lessThanOrEqualTo', 'lessThanOrEqual'],
    ['noLaterThan', 'lessThanOrEqual'],
]);
const MATCHES: ReadonlyMap<string, 'contains' | 'notContains' | 'exactly'> = new Map([
    ['include', 'contains'],
    ['exclude', 'notContains'],
    ['equal', 'exactly'],
]);
// The number types eigensheets/3 stored. Its decimal refused whole numbers, and opens as a rule for any number, as
// Excel's Decimal is.
const NUMBER_TYPES = new Set(['number', 'number_integer', 'number_decimal']);

// Hidden help text goes, as help now shows whenever a rule has it, and help past its bound is cut. A value that does not
// read is NaN, which the guard refuses.
function ruleOf(rule: unknown, own: string, find: Find): DataValidationRule | undefined {
    if (!isRecord(rule)) return undefined;
    const { type, type2, value1, value2, hintShow, hintValue, prohibitInput } = rule;
    if (typeof type !== 'string' || typeof type2 !== 'string') return undefined;
    if (typeof value1 !== 'string' || typeof value2 !== 'string') return undefined;
    const note = {
        ...(hintShow === true && { help: typeof hintValue === 'string' ? truncateText(hintValue, MAX_HELP_TEXT) : '' }),
        ...(prohibitInput === true && { reject: 1 as const }),
    };
    if (type === 'dropdown') {
        const several = type2 === 'true' ? { several: 1 as const } : {};
        const range = parseRangeText(value1, find);
        if (range === null) return { ...note, type: 'list', options: optionsOf(value1), ...several };
        const source = range.missing === undefined ? { sheet: range.sheet ?? own, rect: range.rect } : null;
        return { ...note, type: 'list', source, ...several };
    }
    if (type === 'checkbox') return { ...note, type: 'tickBox', checked: value1, unchecked: value2 };
    if (type === 'text_content') {
        const match = MATCHES.get(type2);
        return match && { ...note, type: 'text', match, text: value1 };
    }
    const condition = CONDITIONS.get(type2);
    if (condition === undefined) return undefined;
    const two = VALUE_COUNT[condition] === 2;
    const values = (read: (text: string) => number): [number] | [number, number] =>
        two ? [read(value1), read(value2)] : [read(value1)];
    if (type === 'text_length') return { ...note, type: 'length', condition, values: values(numberOf) };
    if (type === 'date') return { ...note, type: 'date', condition, values: values(serialOf) };
    if (!NUMBER_TYPES.has(type)) return undefined;
    const kind = type === 'number_integer' && { kind: 'whole' as const };
    return { ...note, type: 'number', ...kind, condition, values: values(numberOf) };
}

// An option past its bound is left out, not cut, as a cut one would no longer match the cells that hold it.
function optionsOf(text: string): ListOption[] {
    return listOptions(text.split(','))
        .filter((option) => option.text.length <= MAX_SHORT_TEXT)
        .slice(0, MAX_LIST_OPTIONS);
}

function numberOf(text: string): number {
    return text.trim() === '' ? Number.NaN : Number(text);
}

// A YYYY-MM-DD date's serial, NaN for a day the calendar does not have, such as 30 February.
function serialOf(text: string): number {
    const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
    if (match === null) return Number.NaN;
    const [year, month, day] = match.slice(1).map(Number);
    const serial = dateSerial(year, month, day);
    const back = serialDate(serial);
    return back.year === year && back.month === month && back.day === day ? serial : Number.NaN;
}

// A scale stored its colors highest first, the middle one at the median.
function formatOf({ format, ...rest }: Record<string, unknown>): unknown {
    if (rest['type'] === 'default' && isRecord(format)) {
        const { textColor, cellColor } = format;
        const look = {
            ...(typeof textColor === 'string' && { fc: textColor }),
            ...(typeof cellColor === 'string' && { bg: cellColor }),
        };
        return { ...rest, look };
    }
    if (!Array.isArray(format)) return undefined;
    if (rest['type'] === 'dataBar') return { ...rest, color: format[0] };
    const stops = [...format].reverse().map(
        (color, at): ScaleStop => ({
            color,
            at: at === 0 ? 'min' : at === format.length - 1 ? 'max' : { percentile: 50 },
        }),
    );
    return { ...rest, stops };
}

// A column's run with each cell's link converted, split where a cell that held only a link it lost leaves a gap.
function linkedRuns(run: unknown, own: string, find: Find): unknown[] {
    if (!Array.isArray(run) || typeof run[1] !== 'number') return [run];
    const [column, top, ...cells] = run;
    const runs: unknown[][] = [];
    let open: unknown[] | undefined;
    for (const [at, cell] of cells.entries()) {
        const kept = linkedCell(cell, own, find);
        if (kept === undefined) {
            open = undefined;
            continue;
        }
        if (open === undefined) {
            open = [column, top + at];
            runs.push(open);
        }
        open.push(kept);
    }
    return runs;
}

// A cell whose link names a sheet that is gone, or that the cell guard refuses, keeps the rest, in the shortest form a
// run writes it in.
function linkedCell(cell: unknown, own: string, find: Find): unknown {
    if (!isRecord(cell) || !isRecord(cell['link'])) return cell;
    const { link, ...rest } = cell;
    const upgraded = linkOf(link, own, find);
    if (isCellLink(upgraded)) return { ...rest, link: upgraded };
    if (keepsRecord(rest)) return rest;
    const { f, v, e } = rest;
    if (f === undefined) return v;
    if (v === undefined) return [f];
    return e === undefined ? [f, v] : [f, v, e];
}

function linkOf({ type, address }: Record<string, unknown>, own: string, find: Find): CellLink | undefined {
    if (typeof address !== 'string') return undefined;
    if (type === 'webpage') return { type, address };
    if (type === 'sheet') {
        const sheet = find(address)?.id;
        return sheet === undefined ? undefined : { type, sheet };
    }
    if (type !== 'cellrange') return undefined;
    const range = parseRangeText(address, find);
    if (range === null || range.missing !== undefined) return undefined;
    return { type: 'range', ref: { sheet: range.sheet ?? own, rect: range.rect } };
}
