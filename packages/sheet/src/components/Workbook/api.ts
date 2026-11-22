// The Workbook's imperative API, what a host app calls through the Workbook's ref: the book it reads, the presences
// and search highlights it shows, and the old writers of images, charts, comments and replace, each a dead button
// until the edit door replaces it. A change of the view applies at its call.

import type { CellRangeRef, ChartLook, ChartSpecChange } from '@workspace/lib/types/chart';
import type { DocSearchOptions } from '@workspace/lib/types/doc-search';
import type { Box, ZOp } from '@workspace/lib/vector';
import type { SetContextOptions } from '../../context';
import type { Book } from '../../engine/book/handle';
import type { ChartRangeRefusal } from '../../engine/chart-range';
import { setUpChartRange } from '../../engine/chart-range';
import type { Cell } from '../../engine/types';
import type { Context, FloatingRef, GlobalCache, Presence, SearchHighlight, SearchResult } from '../../state';
import {
    api,
    collectMatches,
    getFlowdata,
    insertImage,
    removeImageByMediaName,
    reorderFloatingObject,
    replaceAllMatches,
    replaceImageMediaName,
    replaceMediaNameInHistory,
    replaceSearchMatch,
    revealSearchMatch,
    setChartDataRange,
    setChartLook,
    setChartSpec,
    setSearchHighlights,
    updateFloatingBox,
} from '../../state';

export function generateAPIs(
    getContext: () => Context,
    setContext: (recipe: (ctx: Context) => void, options?: SetContextOptions) => void,
    handleUndo: () => void,
    handleRedo: () => void,
    history: Pick<GlobalCache, 'undoList' | 'redoList' | 'undoGesture'>,
) {
    return {
        setCellFormat: <K extends keyof Cell>(
            row: number,
            column: number,
            attr: K,
            value: Cell[K],
            options: api.SheetLookup = {},
        ) => setContext((draftCtx) => api.setCellFormat(draftCtx, row, column, attr, value, options)),

        // The workbook as it is now. A write makes a new book, so a read after one asks again.
        book: (): Book => getContext().book,

        getAllSheets: () => getContext().sheets,

        // The live set, whole each time, so a window that left is gone.
        setPresences: (presences: Presence[]) => {
            setContext((draftCtx) => {
                draftCtx.presences = presences;
            });
        },

        insertImage: (mediaName: string, width: number, height: number, angle?: number) =>
            setContext((draftCtx) => insertImage(draftCtx, mediaName, width, height, angle)),

        // Swaps a pending image for the stored one once its upload or paste settles. That is a fixup, not the user's
        // step, so noUndo sends the op to peers and records no undo entry.
        replaceImageMediaName: (oldName: string, newName: string) => {
            setContext((draftCtx) => replaceImageMediaName(draftCtx, oldName, newName), { noUndo: true });
            replaceMediaNameInHistory(history, oldName, newName);
        },

        removeImageByMediaName: (name: string) =>
            setContext((draftCtx) => removeImageByMediaName(draftCtx, name), { noUndo: true }),

        // One op and one undo step, such as a move, a resize or rotate from the grips, or a number typed in the
        // properties panel.
        updateFloatingBox: (ref: FloatingRef, fields: Partial<Box>) =>
            setContext((draftCtx) => updateFloatingBox(draftCtx, ref, fields)),

        reorderFloatingObject: (ref: FloatingRef, op: ZOp) =>
            setContext((draftCtx) => reorderFloatingObject(draftCtx, ref, op)),

        setChartSpec: (id: string, change: ChartSpecChange) =>
            setContext((draftCtx) => setChartSpec(draftCtx, id, change)),

        setChartLook: (id: string, look: Partial<ChartLook>) =>
            setContext((draftCtx) => setChartLook(draftCtx, id, look)),

        // Sets the range up, or says why it holds no chart and writes nothing.
        setChartDataRange: (id: string, ref: CellRangeRef): ChartRangeRefusal | undefined => {
            const setup = setUpChartRange(ref, getContext().book);
            if (typeof setup === 'string') return setup;
            setContext((draftCtx) => setChartDataRange(draftCtx, id, ref));
        },

        // Opens one undo step that every write of a panel edit joins, and returns the function that closes it.
        beginGesture: () => {
            const gesture = {};
            history.undoGesture = gesture;
            return () => {
                if (history.undoGesture === gesture) history.undoGesture = undefined;
            };
        },

        undo: handleUndo,
        redo: handleRedo,

        getFlowdata: (id?: string | null) => getFlowdata(getContext(), id),

        searchAll: (query: string, opts: DocSearchOptions): SearchResult[] => collectMatches(getContext(), query, opts),

        setSearchHighlights: (cells: SearchHighlight[]) =>
            setContext((draftCtx) => setSearchHighlights(draftCtx, cells), { noHistory: true }),

        revealSearchMatch: (cell: SearchHighlight) =>
            setContext((draftCtx) => revealSearchMatch(draftCtx, cell), { noHistory: true }),

        // Gives the keys back to the grid after a control outside it took the focus.
        focusGrid: () => getContext().getRefs().cellInput.current?.focus({ preventScroll: true }),

        // Replace rewrites every occurrence in one cell, and replaceAll every match. Each is one recipe, so one undo
        // step and one op batch. Both return the matches the edit leaves, which the provider adopts without a search.
        replace: (
            cell: SearchHighlight,
            query: string,
            replacement: string,
            opts: DocSearchOptions,
            preserveCase: boolean,
        ): SearchResult[] => {
            setContext((draftCtx) => {
                replaceSearchMatch(draftCtx, cell, query, replacement, opts, preserveCase);
            });
            return collectMatches(getContext(), query, opts);
        },

        replaceAll: (
            query: string,
            replacement: string,
            opts: DocSearchOptions,
            preserveCase: boolean,
        ): { replaced: number; matches: SearchResult[] } => {
            let replaced = 0;
            setContext((draftCtx) => {
                replaced = replaceAllMatches(draftCtx, query, replacement, opts, preserveCase);
            });
            return { replaced, matches: collectMatches(getContext(), query, opts) };
        },
    };
}
