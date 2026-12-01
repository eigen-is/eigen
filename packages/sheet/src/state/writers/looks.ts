// The writers of how cells look, each one batch: keys of the look set over the selection, such as bold, a font, a
// fill or a number format, borders drawn in a layout, clear formatting and the format painter; a merge and an unmerge;
// and a cell's link saved or removed. A format skips the rows the filter leaves out and writes a row hidden by hand,
// and a font size or a wrap fits its rows in the same batch. While the cell editor is open on text, a key that
// styles text goes to the editor's selected characters instead, which the commit then reads.

import { GRID_COLUMNS, GRID_ROWS, sheetFinder, storedText } from '@workspace/formula/text';
import { BORDER_LOOK_KEYS } from '@workspace/lib/sheets';
import type { CellAttrs, FormatOp, InputContent, Op, Rect, RunStyle } from '@workspace/lib/sheets/ops';
import { LOOK_KEYS, RUN_KEYS } from '@workspace/lib/sheets/ops';
import { disjoint, meets, outsideOf, WHOLE_GRID, within } from '@workspace/lib/sheets/rect';
import type { BorderSide, BorderType, CellLinkType } from '@workspace/lib/sheets/types';
import { omit, omitBy, pick } from 'es-toolkit';
import { restyled } from '../../engine/book/apply-format';
import type { Landing } from '../../engine/book/block-ops';
import {
    blockRules,
    filteredRows,
    mergeOps,
    ruleKindsNear,
    runsOutside,
    sameRules,
    tileLane,
} from '../../engine/book/block-ops';
import type { Sheet } from '../../engine/book/handle';
import type { Context } from '../context';
import { carriedLines } from '../modules/carry';
import { scalarText } from '../modules/cell';
import { editorSelectionStyle, formatEditorSelection, runStyleOf } from '../modules/inline-string';
import type { CellTextParts } from '../modules/text';
import { hasPartMC } from '../modules/validation';
import { textPartsAt } from '../render/cell-text';
import type { Apply } from '../session';
import { rowFit } from './typing';

export type MergeType = 'merge-all' | 'merge-horizontal' | 'merge-vertical' | 'merge-cancel';

type BorderKey = (typeof BORDER_LOOK_KEYS)[number][1];

const BORDER_KEYS = BORDER_LOOK_KEYS.map(([, key]) => key);
const LINK_COLOR = '#0000ff';
const OVERLAP_REFUSAL = 'Cannot merge ranges that overlap.';
const CUT_REFUSAL = 'Cannot merge part of a merged cell. Select all of it, or unmerge it first.';
// The side a cell across each edge holds of the same line.
const FACING = { bdl: 'bdr', bdr: 'bdl', bdt: 'bdb', bdb: 'bdt' } as const;

// Sets the look's keys over the selection; a key given as undefined is cleared, as a color's Default does.
export function formatCells(ctx: Context, apply: Apply, look: CellAttrs): void {
    const keys = LOOK_KEYS.filter((key) => key in look);
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet || !ctx.allowEdit || keys.length === 0) return;
    const input = ctx.getRefs().cellInput.current;
    const runKeys = RUN_KEYS.filter((key) => keys.includes(key));
    if (input && editsText(ctx, input) && runKeys.length === keys.length) {
        const [row, column] = ctx.editingCellPosition;
        formatEditorSelection(input, sheet.look(row, column), pick(runStyleOf(look), runKeys));
        return;
    }
    const ranges = landed(sheet, selected(ctx));
    if (ranges.length === 0) return;
    const set = omitBy(look, (value) => value === undefined);
    const clear = keys.filter((key) => look[key] === undefined);
    const format: FormatOp = { kind: 'format', sheet: sheet.id, ranges, set, clear };
    const fits = keys.includes('fs') || keys.includes('tb') ? rowFits(ctx, sheet, ranges, look, runKeys) : [];
    apply([format, ...fits]);
}

// Bold, italic, underline or strike: on over the selection, or off where all of it has it already.
export function toggleLook(ctx: Context, apply: Apply, key: 'bl' | 'it' | 'un' | 'cl'): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet) return;
    const input = ctx.getRefs().cellInput.current;
    const [row, column] = ctx.editingCellPosition;
    const on =
        input && editsText(ctx, input)
            ? editorSelectionStyle(input, sheet.look(row, column))?.[key] === 1
            : landed(sheet, selected(ctx)).every((rect) =>
                  [...sheet.lookSpans(rect)].every(({ look }) => look[key] === 1),
              );
    const look: CellAttrs = {};
    look[key] = on ? undefined : 1;
    formatCells(ctx, apply, look);
}

// Every key of the look goes, borders too; a cell's value and its link stay.
export function clearFormat(ctx: Context, apply: Apply): void {
    const look: CellAttrs = {};
    for (const key of LOOK_KEYS) look[key] = undefined;
    formatCells(ctx, apply, look);
}

// A layout of borders drawn over each selected range in one side. A side on a range's outer edge also replaces the
// facing side a neighbour holds, which the painter would otherwise draw over it; `border-none` clears those instead.
export function drawBorders(ctx: Context, apply: Apply, type: BorderType, side: BorderSide): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet || !ctx.allowEdit) return;
    const sides = new Map<BorderKey, Rect[]>();
    const facing = new Map<BorderKey, Rect[]>();
    for (const range of selected(ctx)) {
        for (const [key, rect] of borderLayout(type, range)) {
            listed(sides, key).push(rect);
            if (key === 'bdd') continue;
            const [top, left, bottom, right] = rect;
            const lines: Record<keyof typeof FACING, Rect> = {
                bdl: [top, left - 1, bottom, left - 1],
                bdr: [top, right + 1, bottom, right + 1],
                bdt: [top - 1, left, top - 1, right],
                bdb: [bottom + 1, left, bottom + 1, right],
            };
            const line = lines[key];
            // Only a side on the range's outer edge faces a neighbour.
            if (!meets(line, range) && within(line, WHOLE_GRID)) listed(facing, FACING[key]).push(line);
        }
    }
    const named = (key: BorderKey) => (type === 'border-none' ? { clear: [key] } : { set: { [key]: side } });
    const formats: FormatOp[] = [];
    for (const [key, rects] of sides) {
        const ranges = landed(sheet, rects);
        if (ranges.length > 0) formats.push({ kind: 'format', sheet: sheet.id, ranges, ...named(key) });
    }
    // A cleared side clears the facing one; a drawn side replaces only a facing one a neighbour holds.
    for (const [key, rects] of facing) {
        const ranges = landed(sheet, rects).flatMap((rect) =>
            type === 'border-none'
                ? [rect]
                : [...sheet.lookSpans(rect)].flatMap(({ r0, c0, r1, c1, look }): Rect[] =>
                      look[key] === undefined ? [] : [[r0, c0, r1, c1]],
                  ),
        );
        if (ranges.length > 0) formats.push({ kind: 'format', sheet: sheet.id, ranges, ...named(key) });
    }
    if (formats.length > 0) apply(formats);
}

// The format painter's paste: the source's looks and rules tiled over the last selected range, or from one selected
// cell over the source's size. The cells keep what they hold and their links, and the rows the filter leaves out on
// either side take no look and no rule.
export function paintFormat(ctx: Context, apply: Apply): void {
    const { painterSource } = ctx;
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    const source = painterSource && ctx.book.sheet(painterSource.sheetId);
    const last = selected(ctx).at(-1);
    if (!sheet || !painterSource || !source || !last || !ctx.allowEdit) return;
    const lines = carriedLines(ctx, source.id, [painterSource.range]);
    if (!lines || lines.rows.length === 0) return;
    const { rows, columns } = lines;
    let [top, left, bottom, right] = last;
    if (top === bottom && left === right) {
        bottom = Math.min(top + rows.length - 1, GRID_ROWS - 1);
        right = Math.min(left + columns.length - 1, GRID_COLUMNS - 1);
        if (hasPartMC(ctx, top, bottom, left, right)) return;
    }
    const worn = new Map<Readonly<CellAttrs>, Rect[]>();
    for (const [j, column] of columns.entries()) {
        const looks = rows.map((row) => source.look(row, column));
        // A source column of one look lands as one rectangle down each column it tiles to.
        const tile = looks.every((look) => look === looks[0]) ? [looks[0]] : looks;
        const step = tile.length === 1 ? bottom - top + 1 : tile.length;
        for (let c = left + j; c <= right; c += columns.length) {
            for (const [i, look] of tile.entries()) {
                for (let r = top + i; r <= bottom; r += step) {
                    listed(worn, look).push([r, c, tile.length === 1 ? bottom : r, c]);
                }
            }
        }
    }
    const formats = [...worn].flatMap(([look, rects]): FormatOp[] => {
        const ranges = landed(sheet, rects);
        const clear = LOOK_KEYS.filter((key) => look[key] === undefined);
        return ranges.length > 0 ? [{ kind: 'format', sheet: sheet.id, ranges, set: { ...look }, clear }] : [];
    });
    // The rules tile down each column as a fill's cells do, a source cell under other rules than the one before apart.
    const { range } = painterSource;
    const from: Rect = [range.row[0], range.column[0], range.row[1], range.column[1]];
    const kinds = ruleKindsNear(source, from, sheet, [top, left, bottom, right]);
    const landings: Landing[] = [];
    const lanes = runsOutside(top, bottom, filteredRows(sheet));
    for (const [j, column] of columns.entries()) {
        const repeats = rows.map((row, i) => sameRules(source, kinds, [row, column], [rows.at(i - 1) ?? row, column]));
        for (let c = left + j; c <= right; c += columns.length) {
            for (const [first, last, index] of tileLane(top, repeats, lanes)) {
                landings.push({ rect: [first, c, last, c], from: [rows[index], column] });
            }
        }
    }
    const rules = blockRules(source, sheet, landings, kinds);
    if (typeof rules === 'string') ctx.warning = rules;
    else if (formats.length + rules.length > 0) apply([...formats, ...rules]);
}

// A merge over each selected range, or one per row or column of it, keeping the first value in reading order in its
// corner and the corner's look over the cells it covers, borders aside; a range that holds a merge is unmerged
// instead, as is every merge the ranges meet on Unmerge. Ranges that overlap or cut a merge in two merge nothing and
// say why.
export function mergeCells(ctx: Context, apply: Apply, type: MergeType): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet || !ctx.allowEdit) return;
    const ranges = (ctx.selections ?? []).map(({ row, column }): Rect => [row[0], column[0], row[1], column[1]]);
    if (type !== 'merge-cancel' && !disjoint(ranges)) {
        ctx.warning = OVERLAP_REFUSAL;
        return;
    }
    if (
        type !== 'merge-cancel' &&
        ranges.some((range) => sheet.mergesIn(range).some((merge) => !within(merge, range)))
    ) {
        ctx.warning = CUT_REFUSAL;
        return;
    }
    const held = [...sheet.records('merge')].filter(([, { rect }]) => ranges.some((range) => meets(range, rect)));
    if (type === 'merge-cancel' || held.length > 0) {
        if (held.length > 0) apply(held.map(([id]) => ({ kind: 'record', sheet: sheet.id, type: 'merge', id })));
        return;
    }
    const formats: FormatOp[] = [];
    const ops: Op[] = [];
    const finder = sheetFinder(ctx.book.sheets().map(({ id, fields }) => ({ id, name: fields.name })));
    for (const [top, left, bottom, right] of ranges) {
        const blocks: Rect[] = [];
        if (type === 'merge-all') blocks.push([top, left, bottom, right]);
        else if (type === 'merge-vertical') for (let c = left; c <= right; c += 1) blocks.push([top, c, bottom, c]);
        else for (let r = top; r <= bottom; r += 1) blocks.push([r, left, r, right]);
        for (const block of blocks) {
            const [row, column] = block;
            if (row === block[2] && column === block[3]) continue;
            const corner = sheet.look(row, column);
            const covered = outsideOf(block, [row, column, row, column]);
            formats.push({
                kind: 'format',
                sheet: sheet.id,
                ranges: covered,
                set: omit(corner, BORDER_KEYS),
                clear: LOOK_KEYS.filter(
                    (key) => corner[key] === undefined && !BORDER_KEYS.some((side) => side === key),
                ),
            });
            ops.push(...mergeOps(sheet, crypto.randomUUID(), block));
            let first: { r: number; c: number } | undefined;
            for (const at of sheet.values(block)) {
                if (!first || at.r < first.r || (at.r === first.r && at.c < first.c)) first = at;
            }
            if (!first || (first.r === row && first.c === column)) continue;
            // A formula keeps the cells it names, so it is stored again from its new place.
            const { f: _stored, ...kept } = sheet.content(first.r, first.c) ?? {};
            const content: InputContent = kept;
            const typed = sheet.formula(first.r, first.c);
            const text = typed === null ? undefined : storedText(typed, row, column, finder);
            if (typeof text === 'object') continue;
            if (text !== undefined) content.f = 0;
            ops.push({
                kind: 'input',
                sheet: sheet.id,
                ...(text && { texts: [text] }),
                cells: [[row, column, content]],
            });
        }
    }
    if (ops.length > 0) apply([...formats, ...ops]);
}

// Saves the link of a cell, blue and underlined. Text that differs from what the cell holds replaces its value, its
// formula and a rich cell's runs, as in Excel; the text the dialog showed, left as it was, keeps the cell.
export function saveLink(
    ctx: Context,
    apply: Apply,
    target: { sheetId: string; r: number; c: number },
    text: string,
    type: CellLinkType,
    address: string,
): void {
    const sheet = ctx.book.sheet(target.sheetId);
    const trimmed = type === 'webpage' ? address.trim() : address;
    if (!sheet || !ctx.allowEdit || !trimmed) return;
    const { r, c } = target;
    const link = { type, address: trimmed };
    const shown = text || trimmed;
    const look = { fc: LINK_COLOR, un: 1 } as const;
    const retyped = shown !== scalarText(sheet, r, c);
    const ops: Op[] = [
        { kind: 'format', sheet: sheet.id, ranges: [[r, c, r, c]], set: retyped ? look : { ...look, link } },
    ];
    if (retyped) ops.push({ kind: 'input', sheet: sheet.id, cells: [[r, c, { v: shown, link }]] });
    if (apply(ops)) ctx.linkCard = undefined;
}

// Takes the link off a cell with the blue and the underline it wore.
export function removeLink(ctx: Context, apply: Apply, target: { sheetId: string; r: number; c: number }): void {
    const { sheetId, r, c } = target;
    if (!ctx.allowEdit || !ctx.book.sheet(sheetId)) return;
    if (apply([{ kind: 'format', sheet: sheetId, ranges: [[r, c, r, c]], clear: ['link', 'fc', 'un'] }])) {
        ctx.linkCard = undefined;
    }
}

// While the cell editor is open on text, and not on a formula, a text style goes to the characters it selects.
function editsText(ctx: Context, input: HTMLDivElement): boolean {
    return ctx.editingCellPosition.length > 0 && !input.innerText.startsWith('=');
}

// The selected ranges, a whole row or column to the grid's end, as Excel formats one.
function selected(ctx: Context): Rect[] {
    return (ctx.selections ?? []).map(({ row, column, row_select, column_select }) => [
        row[0],
        column[0],
        column_select ? GRID_ROWS - 1 : row[1],
        row_select ? GRID_COLUMNS - 1 : column[1],
    ]);
}

// The cells of the rectangles a format writes: each cell once, and none on a row the filter leaves out.
function landed(sheet: Sheet, rects: readonly Rect[]): Rect[] {
    const once: Rect[] = [];
    for (const rect of rects) {
        let pieces = [rect];
        for (const earlier of once) pieces = pieces.flatMap((piece) => outsideOf(piece, earlier));
        once.push(...pieces);
    }
    const out = filteredRows(sheet);
    return once.flatMap(([top, left, bottom, right]) =>
        runsOutside(top, bottom, out).map(([first, last]): Rect => [first, left, last, right]),
    );
}

// The sides each border layout draws over a range, each with the cells that take it.
function borderLayout(type: BorderType, [top, left, bottom, right]: Rect): [BorderKey, Rect][] {
    const all: Rect = [top, left, bottom, right];
    const sides: Record<BorderType, [BorderKey, Rect][]> = {
        'border-all': [
            ['bdt', all],
            ['bdb', all],
            ['bdl', all],
            ['bdr', all],
        ],
        'border-none': BORDER_LOOK_KEYS.map(([, key]): [BorderKey, Rect] => [key, all]),
        'border-slash': [['bdd', all]],
        'border-outside': [
            ['bdt', [top, left, top, right]],
            ['bdb', [bottom, left, bottom, right]],
            ['bdl', [top, left, bottom, left]],
            ['bdr', [top, right, bottom, right]],
        ],
        // An inner edge is drawn once, as the top or left side of the cell below or right of it.
        'border-inside': [
            ['bdt', [top + 1, left, bottom, right]],
            ['bdl', [top, left + 1, bottom, right]],
        ],
        // The first row takes the edge below it and the last the edge above, so a single row still gets one.
        'border-horizontal': [
            ['bdt', [top + 1, left, bottom, right]],
            ['bdb', [top, left, Math.max(top, bottom - 1), right]],
        ],
        'border-vertical': [
            ['bdl', [top, left + 1, bottom, right]],
            ['bdr', [top, left, bottom, Math.max(left, right - 1)]],
        ],
        'border-left': [['bdl', [top, left, bottom, left]]],
        'border-right': [['bdr', [top, right, bottom, right]]],
        'border-top': [['bdt', [top, left, top, right]]],
        'border-bottom': [['bdb', [bottom, left, bottom, right]]],
    };
    return sides[type].filter(([, rect]) => rect[0] <= rect[2] && rect[1] <= rect[3]);
}

// The fits of the rows whose cells a font size or a wrap changes, each cell measured in the look and the runs the
// format leaves it in, as formats of rows grouped by the height they take.
function rowFits(
    ctx: Context,
    sheet: Sheet,
    ranges: readonly Rect[],
    look: CellAttrs,
    runKeys: readonly (keyof RunStyle)[],
): FormatOp[] {
    const written = new Map<number, [number, CellTextParts][]>();
    for (const rect of ranges) {
        for (const { r, c } of sheet.values(rect)) {
            const worn = omitBy({ ...sheet.look(r, c), ...look }, (value) => value === undefined);
            const parts = textPartsAt(sheet, r, c, worn);
            const runs = sheet.content(r, c)?.s;
            if (runs) parts.runs = restyled(runs, runKeys, look);
            listed(written, r).push([c, parts]);
        }
    }
    // By the size each sets, 0 for the default.
    const fits = new Map<number, NonNullable<ReturnType<typeof rowFit>>>();
    for (const row of [...written.keys()].sort((a, b) => a - b)) {
        const fit = rowFit(ctx, sheet, row, listed(written, row));
        if (!fit) continue;
        const same = fits.get(fit.set?.size ?? 0);
        const end = same?.spans.at(-1);
        if (!same) fits.set(fit.set?.size ?? 0, fit);
        else if (end && end[1] + 1 === row) same.spans[same.spans.length - 1] = [end[0], row];
        else same.spans.push([row, row]);
    }
    return [...fits.values()];
}

// The list a map holds under a key, made empty the first time.
function listed<K, T>(map: Map<K, T[]>, key: K): T[] {
    let list = map.get(key);
    if (!list) {
        list = [];
        map.set(key, list);
    }
    return list;
}
