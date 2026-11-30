// One open workbook in a tab: the Session owns the Context every part of the grid reads, and every change of it goes
// through here. The book itself and its formula engine live in a worker, so no load or recalc holds up a frame. The
// Session keeps one passive copy, the value view and the dress, which the worker's posts land in as they arrive, and
// cuts one version of the Context a frame: a new handle over the copy, which is how a reader knows to read again.
// `step` is a change of the view alone. A worker that fails is replaced once, by one that loads the document again.

import type { Batch, Rect } from '@workspace/lib/sheets/ops';
import { WHOLE_GRID } from '@workspace/lib/sheets/rect';
import type { RefusalKey } from '@workspace/lib/sheets/refusal';
import { produce } from 'immer';
import type { FromWorker, ToWorker } from '../engine/book/book-worker';
import { blankSheet, DressCopy } from '../engine/book/dress';
import { cellsOf } from '../engine/book/handle';
import { ValueView } from '../engine/book/value-view';
import type { Context } from './context';
import { RuleAnswers } from './rule-answers';
import type { Changed } from './view';
import { settleView } from './view';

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
    private readonly snapshot: string | undefined;
    private readonly batches: readonly (Batch | null)[];
    private readonly rules = new RuleAnswers((ask) => this.send({ t: 'ask', ...ask }));
    private worker: Worker | undefined;
    private view = new ValueView();
    // Until the load lands: the blank book.
    private dress = new DressCopy([blankSheet()]);
    private ctx: Context;
    private refusal: RefusalKey | undefined;
    private settled = false;
    // Whether a worker failed: a Session replaces one, and a second failure ends the retries.
    private failed = false;
    private frame = 0;
    // What the posts since the last version changed, or null when none landed, and whether one changed the dress.
    private changed: Changed | null = null;
    private laysOut = false;
    private readonly listeners = new Set<() => void>();

    private constructor(view: Context, snapshot: string | undefined, batches: readonly (Batch | null)[]) {
        this.snapshot = snapshot;
        this.batches = batches;
        this.ctx = { ...view, rules: this.rules };
        this.version('all', true);
    }

    // The document as stored, its snapshot's text and its log from the first entry, shown in `view`: blank until the
    // worker has loaded it. A load the book refuses, or a text that is no book, shows the blank book read-only, with
    // the reason in the Context.
    public static load(view: Context, snapshot: string | undefined, batches: readonly (Batch | null)[]): Session {
        return new Session(view, snapshot, batches);
    }

    // Starts the worker on the document, and returns the function that stops it, for the tab's unmount.
    public readonly run = (): (() => void) => {
        this.start();
        return () => {
            cancelAnimationFrame(this.frame);
            this.frame = 0;
            this.worker?.terminate();
            this.worker = undefined;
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

    private start(): void {
        const worker = spare ?? startWorker();
        spare = undefined;
        // A worker replaced or stopped may still have an error or a post on its way: the Session takes neither.
        worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
            if (worker === this.worker) this.take(data);
        };
        worker.onerror = () => this.restart(worker);
        worker.onmessageerror = () => this.restart(worker);
        this.worker = worker;
        this.send({ t: 'load', snapshot: this.snapshot, batches: this.batches });
    }

    // A throw in the worker left its book in no known state. A new worker loads the document again, once: a
    // document that fails a second worker too is shown as one that cannot be read.
    private restart(worker: Worker): void {
        if (worker !== this.worker) return;
        worker.terminate();
        if (!this.failed) {
            this.failed = true;
            this.start();
            return;
        }
        this.worker = undefined;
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
        const { fresh, dress, values } = message;
        if (fresh) {
            this.view = new ValueView();
            this.dress = new DressCopy([]);
            this.refusal = message.refusal;
        }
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
        const { refusal, settled } = this;
        this.commit(
            produce(this.ctx, (ctx: Context) => {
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
