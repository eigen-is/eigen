// One open workbook in a tab: the Session owns the Context every part of the grid reads, and every change of it is a
// `step`, which may apply one batch of ops or hand the worker an intent, such as a sort. The book lives in a worker, so
// the Session keeps a copy the worker's posts land in and cuts one version of the Context a frame, or at once when a
// post takes a sheet away. An own batch shows at once, written into the copy until the worker has taken it, and the
// edits of a held gesture undo as one step. A worker that fails or falls behind hands the grid a Session that reloads.

import type { WorkbookWeight } from '@workspace/lib/sheets/limits';
import { fits, MAX_BATCH_JSON, MIDWAY } from '@workspace/lib/sheets/limits';
import type { Batch, Op, Rect } from '@workspace/lib/sheets/ops';
import { readBatch } from '@workspace/lib/sheets/ops-validate';
import { WHOLE_GRID } from '@workspace/lib/sheets/rect';
import type { RefusalKey } from '@workspace/lib/sheets/refusal';
import type { FromWorker, ToWorker } from '../engine/book/book-worker';
import { heaviest } from '../engine/book/commutes';
import type { Intent } from '../engine/book/derive';
import { blankSheet, DressCopy } from '../engine/book/dress';
import { cellsOf } from '../engine/book/handle';
import type { Notice } from '../engine/book/log';
import { ValueView } from '../engine/book/value-view';
import type { Ahead } from './ahead';
import { writeAhead } from './ahead';
import type { Context } from './context';
import { RuleAnswers } from './rule-answers';
import type { Changed } from './view';
import { settleView } from './view';

// The tab's document as a Session reaches it, which the host builds once over its collab document.
export type BookDocument = {
    // The snapshot's text, none before the first fold, and the log's entries now, null for one that is no text. Then
    // `peers` gets the entries others insert, and `again` says the snapshot changed or entries left the log.
    open: (
        peers: (at: number, entries: (string | null)[]) => void,
        again: () => void,
    ) => {
        snapshot: string | undefined;
        entries: (string | null)[];
    };
    // Appends the tab's own entry to the log, and answers the index it took.
    append: (text: string) => number;
};

// One edit of a step, as a batch of ops: the Session logs it and shows it, and answers false when it refused the batch,
// for a writer to keep what the person typed. A step applies once at most.
export type Apply = (ops: Op[]) => boolean;
// One edit of a step the worker builds over the computed book, such as a sort, instead of an apply.
export type Derive = (intent: Intent) => void;
// A step's change of the Context: the recipe writes its own copy, assigning each field it changes a new value.
export type Recipe = (ctx: Context, apply: Apply, derive: Derive) => void;

const NOTICES: Record<Notice, string> = {
    'edit-lost': "Someone else's edit came first, so one of your edits could not be kept.",
    'no-undo': 'This edit is too large to undo.',
    'step-too-large': 'This step is too large to undo or redo.',
    'undo-lost': "This spreadsheet was replaced or edited by someone else, so this can't be undone anymore.",
    'redo-lost': "This spreadsheet was replaced or edited by someone else, so this can't be redone anymore.",
    'too-large': 'This edit is too large.',
};

// What an own edit made while the worker builds an intent's edit is told: it would land on the places the intent moves.
const BUSY: Record<Intent['kind'], string> = { sort: 'Sorting, one moment.' };

// Why the workbook refused the tab's own edit, as the person is told.
export const REFUSED: Record<RefusalKey, string> = {
    'too-many-cells': 'This edit would give the spreadsheet more cells than Eigen can hold.',
    'too-many-formats': 'This edit would give the spreadsheet more cell formatting than Eigen can hold.',
    'too-much-text': 'This edit would give the spreadsheet more text than Eigen can hold.',
    'too-many-records':
        'This edit would put more merged cells, rules, comments, images or charts on one sheet than Eigen can hold.',
    'too-many-sheets': 'This edit would give the spreadsheet more sheets than Eigen can hold.',
    'grid-end': 'This edit would push cells past the last row or column.',
    'key-too-long': 'This edit holds a text that is too long.',
    'merge-overlap': 'This edit would make merged cells overlap.',
    'merge-cut': 'This edit would cut merged cells in two.',
    'id-in-use': 'This edit could not be made. Try it again.',
    'last-sheet': 'A spreadsheet needs one sheet that is shown.',
    unreadable: 'This edit could not be made.',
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

// Whether the grid may edit, given the host's word: only on a document that has loaded as itself.
export function mayEdit(ctx: Context, allowEdit: boolean): boolean {
    return allowEdit && ctx.refusal === undefined && !ctx.loading;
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
    // The `log`, `undo` and `derive` messages sent to the worker, and how many of them its posts have answered.
    private sent = 0;
    private taken = 0;
    // The tab's own batches the worker has not answered, each under what `sent` was with its message: they are
    // written into the copy again after every post.
    private pending: { n: number; ops: Op[] }[] = [];
    // What the book weighs by the limits as the last post said, with the most the batches it has yet to take can add.
    private weight: WorkbookWeight = { slots: 0, runs: 0, bands: 0, extras: 0, text: 0, records: 0, sheets: 0 };
    // What `sent` was with the press that still waits for its post, 0 with none, and the tab's own entries held out
    // of the log until then: an edit made after a press lands after it. They show as the pending ones do.
    private pressed = 0;
    private readonly held: { text: string; ops: Op[]; join: number | undefined }[] = [];
    // The gesture held now, if any, and the number of gestures begun.
    private gesture: number | undefined;
    private gestures = 0;
    // The kind of the intent that still waits for its post, under what `sent` was with it. While one waits the tab's
    // own edits are refused, and a press or a second intent is ignored.
    private deriving: { n: number; kind: Intent['kind'] } | undefined;
    private steps: [undo: number, redo: number] = [0, 0];
    // Where the grid takes the Session that loads the document again, while it runs this one and none was handed yet.
    private replace: ((next: Session) => void) | undefined;
    private notice: string | undefined;
    private frame = 0;
    // What the posts since the last version changed, or null when none landed, and whether one changed the dress.
    private changed: Changed | null = null;
    private laysOut = false;
    private readonly listeners = new Set<() => void>();

    // `retried` says a worker's failure started this Session: a failure before a settled post ends the tries.
    private constructor(
        view: Context,
        private readonly document: BookDocument,
        private retried: boolean,
    ) {
        // No edit can enter the log before the load has landed, so until then the grid opens no editor.
        this.ctx = { ...view, rules: this.rules, loading: true, allowEdit: false };
    }

    // The document, shown in `view`: blank until the worker has loaded it. A load the book refuses, or a text that is
    // no book, shows the blank book read-only, with the reason in the Context.
    public static load(view: Context, document: BookDocument): Session {
        const session = new Session(view, document, false);
        session.version('all', true);
        return session;
    }

    // Starts the worker on the document and returns its stop, for the unmount. `replace` takes the Session that loads
    // the document again in place of this one, showing what this one shows until its own load lands.
    public readonly run = (replace: (next: Session) => void): (() => void) => {
        const worker = spare ?? startWorker();
        spare = undefined;
        // A worker stopped may still have an error or a post on its way: the Session takes neither.
        worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
            if (worker === this.worker) this.take(data);
        };
        worker.onerror = () => this.fail(worker);
        worker.onmessageerror = () => this.fail(worker);
        this.worker = worker;
        this.replace = replace;
        this.sent = 0;
        this.taken = 0;
        const opened = this.document.open(
            (at, entries) => this.log(at, entries, false),
            () => this.again(false),
        );
        this.send({ t: 'load', ...opened });
        // Closing the tab while a press waits for its post would lose the press and the edits held behind it.
        const guard = (event: Event) => {
            if (this.pressed !== 0) event.preventDefault();
        };
        addEventListener('beforeunload', guard);
        return () => {
            removeEventListener('beforeunload', guard);
            cancelAnimationFrame(this.frame);
            this.frame = 0;
            this.replace = undefined;
            this.end();
        };
    };

    // The Context with every change so far, for a read outside render.
    public readonly context = (): Context => this.ctx;

    public readonly subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    };

    // One change of the Context, such as a selection, a scroll or an edit: the recipe writes the step's own copy,
    // and the edit it applies shows in that copy from the call on.
    public readonly step = (recipe: Recipe): void => {
        const ctx = this.draft();
        let applied = false;
        const once = () => {
            if (applied) throw new Error('A step applies once');
            applied = true;
        };
        recipe(
            ctx,
            (ops) => {
                once();
                return this.apply(ctx, ops);
            },
            (intent) => {
                once();
                this.derive(ctx, intent);
            },
        );
        this.commit(ctx);
    };

    // One press of undo or redo, which a read-only grid ignores. While one waits for its post the next is ignored,
    // as each is made on the book the one before left.
    public readonly undo = (redo: boolean): void => {
        if (!this.ctx.allowEdit || this.g === undefined || this.pressed !== 0 || this.deriving) return;
        this.sent += 1;
        this.pressed = this.sent;
        this.send({ t: 'undo', redo, ...stamp() });
        this.note([], false);
    };

    // Holds a new gesture until the release it returns, which ends only that one: the tab's edits until then join one
    // undo step, while nothing else lands between them. One begun while another is held leaves that one in charge, as
    // a nested hold of a canvas' undo does, so its release ends nothing.
    public readonly beginGesture = (): (() => void) => {
        if (this.gesture !== undefined) return () => {};
        this.gestures += 1;
        const gesture = this.gestures;
        this.gesture = gesture;
        return () => {
            if (this.gesture === gesture) this.gesture = undefined;
        };
    };

    // The step's intent, sent for the worker to build its edit at its turn, which a read-only grid ignores.
    private derive(ctx: Context, intent: Intent): void {
        if (!ctx.allowEdit || this.g === undefined || this.pressed !== 0 || this.deriving) return;
        this.sent += 1;
        this.deriving = { n: this.sent, kind: intent.kind };
        this.send({ t: 'derive', intent, ...stamp() });
        ctx.computing = true;
    }

    // The step's edit, one batch at the end of the log, shown at once. A batch the worker would refuse midway is
    // refused here, before the copy holds gigabytes, and so is one no reader of the log would read as it reads it.
    private apply(ctx: Context, ops: Op[]): boolean {
        const { g } = this;
        if (!ctx.allowEdit || g === undefined) return false;
        if (ops.length === 0) return true;
        if (this.deriving) {
            ctx.warning = BUSY[this.deriving.kind];
            return false;
        }
        const weight = heaviest(this.dress, this.weight, ops, this.view);
        const over = fits(weight, MIDWAY);
        if (over) {
            ctx.warning = REFUSED[over];
            return false;
        }
        const batch: Batch = { g, ...stamp(), ops };
        const text = JSON.stringify(batch);
        if (text.length > MAX_BATCH_JSON) {
            ctx.warning = NOTICES['too-large'];
            return false;
        }
        const read = readBatch(text);
        if (read === null) {
            ctx.warning = REFUSED.unreadable;
            return false;
        }
        // The copy is written with the ops as the log holds them, where JSON turned a -0 into 0, as every peer reads it.
        if (this.pressed !== 0) this.held.push({ text, ops: read.ops, join: this.gesture });
        else this.append(text, read.ops, this.gesture);
        this.weight = weight;
        const { cells, laysOut } = writeAhead(this.dress, this.view, read.ops);
        // The posts of this frame that wait for their version are cut with the edit, so no reader sees one without it.
        const { changed, laysOut: laidOut } = this.cut();
        ctx.book = cellsOf(this.dress, this.view);
        ctx.computing = true;
        settleView(ctx, changed === 'all' ? 'all' : [...changed, ...cells], laysOut || laidOut);
        return true;
    }

    private append(text: string, ops: Op[], join: number | undefined): void {
        this.log(this.document.append(text), [text], true, join);
        this.pending.push({ n: this.sent, ops });
    }

    private log(at: number, entries: (string | null)[], own: boolean, join?: number): void {
        this.sent += 1;
        this.send({ t: 'log', at, entries, own, join });
    }

    // The press that waited is over, answered or lost with its worker: the edits held behind it enter the log.
    private release(): void {
        this.pressed = 0;
        for (const { text, ops, join } of this.held.splice(0)) this.append(text, ops, join);
    }

    // The worker is done with, and the Session writes nothing more into the log.
    private end(): void {
        this.release();
        this.deriving = undefined;
        this.g = undefined;
        this.worker?.terminate();
        this.worker = undefined;
    }

    // Ends this Session and hands the grid the one that loads the document again, at most once.
    private again(failed: boolean): void {
        const { replace } = this;
        if (!replace) return;
        this.replace = undefined;
        this.end();
        replace(new Session(this.ctx, this.document, failed));
    }

    // A throw in the worker left its book in no known state, so the document loads again. A document that fails that
    // worker too, before it settles, is shown as one that cannot be read.
    private fail(worker: Worker): void {
        if (worker !== this.worker) return;
        if (!this.retried) {
            this.again(true);
            return;
        }
        this.end();
        this.view = new ValueView();
        this.dress = new DressCopy([blankSheet()]);
        this.pending = [];
        this.steps = [0, 0];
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
            this.again(false);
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
        this.steps = message.steps;
        this.weight = message.weight;
        if (message.settled) this.retried = false;
        if (message.notice) this.notice = NOTICES[message.notice];
        // Only the refusal of an own batch is said: one after a press, a step that could not be made, shows nothing,
        // and one after a load, when `taken` and `pressed` are both 0, is why the book shows blank.
        else if (message.refusal && this.taken !== this.pressed) this.notice = REFUSED[message.refusal];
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
        // The batch a press or an intent made stands at the end of the log as the worker holds it, so it is appended
        // before the edits held behind a press.
        if (made !== undefined) this.document.append(made);
        if (this.pressed !== 0 && this.taken >= this.pressed) this.release();
        if (this.deriving && this.taken >= this.deriving.n) this.deriving = undefined;
        // The post wrote over what the tab wrote ahead, so the batches the worker has yet to take are written again.
        this.pending = this.pending.filter(({ n }) => n > this.taken);
        let laysOut = moved || dress !== undefined;
        for (const { ops } of [...this.pending, ...this.held]) {
            this.weight = heaviest(this.dress, this.weight, ops, this.view);
            const ahead: Ahead = writeAhead(this.dress, this.view, ops);
            cells.push(...ahead.cells);
            laysOut ||= ahead.laysOut;
        }
        // A load shows at once: the grid's first paint of the document waits for no frame. So does a post that took a
        // sheet the shown book lists, as its handle reads the copy and throws on a sheet the copy no longer holds.
        if (fresh) this.version('all', true);
        else {
            this.note(moved ? 'all' : cells, laysOut);
            if (this.ctx.book.sheets().some(({ id }) => !this.dress.sheets.has(id))) this.show();
        }
    }

    // The versions of a frame's posts are cut as one.
    private note(changed: Changed, laysOut: boolean): void {
        const { changed: before } = this;
        this.changed = before === 'all' || changed === 'all' ? 'all' : [...(before ?? []), ...changed];
        this.laysOut ||= laysOut;
        if (this.frame === 0) this.frame = requestAnimationFrame(this.show);
    }

    // The version of what the posts since the last one changed, in the frame they asked for or before it.
    private readonly show = (): void => {
        cancelAnimationFrame(this.frame);
        this.frame = 0;
        const { changed, laysOut } = this.cut();
        this.version(changed, laysOut);
    };

    // What the posts since the last version changed, taken for the version that shows it.
    private cut(): { changed: Changed; laysOut: boolean } {
        const { changed, laysOut } = this;
        this.changed = null;
        this.laysOut = false;
        return { changed: changed ?? [], laysOut };
    }

    // A new version of the Context: of the book too, with a new handle, when a cell changed, and the view settled on
    // what changed.
    private version(changed: Changed, laysOut: boolean): void {
        const { refusal, settled, notice } = this;
        this.notice = undefined;
        const ctx = this.draft();
        if (notice) ctx.warning = notice;
        // Answers alone change no cell: the readers of the book keep theirs, and only the grid paints again.
        if (changed === 'all' || changed.length > 0) ctx.book = cellsOf(this.dress, this.view);
        else ctx.answered += 1;
        ctx.refusal = refusal;
        ctx.loading = this.g === undefined && refusal === undefined;
        ctx.computing = this.taken < this.sent || !settled;
        if (ctx.steps[0] !== this.steps[0] || ctx.steps[1] !== this.steps[1]) ctx.steps = this.steps;
        if (refusal) ctx.allowEdit = false;
        settleView(ctx, changed, laysOut);
        this.commit(ctx);
    }

    // The copy a step or a version writes, on the cell area's scroll as it is now: a scroll tick only writes the global
    // cache, so no reader renders for it, and a layout from an older scroll would shrink the grid under the person.
    private draft(): Context {
        const { scrollLeft, scrollTop } = this.ctx.getRefs().globalCache;
        return { ...this.ctx, scrollLeft, scrollTop };
    }

    // A step that assigned no field a new value is no version: no reader is told.
    private commit(ctx: Context): void {
        const { ctx: before } = this;
        let key: keyof Context;
        let same = true;
        for (key in ctx) same &&= ctx[key] === before[key];
        if (same) return;
        this.ctx = ctx;
        for (const listener of this.listeners) listener();
    }
}
