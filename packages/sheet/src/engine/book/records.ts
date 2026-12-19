// The records of the workbook model, such as merges, filters, comments and the rules over ranges, and each sheet's
// fields. An id names one record of its type in the whole book, so one store keeps every record beside its sheet, and
// per sheet its records by type and where they lie. A record is a frozen object a change replaces. It works out where
// records go when lines are inserted or deleted or a block moves, with the record ops undo puts after the inverse
// edit; the workbook's appliers call it, and it checks and plans first and writes only once nothing can refuse.

import type { Move } from '@workspace/formula';
import { firstPushed, transformMove } from '@workspace/formula/text';
import { exceedsChartSpecBytes } from '@workspace/lib/charts';
import { compareRules, MAX_RULE_RANGES, rangesAfter } from '@workspace/lib/sheets';
import { MAX_ID_LENGTH } from '@workspace/lib/sheets/limits';
import type {
    FieldsOf,
    MoveOp,
    RecordOp,
    Records,
    RecordType,
    Rect,
    SheetContent,
    SheetFields,
    SheetRef,
    ValidationRecord,
} from '@workspace/lib/sheets/ops';
import { intersect, outsideOf, sameRect, within } from '@workspace/lib/sheets/rect';
import { mapChartRefs } from '../chart-data';
import type { LineMap } from './record-lines';
import {
    chartAfter,
    commentAfter,
    filterAfter,
    filterColumnAfter,
    formulaThrough,
    lineSpan,
    listSource,
    mergeAfter,
    namesSheet,
    ruleAfter,
    sheetAfter,
    validationAfter,
    withSource,
} from './record-lines';
import { RectIndex } from './rect-index';

type Kind = Exclude<RecordType, 'sheet'>;
type ChangedKind = Exclude<Kind, 'conditionalFormat'>;
export type RuleKind = 'conditionalFormat' | 'validation';
type Cell = readonly [row: number, column: number];
// A cell a rule's formula is read at, on its sheet.
type Host = readonly [sheet: string, row: number, column: number];
// A line edit or a move worked out: the record ops that undo applies after the inverse edit, in an order that
// applies, and the writes, which cannot fail.
type Planned = { readonly restore: readonly RecordOp[]; readonly commit: () => void };
// A move as its rules plan it: the op, where the block lands and the plan so far.
type CutPlan = {
    readonly op: MoveOp;
    readonly target: Rect;
    readonly writes: (() => void)[];
    readonly restore: RecordOp[];
};

// Every record type of a sheet once: the mapped type fails the build on a type left out.
const KIND: { readonly [T in Kind]: T } = {
    merge: 'merge',
    filter: 'filter',
    filterColumn: 'filterColumn',
    comment: 'comment',
    conditionalFormat: 'conditionalFormat',
    validation: 'validation',
    image: 'image',
    chart: 'chart',
};
const KINDS = Object.values(KIND);

type Held = {
    readonly sheet: string;
    fields: SheetFields;
    readonly stored: { readonly [T in Kind]: Map<string, Records[T]> };
    readonly places: { merge: RectIndex; comment: RectIndex; conditionalFormat: RectIndex; validation: RectIndex };
};

// The cells a record lies on, for the types a read finds by cell.
const RECTS: { readonly [T in Kind]?: (record: Records[T]) => readonly Rect[] } = {
    merge: ({ rect }) => [rect],
    comment: ({ row, column }) => [[row, column, row, column]],
    conditionalFormat: ({ ranges }) => ranges,
    validation: ({ ranges }) => ranges,
};

// The op type is a union over the record types, so an op of a type known only as a type parameter is made here: made
// whole or deleted, or with some of its fields set, which a rule never is.
type MadeBody<T extends Kind> =
    | { sheet: string; id: string; set: Records[T]; whole: 1 }
    | { sheet: string; id: string; set?: undefined };
type ChangeBody<T extends ChangedKind> = { sheet: string; id: string; set: FieldsOf<Records[T]> };
const MADE_OP: { readonly [T in Kind]: (body: MadeBody<T>) => RecordOp } = {
    merge: (body) => ({ kind: 'record', type: 'merge', ...body }),
    filter: (body) => ({ kind: 'record', type: 'filter', ...body }),
    filterColumn: (body) => ({ kind: 'record', type: 'filterColumn', ...body }),
    comment: (body) => ({ kind: 'record', type: 'comment', ...body }),
    conditionalFormat: (body) => ({ kind: 'record', type: 'conditionalFormat', ...body }),
    validation: (body) => ({ kind: 'record', type: 'validation', ...body }),
    image: (body) => ({ kind: 'record', type: 'image', ...body }),
    chart: (body) => ({ kind: 'record', type: 'chart', ...body }),
};
const CHANGE_OP: { readonly [T in ChangedKind]: (body: ChangeBody<T>) => RecordOp } = {
    merge: (body) => ({ kind: 'record', type: 'merge', ...body }),
    filter: (body) => ({ kind: 'record', type: 'filter', ...body }),
    filterColumn: (body) => ({ kind: 'record', type: 'filterColumn', ...body }),
    comment: (body) => ({ kind: 'record', type: 'comment', ...body }),
    validation: (body) => ({ kind: 'record', type: 'validation', ...body }),
    image: (body) => ({ kind: 'record', type: 'image', ...body }),
    chart: (body) => ({ kind: 'record', type: 'chart', ...body }),
};

export class BookRecords {
    private readonly sheets = new Map<string, Held>();
    // The sheet that holds each record, under its type and id.
    private readonly owner: { readonly [T in Kind]: Map<string, Held> } = {
        merge: new Map(),
        filter: new Map(),
        filterColumn: new Map(),
        comment: new Map(),
        conditionalFormat: new Map(),
        validation: new Map(),
        image: new Map(),
        chart: new Map(),
    };

    public add(sheet: string, fields: SheetFields, records: SheetContent['records']): void {
        const held: Held = {
            sheet,
            fields: Object.freeze(fields),
            stored: {
                merge: new Map(),
                filter: new Map(),
                filterColumn: new Map(),
                comment: new Map(),
                conditionalFormat: new Map(),
                validation: new Map(),
                image: new Map(),
                chart: new Map(),
            },
            places: {
                merge: new RectIndex(),
                comment: new RectIndex(),
                conditionalFormat: new RectIndex(),
                validation: new RectIndex(),
            },
        };
        this.sheets.set(sheet, held);
        for (const type of KINDS) {
            for (const [id, record] of Object.entries(records[type] ?? {})) this.replace(type, held, id, record);
        }
    }

    // A sheet's fields and records as another thread posted them whole, in place of the ones held. What the post
    // repeats stays the object held, as readers key what they derived from a record on it, such as a rule's answers.
    public wear(sheet: string, fields: SheetFields, records: SheetContent['records']): void {
        const held = this.sheets.get(sheet);
        if (!held) {
            this.add(sheet, fields, records);
            return;
        }
        if (!repeats(held.fields, fields)) held.fields = Object.freeze(fields);
        for (const type of KINDS) {
            const posted = records[type] ?? {};
            for (const id of held.stored[type].keys()) {
                if (!Object.hasOwn(posted, id)) this.replace(type, held, id, undefined);
            }
            for (const [id, record] of Object.entries(posted)) {
                if (!repeats(held.stored[type].get(id), record)) this.replace(type, held, id, record);
            }
        }
    }

    public remove(sheet: string): void {
        const { stored } = this.held(sheet);
        for (const type of KINDS) for (const id of stored[type].keys()) this.owner[type].delete(id);
        this.sheets.delete(sheet);
    }

    public fields(sheet: string): SheetFields {
        return this.held(sheet).fields;
    }

    // Whether a sheet other than these is shown: a book keeps one that is.
    public shownBeside(gone: ReadonlySet<string>): boolean {
        for (const held of this.sheets.values()) if (!gone.has(held.sheet) && !held.fields.hide) return true;
        return false;
    }

    public records<T extends Kind>(sheet: string, type: T): ReadonlyMap<string, Records[T]> {
        return this.held(sheet).stored[type];
    }

    // Whether the book holds a record of one of the types of `records` under one of its ids.
    public inUse(records: SheetContent['records']): boolean {
        return KINDS.some((type) => Object.keys(records[type] ?? {}).some((id) => this.owner[type].has(id)));
    }

    // A sheet's records as a snapshot holds them: by type and by id in order, a type with no record left out.
    public content(sheet: string): SheetContent['records'] {
        const listed = <R>(records: ReadonlyMap<string, R>) =>
            Object.fromEntries([...records].sort(([a], [b]) => byId(a, b)));
        const { stored } = this.held(sheet);
        const { merge, filter, filterColumn, comment, conditionalFormat, validation, image, chart } = stored;
        const content: SheetContent['records'] = {
            merge: listed(merge),
            filter: listed(filter),
            filterColumn: listed(filterColumn),
            comment: listed(comment),
            conditionalFormat: listed(conditionalFormat),
            validation: listed(validation),
            image: listed(image),
            chart: listed(chart),
        } satisfies Required<SheetContent['records']>;
        for (const type of KINDS) if (stored[type].size === 0) delete content[type];
        return content;
    }

    // What the limit on records counts: the most records of one type on one sheet.
    public weight(): number {
        let most = 0;
        for (const { stored } of this.sheets.values())
            for (const type of KINDS) most = Math.max(most, stored[type].size);
        return most;
    }

    public merge(sheet: string, row: number, column: number): Rect | undefined {
        return this.held(sheet).places.merge.meeting([row, column, row, column])[0]?.[1];
    }

    public touchesMerge(sheet: string, rect: Rect): boolean {
        return this.held(sheet).places.merge.meeting(rect).length > 0;
    }

    public mergesIn(sheet: string, rect: Rect): readonly Rect[] {
        const merges = this.held(sheet)
            .places.merge.meeting(rect)
            .map(([, merge]) => merge);
        return merges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    }

    // Where two rules cover a cell, the last in order has it.
    public validation(sheet: string, row: number, column: number): ValidationRecord | undefined {
        const { stored, places } = this.held(sheet);
        let last: [string, ValidationRecord] | undefined;
        for (const [id] of places.validation.meeting([row, column, row, column])) {
            const rule = stored.validation.get(id);
            if (rule && (!last || compareRules(rule.order, id, last[1].order, last[0]) > 0)) last = [id, rule];
        }
        return last?.[1];
    }

    // The rules with a range in the rectangle, in rule order, each with those ranges: what a paint of a screen reads.
    public rulesIn<T extends RuleKind>(
        sheet: string,
        type: T,
        rect: Rect,
    ): { id: string; rule: Records[T]; ranges: Rect[] }[] {
        const { stored, places } = this.held(sheet);
        const found = [...Map.groupBy(places[type].meeting(rect), ([id]) => id)].flatMap(([id, pairs]) => {
            const rule = stored[type].get(id);
            return rule ? [{ id, rule, ranges: pairs.map(([, range]) => range) }] : [];
        });
        return found.sort((a, b) => compareRules(a.rule.order, a.id, b.rule.order, b.id));
    }

    public comments(sheet: string, row: number, column: number): readonly string[] {
        const found = this.held(sheet).places.comment.meeting([row, column, row, column]);
        return found.map(([id]) => id).sort(byId);
    }

    // The comments on the rectangle's cells, by row, then column, then id.
    public commentsIn(sheet: string, rect: Rect): { id: string; row: number; column: number }[] {
        const found = this.held(sheet)
            .places.comment.meeting(rect)
            .map(([id, [row, column]]) => ({ id, row, column }));
        return found.sort((a, b) => a.row - b.row || a.column - b.column || byId(a.id, b.id));
    }

    // Whole makes or replaces a record, a `set` alone changes the fields it names, null clearing one, and no `set`
    // deletes. A write that is skipped, such as a change of a record that is gone, returns no inverse.
    public write(op: RecordOp): RecordOp[] | 'id-in-use' | 'merge-overlap' | 'key-too-long' {
        const held = this.held(op.sheet);
        if (op.type === 'sheet') {
            const before = fieldsBefore(held.fields, op.set);
            held.fields = Object.freeze(withFields(held.fields, op.set));
            return Object.keys(before).length > 0
                ? [{ kind: 'record', sheet: op.sheet, type: 'sheet', id: op.id, set: before }]
                : [];
        }
        // A record another sheet holds is not this sheet's to change or delete, nor its id this sheet's to make.
        const at = this.owner[op.type].get(op.id);
        if (at && at !== held) return op.whole ? 'id-in-use' : [];
        const { stored } = held;
        if (op.whole) {
            switch (op.type) {
                case 'merge':
                    if (overlaps(held, op.id, op.set.rect)) return 'merge-overlap';
                    return this.swap(held, 'merge', op.id, op.set);
                case 'filter': {
                    const restore = [...stored.filter.keys()].flatMap((id) => this.removeFilter(held, id));
                    this.replace('filter', held, op.id, op.set);
                    return restore.length > 0 ? restore : [MADE_OP.filter({ sheet: op.sheet, id: op.id })];
                }
                case 'filterColumn': {
                    const { filter, column } = op.set;
                    if (!stored.filter.has(filter)) return [];
                    // A column holds one record: two tabs that filter it at once end with the one the log has last.
                    const others = [...stored.filterColumn].filter(
                        ([id, record]) => id !== op.id && record.filter === filter && record.column === column,
                    );
                    const restore = others.flatMap(([id]) => this.swap(held, 'filterColumn', id));
                    return [...this.swap(held, 'filterColumn', op.id, op.set), ...restore];
                }
                default:
                    return this.swap(held, op.type, op.id, op.set);
            }
        }
        if (!op.set) return op.type === 'filter' ? this.removeFilter(held, op.id) : this.swap(held, op.type, op.id);
        if (op.type === 'merge') {
            const old = stored.merge.get(op.id);
            if (old && overlaps(held, op.id, op.set.rect ?? old.rect)) return 'merge-overlap';
        }
        if (op.type === 'filterColumn') {
            const old = stored.filterColumn.get(op.id);
            if (old && !stored.filter.has(op.set.filter ?? old.filter)) return [];
        }
        if (op.type === 'chart') {
            const old = stored.chart.get(op.id);
            if (old && exceedsChartSpecBytes(withFields(old, op.set))) return 'key-too-long';
        }
        return this.change(held, op.type, op.id, op.set);
    }

    // Whether the insert would push a record off the grid's end: a comment or a merge on a pushed line, or a range
    // that starts or ends on one. A range the op leaves on the last line is open and passes, as it would span by span.
    public wouldPush({ edit, rows, axis }: LineMap): boolean {
        const { stored } = this.held(edit.sheet);
        const last = axis.lines - 1;
        const pushed = firstPushed(axis);
        const spanPushed = (start: number, end: number) =>
            start >= pushed || (end >= pushed && !axis.before.includes(last - end));
        const rectPushed = (rect: Rect) => spanPushed(...lineSpan(rect, rows));
        for (const { rect } of stored.merge.values()) if (rect[rows ? 2 : 3] >= pushed) return true;
        for (const { row, column } of stored.comment.values()) if ((rows ? row : column) >= pushed) return true;
        for (const { rect } of stored.filter.values()) if (rectPushed(rect)) return true;
        for (const { column, rows: spans } of stored.filterColumn.values()) {
            if (rows ? spans.some(([start, end]) => spanPushed(start, end)) : column >= pushed) return true;
        }
        for (const { ranges } of [...stored.conditionalFormat.values(), ...stored.validation.values()]) {
            if (ranges.some(rectPushed)) return true;
        }
        return false;
    }

    // Lines inserted or deleted on one sheet: there every range, place and the frozen panes move; on every sheet, a
    // rule's formula, a drop-down's source and a chart's refs follow the lines they name.
    public planLines(map: LineMap): Planned | 'key-too-long' {
        const { edit } = map;
        const held = this.held(edit.sheet);
        const writes: (() => void)[] = [];
        const restore: RecordOp[] = [];
        // Undo puts back a record the inverse edit does not give back as it was.
        const settle = <T extends ChangedKind>(
            type: T,
            on: Held,
            id: string,
            old: Records[T],
            next: Records[T] | undefined,
            kept: boolean,
        ) => {
            if (next !== old) writes.push(() => this.replace(type, on, id, next));
            if (!kept || next === undefined) restore.push(restoreOp(type, on.sheet, id, old, next === undefined));
        };

        const [fields, kept] = map.through(() => sheetAfter(held.fields, map));
        if (fields !== held.fields) {
            writes.push(() => {
                held.fields = Object.freeze(withFields(held.fields, fields));
            });
        }
        if (!kept) {
            const { frozenRows, frozenColumns } = held.fields;
            const set = map.rows ? { frozenRows } : { frozenColumns };
            restore.push({ kind: 'record', sheet: edit.sheet, type: 'sheet', id: edit.sheet, set });
        }
        const { stored } = held;
        for (const [id, merge] of stored.merge) {
            settle('merge', held, id, merge, ...map.through(() => mergeAfter(merge, map)));
        }
        const removed = new Set<string>();
        for (const [id, filter] of stored.filter) {
            const [next, kept] = map.through(() => filterAfter(filter, map));
            if (!next) removed.add(id);
            settle('filter', held, id, filter, next, kept);
        }
        for (const [id, column] of stored.filterColumn) {
            if (removed.has(column.filter)) settle('filterColumn', held, id, column, undefined, true);
            else settle('filterColumn', held, id, column, ...map.through(() => filterColumnAfter(column, map)));
        }
        for (const [id, comment] of stored.comment) {
            settle('comment', held, id, comment, ...map.through(() => commentAfter(comment, map)));
        }
        for (const on of this.sheets.values()) {
            for (const [id, validation] of on.stored.validation) {
                settle(
                    'validation',
                    on,
                    id,
                    validation,
                    ...map.through(() => validationAfter(validation, map, on.sheet)),
                );
            }
            for (const [id, rule] of on.stored.conditionalFormat) {
                const [next, kept] = map.through(() => ruleAfter(rule, map, on.sheet));
                if (next === 'key-too-long') return next;
                if (next !== rule) writes.push(() => this.replace('conditionalFormat', on, id, next));
                // A rule changes only whole, so it comes back whole.
                if (!kept || next === undefined) restore.push(wholeOp('conditionalFormat', on.sheet, id, rule));
            }
            for (const [id, chart] of on.stored.chart) {
                const [next, kept] = map.through(() => chartAfter(chart, map));
                if (next !== chart && exceedsChartSpecBytes(next)) return 'key-too-long';
                settle('chart', on, id, chart, next, kept);
            }
        }
        return planned(restore, writes);
    }

    // A block moved on one sheet or to another: its comments, the merges, the chart refs and drop-down sources wholly
    // in it go along, and the cells of its rules. A merge or a comment it lands on goes, the cells it lands on leave
    // their rules, and a merge it cuts anywhere refuses.
    public planMove(op: MoveOp): Planned | 'merge-cut' | 'key-too-long' | 'too-many-records' {
        const from = this.held(op.sheet);
        const to = this.held(op.toSheet);
        const block = op.from;
        const [top, left] = block;
        const target = movedBy(op, block);
        const move = moveOf(op);
        const home = { sheet: op.toSheet, toSheet: op.sheet, toRow: top, toColumn: left };
        const reverse = moveOf({ ...op, ...home, from: target });
        const writes: (() => void)[] = [];
        const restore: RecordOp[] = [];

        const carried = new Map(from.places.merge.meeting(block));
        if ([...carried.values()].some((rect) => !within(rect, block))) return 'merge-cut';
        const comments = from.places.comment.meeting(block);
        const moving = new Set(comments.map(([id]) => id));
        const plan: CutPlan = { op, target, writes, restore };
        // A rule with its source as the move leaves it, and whether the move back gives the source back.
        const sourced = (rule: ValidationRecord): readonly [ValidationRecord, boolean] => {
            const source = listSource(rule.rule);
            if (!source) return [rule, true];
            const { moved, landed } = refMoved(op, source.sheet, source.rect);
            return [moved ? { ...rule, rule: withSource(rule.rule, moved) } : rule, !landed];
        };
        const rekey = (rule: Records['conditionalFormat'], [sheet, row, column]: Host, [back, r, c]: Host) =>
            formulaThrough(
                rule,
                (tree) => transformMove(tree, move, sheet, row, column).tree,
                (tree) => transformMove(tree, reverse, back, r, c).tree,
            );
        const formatsCut = this.planCut('conditionalFormat', plan, rekey);
        if (typeof formatsCut === 'string') return formatsCut;
        const validationsCut = this.planCut('validation', plan, sourced);
        if (typeof validationsCut === 'string') return validationsCut;
        // The sheet the block leaves plans first and the one it lands on next: a refusal's key is the first found.
        for (const on of new Set([from, to, ...this.sheets.values()])) {
            if (on === to) {
                // What lies under where the block lands goes, merges and comments alike, but for what the block brings.
                for (const [id, rect] of to.places.merge.meeting(target)) {
                    if (carried.has(id)) continue;
                    if (!within(rect, target)) return 'merge-cut';
                    restore.push(wholeOp('merge', op.toSheet, id, { rect }));
                    writes.push(() => this.replace('merge', to, id, undefined));
                }
                for (const [id, [row, column]] of to.places.comment.meeting(target)) {
                    if (moving.has(id)) continue;
                    restore.push(wholeOp('comment', op.toSheet, id, { row, column }));
                    writes.push(() => this.replace('comment', to, id, undefined));
                }
                for (const [id, rect] of carried)
                    writes.push(() => this.replace('merge', to, id, { rect: movedBy(op, rect) }));
                for (const [id, [row, column]] of comments) {
                    const [toRow, toColumn] = movedBy(op, [row, column, row, column]);
                    writes.push(() => this.replace('comment', to, id, { row: toRow, column: toColumn }));
                }
            }
            // A rule the block neither cuts nor lands on is read from the top left of its first range, which stays.
            for (const [id, rule] of on.stored.conditionalFormat) {
                // From a third sheet a formula reads the block's sheets only by their ids.
                const reads = on === from || on === to || namesSheet(rule, op.sheet) || namesSheet(rule, op.toSheet);
                if (formatsCut.has(id) || !reads) continue;
                const [[row, column]] = rule.ranges;
                const through = formulaThrough(
                    rule,
                    (tree) => transformMove(tree, move, on.sheet, row, column).tree,
                    (tree) => transformMove(tree, reverse, on.sheet, row, column).tree,
                );
                if (through === 'key-too-long') return through;
                const [formula, returned] = through;
                if (formula !== rule) writes.push(() => this.replace('conditionalFormat', on, id, formula));
                if (!returned) restore.push(wholeOp('conditionalFormat', on.sheet, id, rule));
            }
            for (const [id, validation] of on.stored.validation) {
                if (validationsCut.has(id)) continue;
                const [next, returned] = sourced(validation);
                if (next !== validation) writes.push(() => this.replace('validation', on, id, next));
                if (!returned) restore.push(restoreOp('validation', on.sheet, id, validation, false));
            }
            for (const [id, chart] of on.stored.chart) {
                let landed = false;
                const next = mapChartRefs(chart, (ref) => {
                    const range: Rect = [ref.row[0], ref.column[0], ref.row[1], ref.column[1]];
                    const { moved, landed: on } = refMoved(op, ref.sheetId, range);
                    landed ||= on;
                    if (!moved) return ref;
                    const [t, l, b, r] = moved.rect;
                    return { ...ref, sheetId: moved.sheet, row: [t, b], column: [l, r] };
                });
                if (next !== chart && exceedsChartSpecBytes(next)) return 'key-too-long';
                if (next !== chart) writes.push(() => this.replace('chart', on, id, next));
                if (landed) restore.push(restoreOp('chart', on.sheet, id, chart, false));
            }
        }
        return planned(restore, writes);
    }

    // The rules of a type a move cuts or lands on, in order of id so every reader mints alike, and their ids. A rule
    // keeps its cells outside the block and where it lands, and its cells in the block go along: on one sheet in the
    // rule itself, to another as the rule there when all go, else as a new rule under an id minted from its own. Each
    // comes back whole after the move back, which takes a new rule to the sheet the block left, where undo deletes it.
    private planCut<T extends RuleKind>(
        type: T,
        { op, target, writes, restore }: CutPlan,
        rekey: (rule: Records[T], host: Host, back: Host) => readonly [Records[T], boolean] | 'key-too-long',
    ): Set<string> | 'key-too-long' | 'too-many-records' {
        const from = this.held(op.sheet);
        const to = this.held(op.toSheet);
        const block = op.from;
        const [rowShift, columnShift] = shiftOf(op);
        const met = [...from.places[type].meeting(block), ...to.places[type].meeting(target)];
        const minted = new Set<string>();
        const cut = new Set<string>();
        for (const id of [...new Set(met.map(([id]) => id))].sort(byId)) {
            const on = this.owner[type].get(id);
            const rule = on?.stored[type].get(id);
            if (!on || !rule) continue;
            const goes = rule.ranges.flatMap((range): Rect[] => {
                const both = on === from && intersect(range, block);
                return both ? [movedBy(op, both)] : [];
            });
            const cleared = [...(on === from ? [block] : []), ...(on === to ? [target] : [])];
            const pieces: [Held, string, Rect[]][] = [];
            if (from === to) pieces.push([on, id, rangesAfter(rule.ranges, cleared, goes)]);
            else {
                const stays = rangesAfter(rule.ranges, cleared, []);
                const landed = rangesAfter([], [], goes);
                if (stays.length > 0 || landed.length === 0) pieces.push([on, id, stays]);
                if (landed.length > 0) pieces.push([to, stays.length > 0 ? this.minted(type, id, minted) : id, landed]);
            }
            cut.add(id);
            // A rule the block takes along whole, which the move back brings home as it was, needs no restore.
            let home = on === from && rule.ranges.every((range) => within(range, block)) && pieces.length === 1;
            for (const [held, piece, ranges] of pieces) {
                if (ranges.length > MAX_RULE_RANGES) return 'too-many-records';
                if (piece !== id) restore.push(MADE_OP[type]({ sheet: op.sheet, id: piece }));
                let record: Records[T] | undefined;
                if (ranges.length > 0) {
                    // Its formula is read at a cell the move leaves in place, so the cells that stay read as they did;
                    // a piece that all moved is read where its first cell was.
                    const [stays] = held === to ? ranges.flatMap((range) => outsideOf(range, target)) : ranges;
                    const [row, column] = stays ?? ranges[0];
                    const host: Cell = stays ? [row, column] : [row - rowShift, column - columnShift];
                    const keyed = rekey({ ...rule, ranges }, [on.sheet, ...host], [held.sheet, row, column]);
                    if (keyed === 'key-too-long') return keyed;
                    record = keyed[0];
                    home &&=
                        keyed[1] &&
                        ranges.length === goes.length &&
                        ranges.every((range, at) => sameRect(range, goes[at]));
                }
                writes.push(() => this.replace(type, held, piece, record));
            }
            if (!home) restore.push(wholeOp(type, on.sheet, id, rule));
        }
        return cut;
    }

    // The id of the cells of rule `id` a move takes to another sheet, the same on every reader: the rule's own, cut
    // short so it fits, with the first count no record of the type holds.
    private minted(type: RuleKind, id: string, taken: Set<string>): string {
        const stem = id.slice(0, MAX_ID_LENGTH - 9);
        for (let n = 1; ; n += 1) {
            const next = `${stem}.${n}`;
            if (!this.owner[type].has(next) && !taken.has(next)) {
                taken.add(next);
                return next;
            }
        }
    }

    private held(sheet: string): Held {
        const held = this.sheets.get(sheet);
        if (!held) throw new Error(`No sheet ${sheet}`);
        return held;
    }

    // The filter of this id and its columns go, and come back in that order.
    private removeFilter(held: Held, id: string): RecordOp[] {
        const restore = this.swap(held, 'filter', id);
        if (restore.length === 0) return restore;
        for (const [columnId, column] of held.stored.filterColumn) {
            if (column.filter === id) restore.push(...this.swap(held, 'filterColumn', columnId));
        }
        return inOrder(restore);
    }

    // Puts a record in place of the one under its id, none deleting it, and returns the op that puts the old one back.
    private swap<T extends Kind>(held: Held, type: T, id: string, record?: Records[T]): RecordOp[] {
        const old = held.stored[type].get(id);
        if (old === undefined && record === undefined) return [];
        this.replace(type, held, id, record);
        return [old === undefined ? MADE_OP[type]({ sheet: held.sheet, id }) : wholeOp(type, held.sheet, id, old)];
    }

    private change<T extends ChangedKind>(held: Held, type: T, id: string, set: FieldsOf<Records[T]>): RecordOp[] {
        const old = held.stored[type].get(id);
        if (old === undefined) return [];
        const before = fieldsBefore(old, set);
        this.replace(type, held, id, withFields(old, set));
        return Object.keys(before).length > 0 ? [CHANGE_OP[type]({ sheet: held.sheet, id, set: before })] : [];
    }

    // Every write lands here, which keeps the sheet of each record and the indexes of where they lie in step. A
    // record written to another sheet than the one that holds it, as a move carries it, leaves that one.
    private replace<T extends Kind>(type: T, held: Held, id: string, record: Records[T] | undefined): void {
        const was = this.owner[type].get(id);
        if (was && was !== held) this.replace(type, was, id, undefined);
        const old = held.stored[type].get(id);
        if (record === undefined) {
            held.stored[type].delete(id);
            this.owner[type].delete(id);
        } else {
            Object.freeze(record);
            held.stored[type].set(id, record);
            if (was !== held) this.owner[type].set(id, held);
        }
        const places: { readonly [K in Kind]?: RectIndex } = held.places;
        places[type]?.set(id, old && RECTS[type]?.(old), record && RECTS[type]?.(record));
    }
}

function planned(restore: RecordOp[], writes: readonly (() => void)[]): Planned {
    return {
        restore: inOrder(restore),
        commit: () => {
            for (const write of writes) write();
        },
    };
}

// Whether what a post brings reads as what is held: objects, arrays and scalars, as a record and a sheet's fields are.
function repeats(held: unknown, posted: unknown): boolean {
    if (held === posted) return true;
    if (typeof held !== 'object' || typeof posted !== 'object' || held === null || posted === null) return false;
    if (Array.isArray(held)) {
        return Array.isArray(posted) && held.length === posted.length && held.every((at, i) => repeats(at, posted[i]));
    }
    const keys = Object.keys(held);
    if (keys.length !== Object.keys(posted).length) return false;
    return keys.every((key) => repeats(Reflect.get(held, key), Reflect.get(posted, key)));
}

function overlaps(held: Held, id: string, rect: Rect): boolean {
    return held.places.merge.meeting(rect).some(([other]) => other !== id);
}

function wholeOp<T extends Kind>(type: T, sheet: string, id: string, record: Records[T]): RecordOp {
    return MADE_OP[type]({ sheet, id, set: record, whole: 1 });
}

// A record that is gone comes back whole; one that is there has every field set back, since a whole make of a
// filter would take its columns.
function restoreOp<T extends ChangedKind>(
    type: T,
    sheet: string,
    id: string,
    old: Records[T],
    gone: boolean,
): RecordOp {
    return gone ? wholeOp(type, sheet, id, old) : CHANGE_OP[type]({ sheet, id, set: old });
}

// Cells on `sheet` that a chart, a drop-down or a link names, through a move: wholly in its block they go along, to
// another sheet too, and stay otherwise. Cells the block lands on stay, and as the move back would take them, undo
// puts back what names them.
export function refMoved(op: MoveOp, sheet: string, rect: Rect): { moved: SheetRef | null; landed: boolean } {
    if (sheet === op.sheet && within(rect, op.from))
        return { moved: { sheet: op.toSheet, rect: movedBy(op, rect) }, landed: false };
    return { moved: null, landed: sheet === op.toSheet && within(rect, movedBy(op, op.from)) };
}

// How far the op moves its block, in rows and in columns.
export function shiftOf({ from: [top, left], toRow, toColumn }: MoveOp): readonly [rows: number, columns: number] {
    return [toRow - top, toColumn - left];
}

// Where a rectangle of the op's block lands.
export function movedBy(op: MoveOp, [t, l, b, r]: Rect): Rect {
    const [rows, columns] = shiftOf(op);
    return [t + rows, l + columns, b + rows, r + columns];
}

// The engine's move of the op's block.
export function moveOf({ sheet, from: [top, left, bottom, right], toSheet, toRow, toColumn }: MoveOp): Move {
    const rows = bottom - top + 1;
    return { fromSheet: sheet, row: top, column: left, rows, columns: right - left + 1, toSheet, toRow, toColumn };
}

// The ops in the one order every reader lists them, whatever order its records were made in: the sheet's own fields
// first, then by type, a filter before its columns, then by id.
function inOrder(ops: RecordOp[]): RecordOp[] {
    const rank = (op: RecordOp) => (op.type === 'sheet' ? -1 : KINDS.indexOf(op.type));
    return ops.sort((a, b) => rank(a) - rank(b) || byId(a.id, b.id));
}

// Ids by their code units, the one order every reader lists records in.
function byId(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

function withFields<R extends object>(record: R, set: FieldsOf<R>): R {
    const next = { ...record };
    for (const key in set) {
        const value = set[key];
        if (value === null) delete next[key];
        else if (value !== undefined) next[key] = value;
    }
    return next;
}

// The old value of every field `set` changes, null where there was none.
function fieldsBefore<R extends object>(record: R, set: FieldsOf<R>): FieldsOf<R> {
    const before: FieldsOf<R> = {};
    for (const key in set) if (set[key] !== record[key]) before[key] = record[key] ?? null;
    return before;
}
