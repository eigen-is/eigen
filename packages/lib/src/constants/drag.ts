// When a press becomes a drag. A mouse drags once it has traveled the threshold, one distance for the drags that read
// it, such as reordering slides or stickies with dnd-kit, swiping a sideways scroller and placing or resizing on a
// surface with usePointerDrag. A canvas handle that goes live sooner passes its own. A finger on a list that scrolls,
// such as the slide rail or a Stickies board, drags only after a still hold.

export const DRAG_THRESHOLD_PX = 5;

// A finger that moves before this hold scrolls instead of dragging.
export const TOUCH_DRAG_DELAY_MS = 250;
