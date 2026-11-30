// What the formula rules of an editor's workbook answered, cell by cell. A formula rule is computed in the worker that
// holds the book, so a paint reads here what the rule last answered over the cells it paints, in blocks of one of the
// rule's ranges, and each block with no answer for the values of now is asked of the worker once. A cell paints
// without the rule until its answer lands, which the Session shows as a new version. The Session owns one per book.

import { GRID_COLUMNS, GRID_ROWS } from '@workspace/formula/text';
import type { ConditionalFormatRecord, Rect } from '@workspace/lib/sheets/ops';
import type { RuleAsk } from '../engine/book/book-worker';
import type { Changed } from './view';

// One block of a rule's answers, a byte a cell from its top-left cell, 1 where the rule holds, with the cells of it
// a paint reads.
export type AnswerBlock = { bytes: Uint8Array; top: number; left: number; width: number; cells: Rect };

// `asked` and `landed` are the eras of the block's last ask and of the answer it holds.
type Held = { bytes: Uint8Array; asked: number; landed: number };

const BLOCK_ROWS = 64;
const BLOCK_COLUMNS = 64;
// The bytes all answers may hold, a block counted with what its array and key cost beside its cells.
const ANSWERS_CAP_BYTES = 64 * 1024 * 1024;
const BLOCK_OVERHEAD_BYTES = 210;

export class RuleAnswers {
    // By its record, which stays the same object while nobody changes the rule.
    private held = new WeakMap<Readonly<ConditionalFormatRecord>, Map<number, Held>>();
    private bytes = 0;
    // Rises when a value changes: an answer of an older era is shown until the one asked anew lands.
    private era = 0;
    private readonly asks = new Map<number, { block: Held; era: number }>();
    private lastAsk = 0;

    public constructor(private readonly ask: (ask: RuleAsk) => void) {}

    // The blocks that cover `part` of the rule's range `at`, asking the worker for each that holds no answer of this
    // era. `formula` is the rule as typed at its anchor cell. `read.late` is set when a block still waits for one.
    public blocks(
        sheet: string,
        rule: Readonly<ConditionalFormatRecord>,
        at: number,
        part: Rect,
        formula: Pick<RuleAsk, 'formula' | 'row' | 'column'>,
        read: { late: boolean } | undefined,
    ): AnswerBlock[] {
        if (this.bytes > ANSWERS_CAP_BYTES) {
            this.held = new WeakMap();
            this.bytes = 0;
        }
        const blocks = this.held.get(rule) ?? new Map<number, Held>();
        this.held.set(rule, blocks);
        const [top, left, bottom, right] = rule.ranges[at];
        const found: AnswerBlock[] = [];
        for (let first = part[0] - ((part[0] - top) % BLOCK_ROWS); first <= part[2]; first += BLOCK_ROWS) {
            const height = Math.min(BLOCK_ROWS, bottom - first + 1);
            for (let start = part[1] - ((part[1] - left) % BLOCK_COLUMNS); start <= part[3]; start += BLOCK_COLUMNS) {
                const width = Math.min(BLOCK_COLUMNS, right - start + 1);
                const key = (at * GRID_ROWS + first) * GRID_COLUMNS + start;
                let block = blocks.get(key);
                if (!block) {
                    block = { bytes: new Uint8Array(height * width), asked: -1, landed: -1 };
                    blocks.set(key, block);
                    this.bytes += block.bytes.length + BLOCK_OVERHEAD_BYTES;
                }
                if (block.asked !== this.era) {
                    block.asked = this.era;
                    this.lastAsk += 1;
                    this.asks.set(this.lastAsk, { block, era: this.era });
                    const rect: Rect = [first, start, first + height - 1, start + width - 1];
                    this.ask({ id: this.lastAsk, sheet, ...formula, rect });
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
        this.held = new WeakMap();
        this.bytes = 0;
        this.asks.clear();
    }
}
