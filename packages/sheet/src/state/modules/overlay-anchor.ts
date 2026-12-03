// Where a popup that follows a cell but renders outside the grid sits in the viewport, such as the link dialog, which
// is position:fixed. A point in sheet pixels, less the pane's scroll, measured from the cell area's corner on screen,
// gives it. A frozen axis takes its pane's fixed scroll instead of the live one.

export type ViewportPoint = {
    left: number;
    top: number;
};

export function overlayAnchorToViewport(
    contentLeft: number,
    contentTop: number,
    areaLeft: number,
    areaTop: number,
    fixedLeft: number | null,
    fixedTop: number | null,
    scrollLeft: number,
    scrollTop: number,
): ViewportPoint {
    return {
        left: areaLeft + contentLeft - (fixedLeft ?? scrollLeft),
        top: areaTop + contentTop - (fixedTop ?? scrollTop),
    };
}
