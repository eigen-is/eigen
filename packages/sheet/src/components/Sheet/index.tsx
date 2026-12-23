// The open sheet's grid: the canvas the cells are painted on and the overlay above it. It sizes the canvas to its
// placeholder and repaints at most once a frame. It listens to the Session itself, outside React's render, and adds up
// the cells each version changed until a frame shows them: an edit paints its rows into the frame drawn before, a
// scroll moves that frame and paints what came into view, and a selection paints nothing. A field that changes the
// whole picture, such as a column's width, draws the frame whole, and so does another freeze.

import { isEqual } from 'es-toolkit';
import type React from 'react';
import { memo, useCallback, useContext, useEffect, useRef } from 'react';
import { WorkbookContext } from '../../context';
import { freezeOf, updateContextWithCanvas, watchFontFaces } from '../../state';
import type { ScrollPos } from '../../state/render/frame';
import { drawFrame, patchFrame } from '../../state/render/frame';
import type { Painted } from '../../state/render/types';
import { WHOLE_KEYS } from '../../state/render/types';
import type { Freeze } from '../../state/types';
import type { Changed } from '../../state/view';
import { bothChanged } from '../../state/view';
import { SheetOverlay } from '../SheetOverlay';

// What the canvas shows, and the cells that changed since.
type DrawnFrame = { ctx: Painted; scroll: ScrollPos; freeze: Freeze | undefined; changed: Changed };

const MemoizedSheetOverlay = memo(SheetOverlay);

// The cells to paint anew for `ctx`, or 'all' when it shares no pixels with the frame drawn: a field that changes the
// whole picture was replaced, or the canvas was cleared.
function staleCells(drawn: DrawnFrame | undefined, ctx: Painted): Changed {
    return !drawn || WHOLE_KEYS.some((key) => drawn.ctx[key] !== ctx[key]) ? 'all' : drawn.changed;
}

export const Sheet: React.FC = () => {
    const placeholderRef = useRef<HTMLDivElement>(null);
    const { subscribe, getContext, setContext, refs } = useContext(WorkbookContext);

    const rafIdRef = useRef(0);
    // Set from a draw until the messages that waited behind it have landed.
    const catchUpRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    // Sizing the canvas clears its bitmap, even to the same size, so whatever sizes it forgets the frame.
    const drawnRef = useRef<DrawnFrame | undefined>(undefined);
    // Where a patch paints before its pixels land on the canvas.
    const spareRef = useRef<HTMLCanvasElement | undefined>(undefined);
    // Set by resize, so the redraw skips a hidden surface.
    const visibleRef = useRef(true);

    const resize = useCallback(() => {
        // 0×0 = detaching or hidden; writing it would pin the canvas blank until the next resize.
        const placeholder = placeholderRef.current;
        if (!placeholder || placeholder.clientWidth === 0 || placeholder.clientHeight === 0) {
            visibleRef.current = false;
            return;
        }
        visibleRef.current = true;

        drawnRef.current = undefined;
        setContext((draftCtx) => {
            const canvas = refs.canvas.current;
            if (!canvas) return;
            draftCtx.devicePixelRatio = window.devicePixelRatio;
            updateContextWithCanvas(draftCtx, canvas, placeholder);
        });
    }, [refs.canvas, setContext]);

    // Window resize covers devicePixelRatio changes, the observer container-only ones (panels, un-hiding), and the
    // first call sizes the canvas before the observer's first delivery. No feedback loop: the placeholder is sized by
    // its flex parent, canvas and overlay are absolute.
    useEffect(() => {
        const placeholder = placeholderRef.current;
        if (!placeholder) return;
        resize();
        window.addEventListener('resize', resize);
        const observer = new ResizeObserver(resize);
        observer.observe(placeholder);
        return () => {
            window.removeEventListener('resize', resize);
            observer.disconnect();
        };
    }, [resize]);

    const scheduleRedraw = useCallback(() => {
        const draw = () => {
            rafIdRef.current = 0;
            if (!visibleRef.current) return;
            const ctx = getContext();
            const canvas = refs.canvas.current;
            if (!canvas) return;
            const freeze = freezeOf(ctx);
            const scroll: ScrollPos = {
                scrollLeft: refs.globalCache.scrollLeft,
                scrollTop: refs.globalCache.scrollTop,
            };
            const drawn = drawnRef.current;
            spareRef.current ??= document.createElement('canvas');
            const stale = staleCells(drawn, ctx);
            if (
                !drawn ||
                stale === 'all' ||
                !isEqual(drawn.freeze, freeze) ||
                !patchFrame(canvas, spareRef.current, ctx, freeze, drawn.scroll, scroll, stale)
            ) {
                drawFrame(canvas, ctx, scroll, freeze);
            }
            drawnRef.current = { ctx, scroll, freeze, changed: [] };
            // Key presses and frames run before the worker's messages, so a held key would keep painting old values. A
            // timer lands behind the messages that wait, and until it does no version books a frame.
            catchUpRef.current ??= setTimeout(() => {
                catchUpRef.current = undefined;
                if (staleCells(drawnRef.current, getContext()).length > 0) book();
            });
        };
        const book = () => {
            rafIdRef.current ||= requestAnimationFrame(draw);
        };
        book();
    }, [getContext, refs.canvas, refs.globalCache]);

    // A loaded font changes the text's widths and a canvas whose bitmap the browser dropped comes back blank, so
    // each redraws whole, though neither changes the context.
    useEffect(() => {
        const canvas = refs.canvas.current;
        const drawWhole = () => {
            drawnRef.current = undefined;
            scheduleRedraw();
        };
        const stopWatchingFonts = watchFontFaces(drawWhole);
        canvas?.addEventListener('contextrestored', drawWhole);
        return () => {
            stopWatchingFonts();
            canvas?.removeEventListener('contextrestored', drawWhole);
        };
    }, [refs.canvas, scheduleRedraw]);

    // A version from before the subscription, such as the first sizing or a new Session's, told nobody what it changed.
    useEffect(() => {
        const onVersion = (changed: Changed) => {
            const drawn = drawnRef.current;
            if (drawn) drawn.changed = bothChanged(drawn.changed, changed);
            if (catchUpRef.current !== undefined) return;
            if (staleCells(drawn, getContext()).length > 0) scheduleRedraw();
        };
        onVersion('all');
        const unsubscribe = subscribe(onVersion);
        return () => {
            unsubscribe();
            // A frame still booked would paint the Session that ends here, and count the next one's book as shown.
            cancelAnimationFrame(rafIdRef.current);
            rafIdRef.current = 0;
            clearTimeout(catchUpRef.current);
            catchUpRef.current = undefined;
        };
    }, [subscribe, getContext, scheduleRedraw]);

    useEffect(() => {
        const { scrollListeners } = refs.globalCache;
        scrollListeners.add(scheduleRedraw);
        return () => {
            scrollListeners.delete(scheduleRedraw);
        };
    }, [refs.globalCache, scheduleRedraw]);

    // eigen-paper keeps the grid, its headers and its overlays light in dark mode, as paper is.
    return (
        <div className="eigen-paper flex flex-1 flex-col min-h-0 relative bg-muted">
            <div ref={placeholderRef} className="w-full h-full block" />
            <canvas className="w-full h-full block absolute" ref={refs.canvas} aria-hidden="true" />
            <MemoizedSheetOverlay />
        </div>
    );
};
