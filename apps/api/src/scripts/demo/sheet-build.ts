// Builds a demo workbook from its typed spec, such as the budget sheet or the quote a seeded mail attaches.
// The seeder writes the budget straight into its container's Y.Doc, as it builds the site plan and the deck, because
// frozen bytes cannot survive a change to the stored sheet shape and a spec can. The cells, looks, rules and charts go
// in as one batch of the ops the editor writes, and the formulas are computed here once, so the snapshot is stored as
// computed and opens with its values. Deterministic ids: a reseed builds the same workbook.

import { parseA1Range, sheetFinder, storedText } from '@workspace/formula/text';
import { CHART_DEFAULT_SIZE, defaultChartSpec, newChartSpecParts } from '@workspace/lib/charts';
import { eigenColor } from '@workspace/lib/constants/colors';
import { sheetFloatingBox, writeBookSnapshot } from '@workspace/lib/sheets';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import type {
    CellAttrs,
    ConditionalFormatRecord,
    InputContent,
    LineAttrs,
    Op,
    Placed,
    Rect,
    SheetContent,
    Span,
} from '@workspace/lib/sheets/ops';
import { textIndex } from '@workspace/lib/sheets/ops';
import type { BorderSide } from '@workspace/lib/sheets/types';
import type { CellRangeRef } from '@workspace/lib/types/chart';
import { generateKeyBetween } from '@workspace/lib/vector';
import type { Workbook } from '@workspace/sheet/engine';
import { loadBook } from '@workspace/sheet/engine';
import type * as Y from 'yjs';
import type { SheetRowSpec, SheetSpec } from './content';

const RULE: BorderSide = { style: 1, color: '#000000' };

const ROW_STYLES: Record<NonNullable<SheetRowSpec['style']>, CellAttrs> = {
    header: { bl: 1, bdb: RULE },
    section: { it: 1, bg: '#ecfcca', bdb: RULE },
    total: { it: 1, bdt: RULE },
};

// The editor's blue data-bar preset, and the light red fill with dark red text Google offers for a rule, both from
// the Eigen palette as the editor's presets are.
const DATA_BAR_COLOR = eigenColor('blue', 400);
const BELOW_ZERO_FORMAT = { textColor: eigenColor('red', 700), cellColor: eigenColor('red', 100) };

type FindSheet = (name: string) => { id: string } | undefined;

// The workbook with every formula computed. Its sheets start empty but for their column widths, and one batch adds
// every cell, look and record, as the editor would.
export function buildWorkbook(specs: readonly SheetSpec[]): Workbook {
    const named = specs.map(({ name }, i) => ({ id: `sheet-${i + 1}`, name }));
    const findSheet = sheetFinder(named);
    let order: string | null = null;
    const sheets = named.map(({ id, name }, i): SheetContent => {
        order = generateKeyBetween(order, null);
        const columns = specs[i].columns.map(({ width }, c): [Span, LineAttrs] => [[c, c], { size: width }]);
        return { id, fields: { name, order }, cells: [], looks: [], bands: [], rows: [], columns, records: {} };
    });
    // Chart ids count across the workbook, as the importer's do: an export draws every tab in one document, with SVG
    // defs scoped by chart id.
    let charts = 0;
    const ops = specs.flatMap((spec, i) => {
        const sheetOps = sheetOpsOf(spec, named[i].id, findSheet, charts);
        charts += spec.charts?.length ?? 0;
        return sheetOps;
    });
    const snapshot = encodeBook({ g: 0, now: 0, seed: 0, computed: false, sheets });
    const book = loadBook(snapshot, [{ g: 0, now: 0, seed: 0, ops }]);
    if (typeof book === 'string') throw new Error(`The demo workbook does not load (${book})`);
    book.engine.recalc(Number.POSITIVE_INFINITY);
    return book;
}

// The workbook as a sheets container's snapshot, written the way an import commits one.
export function buildWorkbookDoc(doc: Y.Doc, specs: readonly SheetSpec[]): void {
    writeBookSnapshot(doc, encodeBook(buildWorkbook(specs).content()), undefined, null);
}

function sheetOpsOf(spec: SheetSpec, sheet: string, findSheet: FindSheet, chartsBefore: number): Op[] {
    const cells: Placed<InputContent>[] = [];
    const texts = new Map<string, number>();
    const looks: Op[] = [];
    const last = spec.columns.length - 1;
    for (const [r, row] of spec.rows.entries()) {
        if (row.style && last >= 0)
            looks.push({ kind: 'format', sheet, ranges: [[r, 0, r, last]], set: ROW_STYLES[row.style] });
        for (const [c, value] of row.cells.entries()) {
            if (value === null) continue;
            const f =
                typeof value === 'string' && value.startsWith('=') ? storedText(value, r, c, findSheet) : undefined;
            if (typeof f === 'object') throw new Error(`The demo formula ${value} does not read (${f.reason})`);
            cells.push([r, c, f === undefined ? { v: value } : { f: textIndex(texts, f) }]);
        }
    }
    // A column's format shows on its numbers and formulas; a text keeps General.
    for (const [c, { format }] of spec.columns.entries()) {
        if (format === undefined) continue;
        const ranges = cells.flatMap(([r, column, { v }]): Rect[] =>
            column === c && typeof v !== 'string' ? [[r, c, r, c]] : [],
        );
        if (ranges.length > 0) looks.push({ kind: 'format', sheet, ranges, set: { fa: format } });
    }
    return [
        { kind: 'input', sheet, ...(texts.size > 0 && { texts: [...texts.keys()] }), cells },
        ...looks,
        ...rulesOf(spec, sheet),
        ...chartsOf(spec, sheet, findSheet, chartsBefore),
    ];
}

// The rules are numbered and ordered as the spec lists them. An id names one record of its type in the whole book.
function rulesOf(spec: SheetSpec, sheet: string): Op[] {
    const ops: Op[] = [];
    let order: string | null = null;
    const format = (set: ConditionalFormatRecord) => {
        const id = `${sheet}/format-${ops.length + 1}`;
        ops.push({ kind: 'record', sheet, type: 'conditionalFormat', id, set, whole: 1 });
    };
    const nextOrder = () => {
        order = generateKeyBetween(order, null);
        return order;
    };
    for (const a1 of spec.dataBars ?? []) {
        format({ type: 'dataBar', ranges: [rectOf(a1)], order: nextOrder(), format: [DATA_BAR_COLOR] });
    }
    for (const a1 of spec.redBelowZero ?? []) {
        format({
            type: 'default',
            ranges: [rectOf(a1)],
            order: nextOrder(),
            format: BELOW_ZERO_FORMAT,
            conditionName: 'lessThan',
            conditionValue: [0],
        });
    }
    let validationOrder: string | null = null;
    for (const [i, { range, options }] of (spec.dropdowns ?? []).entries()) {
        validationOrder = generateKeyBetween(validationOrder, null);
        const rule = {
            type: 'dropdown' as const,
            type2: '',
            value1: options.join(','),
            value2: '',
            prohibitInput: false,
            hintShow: false,
            hintValue: '',
        };
        const set = { ranges: [rectOf(range)], order: validationOrder, rule };
        ops.push({ kind: 'record', sheet, type: 'validation', id: `${sheet}/validation-${i + 1}`, set, whole: 1 });
    }
    return ops;
}

// Each chart is a one-series range chart, at Insert's default size unless its spec gives one, stacked above the
// ones before it as a second Insert would put it. One series needs no legend, and a pie names its own slices.
function chartsOf(spec: SheetSpec, sheet: string, findSheet: FindSheet, chartsBefore: number): Op[] {
    let index: string | null = null;
    return (spec.charts ?? []).map((chart, i): Op => {
        index = generateKeyBetween(index, null);
        const defaults = defaultChartSpec(chart.type, {
            source: 'range',
            categories: chartRef(chart.categories, findSheet),
            series: [{ id: 's-1', name: chart.seriesName, values: chartRef(chart.values, findSheet) }],
        });
        const set = {
            index,
            ...sheetFloatingBox({ x: chart.x, y: chart.y, ...(chart.size ?? CHART_DEFAULT_SIZE) }),
            ...newChartSpecParts({ ...defaults, title: { text: chart.title }, legend: { position: 'none' } }),
        };
        return { kind: 'record', sheet, type: 'chart', id: `chart-${chartsBefore + i + 1}`, set, whole: 1 };
    });
}

function rectOf(a1: string): Rect {
    const parsed = parseA1Range(a1);
    if (!parsed) throw new Error(`Workbook spec names a bad range '${a1}'`);
    return [parsed.start.row, parsed.start.column, parsed.end.row, parsed.end.column];
}

// A chart's ref names its sheet by id, so a renamed tab keeps its charts.
function chartRef(a1: string, findSheet: FindSheet): CellRangeRef {
    const parsed = parseA1Range(a1);
    const sheetId = parsed?.sheet === undefined ? undefined : findSheet(parsed.sheet)?.id;
    if (!parsed || !sheetId) throw new Error(`Chart range '${a1}' names no tab of its workbook`);
    return { sheetId, row: [parsed.start.row, parsed.end.row], column: [parsed.start.column, parsed.end.column] };
}
