// What the formula rules of an editor's workbook answered, cell by cell. A formula rule is computed in the worker that
// holds the book, so a paint reads here what the rule last answered over the cells it paints, in blocks of one of the
// rule's ranges, and each block with no answer for the values of now is asked of the worker once. A cell paints
// without the rule until its answer lands, which the Session shows as a new version. The Session owns one per book.

import { GRID_COLUMNS } from '@workspace/formula/text';
import type { Rect } from '@workspace/lib/sheets/ops';
import type { RuleAsk } from '../engine/book/book-worker';
import type { Changed } from './view';

// One block of a rule's answers, a byte a cell from its top-left cell, 1 where the rule holds, with the cells of it
// a paint reads.
export type AnswerBlock = { bytes: Uint8Array; top: number; left: number; width: number; cells: Rect };

// `asked` and `landed` are the eras of the block's last ask and of the answer it holds.
type Held = { bytes: Uint8Array; asked: number; landed: number };

const BLOCK_ROWS = 64;
const BLOCK_COLUMNS = 64;
// The bytes all answers may hold, with what a block costs beside its cells, and a formula's map beside its key.
const ANSWERS_CAP_BYTES = 64 * 1024 * 1024;
const OVERHEAD_BYTES = 210;

export class RuleAnswers {
    // By sheet, range and formula, all an answer depends on, so a rule in a new color keeps its answers.
    private readonly held = new Map<string, Map<number, Held>>();
    private bytes = 0;
    // Rises when a value changes: an answer of an older era is shown until the one asked anew lands.
    private era = 0;
    private readonly asks = new Map<number, { block: Held; era: number }>();
    private lastAsk = 0;

    public constructor(private readonly ask: (ask: RuleAsk) => void) {}

    // The blocks that cover `part` of the rule's `range`, asking the worker for each that holds no answer of this era.
    // `formula` is the rule's stored key. `read.late` is set when a block still waits for one.
    public blocks(
        sheet: string,
        range: Readonly<Rect>,
        part: Rect,
        formula: string,
        read: { late: boolean } | undefined,
    ): AnswerBlock[] {
        if (this.bytes > ANSWERS_CAP_BYTES) {
            this.held.clear();
            this.bytes = 0;
        }
        const asker = JSON.stringify([sheet, range, formula]);
        let blocks = this.held.get(asker);
        if (!blocks) {
            blocks = new Map();
            this.held.set(asker, blocks);
            this.bytes += 2 * asker.length + OVERHEAD_BYTES;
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
                    this.bytes += block.bytes.length + OVERHEAD_BYTES;
                }
                if (block.asked !== this.era) {
                    block.asked = this.era;
                    this.lastAsk += 1;
                    this.asks.set(this.lastAsk, { block, era: this.era });
                    const rect: Rect = [first, start, first + height - 1, start + width - 1];
                    this.ask({ id: this.lastAsk, sheet, formula, rect });
                }
                if (read && block.landed !== this.era) read.late = true;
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

    // The worker's answer to an ask.
    public land(id: number, bytes: Uint8Array): void {
        const asked = this.asks.get(id);
        if (!asked) return;
        this.asks.delete(id);
        asked.block.bytes.set(bytes);
        asked.block.landed = asked.era;
    }

    // A version that may have moved cells drops every answer, as a kept one would color another row's cell. One that
    // changed values keeps each as the last answer until the block is asked again.
    public forget(changed: Changed): void {
        if (changed !== 'all' && changed.length === 0) return;
        this.era += 1;
        if (changed !== 'all') return;
        this.held.clear();
        this.bytes = 0;
        this.asks.clear();
    }
}
