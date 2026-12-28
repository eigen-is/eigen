// Which of a slide's elements a deck writer writes, and what an Office or OpenDocument shape can't show of one. Each
// format's writer walks what shownElements returns, and counts the losses of each element once.

import type { VectorElement, VectorFrame } from '@workspace/lib/vector';
import {
    arrowRoute,
    capabilitiesOf,
    elementBounds,
    FREEDRAW_SIZE_FACTOR,
    isBordered,
    isTransparentFill,
    linearLocalToScene,
    parseFill,
    parsePoints,
    pointsBounds,
} from '@workspace/lib/vector';
import type { CountedWarningCode } from '../../document/transform/protocol';

// The canvas clips a slide to its frame: an element wholly outside draws nothing. A line draws its points, which a peer
// may write past its box, and a stroke reaches half its width past them (a freehand stroke's ink is wider). `byId` holds
// the shapes an elbow arrow routes around.
export function shownElements(
    frame: VectorFrame,
    elements: VectorElement[],
    byId: Map<string, VectorElement>,
): VectorElement[] {
    return elements.filter((el) => {
        const { minX, minY, maxX, maxY } =
            el.type === 'line' || el.type === 'freedraw'
                ? pointsBounds(parsePoints(el.points).map((p) => linearLocalToScene(el, p)))
                : elementBounds(el, arrowRoute(el, byId));
        const reach = ((el.type === 'freedraw' ? FREEDRAW_SIZE_FACTOR : 1) * el.strokeWidth) / 2;
        return maxX + reach >= 0 && maxY + reach >= 0 && minX - reach <= frame.width && minY - reach <= frame.height;
    });
}

// A shape is written without a sketch and without a hatch. So a rough element draws plain, a shape simplified, and a
// hatched fill draws solid, a fill simplified: each only where the element paints what was lost. A chart's look goes
// with its chart.
export function plainLookLosses(el: VectorElement): CountedWarningCode[] {
    if (el.type === 'chart') return [];
    const capabilities = capabilitiesOf(el);
    const fill = 'fill' in el && capabilities.fill ? parseFill(el.fill) : undefined;
    const filled = fill !== undefined && !isTransparentFill(fill);
    const losses: CountedWarningCode[] = [];
    if (filled && capabilities.fillStyle && fill.style !== 'solid') losses.push('fills-simplified');
    // A freehand stroke's ink is never rough, only the fill of its loop.
    const outlined = el.type !== 'freedraw' && isBordered(el);
    if (el.roughness > 0 && (filled || outlined)) losses.push('shapes-simplified');
    return losses;
}
