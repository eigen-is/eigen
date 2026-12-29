// What a deck writer draws of a line, an arrow or a freehand stroke, as paths in the frame's px: the route as commands
// in a box that turns where the element turns, a freehand stroke's ink as the filled outline it is, the bar heads no
// format has, and an arrow's label. Each format spells the commands its own way.

import type { FillPaint } from '@workspace/lib/types/background';
import type { Box, PathCommand, Point, VectorArrowElement, VectorLinearElement } from '@workspace/lib/vector';
import {
    ARROW_LABEL_PAD,
    arrowCurveBeziers,
    arrowheadGeometry,
    arrowLabelBox,
    freedrawOutline,
    getFontMetrics,
    isClosedPath,
    isTransparentFill,
    linearLocalToScene,
    parseFill,
    parsePoints,
    pointsBounds,
} from '@workspace/lib/vector';
import type { Paragraph, TextBox } from './text';
import { NO_MARKS } from './text';

// The commands count from the box's corner.
export type BoxedPath = { box: Box; commands: PathCommand[] };

// A looping line closes and has a fill, as on the canvas; any other only strokes.
export function linearPath(
    el: VectorLinearElement | VectorArrowElement,
    points: Point[],
): BoxedPath & { fill: FillPaint | undefined } {
    const curved = el.roundness === 'round' && !(el.type === 'arrow' && el.elbow);
    const fill = el.type === 'line' && isClosedPath(points) ? parseFill(el.fill) : undefined;
    const { box, at } = pathFrame(el, points);
    const drawn: PathCommand[] = curved
        ? arrowCurveBeziers(points).map(([, c1, c2, end]) => ({ op: 'C', points: [at(c1), at(c2), at(end)] }))
        : points.slice(1).map((p) => ({ op: 'L', points: [at(p)] }));
    const close: PathCommand[] = fill ? [{ op: 'Z', points: [] }] : [];
    return { box, commands: [{ op: 'M', points: [at(points[0])] }, ...drawn, ...close], fill };
}

// A freehand stroke is ink, not a line: perfect-freehand's outline filled in the stroke color, its curve drawn as the
// canvas draws it, through the midpoints between the outline's points. A looping stroke's fill lies under it.
export function freedrawPaths(el: VectorLinearElement): { fill: BoxedPath | undefined; ink: BoxedPath } | undefined {
    const points = parsePoints(el.points);
    const outline = freedrawOutline(el, points).map(([x, y]) => ({ x, y }));
    if (outline.length === 0) return undefined;
    let fill: BoxedPath | undefined;
    if (isClosedPath(points) && !isTransparentFill(parseFill(el.fill))) {
        const { box, at } = pathFrame(el, points);
        const lines = points.map((p, i): PathCommand => ({ op: i === 0 ? 'M' : 'L', points: [at(p)] }));
        fill = { box, commands: [...lines, { op: 'Z', points: [] }] };
    }
    const { box, at } = pathFrame(el, outline);
    const mid = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    const curves = outline.map(
        (p, i): PathCommand => ({ op: 'Q', points: [at(p), at(mid(p, outline[(i + 1) % outline.length]))] }),
    );
    const ink: PathCommand[] = [{ op: 'M', points: [at(outline[0])] }, ...curves, { op: 'Z', points: [] }];
    return { fill, ink: { box, commands: ink } };
}

// The box a path is drawn in, centered where the element turns so a turned path turns about the canvas's center, and
// where a point of the element's local frame lies in it.
function pathFrame(el: Box, points: Point[]): { box: Box; at: (p: Point) => Point } {
    const { minX, minY, maxX, maxY } = pointsBounds(points);
    const rx = Math.max(maxX - el.width / 2, el.width / 2 - minX);
    const ry = Math.max(maxY - el.height / 2, el.height / 2 - minY);
    const left = el.width / 2 - rx;
    const top = el.height / 2 - ry;
    return {
        box: { x: el.x + left, y: el.y + top, width: 2 * rx, height: 2 * ry, angle: el.angle },
        at: (p) => ({ x: p.x - left, y: p.y - top }),
    };
}

// A bar head is a short line across the tip, on the slide.
export function barHeads(el: VectorArrowElement, points: Point[]): [from: Point, to: Point][] {
    return (['start', 'end'] as const).flatMap((position): [Point, Point][] => {
        const head = position === 'start' ? el.startArrowhead : el.endArrowhead;
        const bar = head === 'bar' ? arrowheadGeometry(el, points, position, head) : null;
        return bar?.kind === 'barbs' ? [[linearLocalToScene(el, bar.barb1), linearLocalToScene(el, bar.barb2)]] : [];
    });
}

// An arrow's label, centered where the canvas puts it. `mask` is the box it hides the shaft in; the text's own box is
// an em per character wide, as Google Slides wraps a box set not to.
export function arrowLabel(
    el: VectorArrowElement,
    points: Point[],
    opacity: number,
): { mask: Box; box: Box; paragraphs: Paragraph[]; text: TextBox } | undefined {
    const label = arrowLabelBox(el, points);
    if (!label) return undefined;
    const center = linearLocalToScene(el, label.center);
    const lines = el.text.split('\n');
    const boxOf = (width: number) => ({
        x: center.x - width / 2 - ARROW_LABEL_PAD,
        y: center.y - label.height / 2 - ARROW_LABEL_PAD,
        width: width + 2 * ARROW_LABEL_PAD,
        height: label.height + 2 * ARROW_LABEL_PAD,
        angle: el.angle,
    });
    const longest = lines.reduce((most, line) => Math.max(most, [...line].length), 0);
    return {
        mask: boxOf(label.width),
        box: boxOf(Math.max(label.width, longest * el.fontSize)),
        paragraphs: lines.map((line) => ({
            runs: [{ text: line, marks: NO_MARKS }],
            depth: 0,
            quotes: 0,
            spaceBefore: false,
        })),
        text: {
            ...NO_MARKS,
            fontFamily: el.fontFamily,
            fontSize: el.fontSize,
            color: el.strokeColor,
            textAlign: 'center',
            verticalAlign: 'center',
            letterSpacing: 0,
            lineHeight: getFontMetrics(el.fontFamily).lineHeight,
            inset: ARROW_LABEL_PAD,
            wrap: false,
            autoFit: false,
            opacity,
        },
    };
}
