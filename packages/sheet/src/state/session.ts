// One open workbook in a tab: the Session owns the book and the Context every part of the grid reads, and every change
// of either goes through it. `load` builds the book from the stored snapshot and the log, and small passes compute it
// in each frame's work time, so a large workbook paints before its last formula is done; `step` is a change of the
// view alone. Each version of the book gives the Context a new handle, which is how a reader knows to read again. It
// knows no React and no Yjs.

import type { Batch, Rect } from '@workspace/lib/sheets/ops';
import type { RefusalKey } from '@workspace/lib/sheets/refusal';
import { produce } from 'immer';
import { cellsOf } from '../engine/book/handle';
import { blankBook, loadBook } from '../engine/book/load-book';
import type { Workbook } from '../engine/book/workbook';
import type { Context } from './context';
import { FRAME_WORK_MS } from './modules/condition-format';
import type { Changed } from './view';
import { settleView } from './view';

// The formulas of one pass, so a frame's clock is read often enough to end its work near its time.
const PASS_FORMULAS = 16;

export class Session {
    private readonly workbook: Workbook;
    private ctx: Context;
    private frame = 0;
    private readonly listeners = new Set<() => void>();

    private constructor(view: Context, workbook: Workbook, refusal: RefusalKey | undefined) {
        this.workbook = workbook;
        this.ctx = view;
        this.version('all', refusal);
    }

    // The document as stored, its snapshot's text and its log from the first entry, shown in `view`. A load the book
    // refuses, or a text that is no book, shows the blank book read-only, with the reason in the Context.
    public static load(view: Context, snapshot: string | undefined, batches: readonly (Batch | null)[]): Session {
        const loaded = loadBook(snapshot, batches);
        if (typeof loaded === 'string') return new Session(view, blankBook(), loaded);
        return new Session(view, loaded, undefined);
    }

    // Starts computing what the load left, and returns the function that stops it, for the tab's unmount.
    public readonly run = (): (() => void) => {
        document.addEventListener('visibilitychange', this.recalcSoon);
        this.recalcSoon();
        return () => {
            document.removeEventListener('visibilitychange', this.recalcSoon);
            cancelAnimationFrame(this.frame);
            this.frame = 0;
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

    // Passes until the frame's work time is used, and none while the tab is hidden: the book keeps what is left to
    // compute, and the tab's return goes on. The paints of the frame ask their formula rules in the time left.
    private readonly recalcSoon = (): void => {
        if (this.frame !== 0 || document.hidden) return;
        this.frame = requestAnimationFrame((time) => {
            this.frame = 0;
            // Each pass names its runs of changed cells, a sheet, a column, a first and a last row: a run right
            // below the last one, as the next pass down a column gives, goes on with it.
            const runs: number[] = [];
            let stopped: boolean;
            // A frame that starts past its time still runs one pass, so a load goes on whatever runs before it.
            do {
                const pass = this.workbook.engine.recalc(PASS_FORMULAS);
                const { changed } = pass;
                for (let at = 0; at < changed.length; at += 4) {
                    const last = runs.length - 4;
                    if (
                        last >= 0 &&
                        runs[last] === changed[at] &&
                        runs[last + 1] === changed[at + 1] &&
                        runs[last + 3] + 1 === changed[at + 2]
                    ) {
                        runs[last + 3] = changed[at + 3];
                    } else {
                        runs.push(changed[at], changed[at + 1], changed[at + 2], changed[at + 3]);
                    }
                }
                stopped = pass.stopped;
            } while (stopped && performance.now() < time + FRAME_WORK_MS);
            if (runs.length > 0) {
                const ids = [...this.workbook.sheets.keys()];
                const cells: [string, Rect][] = [];
                for (let at = 0; at < runs.length; at += 4) {
                    const column = runs[at + 1];
                    cells.push([ids[runs[at]], [runs[at + 2], column, runs[at + 3], column]]);
                }
                this.version(cells, this.ctx.refusal);
            }
            if (stopped) this.recalcSoon();
        });
    };

    // A new version of the book: a new handle, and the view settled on what the version changed.
    private version(changed: Changed, refusal: RefusalKey | undefined): void {
        this.commit(
            produce(this.ctx, (ctx: Context) => {
                ctx.book = cellsOf(this.workbook);
                ctx.refusal = refusal;
                if (refusal) ctx.allowEdit = false;
                settleView(ctx, changed);
            }),
        );
    }

    private commit(ctx: Context): void {
        if (ctx === this.ctx) return;
        this.ctx = ctx;
        for (const listener of this.listeners) listener();
    }
}
