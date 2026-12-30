// One image or chart on the grid: select, move, also with the arrow keys, resize, rotate, Escape, Delete and the menu, the
// same for both kinds. The kind draws only its content. While an image is being cropped, the crop's handles and keys take
// the place of the ring's. Each gesture previews locally and writes once, at its end.

import type { FloatingRecordItem } from '@workspace/lib/sheets';
import { sheetFloatingBox } from '@workspace/lib/sheets';
import type { Box, CropChange, CropDraft } from '@workspace/lib/vector';
import { ARROW_KEYS, changedFields, NUDGE_STEP, NUDGE_STEP_LARGE, serializeCrop } from '@workspace/lib/vector';
import { CropOverlay } from '@workspace/ui/components/transform/crop-overlay';
import { ObjectTransform } from '@workspace/ui/components/transform/object-transform';
import type { useLongPress } from '@workspace/ui/hooks/use-long-press';
import { usePointerDrag } from '@workspace/ui/hooks/use-pointer-drag';
import { cn } from '@workspace/ui/lib/utils';
import type { ReactNode } from 'react';
import { useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useWorkbook, WorkbookContext } from '../../context';
import { changedCrop, deselectFloatingObject, imageCropDraft, selectFloatingObject } from '../../state';
import { cropFloatingImage, deleteFloatingObject, updateFloatingBox } from '../../state/writers/objects';

// Resize floors (scene px === screen px; the grid is unzoomed).
const MIN_SIZE = { image: 20, chart: 40 };

// Every frame and the ring share one level, so DOM order is paint order.
const FRAME_Z = 19;

// A gesture's box, and for a crop its other field.
type FloatingPreview = Box & { crop?: string };

type FloatingObjectFrameProps = {
    item: FloatingRecordItem;
    active: boolean;
    // Where the selected object's ring renders: after every frame, so it draws above them all.
    ringLayer: HTMLElement | null;
    // The file of the image while it is being cropped.
    cropSrc: string | undefined;
    // Starts or ends crop mode, where the object can be cropped.
    onCrop: (() => void) | undefined;
    // Before each arrow key's move of the object, or of the picture in its crop, so a run of them is one undo step.
    beginNudge: () => void;
    longPress: ReturnType<ReturnType<typeof useLongPress<FloatingRecordItem>>['bind']>;
    onContextMenu: (e: React.MouseEvent) => void;
    children: (box: FloatingPreview) => ReactNode;
};

export function FloatingObjectFrame({
    item,
    active,
    ringLayer,
    cropSrc,
    onCrop,
    beginNudge,
    longPress,
    onContextMenu,
    children,
}: FloatingObjectFrameProps) {
    const { getContext, setContext } = useContext(WorkbookContext);
    const allowEdit = useWorkbook((c) => c.allowEdit);
    const aspectLocked = useWorkbook((c) => c.aspectLocked);
    const { kind, id, object } = item;
    const ref = { kind, id };
    const stored = sheetFloatingBox(object);
    const [preview, setPreview] = useState<FloatingPreview | null>(null);
    const box = preview ?? stored;

    const cropping = cropSrc !== undefined;

    // The selected object holds the focus, so its keydown sees Escape and Delete before the grid's would. It takes
    // it again as a crop starts or ends, and as a button of the panel flips or resets the image being cropped.
    const container = useRef<HTMLDivElement>(null);
    const selection = useWorkbook((c) => (active ? c.activeObject : undefined));
    useEffect(() => {
        if (selection) container.current?.focus({ preventScroll: true });
    }, [selection]);

    const commitBox = (next: Box, start: Box) =>
        setContext((ctx, apply) => updateFloatingBox(ctx, apply, ref, changedFields(next, start)));

    const startDrag = usePointerDrag();
    const startMove = (e: React.PointerEvent) => {
        if (e.button !== 0) return;
        // A finger on an object not yet selected pans the grid; the tap that follows selects it (onClick).
        if (e.pointerType === 'touch' && !active) return;
        if (!active) setContext((ctx) => selectFloatingObject(ctx, ref));
        if (!getContext().allowEdit) return;
        let latest: Box = stored;
        startDrag(e, {
            move: (at) => {
                latest = {
                    ...stored,
                    x: Math.max(0, stored.x + at.clientX - e.clientX),
                    y: Math.max(0, stored.y + at.clientY - e.clientY),
                };
                setPreview(latest);
            },
            end: (landed) => {
                setPreview(null);
                if (landed) commitBox(latest, stored);
            },
        });
    };

    const crop = (change: CropChange, start?: CropDraft) =>
        setContext((ctx, apply) => cropFloatingImage(ctx, apply, id, change, start));

    const onKeyDown = (e: React.KeyboardEvent) => {
        const arrow = ARROW_KEYS.find(([key]) => key === e.key);
        const modified = e.metaKey || e.ctrlKey || e.altKey;
        if (e.key === 'Delete' || e.key === 'Backspace') {
            setContext((ctx, apply) => deleteFloatingObject(ctx, apply, ref));
        } else if (e.key === 'Enter' && onCrop) {
            onCrop();
        } else if (e.key === 'Escape') {
            if (cropping) {
                onCrop?.();
            } else {
                setContext(deselectFloatingObject);
                // Left here, the focus would send the next arrow or Delete to an object no longer selected.
                getContext().getRefs().cellInput.current?.focus({ preventScroll: true });
            }
        } else if (arrow && (cropping || (allowEdit && !modified))) {
            // With another modifier it is no nudge, and in a crop it must not move the cell under the picture either.
            if (!modified) {
                const [, x, y] = arrow;
                const step = e.shiftKey ? NUDGE_STEP_LARGE : NUDGE_STEP;
                const [dx, dy] = [x * step, y * step];
                beginNudge();
                if (cropping) crop({ kind: 'photo', dx, dy });
                else commitBox({ ...stored, x: stored.x + dx, y: stored.y + dy }, stored);
            }
        } else {
            // A letter would open the cell under the picture.
            if (cropping && !e.metaKey && !e.ctrlKey) e.stopPropagation();
            return;
        }
        e.preventDefault();
        e.stopPropagation();
    };

    const boxToStyle = ({ x, y, width, height }: Box) => ({ left: x, top: y, width, height, zIndex: FRAME_Z });
    const screenDeltaToScene = (dx: number, dy: number) => ({ dx, dy });

    return (
        // Unrotated and unhit (the pane region is pointer-events none): the content turns inside it, so a hit
        // follows the turned shape, and the ring turns about the same center.
        <div
            ref={container}
            data-floating-id={id}
            data-active={active || undefined}
            tabIndex={-1}
            className="absolute outline-none"
            style={boxToStyle(box)}
            onKeyDown={onKeyDown}
            // A grip or the picture under a crop keeps the focus from moving, so it would stay on a panel's button.
            onPointerDownCapture={() => active && container.current?.focus({ preventScroll: true })}
            // The ring's and the crop's presses bubble here too, through their portal, and none is the cell's.
            onMouseDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => {
                // The menu gives the focus back to what had it, and a crop it starts needs it here.
                container.current?.focus({ preventScroll: true });
                onContextMenu(e);
            }}
        >
            {/* touch-none only while selected, so a finger on any other object pans the grid. select-none: a
                drag or a double-click would otherwise select a chart's text. */}
            <div
                className={cn(
                    'size-full overflow-hidden pointer-events-auto select-none',
                    kind === 'chart' && 'bg-background',
                    allowEdit && 'cursor-move',
                    active && allowEdit && 'touch-none',
                )}
                style={{
                    transform: box.angle ? `rotate(${box.angle}deg)` : undefined,
                    transformOrigin: 'center center',
                }}
                {...longPress}
                onPointerDown={(e) => {
                    longPress.onPointerDown(e);
                    startMove(e);
                }}
                onClick={(e) => {
                    e.stopPropagation();
                    if (!active) setContext((ctx) => selectFloatingObject(ctx, ref));
                }}
                onDoubleClick={onCrop}
            >
                {children(box)}
            </div>
            {active &&
                allowEdit &&
                ringLayer &&
                createPortal(
                    cropping && item.kind === 'image' ? (
                        <CropOverlay
                            {...imageCropDraft({ ...item.object, ...box })}
                            src={cropSrc}
                            flipH={item.object.flipH === 1}
                            flipV={item.object.flipV === 1}
                            boxToStyle={boxToStyle}
                            screenDeltaToScene={screenDeltaToScene}
                            minSize={MIN_SIZE.image}
                            onTransform={(change, start) => {
                                const next = changedCrop(item.object, start, change);
                                setPreview({ ...next.frame, crop: serializeCrop(next.crop) ?? '' });
                            }}
                            onGestureEnd={() => setPreview(null)}
                            onCommit={crop}
                        />
                    ) : (
                        <ObjectTransform
                            box={box}
                            boxToStyle={boxToStyle}
                            screenDeltaToScene={screenDeltaToScene}
                            showRotate
                            resizeMode={aspectLocked ? 'aspect-default' : 'free'}
                            minSize={MIN_SIZE[kind]}
                            onTransform={setPreview}
                            onGestureEnd={() => setPreview(null)}
                            onCommit={commitBox}
                        />
                    ),
                    ringLayer,
                )}
        </div>
    );
}
