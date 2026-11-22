// One open workbook in a tab: the Session owns the book and the Context every part of the grid reads, and every change
// of either goes through it. `load` builds the book from the stored snapshot and the log, and a capped pass a frame
// computes it, so a large workbook paints before its last formula is done; `step` is a change of the view alone. Each
// version of the book gives the Context a new handle, which is how a reader knows to read again. It knows no React and
// no Yjs.

import type { Batch, Rect } from '@workspace/lib/sheets/ops';
import type { RefusalKey } from '@workspace/lib/sheets/refusal';
import { produce } from 'immer';
import { cellsOf } from '../engine/book/handle';
import { loadBook } from '../engine/book/load-book';
import type { Workbook } from '../engine/book/workbook';
import type { Context } from './context';
import type { Changed } from './view';
import { settleView } from './view';

// The formulas one pass may compute, so a frame stays short while a load or a large edit settles.
const RECALC_CAP = 100_000;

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
        const refused = typeof loaded === 'string';
        const workbook = refused ? loadBook(undefined, []) : loaded;
        if (typeof workbook === 'string') throw new Error(`The blank book was refused: ${workbook}`);
        return new Session(view, workbook, refused ? loaded : undefined);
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

    // At most one pass a frame, and none while the tab is hidden: the book keeps what is left to compute, and the
    // tab's return runs the pass. A pass that met its cap goes on in the next frame.
    private readonly recalcSoon = (): void => {
        if (this.frame !== 0 || document.hidden) return;
        this.frame = requestAnimationFrame(() => {
            this.frame = 0;
            const { changed, stopped } = this.workbook.engine.recalc(RECALC_CAP);
            if (changed.length > 0) {
                const ids = [...this.workbook.sheets.keys()];
                const cells: [string, Rect][] = [];
                for (let at = 0; at < changed.length; at += 4) {
                    const column = changed[at + 1];
                    cells.push([ids[changed[at]], [changed[at + 2], column, changed[at + 3], column]]);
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
