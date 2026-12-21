// What the formulas of an editor's rules answered. The worker that holds the book computes them, so a paint reads here
// what a formula rule last answered over the cells it paints, in blocks of one of the rule's ranges, or the number a
// color scale's limit last had. Each with no answer for the values of now is asked for once, and the cells paint
// without the rule until its first answer. Each version in which answers landed or were dropped carries a new
// RuleAnswers over the Session's one store, so a reader that selects it renders again; an older one reads the same store.

import { GRID_COLUMNS } from '@workspace/formula/text';
import type { Rect } from '@workspace/lib/sheets/ops';
import type { RuleAsk } from '../engine/book/book-worker';
import type { Changed } from './view';

// One block of a rule's answers, a byte a cell from its top-left cell, 1 where the rule holds, with the cells of it
// a paint reads.
export type AnswerBlock = { bytes: Uint8Array; top: number; left: number; width: number; cells: Rect };

// `asked` and `landed` are the eras of the last ask and of the answer held.
type Held = { asked: number; landed: number };
type Block = Held & { bytes: Uint8Array };
// No value until the first answer lands, and null for a limit with no number.
type Limit = Held & { value: number | null | undefined };

type Store = {
    // By sheet, range and formula, all an answer depends on, so a rule in a new color keeps its answers.
    blocks: Map<string, Map<number, Block>>;
    // By sheet and formula.
    limits: Map<string, Limit>;
    bytes: number;
    // Rises when a value changes: an answer of an older era is shown until the one asked anew lands.
    era: number;
    asks: Map<number, { held: Block | Limit; era: number }>;
    lastAsk: number;
};

const BLOCK_ROWS = 64;
const BLOCK_COLUMNS = 64;
// The bytes all answers may hold, with what a block costs beside its cells, and a formula's map beside its key.
const ANSWERS_CAP_BYTES = 64 * 1024 * 1024;
const OVERHEAD_BYTES = 210;

export class RuleAnswers {
    public constructor(
        private readonly ask: (ask: RuleAsk) => void,
        private readonly store: Store = {
            blocks: new Map(),
            limits: new Map(),
            bytes: 0,
            era: 0,
            asks: new Map(),
            lastAsk: 0,
        },
    ) {}

    // The same answers under a new identity, for the version in which some landed.
    public next(): RuleAnswers {
        return new RuleAnswers(this.ask, this.store);
    }

    // The blocks that cover `part` of the rule's `range`, asking the worker for each that holds no answer of this era.
    // `formula` is the rule's stored key. `read.late` is set when a block still waits for one.
    public blocks(
        sheet: string,
        range: Readonly<Rect>,
        part: Rect,
        formula: string,
        read: { late: boolean } | undefined,
    ): AnswerBlock[] {
        const { store } = this;
        this.keepUnderCap();
        const asker = JSON.stringify([sheet, range, formula]);
        let blocks = store.blocks.get(asker);
        if (!blocks) {
            blocks = new Map();
            store.blocks.set(asker, blocks);
            store.bytes += 2 * asker.length + OVERHEAD_BYTES;
        }
        const [top, left, bottom, right] = range;
        const found: AnswerBlock[] = [];
        for (let first = part[0] - ((part[0] - top) % BLOCK_ROWS); first <= part[2]; first += BLOCK_ROWS) {
            const height = Math.min(BLOCK_ROWS, bottom - first + 1);
            for (let start = part[1] - ((part[1] - left) % BLOCK_COLUMNS); start <= part[3]; start += BLOCK_COLUMNS) {
                const width = Math.min(BLOCK_COLUMNS, right - start + 1);
                const key = first * GRID_COLUMNS + start;
                let block = blocks.get(key);
                if (!block) {
                    block = { bytes: new Uint8Array(height * width), asked: -1, landed: -1 };
                    blocks.set(key, block);
                    store.bytes += block.bytes.length + OVERHEAD_BYTES;
                }
                const rect: Rect = [first, start, first + height - 1, start + width - 1];
                this.renew(block, { sheet, formula, rect }, read);
                const cells: Rect = [
                    Math.max(first, part[0]),
                    Math.max(start, part[1]),
                    Math.min(first + height - 1, part[2]),
                    Math.min(start + width - 1, part[3]),
                ];
                found.push({ bytes: block.bytes, top: first, left: start, width, cells });
            }
        }
        return found;
    }

    // The number a color scale's limit on `sheet` last had, asking the worker when it holds none of this era: null when
    // the limit has no number, none before the first answer. `formula` is the limit's stored key.
    public limit(sheet: string, formula: string, read: { late: boolean } | undefined): number | null | undefined {
        const { store } = this;
        this.keepUnderCap();
        const asker = JSON.stringify([sheet, formula]);
        let limit = store.limits.get(asker);
        if (!limit) {
            limit = { value: undefined, asked: -1, landed: -1 };
            store.limits.set(asker, limit);
            store.bytes += 2 * asker.length + OVERHEAD_BYTES;
        }
        this.renew(limit, { sheet, formula, rect: [0, 0, 0, 0], limit: true }, read);
        return limit.value;
    }

    // The worker's answer to an ask: the bytes of a block, or a limit's number.
    public land(id: number, answer: Uint8Array | number | null): void {
        const asked = this.store.asks.get(id);
        if (!asked) return;
        this.store.asks.delete(id);
        const { held, era } = asked;
        held.landed = era;
        if (answer instanceof Uint8Array) {
            if ('bytes' in held) held.bytes.set(answer);
        } else if ('value' in held) held.value = answer;
    }

    // A version that may have moved cells drops every answer, as a kept one would color another row's cell. One that
    // changed values keeps each as the last answer until the block is asked again. Answers the RuleAnswers to show.
    public forget(changed: Changed): RuleAnswers {
        if (changed !== 'all' && changed.length === 0) return this;
        const { store } = this;
        store.era += 1;
        if (changed === 'all') {
            this.drop();
            store.asks.clear();
        }
        return this.next();
    }

    // Asks the worker for an answer of this era once, and tells the read while it is on its way.
    private renew(held: Block | Limit, ask: Omit<RuleAsk, 'id'>, read: { late: boolean } | undefined): void {
        const { store } = this;
        if (held.asked !== store.era) {
            held.asked = store.era;
            store.lastAsk += 1;
            store.asks.set(store.lastAsk, { held, era: store.era });
            this.ask({ id: store.lastAsk, ...ask });
        }
        if (read && held.landed !== store.era) read.late = true;
    }

    private keepUnderCap(): void {
        if (this.store.bytes > ANSWERS_CAP_BYTES) this.drop();
    }

    private drop(): void {
        const { store } = this;
        store.blocks.clear();
        store.limits.clear();
        store.bytes = 0;
    }
}
