// Reorders slides by a drag in the slide rail, for the slides editor. dnd-kit says the dragged slide landed where
// another one is, and the frame writer wants the slide to put it after. So the hook looks up the destination in the deck
// without the dragged slide, the order the writer computes its fractional index against. One key is written, so a
// peer's concurrent rename of either slide survives the move.

import type { DragEndEvent, DragStartEvent } from '@dnd-kit/core';
import type { VectorFrame } from '@workspace/lib/vector';
import { useState } from 'react';

type UseSlideDndProps = {
    frames: VectorFrame[];
    // null lands the slide at the FRONT of the deck.
    moveFrame: (id: string, afterId: string | null) => void;
};

type UseSlideDndReturn = {
    dragActiveId: string | null;
    handleDragStart: (event: DragStartEvent) => void;
    handleDragEnd: (event: DragEndEvent) => void;
    handleDragCancel: () => void;
};

export const useSlideDnd = ({ frames, moveFrame }: UseSlideDndProps): UseSlideDndReturn => {
    const [dragActiveId, setDragActiveId] = useState<string | null>(null);

    // dnd-kit ids are string | number; ours are always the frame ids we handed it.
    const handleDragStart = (event: DragStartEvent) => setDragActiveId(String(event.active.id));

    const handleDragEnd = (event: DragEndEvent) => {
        setDragActiveId(null);
        const { active, over } = event;
        if (!over || active.id === over.id) return;
        const ids = frames.map((frame) => frame.id);
        const from = ids.indexOf(String(active.id));
        const to = ids.indexOf(String(over.id));
        if (from === -1 || to === -1) return;
        const next = [...ids];
        next.splice(from, 1);
        next.splice(to, 0, String(active.id));
        moveFrame(String(active.id), next[to - 1] ?? null);
    };

    // The browser can take a drag away, as when the window resizes, and then no drag end comes.
    const handleDragCancel = () => setDragActiveId(null);

    return { dragActiveId, handleDragStart, handleDragEnd, handleDragCancel };
};
