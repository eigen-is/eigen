// Present mode: one slide, full screen, and nothing else. The slides editor mounts it in its own place while the user
// presents, and moves the deck as it asks. It draws FrameView, the read-only page the rail's tiles also draw, so the
// presenter shows what the editor showed, and links in a slide's text work. While a slide shows, the pictures of the
// next one load, so a step forward draws them at once. Whoever is on the same slide sees the presenter's mouse on it, as
// they do in the editor.

import { useMediaResolver } from '@workspace/lib/drive';
import type { MediaResolver, VectorElement, VectorFrame } from '@workspace/lib/vector';
import { elementsInFrame, parseBackgroundFill } from '@workspace/lib/vector';
import type { PublishCursor } from '@workspace/ui/components/vector';
import { FrameView } from '@workspace/ui/components/vector';
import { cn } from '@workspace/ui/lib/utils';
import { X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

// The index a step lands on, or -1 to leave present mode, which a step past the last slide does. A step back from the
// first slide stays put, because leaving on a mis-click would be a surprise.
export function presentStep(index: number, count: number, delta: number): number {
    if (count === 0) return -1;
    const next = index + delta;
    if (next >= count) return -1;
    return Math.max(next, 0);
}

// A press on a link is the link's, so opening a source or its browser menu doesn't also move the deck.
export function deckOwnsClick(target: EventTarget | null): boolean {
    return !(target instanceof Element) || target.closest('a[href]') === null;
}

// How long the exit button and the cursor stay after the pointer last moved.
const CONTROLS_MS = 2000;

type PresentModeProps = {
    frame: VectorFrame;
    // Absent on the last slide.
    nextFrame?: VectorFrame;
    elements: VectorElement[];
    publishCursor: PublishCursor;
    onNext: () => void;
    onPrev: () => void;
    onExit: () => void;
};

export function PresentMode({ frame, nextFrame, elements, publishCursor, onNext, onPrev, onExit }: PresentModeProps) {
    const { resolveMediaUrl } = useMediaResolver();
    const [controlsVisible, setControlsVisible] = useState(true);
    const overlayRef = useRef<HTMLDivElement | null>(null);
    const slideRef = useRef<HTMLDivElement | null>(null);
    const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined);

    // One string, so a peer's edit that changes none of these pictures doesn't load them again.
    const nextImages = nextFrame ? imageUrls(nextFrame, elements, resolveMediaUrl).join('\n') : '';
    useEffect(() => {
        if (!nextImages) return;
        for (const url of nextImages.split('\n')) {
            const image = new Image();
            image.fetchPriority = 'low';
            image.src = url;
            image.decode().catch(() => {});
        }
    }, [nextImages]);

    const revealControls = useCallback(() => {
        setControlsVisible(true);
        clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => setControlsVisible(false), CONTROLS_MS);
    }, []);

    useEffect(() => {
        // React's autoFocus does nothing on a div, and without the focus a clicker's keys would go to the body.
        overlayRef.current?.focus();
        revealControls();
        return () => clearTimeout(timerRef.current);
    }, [revealControls]);

    // The mouse leaves the others' screens when it hides on this one, and when present mode ends.
    useEffect(() => {
        if (controlsVisible) return () => publishCursor(null);
    }, [controlsVisible, publishCursor]);

    const onPointerMove = (e: React.PointerEvent) => {
        revealControls();
        const slide = slideRef.current?.getBoundingClientRect();
        if (!slide) return;
        const scale = frame.width / slide.width;
        publishCursor({ x: (e.clientX - slide.left) * scale, y: (e.clientY - slide.top) * scale });
    };

    // A presentation clicker sends keys, not clicks: an arrow, Page Up or Down, or space.
    const onKeyDown = (e: React.KeyboardEvent) => {
        const forward = e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'PageDown' || e.key === ' ';
        const back = e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'PageUp';
        if (!forward && !back) return;
        e.preventDefault();
        revealControls();
        if (forward) onNext();
        else onPrev();
    };

    return (
        <div
            ref={overlayRef}
            tabIndex={0}
            onKeyDown={onKeyDown}
            // Why z-[100]: it renders in place, not in a portal, so at the portals' z-50 the app's own menus, which
            // come later in the document, would cover it.
            className={cn(
                'fixed inset-0 z-[100] flex items-center justify-center bg-black',
                !controlsVisible && 'cursor-none',
            )}
            onPointerMove={onPointerMove}
            onClick={(e) => {
                revealControls();
                if (deckOwnsClick(e.target)) onNext();
            }}
            onContextMenu={(e) => {
                revealControls();
                if (!deckOwnsClick(e.target)) return;
                e.preventDefault();
                onPrev();
            }}
        >
            {/* FrameView scales to its width alone, so the width is capped at what the screen's height has room for. */}
            <div ref={slideRef} style={{ width: `min(100%, calc(100dvh * ${frame.width} / ${frame.height}))` }}>
                <FrameView frame={frame} elements={elements} resolveMedia={resolveMediaUrl} interactive />
            </div>
            <button
                type="button"
                title="Exit present (Esc)"
                aria-label="Exit present"
                tabIndex={controlsVisible ? undefined : -1}
                // Hidden means gone, so a tap in this corner still advances the deck.
                className={cn(
                    'absolute top-4 right-4 rounded-full bg-black/50 p-2.5 pointer-coarse:p-3 text-white transition-opacity hover:bg-black/70',
                    !controlsVisible && 'pointer-events-none opacity-0',
                )}
                // Space presses the button while it shows, and moves the deck once it is gone.
                onKeyDown={(e) => {
                    if (e.key === ' ' && controlsVisible) e.stopPropagation();
                }}
                onClick={(e) => {
                    e.stopPropagation();
                    onExit();
                }}
            >
                <X className="size-5" />
            </button>
        </div>
    );
}

function imageUrls(frame: VectorFrame, elements: readonly VectorElement[], resolveMedia: MediaResolver): string[] {
    const names = elementsInFrame(elements, frame.id).flatMap((el) => (el.type === 'image' ? [el.mediaName] : []));
    const background = parseBackgroundFill(frame.background);
    if (background?.type === 'image') names.push(background.mediaName);
    return names.flatMap((name) => resolveMedia(name) ?? []);
}
