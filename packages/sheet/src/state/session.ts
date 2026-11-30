// One open workbook in a tab: the Session owns the Context every part of the grid reads, and every change of it goes
// through here. The book and its formula engine live in a worker, so no load or recalc holds up a frame: the Session
// keeps a passive copy the worker's posts land in, and cuts one version of the Context a frame. `step` changes the
// view alone. `apply` appends an edit to the document's log and tells the worker the index it took, as a peer's
// entries reach it, and undo is pressed here and made in the worker. A Session ends with its worker: when that fails,
// or its book falls behind the log, the host loads the document again into a new one.

import { MAX_BATCH_JSON } from '@workspace/lib/sheets/limits';
import type { Batch, Op, Rect } from '@workspace/lib/sheets/ops';
import { WHOLE_GRID } from '@workspace/lib/sheets/rect';
import type { RefusalKey } from '@workspace/lib/sheets/refusal';
import { produce } from 'immer';
import type { FromWorker, ToWorker } from '../engine/book/book-worker';
import { blankSheet, DressCopy } from '../engine/book/dress';
import { cellsOf } from '../engine/book/handle';
import type { Notice } from '../engine/book/log';
import { ValueView } from '../engine/book/value-view';
import type { Context } from './context';
import { RuleAnswers } from './rule-answers';
import type { Changed } from './view';
import { settleView } from './view';

// The tab's document as a Session reaches it, which the host builds over its collab document. The host hands the
// grid a new one to load the document again, which is the one way a Session ends: `failed` then says a worker's
// failure asked for it.
export type BookDocument = {
    failed: boolean;
    // The stored snapshot's text, none before the first fold, and the log's entries as they are now, null where one
    // is no text. From then on `peers` gets the entries others insert, with the index they took.
    open: (peers: (at: number, entries: (string | null)[]) => void) => {
        snapshot: string | undefined;
        entries: (string | null)[];
    };
    // Appends the tab's own entry to the log, and answers the index it took.
    append: (text: string) => number;
    reload: (failed: boolean) => void;
};

const NOTICES: Record<Notice, string> = {
    'edit-lost': "Someone else's edit came first, so one of your edits could not be kept.",
    'no-undo': 'This edit is too large to undo.',
    'step-too-large': 'This step is too large to undo or redo.',
    'undo-lost': "This spreadsheet was replaced or edited by someone else, so this can't be undone anymore.",
    'redo-lost': "This spreadsheet was replaced or edited by someone else, so this can't be redone anymore.",
};

// The tab's clock as a batch carries it: the local time as a serial of the engine's day line, where 25,569 is the
// first day of 1970, and a seed of 32 bits drawn here.
function stamp(): Pick<Batch, 'now' | 'seed'> {
    const date = new Date();
    return {
        now: 25_569 + (date.getTime() - date.getTimezoneOffset() * 60_000) / 86_400_000,
        seed: (Math.random() * 2 ** 32) | 0,
    };
}

// A worker started ahead of its Session, by an editor whose document still syncs: its boot is over at the load. One
// that fails before a Session takes it is dropped.
let spare: Worker | undefined;

function startWorker(): Worker {
    return new Worker(new URL('../engine/book/worker-entry.ts', import.meta.url), { type: 'module' });
}

// Starts the spare, and returns the function that ends it if no Session took it, for the editor's unmount.
export function warmBookWorker(): () => void {
    const warm = spare ?? startWorker();
    spare = warm;
    warm.onerror = () => {
        if (spare === warm) spare = undefined;
    };
    return () => {
        if (spare !== warm) return;
        spare = undefined;
        warm.terminate();
    };
}

export class Session {
    private readonly rules = new RuleAnswers((ask) => this.send({ t: 'ask', ...ask }));
    private worker: Worker | undefined;
    private view = new ValueView();
    // Until the load lands: the blank book.
    private dress = new DressCopy([blankSheet()]);
    private ctx: Context;
    private refusal: RefusalKey | undefined;
    private settled = false;
    // The book's generation, which every batch of the tab names: none until the load has landed.
    private g: number | undefined;
    // The `log` and `undo` messages sent to the worker, and how many of them its posts have answered.
    private sent = 0;
    private taken = 0;
    // What `sent` was with the press that still waits for its post, 0 with none, and the tab's own entries held out
    // of the log until then: an edit made after a press lands after it.
    private pressed = 0;
    private readonly held: string[] = [];
    // Whether a worker's failure started this Session and no settled post has landed since: the next failure ends the
    // tries.
    private retried: boolean;
    private notice: string | undefined;
    private frame = 0;
    // What the posts since the last version changed, or null when none landed, and whether one changed the dress.
    private changed: Changed | null = null;
    private laysOut = false;
    private readonly listeners = new Set<() => void>();

    private constructor(
        view: Context,
        private readonly document: BookDocument,
    ) {
        this.retried = document.failed;
        this.ctx = { ...view, rules: this.rules };
    }

    // The document, shown in `view`: blank until the worker has loaded it. A load the book refuses, or a text that is
    // no book, shows the blank book read-only, with the reason in the Context.
    public static load(view: Context, document: BookDocument): Session {
        const session = new Session(view, document);
        session.version('all', true);
        return session;
    }

    // The Session that loads the document again in place of this one: it shows what this one shows until its own
    // load lands, and keeps the view.
    public readonly again = (document: BookDocument): Session => new Session(this.ctx, document);

    // Starts the worker on the document as it is now, and returns the function that stops it, for the tab's unmount.
    public readonly run = (): (() => void) => {
        const worker = spare ?? startWorker();
        spare = undefined;
        // A worker stopped may still have an error or a post on its way: the Session takes neither.
        worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
            if (worker === this.worker) this.take(data);
        };
        worker.onerror = () => this.fail(worker);
        worker.onmessageerror = () => this.fail(worker);
        this.worker = worker;
        this.sent = 0;
        this.taken = 0;
        this.send({ t: 'load', ...this.document.open((at, entries) => this.log(at, entries, false)) });
        return () => {
            cancelAnimationFrame(this.frame);
            this.frame = 0;
            this.end();
        };
    };

    // The Context with every change so far, for a read outside render.
    public readonly context = (): Context => this.ctx;

    public readonly subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    };

    // A change of the view alone, such as a selection or a scroll: the recipe writes the step's own draft.
    public readonly step = (recipe: (ctx: Context) => void): void => {
        this.commit(produce(this.ctx, recipe));
    };

    // The tab's own edit, as one batch at the end of the log. A text past the batch bound would read as no batch on
    // every reader, so it is refused here.
    public readonly apply = (ops: Op[]): void => {
        const { g } = this;
        if (g === undefined) return;
        const batch: Batch = { g, ...stamp(), ops };
        const text = JSON.stringify(batch);
        if (text.length > MAX_BATCH_JSON) {
            this.notice = 'This edit is too large.';
            this.note([], false);
        } else if (this.pressed !== 0) this.held.push(text);
        else this.log(this.document.append(text), [text], true);
    };

    // One press of undo or redo. While one waits for its post the next is ignored, as each is made on the book the
    // one before left.
    public readonly undo = (redo: boolean): void => {
        if (this.g === undefined || this.pressed !== 0) return;
        this.sent += 1;
        this.pressed = this.sent;
        this.send({ t: 'undo', redo, ...stamp() });
    };

    private log(at: number, entries: (string | null)[], own: boolean): void {
        this.sent += 1;
        this.send({ t: 'log', at, entries, own });
    }

    // The press that waited is over, answered or lost with its worker: the edits held behind it enter the log.
    private release(): void {
        this.pressed = 0;
        for (const text of this.held.splice(0)) this.log(this.document.append(text), [text], true);
    }

    // The worker is done with, and the Session writes nothing more into the log.
    private end(): void {
        this.release();
        this.g = undefined;
        this.worker?.terminate();
        this.worker = undefined;
    }

    // A throw in the worker left its book in no known state, so the host loads the document again. A document that
    // fails that worker too, before it settles, is shown as one that cannot be read.
    private fail(worker: Worker): void {
        if (worker !== this.worker) return;
        this.end();
        if (!this.retried) {
            this.document.reload(true);
            return;
        }
        this.view = new ValueView();
        this.dress = new DressCopy([blankSheet()]);
        this.refusal = 'unreadable';
        this.settled = true;
        this.note('all', true);
    }

    private send(message: ToWorker): void {
        this.worker?.postMessage(message);
    }

    // A post lands in the copy at once.
    private take(message: FromWorker): void {
        if (message.t === 'answers') {
            this.rules.land(message.id, message.bytes);
            this.note([], false);
            return;
        }
        if (message.t === 'reload') {
            this.end();
            this.document.reload(false);
            return;
        }
        const { fresh, dress, values, made } = message;
        if (fresh) {
            this.view = new ValueView();
            this.dress = new DressCopy([]);
            this.refusal = message.refusal;
            // A book that is not the document's takes no edit.
            this.g = message.refusal === undefined ? message.g : undefined;
        }
        this.taken = message.taken;
        if (message.settled) this.retried = false;
        if (message.notice) this.notice = NOTICES[message.notice];
        if (dress) this.dress.wear(dress);
        this.view.land(values);
        this.settled = message.settled;
        const cells: [string, Rect][] = [];
        for (const { sheet, column, top, kind } of values.runs) {
            if (kind.length > 0) cells.push([sheet, [top, column, top + kind.length - 1, column]]);
        }
        // A sheet's other parts change how its cells look, which lays the view out anew, and its lines where they lie,
        // which moves its cells, as a post of every column does.
        for (const { id } of dress?.sheets ?? []) cells.push([id, WHOLE_GRID]);
        const moved = values.all !== undefined || dress?.sheets.some(({ rows, columns }) => rows || columns);
        // A load shows at once: the grid's first paint of the document waits for no frame.
        if (fresh) this.version('all', true);
        else this.note(moved ? 'all' : cells, moved || dress !== undefined);
        // The batch a press made stands at the end of the log as the worker holds it, so it is appended before the
        // edits held behind the press.
        if (made !== undefined) this.document.append(made);
        if (this.pressed !== 0 && this.taken >= this.pressed) this.release();
    }

    // The versions of a frame's posts are cut as one.
    private note(changed: Changed, laysOut: boolean): void {
        const { changed: before } = this;
        this.changed = before === 'all' || changed === 'all' ? 'all' : [...(before ?? []), ...changed];
        this.laysOut ||= laysOut;
        if (this.frame !== 0) return;
        this.frame = requestAnimationFrame(() => {
            this.frame = 0;
            const cut = this.changed ?? [];
            const { laysOut: cutLaysOut } = this;
            this.changed = null;
            this.laysOut = false;
            this.version(cut, cutLaysOut);
        });
    }

    // A new version of the Context: of the book too, with a new handle, when a cell changed, and the view settled on
    // what changed.
    private version(changed: Changed, laysOut: boolean): void {
        const { refusal, settled, notice } = this;
        this.notice = undefined;
        this.commit(
            produce(this.ctx, (ctx: Context) => {
                if (notice) ctx.warning = notice;
                // Answers alone change no cell: the readers of the book keep theirs, and only the grid paints again.
                if (changed === 'all' || changed.length > 0) ctx.book = cellsOf(this.dress, this.view);
                else ctx.answered += 1;
                ctx.refusal = refusal;
                ctx.computing = !settled;
                if (refusal) ctx.allowEdit = false;
                settleView(ctx, changed, laysOut);
            }),
        );
    }

    private commit(ctx: Context): void {
        if (ctx === this.ctx) return;
        this.ctx = ctx;
        for (const listener of this.listeners) listener();
    }
}
