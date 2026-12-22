// Where the fields of a sheet's records go when rows or columns are inserted or deleted, such as a merge, which moves
// as its lines do, a filter that reaches the last line, which keeps reaching it, or a drop-down's source or a cell's
// link, which follow the lines they name. Callers such as the record store and `shiftOps` plan with it, so a record
// and an op that names it land in one place. One edit lists many spans of lines, and a field goes through all at once.

import type { Edit, FormulaNode, SheetEdit } from '@workspace/formula/text';
import {
    GONE,
    keptFrom,
    keptSpans,
    mapIndex,
    mapSpan,
    parseStored,
    sheetEdit,
    storedKey,
    transformLines,
} from '@workspace/formula/text';
import type {
    CommentRecord,
    ConditionalFormatRecord,
    FieldsOf,
    FilterColumnRecord,
    FilterRecord,
    LinesOp,
    MergeRecord,
    Rect,
    SheetFields,
    SheetRef,
    Span,
    ValidationRecord,
} from '@workspace/lib/sheets/ops';
import { sameRect } from '@workspace/lib/sheets/rect';
import type { CellLink, DataValidationRule } from '@workspace/lib/sheets/types';
import { stopValue, withStopValue } from '@workspace/lib/sheets/types';
import { mapChartRefs } from '../chart-data';

// How a span meets the grid's end under a line edit: a merge's end moves as a line does, a filter's end on the last
// line stays there, and a rule's or a chart's range over the whole axis, Excel's `A:A`, also stays whole.
type Reach = 'closed' | 'open' | 'whole';

// One line edit, all its spans at once, as the fields of records go through it. An op makes one and every part reads it.
export class LineMap {
    public readonly rows: boolean;
    // The edit and the one that undoes it, as a formula's transform takes them.
    public readonly forward: SheetEdit;
    private readonly back: SheetEdit;
    public readonly axis: Edit;
    private readonly inverse: Edit;
    // Whether the inverse edit gives back every line, span and formula mapped in the current `through`.
    private kept = true;

    public constructor(public readonly edit: LinesOp) {
        this.rows = edit.rows;
        this.forward = sheetEdit(edit);
        this.back = sheetEdit({ ...edit, insert: !edit.insert });
        this.axis = this.forward.axis;
        this.inverse = this.back.axis;
    }

    // What a rule makes of a record, and whether the inverse edit gives back all it mapped: a record that only
    // shifted needs no op to put it back.
    public through<R>(rule: () => R): readonly [after: R, kept: boolean] {
        this.kept = true;
        const after = rule();
        return [after, this.kept];
    }

    // Whether the edit takes a line away.
    public gone(index: number): boolean {
        return mapIndex(this.axis, index) === GONE;
    }

    public line(index: number): number {
        const after = mapIndex(this.axis, index);
        if (after === GONE || mapIndex(this.inverse, after) !== index) this.kept = false;
        return after;
    }

    public span(start: number, end: number, reach: Reach): Span | null {
        const after = spanAfter(this.axis, start, end, reach);
        const back = after && spanAfter(this.inverse, after[0], after[1], reach);
        if (!back || back[0] !== start || back[1] !== end) this.kept = false;
        return after;
    }

    public rect(rect: Rect, reach: Reach): Rect | null {
        const [top, left, bottom, right] = rect;
        const after = this.span(...lineSpan(rect, this.rows), reach);
        return after && (this.rows ? [after[0], left, after[1], right] : [top, after[0], bottom, after[1]]);
    }

    // The ranges of a rule that are left: the list itself when no range moves.
    public ranges(list: Rect[]): Rect[] {
        const next = list.flatMap((range) => {
            const after = this.rect(range, 'whole');
            return after ? [sameRect(after, range) ? range : after] : [];
        });
        return next.length === list.length && next.every((range, i) => range === list[i]) ? list : next;
    }

    // An insert before the last frozen line freezes the new lines too, up to the grid's end; a delete takes the
    // frozen lines it deletes.
    public frozen(count: number): number {
        const after = frozenAfter(this.axis, count);
        if (frozenAfter(this.inverse, after) !== count) this.kept = false;
        return after;
    }

    // A rule's formulas through the edit, read at `host`: the inverse edit, read at their new host, must give the old
    // keys back. `rule` holds its ranges as the edit leaves them.
    public formula(
        rule: ConditionalFormatRecord,
        sheet: string,
        host: number,
    ): ConditionalFormatRecord | 'key-too-long' {
        if (sheet !== this.edit.sheet && !namesSheet(rule, this.edit.sheet)) return rule;
        const backHost = lineSpan(rule.ranges[0], this.rows)[0];
        const through = formulaThrough(
            rule,
            (tree) => transformLines(tree, this.forward, sheet, host).tree,
            (tree) => transformLines(tree, this.back, sheet, backHost).tree,
        );
        if (through === 'key-too-long') return through;
        if (!through[1]) this.kept = false;
        return through[0];
    }
}

// Each rule below returns the fields it was given when none of them moves, and nothing when the record is gone.

export function sheetAfter(fields: FieldsOf<SheetFields>, map: LineMap): FieldsOf<SheetFields> {
    const frozen = map.rows ? fields.frozenRows : fields.frozenColumns;
    if (typeof frozen !== 'number') return fields;
    const after = map.frozen(frozen);
    if (after === frozen) return fields;
    return map.rows ? { ...fields, frozenRows: after || null } : { ...fields, frozenColumns: after || null };
}

export function mergeAfter<R extends FieldsOf<MergeRecord>>(fields: R, map: LineMap): R | undefined {
    const { rect } = fields;
    if (!rect) return fields;
    const after = map.rect(rect, 'closed');
    // A merge the edit cuts to one cell is a merge no more, as in Excel.
    const single =
        after && after[0] === after[2] && after[1] === after[3] && (rect[0] !== rect[2] || rect[1] !== rect[3]);
    if (!after || single) return undefined;
    return sameRect(after, rect) ? fields : { ...fields, rect: after };
}

export function filterAfter<R extends FieldsOf<FilterRecord>>(fields: R, map: LineMap): R | undefined {
    const { rect } = fields;
    if (!rect) return fields;
    // The header row holds the filter's buttons, so a delete of it removes the filter.
    const after = map.rows && !map.edit.insert && map.gone(rect[0]) ? null : map.rect(rect, 'open');
    if (!after) return undefined;
    return sameRect(after, rect) ? fields : { ...fields, rect: after };
}

export function filterColumnAfter<R extends FieldsOf<FilterColumnRecord>>(fields: R, map: LineMap): R | undefined {
    const { column, rows } = fields;
    if (!map.rows) {
        if (typeof column !== 'number') return fields;
        const after = map.line(column);
        if (after === GONE) return undefined;
        return after === column ? fields : { ...fields, column: after };
    }
    if (!rows) return fields;
    const spans = rows.flatMap(([start, end]) => {
        const after = map.span(start, end, 'open');
        return after ? [after] : [];
    });
    const unmoved = spans.length === rows.length && spans.every((s, i) => s[0] === rows[i][0] && s[1] === rows[i][1]);
    return unmoved ? fields : { ...fields, rows: spans };
}

export function commentAfter<R extends FieldsOf<CommentRecord>>(fields: R, map: LineMap): R | undefined {
    const place = map.rows ? fields.row : fields.column;
    if (typeof place !== 'number') return fields;
    const after = map.line(place);
    if (after === GONE) return undefined;
    if (after === place) return fields;
    return map.rows ? { ...fields, row: after } : { ...fields, column: after };
}

// A validation rule of `sheet`, whose ranges move when its sheet is edited and whose source follows the lines it names
// on any sheet.
export function validationAfter<R extends FieldsOf<ValidationRecord>>(
    fields: R,
    map: LineMap,
    sheet: string,
): R | undefined {
    const { ranges, rule } = fields;
    let next = fields;
    if (ranges && sheet === map.edit.sheet) {
        const after = map.ranges(ranges);
        if (after.length === 0) return undefined;
        if (after !== ranges) next = { ...next, ranges: after };
    }
    const source = rule && listSource(rule);
    if (!rule || !source) return next;
    const rect = refAfter(source.sheet, source.rect, map);
    if (rect === source.rect) return next;
    return { ...next, rule: withSource(rule, rect && { sheet: source.sheet, rect }) };
}

// The cells a list rule reads its options from, none for typed options or a source whose cells are gone.
export function listSource(rule: DataValidationRule): SheetRef | null {
    return 'source' in rule ? rule.source : null;
}

export function withSource(rule: DataValidationRule, source: SheetRef | null): DataValidationRule {
    return 'source' in rule ? { ...rule, source } : rule;
}

// A cell's link through the edit: a link to a range follows the lines it names on any sheet, as a drop-down's source
// does, and goes once the edit takes all its cells, as a link has no word for none.
export function linkAfter(link: CellLink, map: LineMap): CellLink | undefined {
    if (link.type !== 'range') return link;
    const { sheet, rect } = link.ref;
    const after = refAfter(sheet, rect, map);
    if (after === rect) return link;
    return after ? { type: 'range', ref: { sheet, rect: after } } : undefined;
}

// A rule of `sheet`, whose ranges move when its sheet is edited and whose formulas follow the lines they name on any
// sheet. A formula is read at the top-left of the first range the edit leaves, on its first line that stays.
export function ruleAfter(
    rule: ConditionalFormatRecord,
    map: LineMap,
    sheet: string,
): ConditionalFormatRecord | undefined | 'key-too-long' {
    const { edit, rows } = map;
    const here = edit.sheet === sheet;
    const ranges = here ? map.ranges(rule.ranges) : rule.ranges;
    if (ranges.length === 0) return undefined;
    const ruled = ranges === rule.ranges ? rule : { ...rule, ranges };
    const first = here ? rule.ranges.findIndex((range) => map.rect(range, 'whole')) : 0;
    const [start] = lineSpan(rule.ranges[first], rows);
    const host = here ? keptFrom(map.axis, start) : start;
    return map.formula(ruled, sheet, host);
}

// A chart on any sheet, whose refs follow the lines they name on the edited sheet.
export function chartAfter<C extends Readonly<Record<string, unknown>>>(chart: C, map: LineMap): C {
    return mapChartRefs(chart, (ref) => {
        const rect: Rect = [ref.row[0], ref.column[0], ref.row[1], ref.column[1]];
        const after = refAfter(ref.sheetId, rect, map);
        if (after === rect) return ref;
        return after && { ...ref, row: [after[0], after[2]], column: [after[1], after[3]] };
    });
}

// Cells on `sheet` that a chart, a drop-down or a link names, through the edit: the rect itself when they stay where
// they were, null when the edit takes them all. A range over the whole axis stays whole, as a rule's does.
function refAfter(sheet: string, rect: Rect, map: LineMap): Rect | null {
    if (sheet !== map.edit.sheet) return rect;
    const after = map.rect(rect, 'whole');
    return after && (sameRect(after, rect) ? rect : after);
}

// The lines `first` to `last` where they stand after the edit: spans around the inserted lines, none when all are
// deleted. On a delete, `reach` says how the span meets the grid's end.
export function spansAfter(axis: Edit, first: number, last: number, reach: Reach): Span[] {
    if (axis.insert || reach === 'closed') return keptSpans(axis, first, last);
    const after = spanAfter(axis, first, last, reach);
    return after ? [after] : [];
}

// The lines `start` to `end` after the edit, or null when none is left.
function spanAfter(edit: Edit, start: number, end: number, reach: Reach): Span | null {
    const toEnd = reach !== 'closed' && end === edit.lines - 1;
    if (toEnd && reach === 'whole' && start === 0) return [start, end];
    const into = { start: 0, end: 0 };
    if (!mapSpan(edit, start, end, into)) return null;
    return [into.start, toEnd ? end : into.end];
}

// The frozen lines are the first ones, so they move as the span from the first line to the last frozen one does.
function frozenAfter(edit: Edit, frozen: number): number {
    const into = { start: 0, end: 0 };
    return frozen > 0 && mapSpan(edit, 0, frozen - 1, into) ? into.end + 1 : 0;
}

// A rule with its stored keys through an edit, the rule as it came when they stay, and whether the edit that undoes it
// gives every old key back. A key is parsed once, and `back` takes the tree `forward` made.
export function formulaThrough(
    rule: ConditionalFormatRecord,
    forward: (tree: FormulaNode) => FormulaNode,
    back: (tree: FormulaNode) => FormulaNode,
): readonly [after: ConditionalFormatRecord, returned: boolean] | 'key-too-long' {
    let returned = true;
    let tooLong = false;
    const after = withRuleKeys(rule, (text) => {
        const tree = parseStored(text);
        // Text that does not parse reads as an error on every reader, and stays.
        if ('reason' in tree) return text;
        const next = forward(tree);
        const key = next === tree ? text : storedKey(next);
        if (typeof key !== 'string') {
            tooLong = true;
            return text;
        }
        const home = back(next);
        returned &&= (home === next ? key : storedKey(home)) === text;
        return key;
    });
    return tooLong ? 'key-too-long' : [after, returned];
}

// Whether a rule's formulas can read a sheet from another one: there they name the sheet by its id, which a stored
// key spells, so a rule that does not is known to stay without a parse.
export function namesSheet(rule: ConditionalFormatRecord, sheet: string): boolean {
    return ruleKeys(rule).some((key) => key.includes(`[${sheet}]!`));
}

// The stored keys a rule holds: a formula rule's one, and the limits of a scale that are formulas.
function ruleKeys(rule: ConditionalFormatRecord): string[] {
    const held =
        rule.type === 'colorGradation'
            ? rule.stops.map(({ at }) => stopValue(at))
            : rule.type === 'default' && rule.conditionName === 'formula'
              ? [rule.conditionValue[0]]
              : [];
    return held.filter((key) => typeof key === 'string');
}

// The rule with each of its stored keys mapped, the rule itself when none changes.
export function withRuleKeys(rule: ConditionalFormatRecord, map: (key: string) => string): ConditionalFormatRecord {
    if (rule.type === 'colorGradation') {
        const stops = rule.stops.map((stop) => {
            const value = stopValue(stop.at);
            if (typeof value !== 'string') return stop;
            const key = map(value);
            return key === value ? stop : { ...stop, at: withStopValue(stop.at, key) };
        });
        return stops.every((stop, i) => stop === rule.stops[i]) ? rule : { ...rule, stops };
    }
    if (rule.type !== 'default' || rule.conditionName !== 'formula') return rule;
    const text = String(rule.conditionValue[0]);
    const key = map(text);
    return key === text ? rule : { ...rule, conditionValue: rule.conditionValue.with(0, key) };
}

// A stored key with its tree transformed, or null when the new key is too long to store: the key as it came when the
// tree stays, or when the text does not parse, which reads as an error on every reader.
export function keyThrough(text: string, transform: (tree: FormulaNode) => FormulaNode): string | null {
    const tree = parseStored(text);
    if ('reason' in tree) return text;
    const next = transform(tree);
    if (next === tree) return text;
    const key = storedKey(next);
    return typeof key === 'string' ? key : null;
}

export function lineSpan([top, left, bottom, right]: Rect, rows: boolean): Span {
    return rows ? [top, bottom] : [left, right];
}
