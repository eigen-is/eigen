// The body of the worker that holds an editor's one workbook, a plain class so a test drives it with no worker. It
// loads the document, follows the tab's log, runs its undo and redo and builds the edits that read computed values,
// such as a sort. After each message it posts what the painting thread's copy must now hold. A recalc runs whole, one
// tick after the waiting messages, and a formula rule is asked here, over a rectangle, against settled values.

import { Telling } from '@workspace/formula';
import { GRID_ROWS } from '@workspace/formula/text';
import type { Rect } from '@workspace/lib/sheets/ops';
import { isStructural } from '@workspace/lib/sheets/ops';
import type { RefusalKey } from '@workspace/lib/sheets/refusal';
import { readEntry } from '@workspace/lib/sheets/yjs-state';
import type { Intent } from './derive';
import { deriveOps } from './derive';
import type { DressPart, DressPost } from './dress';
import { DRESS_PARTS } from './dress';
import { engineBook, limitNumber, ruleHolds } from './handle';
import { blankBook, loadBook } from './load-book';
import type { Notice, Outcome } from './log';
import { Log } from './log';
import type { Run, ValuePost } from './value-view';
import type { Workbook } from './workbook';

// A formula rule's stored key, asked at every cell of a rectangle of a sheet, or a color scale's `limit`, asked for its
// number at A1.
export type RuleAsk = { id: number; sheet: string; formula: string; rect: Rect; limit?: true };

// What the tab sends: the stored document, the entries its log gained at `at`, one press of undo or redo, an edit
// the worker builds over the computed book, or a rule to ask over a rectangle.
export type ToWorker =
    | { t: 'load'; snapshot: string | undefined; entries: readonly (string | null)[] }
    | { t: 'log'; at: number; entries: readonly (string | null)[]; own: boolean; join?: number }
    | { t: 'undo'; redo: boolean; now: number; seed: number }
    | { t: 'derive'; intent: Intent; now: number; seed: number }
    | ({ t: 'ask' } & RuleAsk);

// What the copy must now hold, one post per `log`, `undo` or `derive` message, which `taken` counts. A `fresh` post
// starts the copy over.
type BookPost = {
    t: 'book';
    taken: number;
    fresh: boolean;
    g: number;
    refusal?: RefusalKey;
    notice?: Notice;
    made?: string;
    steps: [undo: number, redo: number];
    dress?: DressPost;
    values: ValuePost;
    settled: boolean;
};

// `reload` has the tab load the document in a new worker: an entry stands before the ones this one can take back. A
// rule's `bytes` are one a cell in row order, 1 where it holds, and a limit's `value` is null when it has no number.
export type FromWorker =
    | BookPost
    | { t: 'reload' }
    | { t: 'answers'; id: number; bytes: Uint8Array }
    | { t: 'limit'; id: number; value: number | null };

export class BookWorker {
    private book: Workbook = blankBook();
    // None while the book is not the document's: a refused load, or a book behind its log.
    private log: Log | undefined;
    private taken = 0;
    private telling = new Telling();
    // Whether the messages so far left values to compute.
    private due = false;

    public constructor(private readonly post: (message: FromWorker, transfer: Transferable[]) => void) {}

    public take(message: ToWorker): void {
        if (message.t === 'load') this.load(message.snapshot, message.entries);
        else if (message.t === 'ask') this.answer(message);
        else if (message.t === 'derive') {
            // The intent reads settled values, and the recalc's post must not yet count it as taken.
            this.recalc();
            this.taken += 1;
            const ops = deriveOps(engineBook(this.book), message.intent);
            this.tell(this.log?.derive(ops, message.now, message.seed) ?? { wrote: [] });
        } else {
            this.taken += 1;
            const outcome =
                message.t === 'log'
                    ? this.log?.take(message.at, message.entries, message.own, message.join)
                    : this.log?.press(message.redo, message.now, message.seed);
            if (outcome === null) {
                this.log = undefined;
                this.post({ t: 'reload' }, []);
            } else this.tell(outcome ?? { wrote: [] });
        }
    }

    // Computes what the messages so far left to compute, whole, and posts the values it changed.
    public recalc(): void {
        if (!this.due) return;
        this.due = false;
        const { book } = this;
        const { changed } = book.engine.recalc();
        const ids = [...book.sheets.keys()];
        const runs: Run[] = [];
        for (let at = 0; at < changed.length; at += 4) {
            this.give(runs, ids[changed[at]], changed[at + 1], changed[at + 2], changed[at + 3]);
        }
        this.send({ ...this.state(), fresh: false, values: this.values(runs) });
    }

    private load(snapshot: string | undefined, entries: readonly (string | null)[]): void {
        const loaded = loadBook(snapshot, entries.map(readEntry));
        this.book = typeof loaded === 'string' ? blankBook() : loaded;
        this.log = typeof loaded === 'string' ? undefined : new Log(loaded, entries.length);
        this.taken = 0;
        this.telling = new Telling();
        this.send({
            ...this.state(),
            fresh: true,
            refusal: typeof loaded === 'string' ? loaded : undefined,
            dress: this.dress(null),
            values: this.everything(),
        });
    }

    // What every post says of the book as it is now.
    private state(): Pick<BookPost, 't' | 'taken' | 'g' | 'steps' | 'settled'> {
        const { book, log, taken } = this;
        this.due = !book.engine.settled();
        return { t: 'book', taken, g: book.g, steps: log?.steps() ?? [0, 0], settled: !this.due };
    }

    // The post after entries of the log or a press. A refused batch too can leave a formula to compute and give a text
    // or a formula another id, so its values are given like those of one that stays.
    private tell({ wrote, refusal, notice, made }: Outcome): void {
        // Lines, a move, a sheet and a sheet's fields can change any formula and any part: the copy takes all anew. A
        // reorder changes its rectangle's cells and its sheet's looks, extras and comments.
        const whole =
            !wrote ||
            wrote.some(
                (op) => (isStructural(op) && op.kind !== 'reorder') || (op.kind === 'record' && op.type === 'sheet'),
            );
        const parts = new Map<string, Set<DressPart>>();
        // The rows of each column the inputs wrote, as one span: an inverse names most cells its op wrote, and a paste
        // lists its cells one by one.
        const written = new Map<string, Map<number, [top: number, bottom: number]>>();
        const widen = (sheet: string, column: number, top: number, bottom: number) => {
            const columns = written.get(sheet) ?? new Map<number, [number, number]>();
            written.set(sheet, columns);
            const span = columns.get(column);
            columns.set(column, span ? [Math.min(span[0], top), Math.max(span[1], bottom)] : [top, bottom]);
        };
        for (const op of whole ? [] : wrote) {
            if (op.kind === 'sheet') continue;
            const changed = parts.get(op.sheet) ?? new Set();
            if (op.kind === 'record') changed.add('records');
            else if (op.kind === 'reorder') {
                changed.add('records').add('bands').add('extras');
                const [top, left, bottom, right] = op.rect;
                for (let column = left; column <= right; column += 1) widen(op.sheet, column, top, bottom);
            } else if (op.kind === 'format' && 'lines' in op) changed.add(op.lines);
            else if (op.kind === 'format') {
                // A format of cells writes the runs of their rich texts and their links too.
                changed.add('bands').add('extras');
            } else if (op.kind === 'input') {
                for (const [[top, left, bottom, right], cell] of op.runs ?? []) {
                    if (cell?.s || cell?.link || cell?.qp) changed.add('extras');
                    for (let column = left; column <= right; column += 1) {
                        widen(op.sheet, column, top, bottom);
                    }
                }
                for (const [row, column, cell] of op.cells ?? []) {
                    if (cell?.s || cell?.link || cell?.qp) changed.add('extras');
                    widen(op.sheet, column, row, row);
                }
            }
            if (changed.size > 0) parts.set(op.sheet, changed);
        }
        const runs: Run[] = [];
        for (const [sheet, columns] of written) {
            for (const [column, [top, bottom]] of columns) this.give(runs, sheet, column, top, bottom);
        }
        this.send({
            ...this.state(),
            fresh: false,
            refusal,
            notice,
            made,
            dress: whole ? this.dress(null) : parts.size > 0 ? this.dress(parts) : undefined,
            values: whole ? this.everything() : this.values(runs),
        });
    }

    // An ask reads settled values, so what is left to compute is computed first.
    private answer({ id, sheet, formula, rect: [top, left, bottom, right], limit }: RuleAsk): void {
        this.recalc();
        const ask = this.book.ask(sheet, formula);
        if (limit) {
            this.send({ t: 'limit', id, value: limitNumber(ask(top, left)) });
            return;
        }
        const bytes = new Uint8Array((bottom - top + 1) * (right - left + 1));
        let at = 0;
        for (let r = top; r <= bottom; r += 1) {
            for (let c = left; c <= right; c += 1) {
                bytes[at] = ruleHolds(ask(r, c)) ? 1 : 0;
                at += 1;
            }
        }
        this.send({ t: 'answers', id, bytes });
    }

    // The parts of the sheets a batch changed, or with null every part of every sheet.
    private dress(parts: ReadonlyMap<string, ReadonlySet<DressPart>> | null): DressPost {
        const { book } = this;
        const order = [...book.sheets.keys()];
        if (!parts) return { order, sheets: order.map((id) => book.worn(id, DRESS_PARTS)) };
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
        return { all, ...this.values(runs) };
    }

    // The runs with the texts they name that the copy has yet to hear of, and the text the book now holds.
    private values(runs: Run[]): ValuePost {
        return { runs, news: this.telling.take(), text: this.book.engine.hostText() };
    }

    private give(runs: Run[], sheet: string, column: number, top: number, bottom: number): void {
        if (!this.book.sheets.has(sheet)) return;
        runs.push({ sheet, column, top, ...this.book.engine.give(sheet, column, top, bottom, this.telling) });
    }

    // Every typed array of a post is handed over, never copied.
    private send(message: Exclude<FromWorker, { t: 'reload' }>): void {
        if (message.t !== 'book') {
            this.post(message, message.t === 'answers' ? [message.bytes.buffer] : []);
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
