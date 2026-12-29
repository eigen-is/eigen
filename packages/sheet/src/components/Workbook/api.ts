// The Workbook's imperative API, what a host app calls through the Workbook's ref: the book it reads, the presences
// and search highlights it shows, where this grid stands and how it goes to where another person's does, undo and redo,
// replace, and the edits of images, charts and comments, each one step through its writer, or one undo step for all of a
// gesture's. A change of the view or an edit applies at its call.

import type { CellRangeRef, ChartLook, ChartSpecChange } from '@workspace/lib/types/chart';
import type { DocSearchOptions } from '@workspace/lib/types/doc-search';
import type { Box, Point, ZOp } from '@workspace/lib/vector';
import type { Place } from '@workspace/ui/components/collab';
import type { Book } from '../../engine/book/handle';
import type { ChartRangeRefusal } from '../../engine/chart-range';
import { setUpChartRange } from '../../engine/chart-range';
import type { Context, FloatingRef, GridSpot, Kept, Presence, SearchHighlight, SearchResult } from '../../state';
import {
    collectMatches,
    cornerScroll,
    cornerSpot,
    isShown,
    linesToReach,
    reachView,
    revealSearchMatch,
    setSearchHighlights,
    spotAt,
    spotPoint,
} from '../../state';
import type { Recipe } from '../../state/session';
import { replaceCells } from '../../state/writers/cells';
import { selectSheet } from '../../state/writers/layout';
import type { ImageInsert, ImagePlace } from '../../state/writers/objects';
import {
    anchorComment,
    deleteImages,
    imagePlace,
    insertImages,
    reorderFloatingObject,
    setChartDataRange,
    setChartLook,
    setChartSpec,
    unanchorComment,
    updateFloatingBox,
} from '../../state/writers/objects';

// The edits a host asks of the grid, as the host calls them.
type HostEdits = {
    // Images at a place imagePlace gave, as one step, answering whether they landed.
    insertImages: (images: readonly ImageInsert[], place: ImagePlace) => boolean;
    deleteImages: (mediaName: string) => void;
    // A number typed in the properties panel.
    updateFloatingBox: (ref: FloatingRef, fields: Partial<Box>) => void;
    reorderFloatingObject: (ref: FloatingRef, op: ZOp) => void;
    setChartSpec: (id: string, change: ChartSpecChange) => void;
    setChartLook: (id: string, look: Partial<ChartLook>) => void;
    // A comment card put on a cell of the current sheet, answering whether it landed, or taken off the cell it is on.
    anchorComment: (r: number, c: number, cardId: string) => boolean;
    unanchorComment: (cardId: string) => void;
    // Replace rewrites every occurrence in one cell, and replaceAll every match, each as one batch and one undo step.
    // Both return the matches the edit leaves, which the provider adopts without a search.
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
    beginGesture: () => () => void,
) {
    const edits: HostEdits = {
        insertImages: (images, place) => {
            let landed = false;
            setContext((ctx, apply) => {
                landed = insertImages(ctx, apply, images, place);
            });
            return landed;
        },
        deleteImages: (mediaName) => setContext((ctx, apply) => deleteImages(ctx, apply, mediaName)),
        updateFloatingBox: (ref, fields) => setContext((ctx, apply) => updateFloatingBox(ctx, apply, ref, fields)),
        reorderFloatingObject: (ref, op) => setContext((ctx, apply) => reorderFloatingObject(ctx, apply, ref, op)),
        setChartSpec: (id, change) => setContext((ctx, apply) => setChartSpec(ctx, apply, id, change)),
        setChartLook: (id, look) => setContext((ctx, apply) => setChartLook(ctx, apply, id, look)),
        anchorComment: (r, c, cardId) => {
            let landed = false;
            setContext((ctx, apply) => {
                landed = anchorComment(ctx, apply, r, c, cardId);
            });
            return landed;
        },
        unanchorComment: (cardId) => setContext((ctx, apply) => unanchorComment(ctx, apply, cardId)),
        replace: (cell, query, replacement, opts, preserveCase) => {
            setContext((ctx, apply) => {
                replaceCells(ctx, apply, [cell], query, replacement, opts, preserveCase);
            });
            return collectMatches(getContext(), query, opts);
        },
        replaceAll: (query, replacement, opts, preserveCase) => {
            let replaced = 0;
            setContext((ctx, apply) => {
                replaced = replaceCells(
                    ctx,
                    apply,
                    collectMatches(ctx, query, opts),
                    query,
                    replacement,
                    opts,
                    preserveCase,
                );
            });
            return { replaced, matches: collectMatches(getContext(), query, opts) };
        },
    };
    const cellArea = () => {
        const area = getContext().getRefs().cellArea.current;
        return area && area.clientHeight > 0 ? area : null;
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

        imagePlace: (): ImagePlace => imagePlace(getContext()),

        // Sets the range up, or says why it holds no chart and writes nothing.
        setChartDataRange: (id: string, ref: CellRangeRef): ChartRangeRefusal | undefined => {
            const setup = setUpChartRange(ref, getContext().book);
            if (typeof setup === 'string') return setup;
            setContext((ctx, apply) => setChartDataRange(ctx, apply, id, ref));
        },

        undo: handleUndo,
        redo: handleRedo,
        // The edits until the release it returns join one undo step, as a panel's control holds them while it is used.
        beginGesture,

        searchAll: (query: string, opts: DocSearchOptions): SearchResult[] => collectMatches(getContext(), query, opts),

        setSearchHighlights: (cells: SearchHighlight[]) =>
            setContext((draftCtx) => setSearchHighlights(draftCtx, cells)),

        revealSearchMatch: (cell: SearchHighlight) =>
            setContext((draftCtx, apply) => revealSearchMatch(draftCtx, apply, cell)),

        // The cell in this grid's corner past the frozen panes. Null while it has no size, such as under a phone's column.
        cornerSpot: (): GridSpot | null => {
            const area = cellArea();
            return area && cornerSpot(getContext(), area);
        },
        spotAt: (clientX: number, clientY: number): GridSpot | null => {
            const area = cellArea();
            return area && spotAt(getContext(), { clientX, clientY }, area);
        },
        // In pixels of the grid's layer. It follows the scroll the canvas shows, which a frame of its own draws.
        spotPoint: (spot: GridSpot): Point | null => {
            const ctx = getContext();
            const area = cellArea();
            return area && spot.sheetId === ctx.currentSheetId
                ? spotPoint(ctx, spot, ctx.getRefs().globalCache, area)
                : null;
        },
        // Where this grid stands with a corner in its own, after laying out the lines up to it. A sheet that isn't on
        // screen has no pixels yet, and one that is hidden or gone is null.
        placeOf: (corner: GridSpot, kept: Kept | null): Place | null => {
            const { book, currentSheetId: page } = getContext();
            if (!isShown(book.sheet(corner.sheetId))) return null;
            if (corner.sheetId !== page) return { page: corner.sheetId, at: {} };
            const area = cellArea();
            if (!area) return null;
            const reach = linesToReach(getContext(), corner, kept);
            if (reach) setContext((ctx) => reachView(ctx, reach.row, reach.column));
            return { page, at: cornerScroll(getContext(), corner, kept, area) };
        },
        place: (): Place => {
            const area = cellArea();
            const at: Place['at'] = area ? { left: area.scrollLeft, top: area.scrollTop } : {};
            return { page: getContext().currentSheetId, at };
        },
        // Goes to a place. The text being typed is saved before another sheet shows, and one that is refused keeps its
        // sheet, which answers false.
        showPlace: ({ page, at }: Place): boolean => {
            let shows = true;
            if (page !== undefined && page !== getContext().currentSheetId) {
                setContext((ctx, apply) => {
                    shows = selectSheet(ctx, apply, page);
                });
            }
            const area = cellArea();
            if (area && at.left !== undefined && at.top !== undefined) {
                area.scrollLeft = at.left;
                area.scrollTop = at.top;
            }
            return shows;
        },

        // Gives the keys back to the grid after a control outside it took the focus.
        focusGrid: () => getContext().getRefs().cellInput.current?.focus({ preventScroll: true }),
    };
}
