// The body of the worker that holds an editor's one workbook, a plain class so a test drives it with no worker. It
// loads the document, follows the tab's log through the entries the tab posts, runs its undo and redo, and builds the
// edits that read computed values, such as a sort. After each message it posts what the painting thread's copy must
// now hold: the dress parts and value rows a batch changed, as typed arrays the post transfers, or the whole book. A
// recalc runs whole, one tick after the messages that wait, and a formula rule is asked here, over a rectangle,
// against settled values.

import { Telling } from '@workspace/formula';
import { GRID_ROWS } from '@workspace/formula/text';
import type { WorkbookWeight } from '@workspace/lib/sheets/limits';
import type { Rect } from '@workspace/lib/sheets/ops';
import { isStructural } from '@workspace/lib/sheets/ops';
import type { RefusalKey } from '@workspace/lib/sheets/refusal';
import { readEntry } from '@workspace/lib/sheets/yjs-state';
import type { Intent } from './derive';
import { deriveOps } from './derive';
import type { DressPart, DressPost } from './dress';
import { DRESS_PARTS } from './dress';
import { engineBook } from './handle';
import { blankBook, loadBook } from './load-book';
import type { Notice, Outcome } from './log';
import { Log } from './log';
import type { Run, ValuePost } from './value-view';
import type { Workbook } from './workbook';

// A formula rule as typed at its anchor cell, asked at every cell of a rectangle of a sheet.
export type RuleAsk = { id: number; sheet: string; formula: string; rect: Rect };

// `load` carries the document as stored, each entry of its log as its text or null for one that is no text. `log`
// carries the entries the tab's log gained at index `at`, `own` those the tab wrote itself, and `join` the gesture it
// held while it wrote them. `undo` is one press, and `derive` an edit the worker builds over the computed book.
export type ToWorker =
    | { t: 'load'; snapshot: string | undefined; entries: readonly (string | null)[] }
    | { t: 'log'; at: number; entries: readonly (string | null)[]; own: boolean; join?: number }
    | { t: 'undo'; redo: boolean; now: number; seed: number }
    | { t: 'derive'; intent: Intent; now: number; seed: number }
    | ({ t: 'ask' } & RuleAsk);

// What the copy must now hold. `fresh` is a load: the copy starts over, and `refusal` is why it shows the blank book.
// `taken` counts the `log`, `undo` and `derive` messages answered so far, each by one post. After an own batch
// `refusal` is why it did not land, and after a press or a derive `made` is the text of the batch it made, for the tab
// to append to its log.
// `steps` counts the undo and the redo steps left. `settled` says the values are those of a finished recalc. `weight`
// is what the book weighs by the limits, for the tab to weigh its own batches on before it writes them ahead.
type BookPost = {
    t: 'book';
    taken: number;
    fresh: boolean;
    g: number;
    refusal?: RefusalKey;
    notice?: Notice;
    made?: string;
    steps: [undo: number, redo: number];
    weight: WorkbookWeight;
    dress?: DressPost;
    values: ValuePost;
    settled: boolean;
};

// `reload` says an entry stands in the log before the ones this worker can take back: the tab loads the document
// again, in a new worker. A rule's answers over its rectangle are a byte a cell in row order: 1 where the rule holds.
export type FromWorker = BookPost | { t: 'reload' } | { t: 'answers'; id: number; bytes: Uint8Array };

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
        this.send({ ...this.state(), fresh: false, values: { runs, news: this.telling.take() } });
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
    private state(): Pick<BookPost, 't' | 'taken' | 'g' | 'steps' | 'weight' | 'settled'> {
        const { book, log, taken } = this;
        this.due = !book.engine.settled();
        return {
            t: 'book',
            taken,
            g: book.g,
            steps: log?.steps() ?? [0, 0],
            weight: book.weight(),
            settled: !this.due,
        };
    }

    // The post after entries of the log or a press. A refused batch too can leave a formula to compute, the one it
    // wrote over and put back, and can give a text or a formula another id: its values are given like those of one
    // that stays.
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
            values: whole ? this.everything() : { runs, news: this.telling.take() },
        });
    }

    // An ask reads settled values, so what is left to compute is computed first. A rule's formula colors a cell where
    // its answer is TRUE or a number other than 0, as the styler of a formula rule reads an answer.
    private answer({ id, sheet, formula, rect: [top, left, bottom, right] }: RuleAsk): void {
        this.recalc();
        const ask = this.book.ask(sheet, formula);
        const bytes = new Uint8Array((bottom - top + 1) * (right - left + 1));
        let at = 0;
        for (let r = top; r <= bottom; r += 1) {
            for (let c = left; c <= right; c += 1) {
                const raw = ask(r, c);
                bytes[at] = (typeof raw === 'boolean' ? raw : !!Number(raw)) ? 1 : 0;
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
        return { all, runs, news: this.telling.take() };
    }

    private give(runs: Run[], sheet: string, column: number, top: number, bottom: number): void {
        if (!this.book.sheets.has(sheet)) return;
        runs.push({ sheet, column, top, ...this.book.engine.give(sheet, column, top, bottom, this.telling) });
    }

    // Every typed array of a post is handed over, never copied.
    private send(message: Exclude<FromWorker, { t: 'reload' }>): void {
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
