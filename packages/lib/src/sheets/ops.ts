// The ops of the workbook model: seven kinds of edit, such as typing into cells, a format over a range, a record made
// or changed, rows inserted or a range sorted, and the cell, look and record shapes they carry. A writer builds them,
// the log holds them in batches, and every reader applies them in order to the same state. They live in lib so the
// sheet engine, the editor and the server share one vocabulary without React.

import type { ChartLook, ChartSpecPartKey } from '../types/chart';
import type {
    BorderSide,
    CellLink,
    ConditionalFormatConditionName,
    DataValidationRule,
    RuleLook,
    ScaleStop,
} from './types';

export type Scalar = number | string | boolean;
// What an op says a cell holds: `v` with `e: 1` is an error literal, `f` the stored key with its `=`, `s` with neither.
// `v` beside `f` counts only for a formula this build cannot evaluate, whose value an import or a paste gives. An input
// or a `sheet` op names a formula by the index of its text in the op's `texts`.
export type CellContent<F extends string | number = string> = {
    v?: Scalar;
    e?: 1;
    f?: F;
    s?: Run[];
    link?: CellLink;
    qp?: 1;
};
export type InputContent = CellContent<number>;
export type RunStyle = { bl?: 1; it?: 1; ff?: number | string; fs?: number; fc?: string; cl?: 1; un?: 1 };
export type Run = RunStyle & { v: string };
export type CellAttrs = RunStyle & {
    fa?: string;
    ht?: number;
    vt?: number;
    tb?: string;
    bg?: string;
    rt?: number | 'vertical';
    bdt?: BorderSide;
    bdb?: BorderSide;
    bdl?: BorderSide;
    bdr?: BorderSide;
    bdd?: BorderSide;
};
export type CellAttrKey = keyof CellAttrs;
// The keys of a look that style the runs of a rich cell too, held whole by the mapped type.
const RUN_KEY: { readonly [K in keyof RunStyle]-?: K } = {
    bl: 'bl',
    it: 'it',
    ff: 'ff',
    fs: 'fs',
    fc: 'fc',
    cl: 'cl',
    un: 'un',
};
export const RUN_KEYS: readonly (keyof RunStyle)[] = Object.values(RUN_KEY);
// Every key of a look once, in the order a canonical look lists them. A writer that clears a whole look names every
// key, since a word for "the rest" would mean more keys on a build that knows one more.
const LOOK_KEY: { readonly [K in CellAttrKey]-?: K } = {
    ...RUN_KEY,
    fa: 'fa',
    ht: 'ht',
    vt: 'vt',
    tb: 'tb',
    bg: 'bg',
    rt: 'rt',
    bdt: 'bdt',
    bdb: 'bdb',
    bdl: 'bdl',
    bdr: 'bdr',
    bdd: 'bdd',
};
export const LOOK_KEYS: readonly CellAttrKey[] = Object.values(LOOK_KEY);
// A cell of a sheet whole, as a snapshot and a `sheet` op list it in a column's run: a value alone stands bare, a
// formula is `[index]`, `[index, value]` or, with an error value, `[index, value, 1]`, and any other cell is its
// record, `spill` only on a value with no `f`. Every formula carries its value here, and names its text by index.
export type CellRecord = CellContent<number> & { spill?: 1 };
export type RunCell = Scalar | [f: number] | [f: number, v: Scalar] | [f: number, v: Scalar, e: 1] | CellRecord;
// A column's cells on consecutive rows from `row`.
export type CellRun = [column: number, row: number, ...cells: RunCell[]];
export type Placed<T> = readonly [row: number, column: number, cell: T];
export type Rect = readonly [top: number, left: number, bottom: number, right: number];
export type Span = readonly [first: number, last: number];
// Cells on a sheet named by its id, as a drop-down's source and a link to a range hold them, so a rename keeps them.
export type SheetRef = { sheet: string; rect: Rect };

export type SheetFields = {
    name: string;
    order: string;
    hide?: 1;
    color?: string;
    grid?: 0;
    defaultRowHeight?: number;
    defaultColWidth?: number;
    frozenRows?: number;
    frozenColumns?: number;
};
export type MergeRecord = { rect: Rect };
export type FilterRecord = { rect: Rect };
export type FilterColumnRecord = {
    filter: string;
    column: number;
    condition?: { name: string; values: string[] };
    rows: Span[];
};
export type CommentRecord = { row: number; column: number };
// `order` sorts a sheet's rules of one kind as a fractional key, and the last rule over a cell has it.
type RuleRecord = { ranges: Rect[]; order: string };
// `stop` keeps the rules before it in order from styling a cell it styles. A scale's stops stand lowest first.
export type DefaultRuleRecord = RuleRecord & {
    type: 'default';
    look: RuleLook;
    stop?: 1;
    conditionName: ConditionalFormatConditionName;
    conditionValue: (string | number)[];
};
export type ConditionalFormatRecord =
    | (RuleRecord & { type: 'dataBar'; color: string })
    | (RuleRecord & { type: 'colorGradation'; stops: ScaleStop[] })
    | DefaultRuleRecord;
export type ValidationRecord = RuleRecord & { rule: DataValidationRule };
type Floating = { index: string; x: number; y: number; width: number; height: number; angle?: number };
export type ImageRecord = Floating & { mediaName: string };
export type ChartRecord = Floating & Partial<ChartLook> & Record<ChartSpecPartKey, string>;
export type Records = {
    sheet: SheetFields;
    merge: MergeRecord;
    filter: FilterRecord;
    filterColumn: FilterColumnRecord;
    comment: CommentRecord;
    conditionalFormat: ConditionalFormatRecord;
    validation: ValidationRecord;
    image: ImageRecord;
    chart: ChartRecord;
};
export type RecordType = keyof Records;
export type LineAttrs = { size?: number; custom?: 1; hidden?: 1 };

// A sheet whole, as a snapshot lists it and a `sheet` op adds it: cells in runs by column then row, formulas indexes
// into the texts beside it. `looks` stand in order of first use, bands then runs, the plain look 0 and unlisted;
// `bands` is flat and ascending: first column, n, then n pairs of start row and look index.
export type SheetContent = {
    id: string;
    fields: SheetFields;
    cells: CellRun[];
    looks: CellAttrs[];
    bands: number[];
    rows: readonly [Span, LineAttrs][];
    columns: readonly [Span, LineAttrs][];
    records: { [T in Exclude<RecordType, 'sheet'>]?: { [id: string]: Records[T] } };
};

// A fill of one formula over many rows, or the undo of a delete that cut it into many runs, lists its text once.
export type InputOp = {
    kind: 'input';
    sheet: string;
    texts?: string[];
    runs?: (readonly [rect: Rect, content: InputContent | null])[];
    cells?: Placed<InputContent | null>[];
};
export type FormatOp =
    | {
          kind: 'format';
          sheet: string;
          ranges: Rect[];
          set?: CellAttrs & { link?: CellLink };
          clear?: (CellAttrKey | 'link')[];
      }
    | {
          kind: 'format';
          sheet: string;
          lines: 'rows' | 'columns';
          spans: Span[];
          set?: LineAttrs;
          clear?: (keyof LineAttrs)[];
      };
// A record made whole, or some of its fields set with null clearing one, or deleted with no `set`. A rule changes only
// whole, so its fields always agree with its kind, and a sheet's record is made only by a `sheet` op.
type Make<T extends RecordType> = { kind: 'record'; sheet: string; type: T; id: string; set: Records[T]; whole: 1 };
type Change<T extends RecordType, S> = {
    kind: 'record';
    sheet: string;
    type: T;
    id: string;
    set?: S;
    whole?: undefined;
};
export type FieldsOf<R> = { [K in keyof R]?: R[K] | null };
type ChangedByField = Exclude<RecordType, 'sheet' | 'conditionalFormat'>;
export type RecordOp =
    | { [T in ChangedByField]: Make<T> | Change<T, FieldsOf<Records[T]>> }[ChangedByField]
    | Make<'conditionalFormat'>
    | Change<'conditionalFormat', never>
    | { kind: 'record'; sheet: string; type: 'sheet'; id: string; set: FieldsOf<SheetFields>; whole?: undefined };
// Spans of rows or columns, ascending with no two touching: the lines a delete takes, or the lines that are new once
// an insert has landed, so an insert undoes the delete of the same spans. `like` is the neighbour new lines look like.
export type LinesOp = {
    kind: 'lines';
    sheet: string;
    rows: boolean;
    insert: boolean;
    spans: Span[];
    like?: 'before' | 'after';
};
export type MoveOp = { kind: 'move'; sheet: string; from: Rect; toSheet: string; toRow: number; toColumn: number };
// The lines of a rectangle put in a new order, as a sort does: `order[i]` is the offset in the rectangle, along its rows
// or its columns, of the line whose cells land at offset `i`. Undo is the inverse order.
export type ReorderOp = { kind: 'reorder'; sheet: string; rect: Rect; rows: boolean; order: number[] };
// Sheets added whole, in list order, or the sheets of these ids deleted: an import or an undo is one op. An add lists
// each formula text of all its sheets once, as an input op does. A copy names the sheet it copies, and every reader
// builds the copy from its own book, under the sheet's name with the first free suffix.
export type SheetOp =
    | { kind: 'sheet'; texts?: string[]; add: SheetContent[] }
    | { kind: 'sheet'; delete: string[] }
    | { kind: 'sheet'; copy: string; id: string; order: string };
export type Op = InputOp | FormatOp | RecordOp | LinesOp | MoveOp | ReorderOp | SheetOp;
// `now` is the author's clock as a serial of the engine's day line, days with the time of day as the fraction, and
// `seed` a 32-bit integer the author drew: every reader recomputes the clock and random cells with them.
export type Batch = { g: number; now: number; seed: number; ops: Op[] };
export type OpReferences = { media: string[]; comments: string[] };

// The index of a formula text among an op's texts, listing it when it is new. A map keeps its keys in the order
// they were set, so its keys are the op's `texts`.
export function textIndex(texts: Map<string, number>, text: string): number {
    let index = texts.get(text);
    if (index === undefined) {
        index = texts.size;
        texts.set(text, index);
    }
    return index;
}

// Puts a cell after the last of a sheet's runs, in that run while its column and rows go on, so the runs are longest.
export function pushCell(cells: CellRun[], row: number, column: number, cell: RunCell): void {
    const run = cells.at(-1);
    if (run?.[0] === column && run[1] + run.length - 2 === row) run.push(cell);
    else cells.push([column, row, cell]);
}

// A cell in its shortest form for a run, its formula's text listed among `texts` when it is new.
export function runCell(cell: CellContent, texts: Map<string, number>): RunCell {
    const { f, ...rest } = cell;
    const { v, e } = rest;
    if (!keepsRecord(cell)) {
        if (f !== undefined) {
            const index = textIndex(texts, f);
            if (v === undefined) return [index];
            return e === undefined ? [index, v] : [index, v, e];
        }
        if (v !== undefined) return v;
    }
    return f === undefined ? rest : { ...rest, f: textIndex(texts, f) };
}

// Whether a cell stands in a run as its record, as no bare value or formula says it: rich text, a link, the mark of a
// leading quote, a spill, or an error value with no formula. The guard holds a sheet's records to it.
export function keepsRecord({ e, f, s, link, qp, spill }: { readonly [K in keyof CellRecord]?: unknown }): boolean {
    return (
        s !== undefined ||
        link !== undefined ||
        qp !== undefined ||
        spill !== undefined ||
        (f === undefined && e !== undefined)
    );
}

// The `sheet` op that adds sheets, with the texts their formulas name, listed only when there are some.
export function sheetAddOp(texts: string[], add: SheetContent[]): SheetOp {
    return { kind: 'sheet', ...(texts.length > 0 && { texts }), add };
}

// The media files and comment cards an op brings in, so a sweep keeps them: media an image record is set to, a card
// when it is made. A field edit of a card that is already there, or an op that takes one away, names nothing.
export function opReferences(op: Op): OpReferences {
    const names: OpReferences = { media: [], comments: [] };
    switch (op.kind) {
        case 'input':
        case 'format':
        case 'lines':
        case 'move':
        case 'reorder':
            return names;
        case 'record':
            if (op.type === 'image' && op.set?.mediaName) names.media.push(op.set.mediaName);
            if (op.type === 'comment' && op.whole) names.comments.push(op.id);
            return names;
        case 'sheet':
            return 'add' in op ? sheetReferences(op.add) : names;
    }
}

// The media files and comment cards of sheets, read from their records alone: what an add of them brings in, and
// what a snapshot that lists them keeps.
export function sheetReferences(sheets: readonly Pick<SheetContent, 'records'>[]): OpReferences {
    const names: OpReferences = { media: [], comments: [] };
    for (const { records } of sheets) {
        for (const image of Object.values(records.image ?? {})) names.media.push(image.mediaName);
        names.comments.push(...Object.keys(records.comment ?? {}));
    }
    return names;
}

// Whether an op renumbers places or sheets, so that nothing commutes with it.
export function isStructural(op: Op): op is LinesOp | MoveOp | ReorderOp | SheetOp {
    switch (op.kind) {
        case 'lines':
        case 'move':
        case 'reorder':
        case 'sheet':
            return true;
        case 'input':
        case 'format':
        case 'record':
            return false;
    }
}
