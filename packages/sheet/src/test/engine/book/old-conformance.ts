// The judge of the bridge from the old state to a book: every read of the handle against what the old state shows,
// cell by cell past the matrix's edge, line by line, and record by record. The old side is read through the old
// readers where they exist (`cellValue`, `cellDisplay`), so the judge spells the old state once more and differently.
// A difference is listed with the class it falls in when the allow-list knows it.

import { parseA1, parseStored, printA1, sheetFinder } from '@workspace/formula/text';
import { freezesColumns, freezesRows, orderedRules } from '@workspace/lib/sheets';
import { MAX_ID_LENGTH } from '@workspace/lib/sheets/limits';
import type { CellAttrs, Rect, SheetContent } from '@workspace/lib/sheets/ops';
import { isSheetContent } from '@workspace/lib/sheets/ops-validate';
import { WHOLE_GRID } from '@workspace/lib/sheets/rect';
import type { Book, Sheet as BookSheet } from '../../../engine/book/handle';
import { oldId } from '../../../engine/book/old-sheets';
import { cellDisplay, cellValue } from '../../../engine/format';
import type { Cell, ExtendedSheetConfig, ShiftedSheet, SingleRange } from '../../../engine/types';
import { valueIsError } from '../../../engine/validation';

export type Difference = {
    sheet: string;
    at: string;
    read: string;
    expected: unknown;
    actual: unknown;
    allowed?: string;
};

// The display classes the m-audit found, where the stored `m` is not what the number format shows: the book shows the
// format's text, which is what the switch to the new engine shows. A class is named by the audit's letter.
const DISPLAY_CLASSES: readonly [string, (cell: Cell, shown: string) => boolean][] = [
    // A: a typed percent keeps its typed text in `m` under a `0%` it set.
    ['A typed percent', (cell) => typeof cell.v === 'number' && cell.ct?.fa === '0%' && String(cell.m).endsWith('%')],
    // B: an HTML paste's leading quote is stripped from `m` and kept in `v`.
    ['B quote in v', (cell) => typeof cell.v === 'string' && cell.v.startsWith("'") && cell.m === cell.v.slice(1)],
    // C: a menu number format computed `m` from a numeric text it left as text.
    ['C format on numeric text', (cell) => typeof cell.v === 'string' && cell.ct?.t === 'n'],
    // D: a fill kept a cloned `m` on a number with no format.
    ['D fill without fa', (cell) => typeof cell.v === 'number' && cell.ct?.fa == null && cell.m !== undefined],
    // E1 and E2: a text, a boolean or an error under a format with a text section, which numfmt applies.
    ['E text section', (cell) => typeof cell.v !== 'number' && textSection(cell.ct?.fa)],
    // A number with no `m`, as a peer or an old import wrote it: the old grid shows the bare value, the book its format.
    ['no m', (cell) => typeof cell.v === 'number' && cell.m === undefined],
    // G: a display with no value, which no writer leaves: the old grid shows the `m`, the book the empty value.
    ['G m without v', (cell) => cell.v == null && cell.m != null && cell.ct?.t !== 'inlineStr'],
];

// A card an old paste left on several cells is one comment, on the first of them by sheet id, row and column: a
// comment is its own record on one cell, so the switch shows the others without it.
const SEVERAL_CELLS = 'a card on several cells: only its first cell';
// A rule's id is scoped by its sheet on the bridge, and two UUIDs run past the id limit the guard holds to.
const LONG_RULE_ID = 'a bridge-scoped rule id may pass MAX_ID_LENGTH: bridge-only, dies at S1';
// A filter column's hidden row outside the filter's range, which the old grid shows hidden and the book filtered too.
const OUTSIDE_FILTER = 'a row a filter column hides outside the filter range';

function textSection(format: string | undefined): boolean {
    return format !== undefined && (format.includes('@') || format.split(';').length > 3);
}

// Every difference between the old sheets and the book's reads; the content the bridge gave, to hold to the guard.
export function differences(
    sheets: readonly ShiftedSheet[],
    book: Book,
    content?: readonly SheetContent[],
): Difference[] {
    const found: Difference[] = [];
    const tabs = sheets.toSorted((a, b) => (a.order ?? 0) - (b.order ?? 0)).map(({ id }) => id);
    const read = book.sheets().map(({ id }) => id);
    if (JSON.stringify(read) !== JSON.stringify(tabs)) found.push(at('', '', 'tabs', tabs, read));
    for (const sheet of content ?? []) {
        const parts = refusedParts(sheet);
        if (parts.length > 0) found.push(at(sheet.id, '', 'guard', [], parts));
        const { conditionalFormat, validation } = sheet.records;
        const long = [...Object.keys(conditionalFormat ?? {}), ...Object.keys(validation ?? {})].filter(
            (id) => id.length > MAX_ID_LENGTH,
        );
        if (long.length > 0) found.push(at(sheet.id, '', 'guard', [], long, LONG_RULE_ID));
    }
    const firstCell = new Map<string, string>();
    for (const old of sheets.toSorted((a, b) => (a.id < b.id ? -1 : 1))) {
        for (const [r, row] of (old.data ?? []).entries()) {
            for (const [c, cell] of (row ?? []).entries()) {
                for (const card of cell?.commentCardIds ?? [])
                    if (!firstCell.has(card)) firstCell.set(card, `${old.id} ${r},${c}`);
            }
        }
    }
    const names = sheetFinder(sheets);
    const nameOf = (id: string) => sheets.find((sheet) => sheet.id === id)?.name;
    for (const old of sheets) {
        const sheet = book.sheet(old.id);
        if (!sheet) {
            found.push(at(old.id, '', 'sheet', old.id, undefined));
            continue;
        }
        const differ = (place: string, what: string, expected: unknown, actual: unknown, allowed?: string) => {
            if (JSON.stringify(expected) !== JSON.stringify(actual))
                found.push(at(old.id, place, what, expected, actual, allowed));
        };
        fieldsDiffer(old, sheet, differ);
        const data = old.data ?? [];
        const config: ExtendedSheetConfig = old.config ?? {};
        const rows = data.length + 2;
        const columns = (data[0]?.length ?? 0) + 2;
        for (let r = 0; r < rows; r += 1) {
            for (let c = 0; c < columns; c += 1) {
                const cell = data[r]?.[c] ?? null;
                const place = `${r},${c}`;
                differ(place, 'value', oldValue(cell), literal(sheet.value(r, c)));
                const content = sheet.content(r, c);
                differ(place, 'formula', formulaOf(cell, r, c, names, nameOf), bookFormula(content?.f, r, c, nameOf));
                differ(place, 'runs', runsOf(cell), content?.s?.map(canonical));
                differ(place, 'link', cell?.link, content?.link);
                differ(place, 'qp', cell?.qp ? 1 : undefined, content?.qp);
                const shown = String(cellDisplay(cell) ?? '');
                const display = sheet.display(r, c);
                const known = cell ? DISPLAY_CLASSES.find(([, holds]) => holds(cell, display))?.[0] : undefined;
                differ(place, 'display', shown, display, known);
                // The grid ends with the matrix, so a border stored past it shows nowhere.
                const inside = r < data.length && c < (data[0]?.length ?? 0);
                const sides = inside ? config.borderInfo?.[`${r}_${c}`] : undefined;
                differ(place, 'look', lookOf(cell, sides), canonical(sheet.look(r, c)));
                const cards = [...new Set(cell?.commentCardIds ?? [])].sort();
                const first = cards.filter((card) => firstCell.get(card) === `${old.id} ${place}`);
                const read = sheet.comments(r, c).toSorted();
                differ(place, 'comments', cards, read, same(first, read) ? SEVERAL_CELLS : undefined);
                differ(place, 'merge', mergeAt(old, r, c), sheet.merge(r, c));
                differ(place, 'validation', validationAt(old, r, c), sheet.validation(r, c)?.rule);
            }
        }
        const filtered = new Set(
            old.filterRange
                ? Object.values(old.filter ?? {}).flatMap(({ rowhidden }) => Object.keys(rowhidden ?? {}).map(Number))
                : [],
        );
        const [top, bottom] = old.filterRange?.row ?? [0, -1];
        for (let r = 0; r < rows; r += 1) {
            const line = lineOf(config.rowlen?.[r], config.customHeight?.[r], config.rowhidden?.[r]);
            const inside = filtered.has(r) && r >= top && r <= bottom;
            const read = { ...sheet.row(r) };
            const outside = filtered.has(r) && !inside && same({ ...line, filtered: 1 }, read);
            differ(
                `row ${r}`,
                'row',
                { ...line, ...(inside && { filtered: 1 }) },
                read,
                outside ? OUTSIDE_FILTER : undefined,
            );
        }
        for (let c = 0; c < columns; c += 1) {
            const line = lineOf(config.columnlen?.[c], config.customWidth?.[c], config.colhidden?.[c]);
            differ(`column ${c}`, 'column', line, { ...sheet.column(c) });
        }
        recordsDiffer(old, sheet, differ, firstCell);
    }
    return found;
}

// The parts of a sheet the guard a `sheet` op's content meets refuses, each held alone beside empty others. An image
// or a chart is the old object, which carries its id beside the record's fields, so the guard reads it without; a
// rule is read by its old id, as its scoped one is named apart.
function refusedParts(sheet: SheetContent): string[] {
    const { image, chart, filter, filterColumn, conditionalFormat, validation, ...rest } = sheet.records;
    const old = (of: Record<string, object> | undefined) =>
        Object.fromEntries(Object.entries(of ?? {}).map(([id, rule]) => [oldId(id), rule]));
    const records = { ...rest, conditionalFormat: old(conditionalFormat), validation: old(validation) };
    const withoutId = (of: Record<string, object> | undefined) =>
        Object.fromEntries(
            Object.entries(of ?? {}).map(([id, record]) => [
                id,
                Object.fromEntries(Object.entries(record).filter(([key]) => key !== 'id')),
            ]),
        );
    const empty: SheetContent = { ...sheet, cells: [], looks: [], bands: [], rows: [], columns: [], records: {} };
    const parts: [string, unknown][] = [
        ['fields', empty],
        ['looks', { ...empty, looks: sheet.looks, bands: sheet.bands }],
        ['rows', { ...empty, rows: sheet.rows }],
        ['columns', { ...empty, columns: sheet.columns }],
        ...sheet.cells.map((cell): [string, unknown] => [`cell ${JSON.stringify(cell)}`, { ...empty, cells: [cell] }]),
        ['filter', { ...empty, records: { filter, filterColumn } }],
        ['image', { ...empty, records: { image: withoutId(image) } }],
        ['chart', { ...empty, records: { chart: withoutId(chart) } }],
        ...Object.entries(records).map(([type, of]): [string, unknown] => [
            `records ${type} ${JSON.stringify(of).slice(0, 300)}`,
            { ...empty, records: { [type]: of } },
        ]),
    ];
    return parts.flatMap(([part, held]) => (isSheetContent(held) ? [] : [part]));
}

function at(
    sheet: string,
    place: string,
    read: string,
    expected: unknown,
    actual: unknown,
    allowed?: string,
): Difference {
    return { sheet, at: place, read, expected, actual, ...(allowed && { allowed }) };
}

type Differ = (place: string, what: string, expected: unknown, actual: unknown, allowed?: string) => void;

function fieldsDiffer(old: ShiftedSheet, sheet: BookSheet, differ: Differ): void {
    const { fields } = sheet;
    const range = old.frozen?.range ?? { row_focus: 0, column_focus: 0 };
    differ('', 'name', old.name, fields.name);
    differ('', 'hide', old.hide === 1, fields.hide === 1);
    differ('', 'color', old.color || undefined, fields.color);
    differ('', 'grid', old.showGridLines !== 0 && old.showGridLines !== false, fields.grid !== 0);
    differ('', 'defaultRowHeight', old.defaultRowHeight, fields.defaultRowHeight);
    differ('', 'defaultColWidth', old.defaultColWidth, fields.defaultColWidth);
    differ('', 'frozenRows', freezesRows(old.frozen) ? Math.max(range.row_focus, 0) + 1 : undefined, fields.frozenRows);
    differ(
        '',
        'frozenColumns',
        freezesColumns(old.frozen) ? Math.max(range.column_focus, 0) + 1 : undefined,
        fields.frozenColumns,
    );
}

// A rule's id, and an image's or a chart's another sheet holds too, is scoped by its sheet: the id read without its
// scope, the scoping listed as allowed.
function unscoped(sheet: string, differ: Differ): (id: string) => string {
    return (id) => {
        const scope = `${sheet}/`;
        if (!id.startsWith(scope)) return id;
        differ(id, 'id', 'unscoped', 'scoped', 'id scoped by its sheet');
        return id.slice(scope.length);
    };
}

function recordsDiffer(old: ShiftedSheet, sheet: BookSheet, differ: Differ, firstCell: Map<string, string>): void {
    const own = unscoped(old.id, differ);
    const merges = Object.values(old.config?.merge ?? {}).map(
        ({ r, c, rs, cs }): Rect => [r, c, r + rs - 1, c + cs - 1],
    );
    differ('', 'merges', sorted(merges), sorted([...sheet.records('merge').values()].map(({ rect }) => rect)));
    differ('', 'mergesIn', sorted(merges), sorted(sheet.mergesIn(WHOLE_GRID)));
    differ(
        '',
        'filter',
        old.filterRange ? [rectOf(old.filterRange)] : [],
        [...sheet.records('filter').values()].map(({ rect }) => rect),
    );
    const columns = old.filterRange
        ? Object.values(old.filter ?? {}).map((entry) => ({
              column: entry.cindex,
              condition: entry.byCondition && {
                  name: entry.byCondition.conditionName,
                  values: entry.byCondition.values,
              },
              rows: Object.keys(entry.rowhidden ?? {})
                  .map(Number)
                  .sort((a, b) => a - b),
          }))
        : [];
    const read = [...sheet.records('filterColumn').values()].map(({ column, condition, rows }) => ({
        column,
        condition,
        rows: rows.flatMap(([first, last]) => Array.from({ length: last - first + 1 }, (_, i) => first + i)),
    }));
    differ('', 'filterColumns', sorted(columns), sorted(read));
    const comments = (old.data ?? []).flatMap((row, r) =>
        (row ?? []).flatMap((cell, c) => [...new Set(cell?.commentCardIds ?? [])].map((id) => [id, r, c] as const)),
    );
    const first = comments.filter(([id, r, c]) => firstCell.get(id) === `${old.id} ${r},${c}`);
    const readComments = sorted([...sheet.records('comment')].map(([id, { row, column }]) => [id, row, column]));
    const several = same(sorted(first), readComments) ? SEVERAL_CELLS : undefined;
    differ('', 'commentRecords', sorted(comments), readComments, several);
    const formats = orderedRules(old.conditionalFormats).map(([id, rule]) => [
        id,
        {
            type: rule.type,
            ranges: rule.ranges.map(rectOf),
            order: rule.order,
            format: rule.format,
            ...(rule.type === 'default' && { conditionName: rule.conditionName, conditionValue: rule.conditionValue }),
        },
    ]);
    const readFormats = [...sheet.records('conditionalFormat')].map(([id, rule]) => [
        own(id),
        { ...rule, ...(rule.type === 'default' && { conditionName: rule.conditionName }) },
    ]);
    differ('', 'conditionalFormats', sorted(formats.map(canonical)), sorted(readFormats.map(canonical)));
    const rules = orderedRules(old.dataValidations).map(([id, { ranges, order, rule }]) => [
        id,
        { ranges: ranges.map(rectOf), order, rule },
    ]);
    differ(
        '',
        'validations',
        sorted(rules.map(canonical)),
        sorted([...sheet.records('validation')].map(([id, rule]) => canonical([own(id), rule]))),
    );
    for (const type of ['image', 'chart'] as const) {
        const objects = Object.entries((type === 'image' ? old.images : old.charts) ?? {});
        const held = sheet.records(type);
        const ids = new Map([...held.keys()].map((id) => [own(id), id]));
        differ('', type, objects.map(([id]) => id).sort(), [...ids.keys()].sort());
        for (const [id, object] of objects) {
            if (held.get(ids.get(id) ?? id) !== object) differ(id, `${type} object`, 'same', 'other');
        }
    }
}

// What the old grid holds as the value: a rich cell's text, and as the error the text of a formula's error result or
// of a value marked as an error, as base's xlsx export read it.
function oldValue(cell: Cell | null): unknown {
    const value = cellValue(cell);
    if (value === undefined || value === null) return null;
    const marked = Boolean(cell?.f) || cell?.ct?.t === 'e';
    return typeof value === 'string' && marked && valueIsError(value) ? { error: value } : value;
}

function literal(value: ReturnType<BookSheet['value']>): unknown {
    return typeof value === 'object' && value !== null ? { error: value.text } : value;
}

// A formula as the person typed it, in the spelling the formula bar gives back.
function formulaOf(
    cell: Cell | null,
    row: number,
    column: number,
    names: ReturnType<typeof sheetFinder<ShiftedSheet>>,
    nameOf: (id: string) => string | undefined,
): string | undefined {
    if (!cell?.f) return undefined;
    const tree = parseA1(cell.f, row, column, names);
    return 'reason' in tree ? cell.f : printA1(tree, row, column, nameOf);
}

function bookFormula(
    stored: string | undefined,
    row: number,
    column: number,
    nameOf: (id: string) => string | undefined,
): string | undefined {
    if (stored === undefined) return undefined;
    const tree = parseStored(stored);
    return 'reason' in tree ? stored.slice(1) : printA1(tree, row, column, nameOf);
}

function runsOf(cell: Cell | null): unknown {
    if (cell?.ct?.t !== 'inlineStr' || !cell.ct.s?.length) return undefined;
    return cell.ct.s.map((segment) => canonical({ ...flags(segment), v: segment.v ?? '' }));
}

// The style keys a cell or a run holds, a flag stored as 0 left out, as the grid paints it.
function flags(style: Cell | NonNullable<NonNullable<Cell['ct']>['s']>[number]): CellAttrs {
    const look: Record<string, unknown> = {};
    for (const key of ['bl', 'it', 'cl', 'un'] as const) if (style[key]) look[key] = 1;
    for (const key of ['ff', 'fs', 'fc'] as const) if (style[key] != null) look[key] = style[key];
    return canonical(look);
}

function lookOf(
    cell: Cell | null,
    sides: NonNullable<NonNullable<ShiftedSheet['config']>['borderInfo']>[string] | undefined,
) {
    const look: Record<string, unknown> = cell ? { ...flags(cell) } : {};
    if (cell?.ct?.fa != null) look['fa'] = cell.ct.fa;
    for (const key of ['ht', 'vt', 'tb', 'bg', 'rt'] as const) if (cell?.[key] != null) look[key] = cell[key];
    if (sides?.t) look['bdt'] = sides.t;
    if (sides?.b) look['bdb'] = sides.b;
    if (sides?.l) look['bdl'] = sides.l;
    if (sides?.r) look['bdr'] = sides.r;
    if (sides?.s) look['bdd'] = sides.s;
    return canonical(look);
}

function mergeAt(old: ShiftedSheet, row: number, column: number): Rect | undefined {
    for (const { r, c, rs, cs } of Object.values(old.config?.merge ?? {})) {
        if (row >= r && row < r + rs && column >= c && column < c + cs) return [r, c, r + rs - 1, c + cs - 1];
    }
    return undefined;
}

// The last rule in order over the cell has it.
function validationAt(old: ShiftedSheet, row: number, column: number): unknown {
    const over = orderedRules(old.dataValidations).filter(([, { ranges }]) =>
        ranges.some(
            (range) =>
                range.row[0] <= row && row <= range.row[1] && range.column[0] <= column && column <= range.column[1],
        ),
    );
    return over.at(-1)?.[1].rule;
}

function lineOf(size: number | undefined, custom: number | undefined, hidden: number | undefined) {
    return {
        ...(size ? { size } : {}),
        ...(custom ? { custom: 1 } : {}),
        ...(hidden != null ? { hidden: 1 } : {}),
    };
}

function rectOf({ row, column }: SingleRange): Rect {
    return [row[0], column[0], row[1], column[1]];
}

// The same value with its object keys in one order and its undefined keys gone, so the two sides compare as text.
function canonical<T>(value: T): T {
    return JSON.parse(
        JSON.stringify(value, (_, held) =>
            held && typeof held === 'object' && !Array.isArray(held)
                ? Object.fromEntries(Object.entries(held).sort(([a], [b]) => (a < b ? -1 : 1)))
                : held,
        ),
    );
}

function same(a: unknown, b: unknown): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
}

function sorted<T>(list: readonly T[]): T[] {
    return list.map(canonical).toSorted((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
}
