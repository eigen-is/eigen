// Crop mode's picture and handles: the whole picture where it lies, its cut-off part faded over the page, a selection
// ring around it and black handles on the frame. A black handle moves the frame, a drag on the picture moves the picture
// under it and a grip of the ring zooms the picture there, all snapping to each other's edges. It draws the host's draft
// and reports each change, while the host draws what the frame shows, stores the result and owns the keys. A host, such
// as the canvas or a sheet, mounts it while a picture is being cropped.

import type { Box, CropChange, CropDraft, ImageCrop } from '@workspace/lib/vector';
import {
    cropCss,
    flipCss,
    photoBox,
    SNAP_SCREEN_THRESHOLD,
    snapFrameToPhoto,
    snapPhotoToFrame,
    snapZoomToFrame,
} from '@workspace/lib/vector';
import { useEffect, useEffectEvent, useRef } from 'react';
import { usePointerDrag } from '../../hooks/use-pointer-drag';
import type { ObjectTransformProps } from './object-transform';
import { ObjectTransform } from './object-transform';

type CropOverlayProps = CropDraft &
    Pick<ObjectTransformProps, 'boxToStyle' | 'screenDeltaToScene' | 'minSize' | 'snapBox' | 'formatSize'> & {
        src: string;
        flipH: boolean;
        flipV: boolean;
        // A preview, never a write. `start` is the draft as the gesture began, which the change counts from.
        onTransform: (change: CropChange, start: CropDraft) => void;
        // Once per gesture that moved something.
        onCommit: (change: CropChange, start: CropDraft) => void;
        // Once per gesture, however it ends.
        onGestureEnd: () => void;
    };

// The whole picture less what the frame shows, which the host draws, so a see-through picture isn't drawn twice there.
function outsideFrame({ l, t, r, b }: ImageCrop): string {
    const [left, top, right, bottom] = [l, t, 1 - r, 1 - b].map((share) => `${share * 100}%`);
    const frame = `${left} ${top}, ${right} ${top}, ${right} ${bottom}, ${left} ${bottom}, ${left} ${top}`;
    return `polygon(evenodd, 0% 0%, 100% 0%, 100% 100%, 0% 100%, 0% 0%, ${frame})`;
}

export function CropOverlay({
    frame,
    crop,
    src,
    flipH,
    flipV,
    boxToStyle,
    screenDeltaToScene,
    minSize,
    snapBox,
    formatSize,
    onTransform,
    onCommit,
    onGestureEnd,
}: CropOverlayProps) {
    // A gesture keeps the handlers of the render it began in, so in them this is the draft it began with.
    const start: CropDraft = { frame, crop };
    const flips = { flipH, flipV };
    const threshold = screenDeltaToScene(SNAP_SCREEN_THRESHOLD, 0).dx;

    const draggingRef = useRef(false);
    const startDrag = usePointerDrag(draggingRef);
    const reportTransform = (change: CropChange) => {
        draggingRef.current = true;
        onTransform(change, start);
    };
    const endGesture = () => {
        if (!draggingRef.current) return;
        draggingRef.current = false;
        onGestureEnd();
    };
    const endOnUnmount = useEffectEvent(endGesture);
    useEffect(() => () => endOnUnmount(), []);

    const onPhotoPointerDown = (e: React.PointerEvent) => {
        if (e.button !== 0) return;
        const { clientX, clientY } = e;
        let change: CropChange | null = null;
        startDrag(e, {
            move: (me) => {
                const delta = screenDeltaToScene(me.clientX - clientX, me.clientY - clientY);
                change = { kind: 'photo', ...snapPhotoToFrame(start, delta, flips, threshold) };
                onTransform(change, start);
            },
            end: () => {
                if (change) onCommit(change, start);
                onGestureEnd();
            },
            cancel: onGestureEnd,
        });
    };

    const snap = (box: Box) => snapFrameToPhoto(start, snapBox?.(box) ?? box, flips, threshold);
    const zoomTo = (box: Box): CropChange => ({ kind: 'photo', ...snapZoomToFrame(start, box, flips, threshold) });

    return (
        <div
            className="eigen-crop-overlay contents"
            // A second finger on the picture, a grip or a handle starts nothing.
            onPointerDownCapture={(e) => {
                if (!draggingRef.current) return;
                e.preventDefault();
                e.stopPropagation();
            }}
        >
            <div
                data-crop-overlay
                className="absolute cursor-move touch-none pointer-events-auto"
                style={{ ...boxToStyle(frame), transform: `rotate(${frame.angle}deg)` }}
                onPointerDown={onPhotoPointerDown}
            >
                <div className="absolute inset-0" style={{ transform: flipCss(flips) }}>
                    <div style={cropCss(crop)}>
                        <img
                            src={src}
                            alt=""
                            draggable={false}
                            className="size-full max-w-none opacity-40"
                            style={{ clipPath: outsideFrame(crop) }}
                        />
                    </div>
                </div>
            </div>
            <ObjectTransform
                box={photoBox(start, flips)}
                boxToStyle={boxToStyle}
                screenDeltaToScene={screenDeltaToScene}
                showRotate={false}
                resizeMode="aspect"
                formatSize={null}
                onTransform={(next) => reportTransform(zoomTo(next))}
                onCommit={(next) => onCommit(zoomTo(next), start)}
                onGestureEnd={endGesture}
            />
            {/* Last, so a black handle takes the press where a grip lies under it. */}
            <ObjectTransform
                look="crop"
                box={frame}
                boxToStyle={boxToStyle}
                screenDeltaToScene={screenDeltaToScene}
                showRotate={false}
                minSize={minSize}
                snapBox={snap}
                formatSize={formatSize}
                onTransform={(next) => reportTransform({ kind: 'frame', next })}
                onCommit={(next) => onCommit({ kind: 'frame', next }, start)}
                onGestureEnd={endGesture}
            />
        </div>
    );
}
