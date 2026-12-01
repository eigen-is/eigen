// The tab's log as its worker follows it: a ring of the newest entries by their place in the log, each with the
// inverse the book returned, and the tab's stacks of undo and redo steps. Entries at the log's end land on top. Ones a
// peer got in earlier do too when they commute with those they overtook; otherwise the overtaken ones are taken back
// and all land again in the log's order. A press of undo or redo lands here at once, as a batch at the end of the
// log, and is handed back as the text the tab appends. The ring and the stacks are bounded by count and by weight.

import { MAX_BATCH_JSON } from '@workspace/lib/sheets/limits';
import type { Batch, Op } from '@workspace/lib/sheets/ops';
import { isStructural } from '@workspace/lib/sheets/ops';
import type { RefusalKey } from '@workspace/lib/sheets/refusal';
import { Refusal } from '@workspace/lib/sheets/refusal';
import { readEntry } from '@workspace/lib/sheets/yjs-state';
import { applyOps } from './apply-ops';
import { commutes } from './commutes';
import { shiftOps } from './shift-ops';
import { stillHolding } from './still-holding';
import type { Workbook } from './workbook';

// Why the tab's person is told something: an own edit the log's order refused in the end, an edit too large to
// undo, a step too large to send, and a press on a stack or a step that peers' edits emptied.
export type Notice = 'edit-lost' | 'no-undo' | 'step-too-large' | 'undo-lost' | 'redo-lost';

// What a message did to the book. `wrote` holds the ops whose targets may now read differently, or is null when any
// part of the book may. `refusal` is why an own batch did not land, and `made` the text of a press's batch.
export type Outcome = { wrote: Op[] | null; refusal?: RefusalKey; notice?: Notice; made?: string };

// One entry of the log: `batch` is null when the entry is no batch of this book's generation, `inverse` null when it
// did not land. `size` is the length of its text and `back` that of its inverse's.
type Held = { batch: Batch | null; inverse: Op[] | null; own: boolean; size: number; back: number };
// One step of undo or redo: `apply` takes back `written`. `structural` says one of them renumbers places.
type Step = { apply: Op[]; written: Op[]; weight: number; structural: boolean };

// The ring holds the inverses of peers' batches too, the stacks only the tab's own edits. A weight counts the code
// units of JSON text, of which the worker's heap holds two to six times as many bytes.
const RING_BATCHES = 200;
const RING_WEIGHT = 16 * 1024 * 1024;
const STACK_STEPS = 200;
const STACK_WEIGHT = 32 * 1024 * 1024;
// Each line span a batch inserts cuts every step across it in two, so a batch that inserts more spans ends the steps
// instead. An insert of one gesture has one span and an undo of a filtered delete one per run of shown rows, at most
// this many over 131,072 rows; a delete leaves what a step names in one piece, so its spans count nothing.
const SHIFT_SPANS = 65_536;

export class Log {
    // `ring[i]` is the entry at log index `start + i`, and `base` the clock the book had before them.
    private readonly ring: Held[] = [];
    private start: number;
    private base: { now: number; seed: number };
    // The undo steps, then the redo steps, each the newest last, and whether a peer's batch took a step off each.
    private readonly stacks: [Step[], Step[]] = [[], []];
    private readonly cut: [boolean, boolean] = [false, false];
    // The weights of the ring's entries and of both stacks' steps, kept as they change rather than summed each batch.
    private ringWeight = 0;
    private stackWeight = 0;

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

    // The entries the tab's log gained at index `at`, as stored. Null when they stand before the ring: the book is
    // then behind its log for good, and the tab loads the document again.
    public take(at: number, entries: readonly (string | null)[], own: boolean): Outcome | null {
        const from = at - this.start;
        if (from < 0 || from > this.ring.length) return null;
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
        if (onTop) {
            // The tab showed its own batch before it was sent: one that did not land leaves the book to show whole.
            let whole = false;
            const wrote: Op[][] = [];
            for (const held of late) {
                const refusal = this.land(held);
                if (held.inverse) outcome.notice = this.landedOnTop(held) ?? outcome.notice;
                else whole ||= own;
                if (own) outcome.refusal = refusal ?? outcome.refusal;
                wrote.push(held.batch?.ops ?? [], held.inverse ?? []);
            }
            if (!whole) outcome.wrote = wrote.flat();
        } else {
            for (const held of landed.toReversed()) applyOps(this.book, held.inverse ?? []);
            for (const held of this.ring.slice(from)) {
                const before = held.inverse !== null;
                this.land(held);
                if (held.own && before && !held.inverse) outcome.notice = 'edit-lost';
            }
            for (const side of [0, 1] as const) {
                this.cut[side] ||= this.stacks[side].length > 0;
                this.stacks[side].length = 0;
            }
            this.stackWeight = 0;
        }
        if (overtaken.length > 0) {
            // The clock is that of the log's last batch that landed, whichever batch landed last here.
            const last = this.ring.findLast(({ inverse }) => inverse !== null)?.batch ?? this.base;
            this.book.setClock(last.now, last.seed);
        }
        this.trimRing();
        return outcome;
    }

    // One press of undo or redo: the newest step, cut to what still holds what its edit left, lands as a batch of
    // its own at the end of the log as this book holds it, and its inverse is the step of the other stack.
    public press(redo: boolean, now: number, seed: number): Outcome {
        const side = redo ? 1 : 0;
        const lost = redo ? 'redo-lost' : 'undo-lost';
        const step = this.stacks[side].pop();
        if (!step) return { wrote: [], notice: this.cut[side] ? lost : undefined };
        this.stackWeight -= step.weight;
        const ops = stillHolding(this.book, step.apply, step.written);
        if (ops.length === 0) return { wrote: [], notice: lost };
        const batch: Batch = { g: this.book.g, now, seed, ops };
        const made = JSON.stringify(batch);
        // A text past the bound reads as no batch on every reader, so the step is dropped before the book takes it.
        if (made.length > MAX_BATCH_JSON) return { wrote: [], notice: 'step-too-large' };
        const held: Held = { batch, inverse: null, own: true, size: made.length, back: 0 };
        const refusal = this.land(held);
        if (!held.inverse) return { wrote: ops, refusal };
        this.ring.push(held);
        this.ringWeight += held.size;
        this.trimRing();
        const notice = this.push(redo ? 0 : 1, held);
        return { wrote: [...ops, ...held.inverse], notice, made };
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

    // The stacks after a batch landed on top. The tab's own is its newest undo step and ends its redo steps. Any other
    // ends the steps that renumber places, the newest of them and every step below it, or every step when it inserts
    // more than SHIFT_SPANS spans, and each of its row and column edits shifts the steps left, or drops one it leaves
    // nothing of.
    private landedOnTop(held: Held): Notice | undefined {
        if (held.own) {
            this.stackWeight -= weigh(this.stacks[1]);
            this.stacks[1].length = 0;
            this.cut.fill(false);
            const notice = this.push(0, held);
            // An own edit too large to undo is no step, but its lines still move the older steps, as a peer's do.
            if (!notice) return undefined;
        }
        let inserted = 0;
        for (const op of held.batch?.ops ?? []) if (op.kind === 'lines' && op.insert) inserted += op.spans.length;
        for (const side of [0, 1] as const) {
            const stack = this.stacks[side];
            const ended =
                inserted > SHIFT_SPANS ? stack.length : stack.findLastIndex(({ structural }) => structural) + 1;
            let kept = ended > 0 ? stack.slice(ended) : stack;
            for (const op of held.batch?.ops ?? []) {
                if (op.kind !== 'lines') continue;
                kept = kept.flatMap((step) => {
                    const apply = shiftOps(step.apply, op);
                    const written = shiftOps(step.written, op);
                    return apply && written ? [{ ...step, apply, written }] : [];
                });
            }
            this.cut[side] ||= kept.length < stack.length;
            if (kept === stack) continue;
            this.stackWeight += weigh(kept) - weigh(stack);
            stack.splice(0, stack.length, ...kept);
        }
        return held.own ? 'no-undo' : undefined;
    }

    // A landed own batch as the newest step of a stack, the oldest steps leaving past the bounds. An inverse past the
    // batch bound could never be sent, so its edit stays without a step; an edit with no inverse changed nothing.
    private push(side: 0 | 1, { batch, inverse, size, back }: Held): Notice | undefined {
        if (!batch || !inverse || inverse.length === 0) return undefined;
        if (back > MAX_BATCH_JSON) return 'no-undo';
        const structural = batch.ops.some(isStructural) || inverse.some(isStructural);
        this.stacks[side].push({ apply: inverse, written: batch.ops, weight: size + back, structural });
        this.stackWeight += size + back;
        const [undo, redo] = this.stacks;
        while (undo.length + redo.length > STACK_STEPS || this.stackWeight > STACK_WEIGHT) {
            this.stackWeight -= (undo.shift() ?? redo.shift())?.weight ?? 0;
        }
        return undefined;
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

function weigh(steps: readonly Step[]): number {
    let weight = 0;
    for (const step of steps) weight += step.weight;
    return weight;
}
