// The open sheet's grid: the canvas the cells are painted on and the overlay above it. It sizes the canvas to its
// placeholder and repaints at most once a frame. It listens to the Session itself, outside React's render, and a
// version paints only when a field the painter reads changed: an edit draws the frame whole, while a selection
// paints nothing. A scroll alone moves the frame drawn before and paints what came into view.

import type React from 'react';
import { memo, useCallback, useContext, useEffect, useRef } from 'react';
import { WorkbookContext } from '../../context';
import { freezeOf, updateContextWithCanvas, watchFontFaces } from '../../state';
import type { ScrollPos } from '../../state/render/frame';
import { drawFrame, scrollFrame } from '../../state/render/frame';
import type { Painted } from '../../state/render/types';
import { PAINTED_KEYS } from '../../state/render/types';
import { SheetOverlay } from '../SheetOverlay';

// What the canvas shows. When only the scroll changed since, scrollFrame moves it instead of drawing it again.
type DrawnFrame = { ctx: Painted; scroll: ScrollPos };

const MemoizedSheetOverlay = memo(SheetOverlay);

// Whether `ctx` paints another picture than the canvas shows: only when a field the painter reads was replaced, or the
// canvas was cleared.
function paintedChanged(drawn: DrawnFrame | undefined, ctx: Painted) {
    return !drawn || PAINTED_KEYS.some((key) => drawn.ctx[key] !== ctx[key]);
}

export const Sheet: React.FC = () => {
    const placeholderRef = useRef<HTMLDivElement>(null);
    const { subscribe, getContext, setContext, refs } = useContext(WorkbookContext);

    const rafIdRef = useRef(0);
    // Set from a draw until the messages that waited behind it have landed.
    const catchUpRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    // Sizing the canvas clears its bitmap, even to the same size, so whatever sizes it forgets the frame.
    const drawnRef = useRef<DrawnFrame | undefined>(undefined);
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
            if (!drawn || paintedChanged(drawn, ctx) || !scrollFrame(canvas, ctx, freeze, drawn.scroll, scroll)) {
                drawFrame(canvas, ctx, scroll, freeze);
            }
            drawnRef.current = { ctx, scroll };
            // The browser runs key presses and frames before the worker's messages, so a key held on a busy page would
            // paint old values over and over while the new ones wait. A timer lands after the messages already waiting,
            // and until it does a new version books no frame.
            catchUpRef.current ??= setTimeout(() => {
                catchUpRef.current = undefined;
                if (paintedChanged(drawnRef.current, getContext())) book();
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

    // A version from before the subscription, such as the first sizing or a new Session's, paints too.
    useEffect(() => {
        const onVersion = () => {
            if (catchUpRef.current !== undefined) return;
            if (paintedChanged(drawnRef.current, getContext())) scheduleRedraw();
        };
        onVersion();
        return subscribe(onVersion);
    }, [subscribe, getContext, scheduleRedraw]);

    useEffect(() => {
        const { scrollListeners } = refs.globalCache;
        scrollListeners.add(scheduleRedraw);
        return () => {
            scrollListeners.delete(scheduleRedraw);
        };
    }, [refs.globalCache, scheduleRedraw]);

    useEffect(() => {
        return () => {
            cancelAnimationFrame(rafIdRef.current);
            rafIdRef.current = 0;
            clearTimeout(catchUpRef.current);
            catchUpRef.current = undefined;
        };
    }, []);

    // eigen-paper keeps the grid, its headers and its overlays light in dark mode, as paper is.
    return (
        <div className="eigen-paper flex flex-1 flex-col min-h-0 relative bg-muted">
            <div ref={placeholderRef} className="w-full h-full block" />
            <canvas className="w-full h-full block absolute" ref={refs.canvas} aria-hidden="true" />
            <MemoizedSheetOverlay />
        </div>
    );
};
