// The odp writer's lines, such as a line, an arrow or a freehand stroke. A line of two points is a draw:line and one of
// more an open path, both with their arrowheads, and a freehand stroke is the outline of its ink, filled.

import type { FillPaint } from '@workspace/lib/types/background';
import type { Arrowhead, Point, VectorArrowElement, VectorLinearElement } from '@workspace/lib/vector';
import { arrowRoute, linearLocalToScene, parseFill, parsePoints } from '@workspace/lib/vector';
import { boxAttributes, strokeAttributes } from '../../../odf/drawing';
import { pt } from '../../../odf/odf';
import type { BoxedPath } from '../lines';
import { arrowLabel, barHeads, freedrawPaths, linearPath } from '../lines';
import type { Deck, Slide } from './package';
import {
    fillOf,
    freeformXml,
    graphicStyle,
    inPoints,
    inUnits,
    NO_FILL,
    NO_STROKE,
    pathData,
    RECTANGLE,
    shapeXml,
    strokeOf,
    textBoxXml,
    VIEW_BOX,
} from './shapes';
import { textBody } from './text';

export function linearXml(
    el: VectorLinearElement | VectorArrowElement,
    points: Point[],
    deck: Deck,
    opacity: number,
    ends: [Arrowhead, Arrowhead] = ['none', 'none'],
): string {
    if (points.length === 0) return '';
    const stroke = strokeAttributes(strokeOf(el, deck), opacity, ends);
    if (points.length === 2) {
        const [from, to] = points.map((p) => linearLocalToScene(el, p));
        return segmentXml(from, to, stroke, deck);
    }
    const path = linearPath(el, points);
    if (path.fill) {
        const fill = fillOf(path.fill, opacity, () => deck.lost('fills-simplified', el));
        return shapeXml(path.box, freeformXml(inUnits(path.commands, path.box), true), { fill, stroke }, deck);
    }
    const style = graphicStyle({ fill: NO_FILL, stroke }, deck);
    return `<draw:path draw:style-name="${style}"${boxAttributes(inPoints(path.box, deck))} svg:viewBox="${VIEW_BOX}" svg:d="${pathData(inUnits(path.commands, path.box))}"/>`;
}

function segmentXml(from: Point, to: Point, stroke: string, deck: Deck): string {
    const at = (px: number) => pt(px * deck.scale);
    return `<draw:line draw:style-name="${graphicStyle({ fill: NO_FILL, stroke }, deck)}" svg:x1="${at(from.x)}" svg:y1="${at(from.y)}" svg:x2="${at(to.x)}" svg:y2="${at(to.y)}"/>`;
}

export function freedrawXml(el: VectorLinearElement, deck: Deck, opacity: number): string {
    const paths = freedrawPaths(el);
    if (!paths) return '';
    const filled = ({ box, commands }: BoxedPath, paint: FillPaint) => {
        const fill = fillOf(paint, opacity, () => deck.lost('fills-simplified', el));
        return shapeXml(box, freeformXml(inUnits(commands, box), true), { fill, stroke: NO_STROKE }, deck);
    };
    const fill = paths.fill ? filled(paths.fill, parseFill(el.fill)) : '';
    return fill + filled(paths.ink, { type: 'solid', color: el.strokeColor });
}

export function arrowXml(el: VectorArrowElement, { deck, ground }: Slide, opacity: number): string {
    const points = arrowRoute(el, deck.byId) ?? parsePoints(el.points);
    // No line has a rounded elbow, so the bends are square.
    if (el.elbow && el.roundness === 'round' && points.length > 2) deck.lost('shapes-simplified', el);
    let xml = linearXml(el, points, deck, opacity, [el.startArrowhead, el.endArrowhead]);
    for (const [from, to] of barHeads(el, points))
        xml += segmentXml(from, to, strokeAttributes(strokeOf(el, deck), opacity), deck);
    const label = arrowLabel(el, points, opacity);
    if (!label) return xml;
    // The mask paints the slide's solid color under the label.
    const mask =
        ground === undefined
            ? ''
            : shapeXml(
                  label.mask,
                  RECTANGLE,
                  { fill: fillOf({ type: 'solid', color: ground }, opacity, () => {}), stroke: NO_STROKE },
                  deck,
              );
    const text = textBody(label.paragraphs, label.text, deck);
    return xml + mask + textBoxXml(label.box, { fill: NO_FILL, stroke: NO_STROKE, text }, deck);
}
