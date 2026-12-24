// What following someone means in a deck: you go to the slide they are on, which always fits the screen. Everyone
// already shares their slide as `frameId`, for the cursors, so a deck sends no view of its own. The slide editor hands
// this to useFollow.

import type { VectorFrame } from '@workspace/lib/vector';
import type { FollowView } from '@workspace/ui/components/collab';

export function slideView(
    frames: readonly VectorFrame[],
    frameId: string,
    setFrameId: (id: string) => void,
): FollowView<string> {
    return {
        read: () => null,
        parse: (state) => (typeof state.frameId === 'string' && state.frameId ? state.frameId : null),
        resolve: (id) => (frames.some((frame) => frame.id === id) ? { page: id, at: {} } : null),
        current: () => ({ page: frameId, at: {} }),
        show: ({ page }) => {
            if (page) setFrameId(page);
            return true;
        },
    };
}
