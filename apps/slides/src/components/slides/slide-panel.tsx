// The slide rail: one FrameThumbnail per frame, in stored order, which someone who may edit reorders by a drag that
// rewrites a single fractional index. A finger drags after a hold, so a swipe scrolls the rail. A phone gets SlideStrip
// instead: the same thumbnails in one row under the deck, which only jumps to a slide, since a phone never edits a deck.

import type { DragEndEvent } from '@dnd-kit/core';
import { closestCenter, DndContext, DragOverlay, MouseSensor, TouchSensor, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS, getEventCoordinates } from '@dnd-kit/utilities';
import { getBackgroundStyle } from '@workspace/lib/background';
import { DRAG_THRESHOLD_PX, MOUSE_DRAG, TOUCH_DRAG } from '@workspace/lib/constants/drag';
import { useMediaResolver } from '@workspace/lib/drive';
import type { VectorElement, VectorFrame } from '@workspace/lib/vector';
import { parseBackgroundFill } from '@workspace/lib/vector';
import type { useContextMenu } from '@workspace/ui/components/context-menu';
import { FrameThumbnail, frameTileWidth } from '@workspace/ui/components/vector';
import { useMemo } from 'react';
import { useSlideDnd } from './hooks/use-slide-dnd';

// A stable empty list, so a slide with no elements does not hand the thumbnail's memo a fresh array.
const EMPTY_ELEMENTS: VectorElement[] = [];

// A strip tile is at most as tall as a 4:3 slide's, so a tall page leaves the slide above it its room.
const STRIP_TALLEST = 3 / 4;

// A swipe on the deck can page past the strip's visible part. A ref only the current slide's row holds
// runs each time another row becomes current, so the strip follows the deck.
const scrollIntoStrip = (row: HTMLDivElement | null) => {
    row?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
};

type SlidePanelProps = {
    frames: VectorFrame[];
    // The whole scene's, sliced once per render, so each thumbnail's memo sees a list that changes only with its slide.
    elements: VectorElement[];
    activeFrameId: string;
    onSelectFrame: (frameId: string) => void;
    moveFrame: (id: string, afterId: string | null) => void;
    // The editor's slide menu, absent for a reader, who neither opens it nor drags a slide.
    slideMenu?: ReturnType<typeof useContextMenu<string>>;
    matchedFrameIds?: ReadonlySet<string>;
};

export function SlidePanel({
    frames,
    elements,
    activeFrameId,
    onSelectFrame,
    moveFrame,
    slideMenu,
    matchedFrameIds,
}: SlidePanelProps) {
    const sensors = useSensors(useSensor(MouseSensor, MOUSE_DRAG), useSensor(TouchSensor, TOUCH_DRAG));
    const { dragActiveId, handleDragStart, handleDragEnd, handleDragCancel } = useSlideDnd({ frames, moveFrame });
    const { resolveMediaUrl } = useMediaResolver();

    const dragged = frames.find((frame) => frame.id === dragActiveId);
    const elementsByFrame = useElementsByFrame(frames, elements);

    // A finger's hold is the drag's, so the menu opens on a lifted slide let go in place. The delta counts what the rail
    // scrolled too, so a finger that came back over a scrolled rail let the slide go somewhere else.
    const handleDrop = (event: DragEndEvent) => {
        handleDragEnd(event);
        const { active, activatorEvent, delta } = event;
        const press = getEventCoordinates(activatorEvent);
        if (activatorEvent.type !== 'touchstart' || !press) return;
        if (Math.hypot(delta.x, delta.y) > DRAG_THRESHOLD_PX) return;
        slideMenu?.openAt(String(active.id), press.x, press.y);
    };

    // Android sends its own contextmenu after a longer still press, while the slide is already lifted.
    const handleContextMenu = (e: React.MouseEvent, frameId: string) => {
        if (dragActiveId) e.preventDefault();
        else slideMenu?.handleContextMenu(e, frameId);
    };

    // Thumbnails read no better wider, so the rail leaves the slide the room until 1920 wide.
    return (
        <div className="w-52 min-[120rem]:w-64 shrink-0 border-r bg-muted/30 flex flex-col h-full">
            <div className="flex-1 overflow-y-auto p-3 space-y-1">
                <DndContext
                    sensors={sensors}
                    collisionDetection={closestCenter}
                    // dnd-kit's own zone is a fifth of the rail, where a pixel of drift scrolls a held slide away.
                    autoScroll={{ threshold: { x: 0.2, y: 0.05 } }}
                    onDragStart={handleDragStart}
                    onDragEnd={handleDrop}
                    onDragCancel={handleDragCancel}
                >
                    <SortableContext
                        items={frames.map((frame) => frame.id)}
                        strategy={verticalListSortingStrategy}
                        disabled={!slideMenu}
                    >
                        {frames.map((frame, index) => (
                            <SortableSlide key={frame.id} frameId={frame.id}>
                                <div onContextMenu={slideMenu ? (e) => handleContextMenu(e, frame.id) : undefined}>
                                    <FrameThumbnail
                                        frame={frame}
                                        elements={elementsByFrame.get(frame.id) ?? EMPTY_ELEMENTS}
                                        index={index}
                                        active={frame.id === activeFrameId}
                                        matched={matchedFrameIds?.has(frame.id)}
                                        onSelect={onSelectFrame}
                                    />
                                </div>
                            </SortableSlide>
                        ))}
                    </SortableContext>
                    <DragOverlay>
                        {dragged ? (
                            // Inset as a FrameThumbnail's picture is in its row, so the card lifts off its own tile.
                            <div className="py-1 pr-1 pl-7">
                                <div
                                    className="mx-auto rounded border border-primary overflow-hidden shadow-lg"
                                    style={{
                                        width: frameTileWidth(dragged),
                                        aspectRatio: `${dragged.width}/${dragged.height}`,
                                        ...getBackgroundStyle(parseBackgroundFill(dragged.background), resolveMediaUrl),
                                    }}
                                />
                            </div>
                        ) : null}
                    </DragOverlay>
                </DndContext>
            </div>
        </div>
    );
}

type SlideStripProps = {
    frames: VectorFrame[];
    elements: VectorElement[];
    activeFrameId: string;
    onSelectFrame: (frameId: string) => void;
    matchedFrameIds?: ReadonlySet<string>;
};

export function SlideStrip({ frames, elements, activeFrameId, onSelectFrame, matchedFrameIds }: SlideStripProps) {
    const elementsByFrame = useElementsByFrame(frames, elements);

    return (
        <div className="shrink-0 overflow-x-auto border-t bg-muted/30">
            <div className="flex gap-1 p-2">
                {frames.map((frame, index) => (
                    <div
                        key={frame.id}
                        ref={frame.id === activeFrameId ? scrollIntoStrip : undefined}
                        className="w-32 shrink-0"
                    >
                        <FrameThumbnail
                            frame={frame}
                            elements={elementsByFrame.get(frame.id) ?? EMPTY_ELEMENTS}
                            index={index}
                            active={frame.id === activeFrameId}
                            matched={matchedFrameIds?.has(frame.id)}
                            tallest={STRIP_TALLEST}
                            onSelect={onSelectFrame}
                        />
                    </div>
                ))}
            </div>
        </div>
    );
}

// One pass over the scene per render, not one per slide.
function useElementsByFrame(frames: readonly VectorFrame[], elements: readonly VectorElement[]) {
    return useMemo(() => {
        const byFrame = new Map<string, VectorElement[]>();
        for (const frame of frames) byFrame.set(frame.id, []);
        for (const element of elements) byFrame.get(element.frameId)?.push(element);
        return byFrame;
    }, [frames, elements]);
}

function SortableSlide({ frameId, children }: { frameId: string; children: React.ReactNode }) {
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: frameId });

    return (
        <div
            ref={setNodeRef}
            className="touch-manipulation"
            style={{ transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.3 : 1 }}
            {...attributes}
            {...listeners}
        >
            {children}
        </div>
    );
}
