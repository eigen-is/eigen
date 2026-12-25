// The tab's log as its worker follows it: a ring of the newest entries, each with the inverse the book returned, and
// the tab's undo and redo stacks, bounded by count and by weight. An entry a peer got in earlier lands on top when it
// commutes with those it overtook; otherwise they are taken back and all land again in the log's order. A press of
// undo or redo, or an edit the worker built for the tab, lands here at once and is handed back as text to append. The
// line edits a message made are handed back too, for the grid's own addresses to follow.

import { fits, MAX_BATCH_JSON, MIDWAY } from '@workspace/lib/sheets/limits';
import type { Batch, LinesOp, Op, RecordOp } from '@workspace/lib/sheets/ops';
import { isStructural } from '@workspace/lib/sheets/ops';
import type { RefusalKey } from '@workspace/lib/sheets/refusal';
import { Refusal } from '@workspace/lib/sheets/refusal';
import { readEntry } from '@workspace/lib/sheets/yjs-state';
import { applyOps, takeBack } from './apply-ops';
import { commutes, heaviest } from './commutes';
import { shiftOps } from './shift-ops';
import { stillHolding } from './still-holding';
import type { Workbook } from './workbook';

// Why the tab's person is told something about an own edit or a press, each key worded once by the Session.
export type Notice = 'edit-lost' | 'no-undo' | 'step-too-large' | 'undo-lost' | 'redo-lost' | 'too-large';

// A line edit the book made under the tab. One that takes an insert back deletes its lines, and `again` is the later
// step that lands it again: an address on such a line waits for that step, unchanged.
export type LineStep = { op: LinesOp; again?: number };

// The line edits one message made, in the book's order, and whose they are. A replay is the peer's that caused it, with
// the own edits it lands again.
export type MovedLines = { steps: LineStep[]; by: 'peer' | 'edit' | 'undo' };

// What a message did to the book: `wrote` is null when any part of the book may now read differently, and `made` is
// the text of the batch a press or a derive built.
export type Outcome = {
    wrote: Op[] | null;
    refusal?: RefusalKey;
    notice?: Notice;
    made?: string;
    lines?: MovedLines;
};

// One entry of the log: `batch` is null when the entry is no batch of this book's generation, `inverse` null when it
// did not land. `size` is the length of its text and `back` that of its inverse's.
type Held = { batch: Batch | null; inverse: Op[] | null; own: boolean; size: number; back: number };
// One step of undo or redo: `apply` takes back `written`. `structural` says one of them renumbers places.
type Step = { apply: Op[]; written: Op[]; weight: number; structural: boolean };

// The ring holds the inverses of peers' batches too, the stacks only the tab's own edits. A weight counts the code
// units of JSON text.
const RING_BATCHES = 200;
const RING_WEIGHT = 16 * 1024 * 1024;
const STACK_STEPS = 200;
const STACK_WEIGHT = 32 * 1024 * 1024;

export class Log {
    // `ring[i]` is the entry at log index `start + i`, and `base` the clock the book had before them.
    private readonly ring: Held[] = [];
    private start: number;
    private base: { now: number; seed: number };
    // The undo steps, then the redo steps, each the newest last, and whether a peer's batch took a step off each.
    private readonly stacks: [Step[], Step[]] = [[], []];
    private readonly cut: [boolean, boolean] = [false, false];
    // The weight of the ring's entries, kept as they change rather than summed each batch.
    private ringWeight = 0;
    // The gesture whose next own edit joins the undo step on top, none once anything else landed.
    private joining: number | undefined;

    // `book` holds the first `length` entries of the log.
    public constructor(
        private readonly book: Workbook,
        length: number,
    ) {
        this.start = length;
        this.base = book.clock();
    }

    public steps(): [undo: number, redo: number] {
        return [this.stacks[0].length, this.stacks[1].length];
    }

    // The entries the tab's log gained at index `at`, as stored, and the gesture an own one was made in. Null when they
    // stand before the ring: the book is then behind its log for good, and the tab loads the document again.
    public take(at: number, entries: readonly (string | null)[], own: boolean, join?: number): Outcome | null {
        const from = at - this.start;
        if (from < 0 || from > this.ring.length) return null;
        // A peer's write between would be taken back by the joined step's inverse, which holds what the gesture found.
        if (!own) this.joining = undefined;
        const late = entries.map((entry): Held => {
            const batch = readEntry(entry);
            return {
                batch: batch?.g === this.book.g ? batch : null,
                inverse: null,
                own,
                size: entry?.length ?? 0,
                back: 0,
            };
        });
        const overtaken = this.ring.splice(from);
        for (const held of late) {
            this.ring.push(held);
            this.ringWeight += held.size;
        }
        for (const held of overtaken) this.ring.push(held);
        const landed = overtaken.filter(({ inverse }) => inverse !== null);
        const ops = (list: readonly Held[]) => list.flatMap(({ batch }) => batch?.ops ?? []);
        // A batch the book refused may land in the log's order, so nothing lands on top of one.
        const onTop =
            overtaken.length === 0 ||
            (landed.length === overtaken.filter(({ batch }) => batch !== null).length &&
                commutes(
                    this.book,
                    ops(late),
                    ops(landed),
                    landed.flatMap(({ inverse }) => inverse ?? []),
                ));
        const outcome: Outcome = { wrote: null };
        const steps: LineStep[] = [];
        if (onTop) {
            // The tab showed its own batch before it was sent: one that did not land leaves the book to show whole.
            let whole = false;
            const wrote: Op[][] = [];
            for (const held of late) {
                const refusal = this.land(held);
                if (held.inverse) outcome.notice = this.landedOnTop(held, join) ?? outcome.notice;
                else {
                    whole ||= own;
                    this.joining = undefined;
                }
                if (own) outcome.refusal = refusal ?? outcome.refusal;
                wrote.push(held.batch?.ops ?? [], held.inverse ?? []);
                if (held.inverse) for (const op of linesOf(held)) steps.push({ op });
            }
            if (!whole) outcome.wrote = wrote.flat();
        } else {
            const takenBack = new Map<LinesOp, LineStep>();
            for (const op of landed.flatMap(linesOf).reverse()) {
                const step: LineStep = { op: { ...op, insert: !op.insert } };
                takenBack.set(op, step);
                steps.push(step);
            }
            takeBack(
                this.book,
                landed.toReversed().flatMap(({ inverse }) => inverse ?? []),
            );
            for (const held of this.ring.slice(from)) {
                const before = held.inverse !== null;
                this.land(held);
                if (held.own && before && !held.inverse) outcome.notice = 'edit-lost';
                for (const op of held.inverse ? linesOf(held) : []) {
                    const step = takenBack.get(op);
                    if (step) step.again = steps.length;
                    steps.push({ op });
                }
            }
            for (const side of [0, 1] as const) {
                this.cut[side] ||= this.stacks[side].length > 0;
                this.stacks[side].length = 0;
            }
        }
        if (overtaken.length > 0) {
            // The clock is that of the log's last batch that landed, whichever batch landed last here.
            const last = this.ring.findLast(({ inverse }) => inverse !== null)?.batch ?? this.base;
            this.book.setClock(last.now, last.seed);
        }
        this.trimRing();
        if (steps.length > 0) outcome.lines = { steps, by: own ? 'edit' : 'peer' };
        return outcome;
    }

    // One press of undo or redo: the newest step, cut to what still holds what its edit left, lands as a batch of
    // its own at the end of the log as this book holds it, and its inverse is the step of the other stack.
    public press(redo: boolean, now: number, seed: number): Outcome {
        const side = redo ? 1 : 0;
        const lost = redo ? 'redo-lost' : 'undo-lost';
        // The step a press takes off is the gesture's, even when it is lost: the next edit joins none below it.
        this.joining = undefined;
        const step = this.stacks[side].pop();
        if (!step) return { wrote: [], notice: this.cut[side] ? lost : undefined };
        const ops = stillHolding(this.book, step.apply, step.written);
        if (ops.length === 0) return { wrote: [], notice: lost };
        const batch: Batch = { g: this.book.g, now, seed, ops };
        const made = JSON.stringify(batch);
        // A text past the bound reads as no batch on every reader, so the step is dropped before the book takes it.
        if (made.length > MAX_BATCH_JSON) return { wrote: [], notice: 'step-too-large' };
        const held: Held = { batch, inverse: null, own: true, size: made.length, back: 0 };
        const refusal = this.land(held);
        if (!held.inverse) return { wrote: ops, refusal };
        this.keep(held);
        const notice = this.push(redo ? 0 : 1, held);
        const steps = linesOf(held).map((op): LineStep => ({ op }));
        const lines: MovedLines | undefined = steps.length > 0 ? { steps, by: 'undo' } : undefined;
        return { wrote: [...ops, ...held.inverse], notice, made, lines };
    }

    // An edit the worker built for the tab, such as a sort by computed values, lands at the log's end as the tab's
    // newest undo step, handed back as text to append. Read as every own batch, one no reader reads is no edit.
    public derive(ops: Op[], now: number, seed: number): Outcome {
        if (ops.length === 0) return { wrote: [] };
        // Weighed before it is text, as the Session weighs an own batch: past a limit the text may not fit a string.
        const over = fits(heaviest(this.book, this.book.weight(), ops, this.book.engine), MIDWAY);
        if (over) return { wrote: [], refusal: over };
        const made = JSON.stringify({ g: this.book.g, now, seed, ops });
        const batch = readEntry(made);
        if (!batch) return { wrote: [], notice: 'too-large' };
        const held: Held = { batch, inverse: null, own: true, size: made.length, back: 0 };
        const refusal = this.land(held);
        if (!held.inverse) return { wrote: ops, refusal };
        this.keep(held);
        return { wrote: [...ops, ...held.inverse], notice: this.landedOnTop(held), made };
    }

    // An entry this tab makes ends the ring. Its inverse is weighed as it lands.
    private keep(held: Held): void {
        this.ring.push(held);
        this.ringWeight += held.size;
        this.trimRing();
    }

    // Applies an entry's batch, with its clock, and keeps the inverse, weighed for the ring. A refused batch leaves
    // the book as it was.
    private land(held: Held): RefusalKey | undefined {
        this.ringWeight -= held.back;
        held.inverse = null;
        held.back = 0;
        if (!held.batch) return undefined;
        try {
            held.inverse = applyOps(this.book, held.batch.ops);
        } catch (error) {
            if (!(error instanceof Refusal)) throw error;
            return error.key;
        }
        held.back = JSON.stringify(held.inverse).length;
        this.ringWeight += held.back;
        this.book.setClock(held.batch.now, held.batch.seed);
        return undefined;
    }

    // The stacks after a batch landed on top: an own one is the newest undo step and ends the redo steps; a peer's ends
    // the steps that renumber places, from the newest of them down, and its line edits shift the others or drop them.
    private landedOnTop(held: Held, join?: number): Notice | undefined {
        if (held.own) {
            this.stacks[1].length = 0;
            this.cut.fill(false);
            const notice = this.push(0, held, join);
            // An own edit too large to undo is no step, but its lines still move the older steps, as a peer's do.
            if (!notice) return undefined;
        }
        for (const side of [0, 1] as const) {
            const ended = this.stacks[side].findLastIndex(({ structural }) => structural) + 1;
            this.cut[side] ||= ended > 0;
            this.stacks[side].splice(0, ended);
        }
        const lines = linesOf(held);
        if (lines.length > 0) {
            this.bound((step) => {
                let { apply, written }: { apply: Op[] | null; written: Op[] | null } = step;
                for (const op of lines) {
                    apply = apply && shiftOps(apply, op);
                    written = written && shiftOps(written, op);
                }
                if (!apply || !written) return null;
                // Each span cuts what the step names across it, so its text grows: it weighs what it is now.
                const weight = JSON.stringify(apply).length + JSON.stringify(written).length;
                return { ...step, apply, written, weight };
            });
        }
        return held.own ? 'no-undo' : undefined;
    }

    // A landed own batch as the newest step of a stack, or folded into the step on top when it changes fields of the
    // gesture that made that step. An inverse past the batch bound could never be sent, so its edit gets no step.
    private push(side: 0 | 1, { batch, inverse, size, back }: Held, join?: number): Notice | undefined {
        if (!batch || !inverse || inverse.length === 0) return undefined;
        const fields = batch.ops.every((op) => op.kind === 'record' && op.set !== undefined && !op.whole);
        const joins = fields && join !== undefined && join === this.joining;
        if (back > MAX_BATCH_JSON) {
            this.joining = undefined;
            return 'no-undo';
        }
        const stack = this.stacks[side];
        const top = joins ? stack.pop() : undefined;
        const structural = batch.ops.some(isStructural) || inverse.some(isStructural);
        if (top) {
            // The joined step takes back the newest edit first, so a field's oldest value is the one it leaves.
            const apply = joined(inverse, top.apply);
            const written = joined(top.written, batch.ops);
            const weight = JSON.stringify(apply).length + JSON.stringify(written).length;
            stack.push({ apply, written, weight, structural });
        } else stack.push({ apply: inverse, written: batch.ops, weight: size + back, structural });
        this.joining = fields ? join : undefined;
        this.bound((step) => step);
        return undefined;
    }

    // Walks the redo steps, then the undo steps, newest first, as `next` makes each; null takes a step off. The first
    // step past a bound leaves with every step after it, which `next` never sees.
    private bound(next: (step: Step) => Step | null): void {
        let weight = 0;
        let count = 0;
        let full = false;
        for (const side of [1, 0] as const) {
            const stack = this.stacks[side];
            const kept: Step[] = [];
            for (let at = stack.length - 1; at >= 0 && !full; at -= 1) {
                const step = next(stack[at]);
                if (!step) {
                    this.cut[side] = true;
                    continue;
                }
                weight += step.weight;
                count += 1;
                full = count > STACK_STEPS || weight > STACK_WEIGHT;
                if (!full) kept.push(step);
            }
            stack.splice(0, stack.length, ...kept.reverse());
        }
    }

    // The oldest entries leave the ring past its bounds, and the clock of the last one that landed stays as the base.
    private trimRing(): void {
        let over = 0;
        while (this.ring.length - over > RING_BATCHES || this.ringWeight > RING_WEIGHT) {
            const { batch, inverse, size, back } = this.ring[over];
            if (batch && inverse) this.base = { now: batch.now, seed: batch.seed };
            this.ringWeight -= size + back;
            over += 1;
        }
        this.ring.splice(0, over);
        this.start += over;
    }
}

function linesOf({ batch }: Held): LinesOp[] {
    return (batch?.ops ?? []).filter((op) => op.kind === 'lines');
}

// The ops of `first`, then those of `then`, with two changes of fields of one record in a row as one op that sets the
// later value of a field both set: a slider's drag is one change, not one a frame. No op moves past another.
function joined(first: readonly Op[], then: readonly Op[]): Op[] {
    const ops: Op[] = [];
    for (const op of [...first, ...then]) {
        const last = ops.at(-1);
        if (
            last?.kind === 'record' &&
            op.kind === 'record' &&
            last.set &&
            op.set &&
            last.type !== 'sheet' &&
            last.type === op.type &&
            last.sheet === op.sheet &&
            last.id === op.id
        ) {
            ops[ops.length - 1] = withLater(last, last.set, op.set);
        } else ops.push(op);
    }
    return ops;
}

// A change of a record's fields with the fields of a later change of the same record set over its own.
function withLater<O extends RecordOp, S extends NonNullable<O['set']>>(op: O, set: S, later: object): O {
    const fields = { ...set };
    Object.assign(fields, later);
    return { ...op, set: fields };
}
