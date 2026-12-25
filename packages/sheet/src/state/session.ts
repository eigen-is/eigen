// One open workbook in a tab: the Session owns the Context every part of the grid reads, and every change of it is a
// `step`, which may apply one batch of ops or hand the worker an intent, such as a sort. The book lives in a worker, so
// the Session keeps a copy the worker's posts land in, all of a frame's posts together with the version of the Context
// that shows them. An own batch shows at once, written into the copy until the worker has taken it, and the edits of a
// held gesture undo as one step. A worker that fails or falls behind hands the grid a Session that reloads.

import { fits, MAX_BATCH_JSON, MIDWAY } from '@workspace/lib/sheets/limits';
import type { Batch, Op } from '@workspace/lib/sheets/ops';
import { isStructural } from '@workspace/lib/sheets/ops';
import { readBatch } from '@workspace/lib/sheets/ops-validate';
import type { RefusalKey } from '@workspace/lib/sheets/refusal';
import type { FromWorker, ToWorker } from '../engine/book/book-worker';
import { heaviest } from '../engine/book/commutes';
import type { Intent } from '../engine/book/derive';
import { blankSheet, DressCopy } from '../engine/book/dress';
import { cellsOf } from '../engine/book/handle';
import type { MovedLines, Notice } from '../engine/book/log';
import type { ChangedCells } from '../engine/book/value-view';
import { ValueView } from '../engine/book/value-view';
import { writeAhead } from './ahead';
import type { Context } from './context';
import { followLines } from './modules/follow-lines';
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
// One edit of a step the worker builds over the computed book, such as a sort, instead of an apply. It answers whether
// the intent was sent, as the worker may still refuse what it builds.
export type Derive = (intent: Intent) => boolean;
// A step's change of the Context: the recipe writes its own copy, assigning each field it changes a new value.
export type Recipe = (ctx: Context, apply: Apply, derive: Derive) => void;

// Told of each new version, with the cells whose content, look or value it changed, or whose rule colors it did.
export type Listener = (changed: Changed) => void;

// A press of undo or redo, an intent, or an own batch that renumbers rows, columns or cells, sent under what `sent` was
// with it and not yet answered by a post.
type Waiting = { n: number; kind: 'undo' | 'lines' | Intent['kind'] };

// What the person is told of a notice of the worker, or of an edit too large for the log.
export const NOTICES: Record<Notice, string> = {
    'edit-lost': "Someone else's edit came first, so one of your edits could not be kept.",
    'no-undo': 'This edit is too large to undo.',
    'step-too-large': 'This step is too large to undo or redo.',
    'undo-lost': "This spreadsheet was replaced or edited by someone else, so this can't be undone anymore.",
    'redo-lost': "This spreadsheet was replaced or edited by someone else, so this can't be redone anymore.",
    'too-large': 'This edit is too large.',
};

// What an own edit made while one waits for its post is told: it would land on what that one moves.
const BUSY: Record<Waiting['kind'], string> = {
    undo: 'Undoing, one moment.',
    sort: 'Sorting, one moment.',
    values: 'Pasting, one moment.',
    lines: 'Updating rows and columns, one moment.',
};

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
    // Until the load lands: the blank book, on an id no document's sheet has, so the load opens on its first sheet.
    private dress = new DressCopy([{ ...blankSheet(), id: 'loading' }]);
    private ctx: Context;
    private refusal: RefusalKey | undefined;
    private settled = false;
    // The book's generation, which every batch of the tab names: none until the load has landed.
    private g: number | undefined;
    // The `log`, `undo` and `derive` messages sent to the worker, and how many of them its posts have answered.
    private sent = 0;
    private taken = 0;
    // The tab's own batches the worker has not answered, each under `sent` at its message.
    private pending: { n: number; ops: Op[] }[] = [];
    // While one waits the tab's own edits and intents are refused, and a press is ignored.
    private waiting: Waiting | undefined;
    // The gesture held now, if any, and the number of gestures begun.
    private gesture: number | undefined;
    private gestures = 0;
    private steps: [undo: number, redo: number] = [0, 0];
    // Where the grid takes the Session that loads the document again, while it runs this one and none was handed yet.
    private replace: ((next: Session) => void) | undefined;
    private notice: string | undefined;
    private frame = 0;
    // The worker's posts since the last landing: in the frame that cuts the next version, or at a step or a press.
    private posts: Exclude<FromWorker, { t: 'reload' }>[] = [];
    private readonly listeners = new Set<Listener>();

    // `retried` says a worker's failure started this Session: a failure before a settled post ends the tries.
    private constructor(
        view: Context,
        private readonly document: BookDocument,
        private retried: boolean,
    ) {
        // No edit can enter the log before the load has landed, so until then the grid opens no editor. A view handed
        // over by the Session this one replaces keeps none of that one's own: its steps, or a scroll it asked for.
        this.ctx = {
            ...view,
            rules: this.rules,
            loading: true,
            computing: true,
            steps: this.steps,
            scrollRequest: undefined,
            allowEdit: false,
        };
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
        return () => {
            this.replace = undefined;
            this.end();
        };
    };

    // The Context with every change so far, for a read outside render.
    public readonly context = (): Context => this.ctx;

    public readonly subscribe = (listener: Listener): (() => void) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    };

    // One change of the Context, such as a selection, a scroll or an edit: the recipe writes the step's own copy,
    // and the edit it applies shows in that copy from the call on.
    public readonly step = (recipe: Recipe): void => {
        const before = this.ctx.warning;
        if (this.posts.length > 0) this.show();
        const ctx = this.draft();
        const landed = ctx.warning;
        let changed: ChangedCells = [];
        let applied = false;
        const once = () => {
            if (applied) throw new Error('A step applies once');
            applied = true;
        };
        recipe(
            ctx,
            (ops) => {
                once();
                const cells = this.apply(ctx, ops);
                changed = cells ?? [];
                return cells !== null;
            },
            (intent) => {
                once();
                return this.derive(ctx, intent);
            },
        );
        // A notice the posts at the head brought, which the step wrote over, shows in the frame after the step's warning.
        if (landed !== before && ctx.warning !== landed) {
            this.notice = landed;
            this.frame ||= requestAnimationFrame(this.show);
        }
        this.commit(ctx, changed);
    };

    // One press of undo or redo, which a read-only grid ignores. While one waits for its post the next is ignored,
    // as each is made on the book the one before left.
    public readonly undo = (redo: boolean): void => {
        if (this.posts.length > 0) this.show();
        if (!this.ctx.allowEdit || this.g === undefined || this.waiting) return;
        this.sent += 1;
        this.waiting = { n: this.sent, kind: 'undo' };
        this.send({ t: 'undo', redo, ...stamp() });
        this.version([], false);
    };

    // Holds a new gesture until the release it returns: the tab's edits until then join one undo step. One begun while
    // another is held leaves that one in charge, as a nested canvas hold does, so its release ends nothing.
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
    private derive(ctx: Context, intent: Intent): boolean {
        if (!ctx.allowEdit || this.g === undefined) return false;
        if (this.waiting) {
            ctx.warning = BUSY[this.waiting.kind];
            return false;
        }
        this.sent += 1;
        this.waiting = { n: this.sent, kind: intent.kind };
        this.send({ t: 'derive', intent, ...stamp() });
        ctx.computing = true;
        return true;
    }

    // Logs the step's edit and writes it into the copy, and answers the cells it changed there, or null when it refused
    // the edit: before the copy holds gigabytes, or where the log's readers would read none.
    private apply(ctx: Context, ops: Op[]): ChangedCells | null {
        const { g } = this;
        if (!ctx.allowEdit || g === undefined) return null;
        if (ops.length === 0) return [];
        if (this.waiting) {
            ctx.warning = BUSY[this.waiting.kind];
            return null;
        }
        const over = fits(
            heaviest(this.dress, { ...this.dress.weight(), ...this.view.weight() }, ops, this.view),
            MIDWAY,
        );
        if (over) {
            ctx.warning = REFUSED[over];
            return null;
        }
        const batch: Batch = { g, ...stamp(), ops };
        const text = JSON.stringify(batch);
        if (text.length > MAX_BATCH_JSON) {
            ctx.warning = NOTICES['too-large'];
            return null;
        }
        const read = readBatch(text);
        if (read === null) {
            ctx.warning = REFUSED.unreadable;
            return null;
        }
        // The copy is written with the ops as the log holds them, where JSON turned a -0 into 0, as every peer reads it.
        this.log(this.document.append(text), [text], true, this.gesture);
        this.pending.push({ n: this.sent, ops: read.ops });
        // The next own edit would be built on the places as they were before these ops moved them.
        if (read.ops.some((op) => isStructural(op) && op.kind !== 'sheet'))
            this.waiting = { n: this.sent, kind: 'lines' };
        const { cells, laysOut } = writeAhead(this.dress, this.view, read.ops);
        ctx.book = cellsOf(this.dress, this.view);
        ctx.computing = true;
        settleView(ctx, cells, laysOut);
        return cells;
    }

    private log(at: number, entries: (string | null)[], own: boolean, join?: number): void {
        this.sent += 1;
        this.send({ t: 'log', at, entries, own, join });
    }

    // The worker is done with, and the Session writes nothing more into the log.
    private end(): void {
        cancelAnimationFrame(this.frame);
        this.frame = 0;
        this.posts = [];
        this.waiting = undefined;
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
        this.version('all', true);
    }

    private send(message: ToWorker): void {
        this.worker?.postMessage(message);
    }

    // A post waits for the frame, so no reader sees it before its version. A load shows at once, as the grid's first
    // paint waits for no frame, and so does a post to a hidden tab, which gets no frame.
    private take(message: FromWorker): void {
        if (message.t === 'reload') {
            this.again(false);
            return;
        }
        if (message.t === 'book') {
            // The batch a press or an intent made enters the log at once: a peer's entry that comes before the frame
            // takes its index after it, as the worker holds the log.
            if (message.made !== undefined) this.document.append(message.made);
            // A failure can come before the frame, and one after a settled post loads once more.
            if (message.settled) this.retried = false;
        }
        this.posts.push(message);
        if ((message.t === 'book' && message.fresh) || globalThis.document.hidden) this.show();
        else if (this.frame === 0) this.frame = requestAnimationFrame(this.show);
    }

    // The frame's posts land in the copy, rule answers in their order among them, the batches the worker has yet to
    // take are written again over them once, and one version shows it all.
    private readonly show = (): void => {
        cancelAnimationFrame(this.frame);
        this.frame = 0;
        const parts: ChangedCells[] = [];
        let all = false;
        let laysOut = false;
        let landed = false;
        let answered: ChangedCells | undefined;
        const moved: MovedLines[] = [];
        for (const post of this.posts.splice(0)) {
            if (post.t !== 'book') {
                answered = [...(answered ?? []), ...this.rules.land(post.id, post.answer)];
                continue;
            }
            landed = true;
            const { fresh, dress, values } = post;
            if (fresh) {
                this.view = new ValueView();
                this.dress = new DressCopy([]);
                this.refusal = post.refusal;
                // A book that is not the document's takes no edit.
                this.g = post.refusal === undefined ? post.g : undefined;
            }
            this.taken = post.taken;
            this.steps = post.steps;
            if (post.lines) moved.push(post.lines);
            if (post.notice) this.notice = NOTICES[post.notice];
            // A load's refusal is why the book shows blank, which the Context says.
            else if (post.refusal && !fresh) this.notice = REFUSED[post.refusal];
            const dressed = dress && this.dress.wear(dress);
            const valued = this.view.land(values);
            this.settled = post.settled;
            // What the tab wrote ahead comes back as it is, and changes nothing. A line that did change moves the cells
            // after it, as a post of every column may.
            all ||= fresh || valued === 'all' || dressed?.lines === true;
            if (valued !== 'all') parts.push(valued);
            if (dressed) parts.push(dressed.cells);
            // A sheet's other parts lay the view out anew.
            laysOut ||= dressed !== undefined && dressed.cells.length > 0;
        }
        if (landed) {
            if (this.waiting && this.taken >= this.waiting.n) this.waiting = undefined;
            // The posts wrote over what the tab wrote ahead, so the batches the worker has yet to take are written again.
            this.pending = this.pending.filter(({ n }) => n > this.taken);
            for (const { ops } of this.pending) {
                const ahead = writeAhead(this.dress, this.view, ops);
                parts.push(ahead.cells);
                laysOut ||= ahead.laysOut;
            }
        }
        this.version(all ? 'all' : parts.flat(), all || laysOut, answered, moved);
    };

    // Cuts a new version of the Context, with a new handle of the book when a cell changed. `answered` are the cells that
    // new rule answers may color otherwise: the book did not change there, but the canvas paints them again. `moved` are
    // the lines each post moved, which the grid's addresses follow before the view is laid out on them.
    private version(
        changed: Changed,
        laysOut: boolean,
        answered?: ChangedCells,
        moved: readonly MovedLines[] = [],
    ): void {
        const { refusal, settled, notice } = this;
        this.notice = undefined;
        const ctx = this.draft();
        if (notice) ctx.warning = notice;
        if (changed === 'all' || changed.length > 0) ctx.book = cellsOf(this.dress, this.view);
        if (answered) ctx.rules = ctx.rules.next();
        ctx.refusal = refusal;
        ctx.loading = this.g === undefined && refusal === undefined;
        ctx.computing = this.taken < this.sent || !settled;
        if (ctx.steps[0] !== this.steps[0] || ctx.steps[1] !== this.steps[1]) ctx.steps = this.steps;
        if (refusal) ctx.allowEdit = false;
        for (const lines of moved) followLines(ctx, lines);
        settleView(ctx, changed, laysOut);
        this.commit(ctx, changed === 'all' ? 'all' : [...changed, ...(answered ?? [])]);
    }

    // The copy a step or a version writes, on the cell area's scroll as it is now: a scroll tick only writes the global
    // cache, so no reader renders for it, and a layout from an older scroll would shrink the grid under the person.
    private draft(): Context {
        const { scrollLeft, scrollTop } = this.ctx.getRefs().globalCache;
        return { ...this.ctx, scrollLeft, scrollTop };
    }

    // A step that assigned no field a new value is no version: no reader is told.
    private commit(ctx: Context, changed: Changed): void {
        const { ctx: before } = this;
        let key: keyof Context;
        let same = true;
        for (key in ctx) same &&= ctx[key] === before[key];
        if (same) return;
        this.ctx = ctx;
        for (const listener of this.listeners) listener(changed);
    }
}
