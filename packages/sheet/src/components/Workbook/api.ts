// The Workbook's imperative API, what a host app calls through the Workbook's ref: the book it reads, the presences
// and search highlights it shows, undo and redo, and the edits of images, charts, comments and replace, each of which
// says it is not available yet until its writer is built. A change of the view applies at its call.

import type { CellRangeRef, ChartLook, ChartSpecChange } from '@workspace/lib/types/chart';
import type { DocSearchOptions } from '@workspace/lib/types/doc-search';
import type { Box, ZOp } from '@workspace/lib/vector';
import type { Book } from '../../engine/book/handle';
import type { ChartRangeRefusal } from '../../engine/chart-range';
import { setUpChartRange } from '../../engine/chart-range';
import type { Context, FloatingRef, Presence, SearchHighlight, SearchResult } from '../../state';
import { collectMatches, notYet, revealSearchMatch, setSearchHighlights } from '../../state';
import type { Recipe } from '../../state/session';

// The edits a host asks of the grid, as the host calls them. No writer of them is built yet.
type HostEdits = {
    insertImage: (mediaName: string, width: number, height: number, angle?: number) => void;
    // Swaps a pending image for the stored one once its upload or paste settles.
    replaceImageMediaName: (oldName: string, newName: string) => void;
    removeImageByMediaName: (name: string) => void;
    // A move, a resize or rotate from the grips, or a number typed in the properties panel.
    updateFloatingBox: (ref: FloatingRef, fields: Partial<Box>) => void;
    reorderFloatingObject: (ref: FloatingRef, op: ZOp) => void;
    setChartSpec: (id: string, change: ChartSpecChange) => void;
    setChartLook: (id: string, look: Partial<ChartLook>) => void;
    // A comment card put on a cell of the current sheet, or taken off every cell it is on.
    anchorComment: (r: number, c: number, cardId: string) => void;
    unanchorComment: (cardId: string) => void;
    // Replace rewrites every occurrence in one cell, and replaceAll every match. Both return the matches the edit
    // leaves, which the provider adopts without a search.
    replace: (
        cell: SearchHighlight,
        query: string,
        replacement: string,
        opts: DocSearchOptions,
        preserveCase: boolean,
    ) => SearchResult[];
    replaceAll: (
        query: string,
        replacement: string,
        opts: DocSearchOptions,
        preserveCase: boolean,
    ) => { replaced: number; matches: SearchResult[] };
};

export function generateAPIs(
    getContext: () => Context,
    setContext: (recipe: Recipe) => void,
    handleUndo: () => void,
    handleRedo: () => void,
) {
    const unbuilt = (action: string) => setContext((ctx) => notYet(ctx, action));
    const edits: HostEdits = {
        insertImage: () => unbuilt('Inserting an image'),
        replaceImageMediaName: () => unbuilt('Inserting an image'),
        removeImageByMediaName: () => unbuilt('Removing an image'),
        updateFloatingBox: () => unbuilt('Moving an object'),
        reorderFloatingObject: () => unbuilt('Arranging an object'),
        setChartSpec: () => unbuilt('Changing a chart'),
        setChartLook: () => unbuilt('Changing a chart'),
        anchorComment: () => unbuilt('Adding a comment'),
        unanchorComment: () => unbuilt('Deleting a comment'),
        replace: (_cell, query, _replacement, opts) => {
            unbuilt('Replacing');
            return collectMatches(getContext(), query, opts);
        },
        replaceAll: (query, _replacement, opts) => {
            unbuilt('Replacing');
            return { replaced: 0, matches: collectMatches(getContext(), query, opts) };
        },
    };
    return {
        ...edits,

        // The workbook as it is now. A write makes a new book, so a read after one asks again.
        book: (): Book => getContext().book,

        // The live set, whole each time, so a window that left is gone.
        setPresences: (presences: Presence[]) => {
            setContext((draftCtx) => {
                draftCtx.presences = presences;
            });
        },

        // Says why the range holds no chart, or that no writer sets it up yet.
        setChartDataRange: (_id: string, ref: CellRangeRef): ChartRangeRefusal | undefined => {
            const setup = setUpChartRange(ref, getContext().book);
            if (typeof setup === 'string') return setup;
            unbuilt('Changing a chart');
        },

        undo: handleUndo,
        redo: handleRedo,

        searchAll: (query: string, opts: DocSearchOptions): SearchResult[] => collectMatches(getContext(), query, opts),

        setSearchHighlights: (cells: SearchHighlight[]) =>
            setContext((draftCtx) => setSearchHighlights(draftCtx, cells)),

        revealSearchMatch: (cell: SearchHighlight) => setContext((draftCtx) => revealSearchMatch(draftCtx, cell)),

        // Gives the keys back to the grid after a control outside it took the focus.
        focusGrid: () => getContext().getRefs().cellInput.current?.focus({ preventScroll: true }),
    };
}
