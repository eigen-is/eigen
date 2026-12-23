// What the formulas of an editor's rules answered. The worker that holds the book computes them, so a paint reads here
// what a formula rule last answered over the cells it paints, in blocks of one of the rule's ranges, or the number a
// color scale's limit last had. Each with no answer for the values of now is asked for once, and the cells paint
// without the rule until its first answer. Each version in which answers landed or were dropped carries a new
// RuleAnswers over the Session's one store, so a reader that selects it renders again; an older one reads the same store.

import { GRID_COLUMNS } from '@workspace/formula/text';
import type { Rect } from '@workspace/lib/sheets/ops';
import { WHOLE_GRID } from '@workspace/lib/sheets/rect';
import type { RuleAnswer, RuleAsk } from '../engine/book/book-worker';
import type { ChangedCells } from '../engine/book/value-view';
import type { Changed } from './view';

// One block of a rule's answers, a byte a cell from its top-left cell, 1 where the rule holds, with the cells of it
// a paint reads.
type AnswerBlock = { bytes: Uint8Array; top: number; left: number; width: number; cells: Rect };

// No answer until the first one lands. `asked` and `landed` are the eras of the last ask and of the answer held.
type Held = { answer: RuleAnswer | undefined; asked: number; landed: number };

type Store = {
    // By all an answer depends on, such as the sheet, range and formula, so a rule in a new color keeps its answers:
    // each block by its first cell, or a limit's one answer.
    held: Map<string, Map<number, Held>>;
    bytes: number;
    // Rises when a value changes: an answer of an older era is shown until the one asked anew lands.
    era: number;
    asks: Map<number, { held: Held; era: number; sheet: string; rect?: Rect }>;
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
        private readonly store: Store = { held: new Map(), bytes: 0, era: 0, asks: new Map(), lastAsk: 0 },
    ) {}

    // The same answers under a new identity, for the version in which some landed.
    public next(): RuleAnswers {
        return new RuleAnswers(this.ask, this.store);
    }

    // The answered blocks that cover `part` of the rule's `range`, asking the worker for each with no answer of this
    // era, which sets `read.late`. `formula` is the rule's stored key.
    public blocks(
        sheet: string,
        range: Readonly<Rect>,
        part: Rect,
        formula: string,
        read: { late: boolean } | undefined,
    ): AnswerBlock[] {
        const blocks = this.heldBy([sheet, range, formula]);
        const [top, left, bottom, right] = range;
        const found: AnswerBlock[] = [];
        for (let first = part[0] - ((part[0] - top) % BLOCK_ROWS); first <= part[2]; first += BLOCK_ROWS) {
            const height = Math.min(BLOCK_ROWS, bottom - first + 1);
            for (let start = part[1] - ((part[1] - left) % BLOCK_COLUMNS); start <= part[3]; start += BLOCK_COLUMNS) {
                const width = Math.min(BLOCK_COLUMNS, right - start + 1);
                const rect: Rect = [first, start, first + height - 1, start + width - 1];
                const key = first * GRID_COLUMNS + start;
                const bytes = this.answer(blocks, key, height * width, { sheet, formula, rect }, read);
                if (!(bytes instanceof Uint8Array)) continue;
                const cells: Rect = [
                    Math.max(first, part[0]),
                    Math.max(start, part[1]),
                    Math.min(first + height - 1, part[2]),
                    Math.min(start + width - 1, part[3]),
                ];
                found.push({ bytes, top: first, left: start, width, cells });
            }
        }
        return found;
    }

    // The number a color scale's limit on `sheet` last had, null for none, asking the worker as `blocks` does.
    public limit(sheet: string, formula: string, read: { late: boolean } | undefined): number | null {
        const limit = this.answer(this.heldBy([sheet, formula]), 0, 0, { sheet, formula }, read);
        return typeof limit === 'number' ? limit : null;
    }

    // Takes an answer and returns the cells it may color anew: of a block the rows that differ from its last answer, and
    // for a limit at another number, which any scale may read, the whole sheet.
    public land(id: number, answer: RuleAnswer): ChangedCells {
        const asked = this.store.asks.get(id);
        if (!asked) return [];
        this.store.asks.delete(id);
        const { held, era, sheet, rect } = asked;
        const last = held.answer;
        held.answer = answer;
        held.landed = era;
        if (!(answer instanceof Uint8Array) || !rect) return last === answer ? [] : [[sheet, WHOLE_GRID]];
        if (!(last instanceof Uint8Array)) return [[sheet, rect]];
        const [top, left, , right] = rect;
        const first = answer.findIndex((holds, at) => holds !== last[at]);
        if (first < 0) return [];
        const end = answer.findLastIndex((holds, at) => holds !== last[at]);
        const width = right - left + 1;
        return [[sheet, [top + Math.floor(first / width), left, top + Math.floor(end / width), right]]];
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

    private heldBy(asker: readonly unknown[]): Map<number, Held> {
        const { store } = this;
        if (store.bytes > ANSWERS_CAP_BYTES) this.drop();
        const key = JSON.stringify(asker);
        let answers = store.held.get(key);
        if (!answers) {
            answers = new Map();
            store.held.set(key, answers);
            store.bytes += 2 * key.length + OVERHEAD_BYTES;
        }
        return answers;
    }

    // The last answer held under `key`, over `cells` cells: one of this era is asked of the worker once, and the read
    // is late while it is on its way.
    private answer(
        answers: Map<number, Held>,
        key: number,
        cells: number,
        ask: Omit<RuleAsk, 'id'>,
        read: { late: boolean } | undefined,
    ): RuleAnswer | undefined {
        const { store } = this;
        let held = answers.get(key);
        if (!held) {
            held = { answer: undefined, asked: -1, landed: -1 };
            answers.set(key, held);
            store.bytes += cells + OVERHEAD_BYTES;
        }
        if (held.asked !== store.era) {
            held.asked = store.era;
            store.lastAsk += 1;
            store.asks.set(store.lastAsk, { held, era: store.era, sheet: ask.sheet, rect: ask.rect });
            this.ask({ id: store.lastAsk, ...ask });
        }
        if (read && held.landed !== store.era) read.late = true;
        return held.answer;
    }

    private drop(): void {
        this.store.held.clear();
        this.store.bytes = 0;
    }
}
