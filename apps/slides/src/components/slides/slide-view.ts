// What following someone means in a deck: you go to the slide they are on, which always fits the screen. A tab always
// shares its slide as `frameId` too, for the cursors, but only one that may lead sends a view, so a hidden tab doesn't.
// The slide editor hands this to useFollow.

import type { VectorFrame } from '@workspace/lib/vector';
import type { FollowView } from '@workspace/ui/components/collab';

export function slideView(
    frames: readonly VectorFrame[],
    frameId: string,
    setFrameId: (id: string) => void,
): FollowView<string> {
    return {
        read: () => frameId || null,
        parse: ({ view }) => (typeof view === 'string' ? view : null),
        resolve: (id) => (frames.some((frame) => frame.id === id) ? { page: id, at: {} } : null),
        current: () => ({ page: frameId, at: {} }),
        show: ({ page }) => {
            if (page) setFrameId(page);
            return true;
        },
    };
}
