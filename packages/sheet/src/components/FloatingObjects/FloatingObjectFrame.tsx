// One image or chart on the grid: select, move, resize, rotate, Escape and the menu, the same for both kinds. The kind
// draws only its content. Each gesture previews locally and writes once at its end, only the fields it changed.

import type { FloatingRecordItem } from '@workspace/lib/sheets';
import { sheetFloatingBox } from '@workspace/lib/sheets';
import type { Box } from '@workspace/lib/vector';
import { ObjectTransform } from '@workspace/ui/components/transform/object-transform';
import type { useLongPress } from '@workspace/ui/hooks/use-long-press';
import { cn } from '@workspace/ui/lib/utils';
import type { ReactNode } from 'react';
import { useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { WorkbookContext } from '../../context';
import { deselectFloatingObject, FLOATING_BOX_FIELDS, selectFloatingObject, updateFloatingBox } from '../../state';

// Resize floors (scene px === screen px; the grid is unzoomed).
const MIN_SIZE = { image: 20, chart: 40 };

// Every frame and the ring share one level, so DOM order is paint order.
const FRAME_Z = 19;

type FloatingObjectFrameProps = {
    item: FloatingRecordItem;
    active: boolean;
    // Where the selected object's ring renders: after every frame, so it draws above them all.
    ringLayer: HTMLElement | null;
    longPress: ReturnType<ReturnType<typeof useLongPress<FloatingRecordItem>>['bind']>;
    onContextMenu: (e: React.MouseEvent) => void;
    children: (box: Box) => ReactNode;
};

export function FloatingObjectFrame({
    item,
    active,
    ringLayer,
    longPress,
    onContextMenu,
    children,
}: FloatingObjectFrameProps) {
    const { context, setContext, aspectLocked } = useContext(WorkbookContext);
    const { kind, id, object } = item;
    const ref = { kind, id };
    const canEdit = context.allowEdit !== false;
    const stored = sheetFloatingBox(object);
    const [preview, setPreview] = useState<Box | null>(null);
    const box = preview ?? stored;

    // The selected object holds the focus, so the workbook's keydown sees Delete.
    const container = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (active) container.current?.focus({ preventScroll: true });
    }, [active]);

    // A peer deleting the object mid-drag unmounts it; the document listeners go with it.
    const drag = useRef<AbortController | null>(null);
    useEffect(() => () => drag.current?.abort(), []);

    // The press goes on to the page, where an open menu hears it and closes; the cell area leaves a press here alone.
    const startMove = (e: React.PointerEvent) => {
        if (e.button !== 0) return;
        // A finger on an object not yet selected pans the grid; the tap that follows selects it (onClick).
        if (e.pointerType === 'touch' && !active) return;
        if (!active) setContext((ctx) => selectFloatingObject(ctx, ref));
        if (!canEdit) return;
        const controller = new AbortController();
        drag.current?.abort();
        drag.current = controller;
        const start = { x: e.clientX, y: e.clientY };
        const moved = (ev: PointerEvent) => ({
            x: Math.max(0, stored.x + ev.clientX - start.x),
            y: Math.max(0, stored.y + ev.clientY - start.y),
        });
        const { signal } = controller;
        document.addEventListener('pointermove', (ev) => setPreview({ ...stored, ...moved(ev) }), { signal });
        document.addEventListener(
            'pointerup',
            (ev) => {
                controller.abort();
                setPreview(null);
                const { x, y } = moved(ev);
                if (x !== stored.x || y !== stored.y) setContext((ctx) => updateFloatingBox(ctx, ref, { x, y }));
            },
            { signal },
        );
        // A touch the browser took for a pan never ends in pointerup, so the next tap would commit a move.
        document.addEventListener(
            'pointercancel',
            () => {
                controller.abort();
                setPreview(null);
            },
            { signal },
        );
    };

    return (
        // Unrotated and unhit (the pane region is pointer-events none): the content turns inside it, so a hit
        // follows the turned shape, and the ring turns about the same center.
        <div
            ref={container}
            data-floating-id={id}
            data-active={active || undefined}
            tabIndex={-1}
            className="absolute outline-none"
            style={{ left: box.x, top: box.y, width: box.width, height: box.height, zIndex: FRAME_Z }}
            onKeyDown={(e) => {
                if (e.key !== 'Escape') return;
                e.stopPropagation();
                setContext(deselectFloatingObject);
            }}
        >
            {/* touch-none only while selected, so a finger on any other object pans the grid. select-none: a
                drag or a double-click would otherwise select a chart's text. */}
            <div
                className={cn(
                    'size-full overflow-hidden pointer-events-auto select-none',
                    kind === 'chart' && 'bg-background',
                    canEdit && 'cursor-move',
                    active && canEdit && 'touch-none',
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
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                    e.stopPropagation();
                    if (!active) setContext((ctx) => selectFloatingObject(ctx, ref));
                }}
                onContextMenu={onContextMenu}
                // The cell underneath must not start editing.
                onDoubleClick={(e) => e.stopPropagation()}
            >
                {children(box)}
            </div>
            {active &&
                canEdit &&
                ringLayer &&
                createPortal(
                    <ObjectTransform
                        box={box}
                        boxToStyle={({ x, y, width, height }) => ({ left: x, top: y, width, height, zIndex: FRAME_Z })}
                        screenDeltaToScene={(dx, dy) => ({ dx, dy })}
                        showRotate
                        resizeMode={aspectLocked ? 'aspect-default' : 'free'}
                        minSize={MIN_SIZE[kind]}
                        onTransform={setPreview}
                        onGestureEnd={() => setPreview(null)}
                        onCommit={(next, start) => {
                            const fields: Partial<Box> = {};
                            for (const field of FLOATING_BOX_FIELDS) {
                                if (next[field] !== start[field]) fields[field] = next[field];
                            }
                            setContext((ctx) => updateFloatingBox(ctx, ref, fields));
                        }}
                    />,
                    ringLayer,
                )}
        </div>
    );
}
