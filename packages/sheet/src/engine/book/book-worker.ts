// The body of the worker that holds an editor's one workbook, a plain class so a test drives it with no worker. It
// loads the document, takes batches in the order they are posted, and after each message posts what the painting
// thread's copy must now hold: the parts of the dress a batch changed and the rows of values it wrote, as typed arrays
// the post transfers. A recalc runs whole, one tick after the batches that wait, and posts the values it changed.
// A formula rule is asked here, over a rectangle, against settled values.

import { Telling } from '@workspace/formula';
import { GRID_ROWS, sheetFinder, storedText } from '@workspace/formula/text';
import type { Batch, Op, Rect } from '@workspace/lib/sheets/ops';
import { isStructural } from '@workspace/lib/sheets/ops';
import type { RefusalKey } from '@workspace/lib/sheets/refusal';
import { Refusal } from '@workspace/lib/sheets/refusal';
import { applyOps } from './apply-ops';
import type { DressPart, DressPost } from './dress';
import { DRESS_PARTS } from './dress';
import { blankBook, loadBook } from './load-book';
import type { Run, ValuePost } from './value-view';
import type { Workbook } from './workbook';

// A formula rule as typed at its anchor cell, asked at every cell of a rectangle of a sheet.
export type RuleAsk = { id: number; sheet: string; formula: string; row: number; column: number; rect: Rect };

export type ToWorker =
    | { t: 'load'; snapshot: string | undefined; batches: readonly (Batch | null)[] }
    | { t: 'batch'; batch: Batch }
    | ({ t: 'ask' } & RuleAsk);

// What the copy must now hold. `fresh` is a load: the copy starts over, and `refusal` is why it shows the blank book.
// After a batch `refusal` is why none of it landed. `settled` says the values are those of a finished recalc.
export type BookPost = {
    t: 'book';
    fresh: boolean;
    refusal?: RefusalKey;
    dress?: DressPost;
    values: ValuePost;
    settled: boolean;
};

// A rule's answers over its rectangle, a byte a cell in row order: 1 where the rule holds.
export type FromWorker = BookPost | { t: 'answers'; id: number; bytes: Uint8Array };

export class BookWorker {
    private book: Workbook = blankBook();
    private telling = new Telling();
    // Whether the messages so far left values to compute.
    private due = false;

    public constructor(private readonly post: (message: FromWorker, transfer: Transferable[]) => void) {}

    public take(message: ToWorker): void {
        if (message.t === 'load') this.load(message.snapshot, message.batches);
        else if (message.t === 'batch') this.land(message.batch);
        else this.answer(message);
    }

    // Computes what the messages so far left to compute, whole, and posts the values it changed.
    public recalc(): void {
        if (!this.due) return;
        this.due = false;
        const { book } = this;
        const { changed } = book.engine.recalc(Number.POSITIVE_INFINITY);
        const ids = [...book.sheets.keys()];
        const runs: Run[] = [];
        for (let at = 0; at < changed.length; at += 4) {
            this.give(runs, ids[changed[at]], changed[at + 1], changed[at + 2], changed[at + 3]);
        }
        this.send({ t: 'book', fresh: false, values: { runs, news: this.telling.take() }, settled: true });
    }

    private load(snapshot: string | undefined, batches: readonly (Batch | null)[]): void {
        const loaded = loadBook(snapshot, batches);
        this.book = typeof loaded === 'string' ? blankBook() : loaded;
        this.telling = new Telling();
        this.due = !this.book.engine.settled();
        this.send({
            t: 'book',
            fresh: true,
            refusal: typeof loaded === 'string' ? loaded : undefined,
            dress: this.dress(new Map()),
            values: this.everything(),
            settled: !this.due,
        });
    }

    // A batch of another generation is skipped whole, as a load skips it, and a refused one leaves the book as it was.
    private land({ g, now, seed, ops }: Batch): void {
        const { book } = this;
        let inverse: Op[] = [];
        let refusal: RefusalKey | undefined;
        if (g === book.g) {
            try {
                inverse = applyOps(book, ops);
                book.setClock(now, seed);
            } catch (error) {
                if (!(error instanceof Refusal)) throw error;
                refusal = error.key;
            }
        }
        // A refused batch too can leave a formula to compute: the one it wrote over and put back.
        this.due = !book.engine.settled();
        // A refused batch landed and was taken back, which can give a text or a formula another id: its values are
        // given like those of one that stays.
        const landed = g === book.g ? [...ops, ...inverse] : [];
        // Lines, a move, a sheet and a sheet's fields can change any formula and any part: the copy takes all anew.
        const whole = landed.some((op) => isStructural(op) || (op.kind === 'record' && op.type === 'sheet'));
        const parts = new Map<string, Set<DressPart>>();
        // The rows of each column the inputs wrote, as one span: an inverse names most cells its op wrote, and a paste
        // lists its cells one by one.
        const written = new Map<string, Map<number, [top: number, bottom: number]>>();
        const give = (sheet: string, column: number, top: number, bottom: number) => {
            const columns = written.get(sheet) ?? new Map<number, [number, number]>();
            written.set(sheet, columns);
            const span = columns.get(column);
            columns.set(column, span ? [Math.min(span[0], top), Math.max(span[1], bottom)] : [top, bottom]);
        };
        for (const op of whole ? [] : landed) {
            if (op.kind === 'sheet') continue;
            const changed = parts.get(op.sheet) ?? new Set();
            if (op.kind === 'record') changed.add('records');
            else if (op.kind === 'format' && 'lines' in op) changed.add(op.lines);
            else if (op.kind === 'format') {
                // A format of cells writes the runs of their rich texts and their links too.
                changed.add('bands').add('extras');
            } else if (op.kind === 'input') {
                for (const [[top, left, bottom, right], cell] of op.runs ?? []) {
                    if (cell?.s || cell?.link || cell?.qp) changed.add('extras');
                    for (let column = left; column <= right; column += 1) {
                        give(op.sheet, column, top, bottom);
                    }
                }
                for (const [row, column, cell] of op.cells ?? []) {
                    if (cell?.s || cell?.link || cell?.qp) changed.add('extras');
                    give(op.sheet, column, row, row);
                }
            }
            if (changed.size > 0) parts.set(op.sheet, changed);
        }
        const runs: Run[] = [];
        for (const [sheet, columns] of written) {
            for (const [column, [top, bottom]] of columns) this.give(runs, sheet, column, top, bottom);
        }
        this.send({
            t: 'book',
            fresh: false,
            refusal,
            dress: (whole || parts.size > 0) && refusal === undefined ? this.dress(parts, whole) : undefined,
            values: whole ? this.everything() : { runs, news: this.telling.take() },
            settled: !this.due,
        });
    }

    // An ask reads settled values, so what is left to compute is computed first. A rule's formula colors a cell where
    // its answer is TRUE or a number other than 0, as the styler of a formula rule reads an answer.
    private answer({ id, sheet, formula, row, column, rect: [top, left, bottom, right] }: RuleAsk): void {
        this.recalc();
        const { book } = this;
        const named = [...book.sheets.keys()].map((held) => ({ id: held, name: book.records.fields(held).name }));
        const stored = storedText(formula, row, column, sheetFinder(named));
        const bytes = new Uint8Array((bottom - top + 1) * (right - left + 1));
        if (typeof stored === 'string' && book.sheets.has(sheet)) {
            const ask = book.engine.compile(sheet, stored);
            let at = 0;
            for (let r = top; r <= bottom; r += 1) {
                for (let c = left; c <= right; c += 1) {
                    const raw = ask(r, c);
                    bytes[at] = (typeof raw === 'boolean' ? raw : !!Number(raw)) ? 1 : 0;
                    at += 1;
                }
            }
        }
        this.send({ t: 'answers', id, bytes });
    }

    // The parts of the sheets a batch changed, or with `whole` every part of every sheet.
    private dress(parts: ReadonlyMap<string, ReadonlySet<DressPart>>, whole = true): DressPost {
        const { book } = this;
        const order = [...book.sheets.keys()];
        if (whole) return { order, sheets: order.map((id) => book.worn(id, DRESS_PARTS)) };
        const sheets = [...parts].flatMap(([id, changed]) =>
            book.sheets.has(id) ? [book.worn(id, [...changed])] : [],
        );
        return { order, sheets };
    }

    private everything(): ValuePost {
        const { book } = this;
        const all = [...book.sheets.keys()];
        const runs: Run[] = [];
        for (const id of all) {
            const last = book.engine.lastColumn(id);
            // A column that holds no cell is left out: the view reads it as empty.
            for (let column = 0; column <= last; column += 1) {
                if (book.engine.columnLength(id, column) > 0) this.give(runs, id, column, 0, GRID_ROWS - 1);
            }
        }
        return { all, runs, news: this.telling.take() };
    }

    private give(runs: Run[], sheet: string, column: number, top: number, bottom: number): void {
        if (!this.book.sheets.has(sheet)) return;
        runs.push({ sheet, column, top, ...this.book.engine.give(sheet, column, top, bottom, this.telling) });
    }

    // Every typed array of a post is handed over, never copied.
    private send(message: FromWorker): void {
        if (message.t === 'answers') {
            this.post(message, [message.bytes.buffer]);
            return;
        }
        const transfer: Transferable[] = [];
        const { values, dress } = message;
        for (const { kind, num, shape } of values.runs) transfer.push(kind.buffer, num.buffer, shape.buffer);
        for (const { ids, ends } of [...values.news.texts, ...values.news.shapes])
            transfer.push(ids.buffer, ends.buffer);
        for (const { bands } of dress?.sheets ?? []) if (bands) transfer.push(bands.flat.buffer);
        this.post(message, transfer);
    }
}
