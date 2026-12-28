// The rows of an ods sheet, handed over a batch at a time so a sheet of millions of cells is never one string. Every row
// and column of the grid is written, as LibreOffice does: a row the file leaves out takes a height of its own, and a
// column's look reaches only the cells that are there. Rows without a value that are written alike are one element
// that repeats, and so are the empty cells of a row, so a look over the whole grid is a few lines of XML.

import {
    cellFontSize,
    fittedRowHeight,
    REFERENCE_COLUMN_COUNT,
    REFERENCE_ROW_COUNT,
    sheetDefaultRowHeight,
} from '@workspace/lib/sheets';
import type { CellAttrs, LineAttrs, Rect, Span } from '@workspace/lib/sheets/ops';
import type { Sheet } from '@workspace/sheet/engine';
import { BATCH_CHARS, valueKeys } from '../book';
import { trackLength } from '../cell-style';
import type { LookColumns, LookLayout, LookRows } from '../looks';
import type { CellRules, RuleRow } from './rule-rows';
import type { StyleRegistry } from './styles';
import type { ValueContext } from './values';
import { cellValue } from './values';

export type GridContext = ValueContext & {
    // The frames that float over the sheet, under the key of the cell their corner is in, as valueKeys gives one.
    frames: ReadonlyMap<number, string>;
    // The targets of the cells' links, under the same keys.
    links: ReadonlyMap<number, string>;
    // The cells whose text holds a line break, under the same keys.
    multiline: ReadonlySet<number>;
    // The height in px that fits the line breaks in a row, by the row.
    fitted: ReadonlyMap<number, number>;
    // The cells whose text is in runs, under the same keys.
    rich: ReadonlySet<number>;
    // The looks of the merges' first cells that differ from the cell's own, under the same keys.
    anchors: ReadonlyMap<number, Readonly<CellAttrs>>;
    // The validations and the conditional formats the cells are under.
    rules: readonly RuleRow[];
};

// Walks ascending spans from the start of an axis: what holds a line, and the last line from there that is held alike.
export function spanWalk<T>(spans: Iterable<readonly [Span, T]>): (at: number) => { held?: T; last: number } {
    const walk = spans[Symbol.iterator]();
    let next = walk.next();
    return (at) => {
        while (!next.done && next.value[0][1] < at) next = walk.next();
        if (next.done) return { last: Number.POSITIVE_INFINITY };
        const [[first, last], held] = next.value;
        return first <= at ? { held, last } : { last: first - 1 };
    };
}

export function* rowsXml(sheet: Sheet, layout: LookLayout, context: GridContext): Generator<string> {
    const values = ownKeys(sheet, new Set([...context.frames.keys(), ...context.links.keys()]));
    const lineAt = spanWalk(sheet.lines('rows'));
    const looksAt = spanWalk(lookRows(layout));
    const mergesAt = spanWalk(mergeRows([...sheet.records('merge').values()].map(({ rect }) => rect)));
    const rulesAt = spanWalk(context.rules);
    // The last column whose look an empty cell must be there to wear.
    const lastStyled = layout.columns.at(-1)?.last ?? 0;
    const defaultHeight = sheetDefaultRowHeight(sheet.fields);
    let next = 0;
    let batch = '';
    for (let row = 0; row < REFERENCE_ROW_COUNT; ) {
        const valueRow =
            next < values.length ? Math.floor(values[next] / REFERENCE_COLUMN_COUNT) : Number.POSITIVE_INFINITY;
        const line = lineAt(row);
        const looks = looksAt(row);
        const merges = mergesAt(row);
        const rules = rulesAt(row);
        const last =
            valueRow === row
                ? row
                : Math.min(line.last, looks.last, merges.last, rules.last, valueRow - 1, REFERENCE_ROW_COUNT - 1);
        const start = next;
        while (next < values.length && values[next] < (row + 1) * REFERENCE_COLUMN_COUNT) next++;
        const cells = rowCells(sheet, row, {
            columns: values.subarray(start, next).map((key) => key - row * REFERENCE_COLUMN_COUNT),
            looks: looks.held,
            merged: merges.held ?? [],
            rules: rules.held ?? [],
            columnLooks: layout.columns,
            lastStyled,
            context,
        });
        const attributes = `${lineAttributes(line.held ?? {}, defaultHeight, context.fitted.get(row), context.styles)}${repeated('rows', last - row + 1)}`;
        batch += `<table:table-row${attributes}>${cells}</table:table-row>`;
        if (batch.length >= BATCH_CHARS) {
            yield batch;
            batch = '';
        }
        row = last + 1;
    }
    yield batch;
}

// The cells of a sheet whose text holds a line break, the heights that fit them, and the cells whose text is in runs.
export function textCells(sheet: Sheet): Pick<GridContext, 'multiline' | 'fitted' | 'rich'> {
    const multiline = new Set<number>();
    const fitted = new Map<number, number>();
    const rich = new Set<number>();
    const defaultHeight = sheetDefaultRowHeight(sheet.fields);
    for (const { r, c } of sheet.values()) {
        const value = sheet.value(r, c);
        if (typeof value !== 'string') continue;
        const key = r * REFERENCE_COLUMN_COUNT + c;
        const runs = sheet.content(r, c)?.s;
        if (runs) rich.add(key);
        if (!value.includes('\n')) continue;
        multiline.add(key);
        const [top, , bottom] = sheet.merge(r, c) ?? [r, c, r, c];
        const size = Math.max(...(runs ?? [sheet.look(r, c)]).map(({ fs }) => cellFontSize(fs)));
        // No row grows for a cell over several.
        const height = top === bottom ? fittedRowHeight(value.split('\n').length, size) : 0;
        fitted.set(r, Math.max(height, fitted.get(r) ?? defaultHeight));
    }
    return { multiline, fitted, rich };
}

// A program draws the border round a merge as its first cell states it, where Eigen draws each side from the cells along
// it. So the first cell takes its far sides from the cells there.
export function anchorLooks(sheet: Sheet): GridContext['anchors'] {
    const anchors = new Map<number, Readonly<CellAttrs>>();
    for (const { rect } of sheet.records('merge').values()) {
        const [top, left, bottom, right] = rect;
        const look = sheet.look(top, left);
        const { bdr } = sheet.look(top, right);
        const { bdb } = sheet.look(bottom, left);
        if (bdr !== look.bdr || bdb !== look.bdb)
            anchors.set(top * REFERENCE_COLUMN_COUNT + left, { ...look, bdr, bdb });
    }
    return anchors;
}

// The cells written on their own, for a value or for what else they hold, as valueKeys gives those of the values.
function ownKeys(sheet: Sheet, others: ReadonlySet<number>): Float64Array {
    const values = valueKeys(sheet);
    if (others.size === 0) return values;
    const rest = values.filter((key) => !others.has(key));
    const keys = new Float64Array(rest.length + others.size);
    keys.set(rest);
    keys.set([...others], rest.length);
    return keys.sort();
}

export function repeated(lines: 'rows' | 'columns', count: number): string {
    return count > 1 ? ` table:number-${lines}-repeated="${count}"` : '';
}

// A row of the default height is fixed, as the editor draws it, unless a line break makes it higher. One that grew to
// fit its text fits it again in LibreOffice, while Gnumeric and ONLYOFFICE keep the height it states.
export function lineAttributes(
    { size, custom, hidden }: LineAttrs,
    defaultHeight: number,
    fitted: number | undefined,
    styles: StyleRegistry,
): string {
    const isFixed = custom === 1;
    const px = trackLength(size) ?? (isFixed ? defaultHeight : (fitted ?? defaultHeight));
    const name = styles.row(px, !isFixed && (px !== defaultHeight || fitted !== undefined));
    return ` table:style-name="${name}"${hidden ? ' table:visibility="collapse"' : ''}`;
}

function* lookRows(layout: LookLayout): Generator<readonly [Span, LookRows]> {
    for (const rows of layout.rows()) yield [[rows.first, rows.last], rows];
}

// The columns merges take of a row: one merge's first cell, or the cells under any, side by side as one stretch.
type Merged = readonly [Span, { anchor?: Rect }];

// The rows that hold a part of a merge, by runs in which each merge is at its first row or past it.
function* mergeRows(rects: Rect[]): Generator<readonly [Span, readonly Merged[]]> {
    const starts = rects.toSorted((a, b) => a[0] - b[0] || a[1] - b[1]);
    const edges = [...new Set(rects.flatMap(([top, , bottom]) => [top, top + 1, bottom + 1]))].sort((a, b) => a - b);
    let held: Rect[] = [];
    let started = 0;
    for (const [index, row] of edges.entries()) {
        held = held.filter(([, , bottom]) => bottom >= row);
        while (started < starts.length && starts[started][0] === row) held.push(starts[started++]);
        held.sort((a, b) => a[1] - b[1]);
        if (held.length > 0) yield [[row, edges[index + 1] - 1], mergedColumns(held, row)];
    }
}

function mergedColumns(held: readonly Rect[], row: number): Merged[] {
    const merged: Merged[] = [];
    let covered: [number, number] | undefined;
    for (const rect of held) {
        const [top, left, , right] = rect;
        if (top === row) merged.push([[left, left], { anchor: rect }]);
        const first = top === row ? left + 1 : left;
        if (first > right) continue;
        if (covered?.[1] === first - 1) covered[1] = right;
        else {
            covered = [first, right];
            merged.push([covered, {}]);
        }
    }
    return merged;
}

type Row = {
    // The columns of the cells written on their own.
    columns: Float64Array;
    looks: LookRows | undefined;
    merged: readonly Merged[];
    rules: RuleRow[1];
    columnLooks: readonly LookColumns[];
    lastStyled: number;
    context: GridContext;
};

function rowCells(sheet: Sheet, row: number, options: Row): string {
    const { columns, looks, merged, rules, columnLooks, lastStyled, context } = options;
    const lookAt = spanWalk(lookSpans(looks?.cells ?? []));
    const mergeAt = spanWalk(merged);
    const ruleAt = spanWalk(rules);
    // A style that holds a format holds its cells' look too, which they would else take from their column.
    const columnAt = spanWalk(lookSpans(rules.length > 0 && !looks?.style ? columnLooks : []));
    const end = looks?.style ? REFERENCE_COLUMN_COUNT - 1 : lastStyled;
    let xml = '';
    let next = 0;
    for (let column = 0; ; ) {
        const isValue = next < columns.length && columns[next] === column;
        const valueColumn = next < columns.length ? columns[next] : Number.POSITIVE_INFINITY;
        const look = lookAt(column);
        const merge = mergeAt(column);
        const rule = ruleAt(column);
        const under = columnAt(column);
        const anchor = merge.held?.anchor;
        let last = isValue ? column : Math.min(valueColumn - 1, look.last, merge.last, rule.last, under.last);
        // Past everything the row holds, only the columns' looks are left to show.
        if (last === Number.POSITIVE_INFINITY) {
            if (column > end && xml) return xml;
            last = Math.max(end, column);
        }
        const tag = merge.held && !anchor ? 'table:covered-table-cell' : 'table:table-cell';
        const key = row * REFERENCE_COLUMN_COUNT + column;
        const wraps = context.multiline.has(key);
        const { maps = '', validation } = rule.held ?? {};
        const stated = look.held ?? looks?.style;
        const worn =
            context.anchors.get(key) ??
            (wraps ? sheet.look(row, column) : maps ? (stated ?? under.held ?? PLAIN_LOOK) : stated);
        const attributes = [
            validation && ` table:content-validation-name="${validation}"`,
            worn && ` table:style-name="${context.styles.cell(worn, wraps, maps)}"`,
            anchor && spanned(anchor),
            repeated('columns', last - column + 1),
        ]
            .filter(Boolean)
            .join('');
        if (isValue) {
            const value = cellValue(sheet, row, column, context, context.links.get(key));
            const frames = context.frames.get(key) ?? '';
            xml += `<${tag}${attributes}${value.attributes}>${frames}${value.text}</${tag}>`;
            next++;
        } else xml += `<${tag}${attributes}/>`;
        column = last + 1;
        if (column >= REFERENCE_COLUMN_COUNT) return xml;
    }
}

const PLAIN_LOOK: Readonly<CellAttrs> = {};

function* lookSpans(looks: readonly LookColumns[]): Generator<readonly [Span, Readonly<CellAttrs>]> {
    for (const { first, last, look } of looks) yield [[first, last], look];
}

// The rules over each of the cells, given ascending.
export function* rulesOver(
    rows: readonly RuleRow[],
    keys: Iterable<number>,
): Generator<[number, CellRules | undefined]> {
    const rowAt = spanWalk(rows);
    let row = -1;
    let columnAt = spanWalk<CellRules>([]);
    for (const key of keys) {
        const next = Math.floor(key / REFERENCE_COLUMN_COUNT);
        if (next !== row) columnAt = spanWalk(rowAt(next).held ?? []);
        row = next;
        yield [key, columnAt(key % REFERENCE_COLUMN_COUNT).held];
    }
}

function spanned([top, left, bottom, right]: Rect): string {
    return ` table:number-columns-spanned="${right - left + 1}" table:number-rows-spanned="${bottom - top + 1}"`;
}
