// What a function's body gets in place of a range: a reader the call wrapper has prepared, so no body touches a
// cell, a column or an array's storage. One frame per level of nested calls holds the slots of the call in
// progress and its readers, reused from call to call: a reader is good until the body returns. What aims a reader
// at its arguments is static, as `Table.over` is: the wrapper has the class, and a body only an instance, whose
// type has no member that reaches a cell the call does not name.

import { CellKind, KIND_MASK } from '../store/column';
import { ColumnIndex, numbersBefore } from '../store/column-index';
import { toBoolean } from '../values/coerce';
import type { FormulaError } from '../values/errors';
import { NA, NUM, VALUE } from '../values/errors';
import { snapSum } from '../values/precision';
import { rankAmong } from '../values/statistics';
import type { ArrayValue, Reference, Scalar, Value } from '../values/value';
import {
    arrayOf,
    elementAt,
    heightOf,
    isArray,
    isCell,
    isError,
    isReference,
    partOf,
    ValueType,
    widthOf,
} from '../values/value';
import { Book } from './book';
import type { Carry } from './carry';
import { Answer, NOTHING } from './carry';
import { Tally } from './criteria';
import type { Evaluator } from './evaluator';
import type { Family } from './families';
import { Families } from './families';
import type { Vector } from './search';
import { edge } from './search';
import type { Held } from './signature';
import { add } from './sum';

export class Frame {
    // The arguments as prepared and then as read, and what the body gets, one per parameter.
    public readonly held: Held[] = [];
    public readonly args: unknown[] = [];
    // Set by a reader that could not answer: the result of the call, whatever the body made of it.
    public failed: FormulaError | null = null;
    // What the walk of the call in progress passes over, when another row picked the row that runs.
    public skips = 0;
    private readonly ctx: Evaluator;
    // What the criteria of the call in progress matched, and what its two ranges read side by side hold.
    public readonly matches = new Matches();
    public readonly tally = new Tally();
    public readonly pairs = new Pairs();
    private readonly readers: Numbers[] = [];
    private readonly tables: Table[] = [];
    private readonly lists: Texts[] = [];
    private readonly numberLists: number[][] = [];
    private asked: Book | null = null;

    public constructor(ctx: Evaluator) {
        this.ctx = ctx;
    }

    public table(at: number): Table {
        const { tables } = this;
        while (tables.length <= at) tables.push(new Table(this.ctx));
        return tables[at];
    }

    // What the body of the call in progress may ask of the workbook: a book of this frame's own, so the formulas
    // that are computed while that body runs, a level deeper, aim another.
    public book(): Book {
        this.asked ??= new Book(this.ctx);
        return this.asked;
    }

    public texts(param: number): Texts {
        return (this.lists[param] ??= new Texts());
    }

    public wholes(param: number): number[] {
        return (this.numberLists[param] ??= []);
    }

    public numbers(param: number): Numbers {
        return (this.readers[param] ??= new Numbers(this.ctx, this));
    }
}

// Texts in written order, a range row by row. Empty texts side by side are one entry that stands for `counts[i]`
// of them, so the blanks below the rows a range stores cost one; any other text stands for itself once.
export class Texts {
    public readonly texts: string[] = [];
    public readonly counts: number[] = [];

    public static clear(texts: Texts): void {
        texts.texts.length = 0;
        texts.counts.length = 0;
    }

    public static add(texts: Texts, text: string, count: number): void {
        const last = texts.texts.length - 1;
        if (text === '' && last >= 0 && texts.texts[last] === '') texts.counts[last] += count;
        else {
            texts.texts.push(text);
            texts.counts.push(count);
        }
    }
}

// The cells that every criterion of a call accepts.
export class Matches {
    public count = 0;
}

// The numbers a family counts among the arguments of one parameter.
export class Numbers {
    private readonly ctx: Evaluator;
    private readonly frame: Frame;
    private from = 0;
    private to = 0;
    private family: Family = Families.Numbers;
    // How many cells count, once a walk has found out.
    private counted = -1;
    private snaps = true;
    // Whether the numbers are the ones the criteria of the call left beside their matches, and no argument's.
    private matched = false;
    // Whether the numbers are the products of the arguments, place by place.
    private multiplied = false;
    // The one range the numbers are of, with what the pass carries of it, and of the answer in hand what was
    // carried: its value, the cells counted and, of a sum, the sum before its last addition.
    private range: Reference | null = null;
    private carry: Carry | null = null;
    private prior = 0;
    private priorCount = 0;
    private priorBefore = 0;

    public constructor(ctx: Evaluator, frame: Frame) {
        this.ctx = ctx;
        this.frame = frame;
    }

    // The arguments `from` up to `to` of the frame, as a family counts them.
    public static bind(numbers: Numbers, from: number, to: number, family: Family, snaps: boolean): Numbers {
        numbers.range = null;
        numbers.carry = null;
        numbers.snaps = snaps;
        numbers.from = from;
        numbers.to = to;
        numbers.family = family;
        numbers.counted = -1;
        numbers.matched = false;
        numbers.multiplied = false;
        return numbers;
    }

    // The arguments `from` up to `to` of the frame, which are of one size, multiplied place by place: what is no
    // number is 0. Their sum is the plain one.
    public static together(numbers: Numbers, from: number, to: number): Numbers {
        Numbers.bind(numbers, from, to, Families.Numbers, false).multiplied = true;
        return numbers;
    }

    // Bound numbers that are of one range alone, with what the pass carries of it.
    public static fromCarry(numbers: Numbers, range: Reference, carry: Carry): Numbers {
        numbers.range = range;
        numbers.carry = carry;
        return numbers;
    }

    // The numbers beside the cells that the criteria of the call accepted. Their sum is the plain one.
    public static beside(numbers: Numbers): Numbers {
        Numbers.bind(numbers, 0, 0, Families.Numbers, false).matched = true;
        return numbers;
    }

    // Added number by number in written order. Of a family's numbers the sum is 0 when the last addition leaves
    // next to nothing.
    public sum(): number {
        const { walk, recalc } = this.resume(Answer.Sum);
        const sum = add(walk, recalc, this.prior, this.priorBefore);
        this.finish(Answer.Sum, sum);
        return this.snaps ? snapSum(sum, walk.before) : sum;
    }

    // How many cells count, a repeated one as often as it is written.
    public count(): number {
        if (this.counted >= 0) return this.counted;
        const { walk } = this.resume(Answer.Count);
        while (walk.next());
        return this.finish(Answer.Count, 0);
    }

    public min(): number {
        const { walk } = this.resume(Answer.Least);
        let least = this.prior;
        while (walk.next()) for (let i = walk.from; i < walk.to; i += 1) if (walk.num[i] < least) least = walk.num[i];
        this.finish(Answer.Least, least);
        return least;
    }

    public max(): number {
        const { walk } = this.resume(Answer.Most);
        let most = this.prior;
        while (walk.next()) for (let i = walk.from; i < walk.to; i += 1) if (walk.num[i] > most) most = walk.num[i];
        this.finish(Answer.Most, most);
        return most;
    }

    // Every number in written order, one that is written many times over as often: a list of the body's own.
    public list(): Float64Array {
        const size = this.count();
        this.ctx.recalc.room(size);
        const list = new Float64Array(size);
        const { walk } = this.start();
        let at = 0;
        while (walk.next()) {
            const { num, from, to, reps } = walk;
            for (let row = 0; row < walk.rows; row += 1) {
                for (let i = from; i < to; i += 1) {
                    for (let times = reps === null ? 1 : reps[i]; times > 0; times -= 1) list[at++] = num[i];
                }
            }
        }
        this.done();
        return list;
    }

    // Every number in ascending order, for reading alone: the order its column keeps, or else the list, sorted.
    public sorted(): ArrayLike<number> {
        return this.order() ?? this.list().sort();
    }

    // The rank from 1 of `value` among the numbers, or 0 when none equals it: numbers equal in the 15 digits a
    // comparison reads take the first of their ranks, or with `shared` the mean of them.
    public rank(value: number, ascending: boolean, shared: boolean): number {
        const order = this.order();
        if (order === null) return rankAmong(this.list(), value, ascending, shared);
        const before = numbersBefore(order, value, false);
        const ties = numbersBefore(order, value, true) - before;
        if (ties === 0) return 0;
        const ahead = ascending ? before : order.length - before - ties;
        return shared ? ahead + (ties + 1) / 2 : ahead + 1;
    }

    // Whether `value` is one of the numbers.
    public holds(value: number): boolean {
        const { walk } = this.start();
        let found = false;
        while (walk.next()) for (let i = walk.from; i < walk.to; i += 1) found ||= walk.num[i] === value;
        this.done();
        return found;
    }

    // The order of the column when the numbers are every number of one column, spent as the list is. Null for
    // several arguments, a union, cells passed over, and a range that is the lesser part or leaves a number out.
    private order(): Float64Array | null {
        const { frame, ctx } = this;
        const held = frame.held[this.from];
        if (this.to - this.from !== 1 || this.matched || this.multiplied || frame.skips !== 0) return null;
        if (this.family.kinds !== Families.Numbers.kinds || !isReference(held) || held.next !== null) return null;
        const column = held.left === held.right ? ctx.workbook.sheets[held.sheet].columns[held.left] : undefined;
        if (column === undefined) return null;
        const { kind, length } = column;
        const { top } = held;
        const cells = Math.min(held.bottom + 1, length) - top;
        if (length - cells > cells) return null;
        for (let row = 0; row < top; row += 1) {
            if ((kind[row] & KIND_MASK) === CellKind.Number) return null;
        }
        for (let row = top + cells; row < length; row += 1) {
            if ((kind[row] & KIND_MASK) === CellKind.Number) return null;
        }
        const order = ColumnIndex.numbers(column);
        ctx.recalc.room(order.length);
        return order;
    }

    private start(): Evaluator {
        const { walk } = this.ctx;
        walk.start(this.frame.held, this.from, this.to, this.family, this.frame.skips);
        if (this.matched) walk.hand(this.frame.tally.numbers, this.frame.tally.found);
        if (this.multiplied) walk.multiply();
        return this.ctx;
    }

    // The walk of an answer from where the carry of the range knows it to: the whole range when it knows none, the
    // rows below when it knows some, and nothing when it knows them all.
    private resume(answer: Answer): Evaluator {
        const { carry, range, ctx, family, frame } = this;
        // A formula computed between the look and the body may have taken the carry for another range or carried it
        // past this one's last row: then the walk goes from the top and carries nothing.
        const kept =
            carry !== null &&
            range !== null &&
            carry.isOf(range, family, frame.skips, ctx.recalc.era) &&
            carry.settled === range.bottom + 1;
        if (!kept) this.carry = null;
        const end = kept ? carry.ends[answer] : -1;
        if (!kept || end <= range.top) {
            this.prior = NOTHING[answer];
            this.priorCount = 0;
            this.priorBefore = 0;
            return this.start();
        }
        this.prior = carry.values[answer];
        this.priorCount = carry.counts[answer];
        this.priorBefore = carry.before;
        const { walk } = ctx;
        if (end > range.bottom) walk.start(frame.held, 0, 0, family, frame.skips);
        else walk.below({ ...range, top: end }, family, frame.skips);
        return ctx;
    }

    // The cells counted after an answer's walk, with the answer carried down to the range's last row.
    private finish(answer: Answer, value: number): number {
        const { walk } = this.ctx;
        const counted = this.priorCount + this.done();
        this.counted = counted;
        const { carry, range } = this;
        if (carry === null || range === null) return counted;
        carry.ends[answer] = range.bottom + 1;
        carry.values[answer] = value;
        carry.counts[answer] = counted;
        if (answer === Answer.Sum) carry.before = walk.before;
        return counted;
    }

    private done(): number {
        const { walk } = this.ctx;
        if (walk.error !== null) this.frame.failed = walk.error;
        this.counted = walk.count;
        return walk.count;
    }
}

// Two ranges or arrays of one size read side by side, place by place in written order and a range row by row:
// the numbers at the places where both hold one.
export class Pairs {
    public xs = new Float64Array(0);
    public ys = new Float64Array(0);
    private first = new Float64Array(0);
    private second = new Float64Array(0);

    // The error that keeps two arguments from being paired, in Excel's order: of one cell by itself, of unequal
    // sizes, of an array of references, and else the first error at the earliest place.
    public static over(ctx: Evaluator, pairs: Pairs, first: Value, second: Value): FormulaError | null {
        const lone = alone(ctx, first) ?? alone(ctx, second);
        if (lone !== null) return lone;
        const size = heightOf(first) * widthOf(first);
        if (heightOf(second) * widthOf(second) !== size) return NA;
        if ((isArray(first) && first.references) || (isArray(second) && second.references)) return NUM;
        if (isReference(first)) ctx.recalc.settleArea(first);
        if (isReference(second)) ctx.recalc.settleArea(second);
        // Past the last cell of both ranges every place is a blank, which pairs with nothing.
        const used = Math.max(placesOf(ctx, first), placesOf(ctx, second));
        // Two lists are made, and each may be as long as an array is.
        ctx.recalc.room(used);
        ctx.recalc.spend(used);
        if (pairs.first.length < used) {
            pairs.first = new Float64Array(used);
            pairs.second = new Float64Array(used);
        }
        let count = 0;
        for (let place = 0; place < used; place += 1) {
            const x = placed(ctx, first, place);
            const y = placed(ctx, second, place);
            if (isError(x)) return x;
            if (isError(y)) return y;
            if (typeof x !== 'number' || typeof y !== 'number') continue;
            pairs.first[count] = x;
            pairs.second[count] = y;
            count += 1;
        }
        pairs.xs = pairs.first.subarray(0, count);
        pairs.ys = pairs.second.subarray(0, count);
        return null;
    }
}

// What keeps one cell that is an argument by itself from being paired: #VALUE! when it holds nothing, and the
// error it holds. Null for any other argument.
function alone(ctx: Evaluator, value: Value): FormulaError | null {
    if (!isReference(value) || !isCell(value)) return null;
    const held = ctx.first(value);
    return held === null ? VALUE : isError(held) ? held : null;
}

// How many places of an argument, counted row by row, can hold a value: of a range, up to the last row that a
// column of it reaches.
function placesOf(ctx: Evaluator, value: Value): number {
    if (!isReference(value)) return heightOf(value) * widthOf(value);
    const { columns } = ctx.workbook.sheets[value.sheet];
    let rows = 0;
    for (let c = value.left; c <= value.right && c < columns.length; c += 1) {
        rows = Math.max(rows, Math.min(value.bottom + 1, columns[c].length) - value.top);
    }
    return rows * widthOf(value);
}

// The value at one place of an argument, counted row by row.
function placed(ctx: Evaluator, value: Value, place: number): Scalar | Reference {
    if (isArray(value)) return elementAt(value, Math.floor(place / value.columns), place % value.columns);
    if (!isReference(value)) return value;
    const width = widthOf(value);
    const { columns } = ctx.workbook.sheets[value.sheet];
    const c = value.left + (place % width);
    return c < columns.length ? ctx.workbook.value(columns[c], value.top + Math.floor(place / width)) : null;
}

// A range, an array or one value as a table: its size, a row or a column of it to search, and one value of it.
// Nothing is read until the body asks, and what it asks for is computed first.
export class Table {
    public readonly type = ValueType.Table;
    public rows = 1;
    public columns = 1;
    // How many areas the range has. The size, and everything but `area`, is of the first.
    public areas = 1;
    // Whether what was written is a reference: an array is none, whatever its elements are.
    public reference = false;
    private readonly ctx: Evaluator;
    private value: Value = null;
    private piece: Table | null = null;

    public constructor(ctx: Evaluator) {
        this.ctx = ctx;
    }

    // What a table stands for.
    public static held(table: Table): Value {
        return table.value;
    }

    // Makes `table` the table of what an argument was evaluated to.
    public static over(table: Table, value: Value): Table {
        return table.aim(value);
    }

    // One area of a range that a union made, from 0, as a table of its own.
    public area(index: number): Table | undefined {
        if (index === 0 && this.areas === 1) return this;
        let area = isReference(this.value) ? this.value : null;
        for (let skip = index; skip > 0 && area !== null; skip -= 1) area = area.next;
        return area === null ? undefined : this.spare().aim(area.next === null ? area : { ...area, next: null });
    }

    public column(index: number): Vector {
        return edge(this.ctx, this.value, true, index);
    }

    public row(index: number): Vector {
        return edge(this.ctx, this.value, false, index);
    }

    // One value, by its row and column from 0: #N/A outside the table, which is as large as what it stands for.
    public at(row: number, column: number): Scalar {
        const { ctx, value } = this;
        if (row < 0 || column < 0 || row >= heightOf(value) || column >= widthOf(value)) return NA;
        if (isReference(value)) {
            return ctx.recalc.valueOf(ctx.workbook.sheets[value.sheet], value.top + row, value.left + column);
        }
        if (isArray(value)) return ctx.first(elementAt(value, row, column));
        return value;
    }

    // Every value as a number, row by row: a list of the body's own. A value that is no number, a blank too, is
    // #VALUE!, and the first error or such value is the answer.
    public numbers(): Float64Array | FormulaError {
        const { rows, columns } = this;
        this.ctx.recalc.room(rows * columns);
        const numbers = new Float64Array(rows * columns);
        for (let row = 0; row < rows; row += 1) {
            for (let column = 0; column < columns; column += 1) {
                const value = this.at(row, column);
                if (typeof value !== 'number') return isError(value) ? value : VALUE;
                numbers[row * columns + column] = value;
            }
        }
        return numbers;
    }

    // Every value as a truth, row by row, 1 for TRUE, as a BOOLEAN parameter reads one: a number is TRUE unless it
    // is 0, a blank is FALSE and a text must spell TRUE or FALSE. The first error is the answer.
    public truths(): Uint8Array | FormulaError {
        const { rows, columns } = this;
        this.ctx.recalc.room(rows * columns);
        const truths = new Uint8Array(rows * columns);
        for (let row = 0; row < rows; row += 1) {
            for (let column = 0; column < columns; column += 1) {
                const truth = toBoolean(this.at(row, column));
                if (typeof truth !== 'boolean') return truth;
                truths[row * columns + column] = truth ? 1 : 0;
            }
        }
        return truths;
    }

    // A rectangle of the table, for a row that may answer with one: a table of #N/A when it does not lie inside the
    // table. It is good until `part` is asked again.
    public part(top: number, left: number, rows: number, columns: number): Table {
        const { value } = this;
        const piece = this.spare();
        const inside = top >= 0 && left >= 0 && rows > 0 && columns > 0;
        if (!inside || top + rows > heightOf(value) || left + columns > widthOf(value)) return piece.aim(NA);
        if (isReference(value)) {
            const first = value.top + top;
            const start = value.left + left;
            const { type, sheet } = value;
            return piece.aim({
                type,
                sheet,
                top: first,
                left: start,
                bottom: first + rows - 1,
                right: start + columns - 1,
                next: null,
            });
        }
        return piece.aim(isArray(value) ? partOf(value, top, left, rows, columns) : value);
    }

    private aim(value: Value): this {
        this.value = value;
        this.areas = 1;
        this.reference = isReference(value);
        this.rows = heightOf(value);
        this.columns = widthOf(value);
        for (let area = isReference(value) ? value.next : null; area !== null; area = area.next) this.areas += 1;
        return this;
    }

    private spare(): Table {
        this.piece ??= new Table(this.ctx);
        return this.piece;
    }
}

// Where a body that builds an array gets it, asked of the pass before the array exists, and spends the work of a
// search that can walk a text again: the formula is #CALC! past either.
export class Room {
    private readonly ctx: Evaluator;

    public constructor(ctx: Evaluator) {
        this.ctx = ctx;
    }

    public spend(units: number): void {
        this.ctx.recalc.spend(units);
    }

    // `first`, `first` + 1 and so on, down `rows` when there are several and else along `columns`.
    public series(first: number, rows: number, columns: number): Scalar | ArrayValue {
        const count = rows * columns;
        if (count === 1) return first;
        this.ctx.recalc.room(count);
        const numbers = new Float64Array(count);
        for (let i = 0; i < count; i += 1) numbers[i] = first + i;
        return arrayOf(rows, columns, numbers);
    }

    // The numbers, row by row, `columns` to a row, as a value or an array.
    public block(rows: number, columns: number, numbers: Float64Array): Scalar | ArrayValue {
        this.ctx.recalc.room(rows * columns);
        return arrayOf(rows, columns, numbers);
    }

    // The rows of a table at `picks`, or its columns, in that order: each from 0 and inside the table. It reads the
    // cells it keeps and no other, so a few columns of a wide range cost their own cells.
    public pick(table: Table, picks: readonly number[], rows: boolean): Scalar | ArrayValue {
        const across = rows ? table.columns : picks.length;
        const down = rows ? picks.length : table.rows;
        this.ctx.recalc.room(across * down);
        const picked: Scalar[] = new Array(across * down);
        for (let row = 0; row < down; row += 1) {
            for (let column = 0; column < across; column += 1) {
                picked[row * across + column] = rows ? table.at(picks[row], column) : table.at(row, picks[column]);
            }
        }
        return arrayOf(down, across, picked);
    }
}
