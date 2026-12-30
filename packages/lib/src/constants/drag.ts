// When a press becomes a drag. A mouse drags once it has traveled the threshold, one distance for the drags that read
// it, such as reordering slides or stickies with dnd-kit, swiping a sideways scroller and moving a picture or a shape, so
// a shaky click moves nothing. A handle, such as a resize grip, works from its first pixel instead. A finger on a list
// that scrolls, such as the slide rail or a Stickies board, drags only after a still hold.

export const DRAG_THRESHOLD_PX = 5;

// A finger that moves before this hold scrolls instead of dragging.
const TOUCH_DRAG_DELAY_MS = 250;

// dnd-kit draws every item of a list again when it gets new sensors, so what they are made of stays the same.
export const MOUSE_DRAG = { activationConstraint: { distance: DRAG_THRESHOLD_PX } };
export const TOUCH_DRAG = { activationConstraint: { delay: TOUCH_DRAG_DELAY_MS, tolerance: DRAG_THRESHOLD_PX } };
