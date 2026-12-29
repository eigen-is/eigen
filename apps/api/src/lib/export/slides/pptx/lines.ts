// The pptx writer's lines, such as a line, an arrow, a freehand stroke or a path, and the a:ln every stroke is
// written as. A two-point line is a connector, as PowerPoint draws one, and more points are a custom path. A freehand
// stroke is the outline of its ink, filled. The slide writer calls these per element, and every border goes through
// lineXml.

import type { FillPaint } from '@workspace/lib/types/background';
import type {
    Arrowhead,
    PathCommand,
    Point,
    Stroke,
    VectorArrowElement,
    VectorLinearElement,
} from '@workspace/lib/vector';
import { arrowRoute, parseFill, parsePoints, pointsBounds } from '@workspace/lib/vector';
import { colorXml, LINE_END_BY_ARROWHEAD, PRESET_DASH_BY_STYLE } from '../../../ooxml/drawingml';
import type { BoxedPath } from '../lines';
import { arrowLabel, barHeads, freedrawPaths, linearPath } from '../lines';
import type { Deck, Slide } from './package';
import type { Look } from './shapes';
import { customXml, fillXml, NO_FILL, presetXml, shapeXml, toEmu, xfrmXml } from './shapes';
import { textBodyXml } from './text';

export const NO_LINE = '<a:ln><a:noFill/></a:ln>';

// Eigen draws every stroke with round caps.
export function lineXml(
    stroke: Stroke,
    opacity: number,
    deck: Deck,
    ends: [Arrowhead, Arrowhead] = ['none', 'none'],
): string {
    const color = stroke.strokeWidth > 0 ? colorXml(stroke.strokeColor, opacity) : null;
    if (!color) return NO_LINE;
    const dash = PRESET_DASH_BY_STYLE[stroke.strokeStyle];
    const end = (tag: string, head: Arrowhead) =>
        LINE_END_BY_ARROWHEAD[head] ? `<a:${tag} type="${LINE_END_BY_ARROWHEAD[head]}" w="lg" len="lg"/>` : '';
    return [
        `<a:ln w="${toEmu(stroke.strokeWidth, deck)}" cap="rnd"><a:solidFill>${color}</a:solidFill>`,
        dash ? `<a:prstDash val="${dash}"/>` : '',
        `<a:round/>${end('headEnd', ends[0])}${end('tailEnd', ends[1])}</a:ln>`,
    ].join('');
}

const PATH_COMMANDS: Record<PathCommand['op'], string> = {
    M: 'moveTo',
    L: 'lnTo',
    C: 'cubicBezTo',
    Q: 'quadBezTo',
    Z: 'close',
};

// A path's commands, in px from its box's corner, in the EMU of the custGeom's path, which spans the box.
export function pathXml(commands: PathCommand[], deck: Deck): string {
    return commands
        .map(({ op, points }) => {
            const tag = PATH_COMMANDS[op];
            if (points.length === 0) return `<a:${tag}/>`;
            const pts = points.map((p) => `<a:pt x="${toEmu(p.x, deck)}" y="${toEmu(p.y, deck)}"/>`);
            return `<a:${tag}>${pts.join('')}</a:${tag}>`;
        })
        .join('');
}

// A two-point line is a connector the way PowerPoint draws one, from corner to corner of the box it spans and flipped
// toward its end; more points are a path.
export function linearXml(
    el: VectorLinearElement | VectorArrowElement,
    points: Point[],
    opacity: number,
    slide: Slide,
    ends: [Arrowhead, Arrowhead] = ['none', 'none'],
): string {
    if (points.length === 0) return '';
    const line = lineXml(el, opacity, slide.deck, ends);
    // A two-point line keeps the fill it holds, which the line preset's area of nothing never paints.
    if (points.length === 2) {
        const [from, to] = points.map((p) => ({ x: el.x + p.x, y: el.y + p.y }));
        const fill = el.type === 'line' ? fillXml(parseFill(el.fill), opacity, el) : NO_FILL;
        return segmentXml(from, to, el.angle, { fill, line }, slide);
    }
    const { box, commands, fill } = linearPath(el, points);
    const geometry = customXml(box, pathXml(commands, slide.deck), fill !== undefined, slide.deck);
    return shapeXml('Freeform', box, geometry, { fill: fill ? fillXml(fill, opacity, box) : NO_FILL, line }, slide);
}

// A segment of the slide, turned by angle about its middle.
function segmentXml(from: Point, to: Point, angle: number, { fill, line }: Look, slide: Slide): string {
    const bounds = pointsBounds([from, to]);
    const box = {
        x: bounds.minX,
        y: bounds.minY,
        width: bounds.maxX - bounds.minX,
        height: bounds.maxY - bounds.minY,
        angle,
    };
    const id = ++slide.shapes;
    return `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="${id}" name="Line ${id}"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr>${xfrmXml(box, slide.deck, to.x < from.x, to.y < from.y)}${presetXml('line')}${fill}${line}</p:spPr></p:cxnSp>`;
}

export function freedrawXml(el: VectorLinearElement, opacity: number, slide: Slide): string {
    const paths = freedrawPaths(el);
    if (!paths) return '';
    const filledXml = (name: string, { box, commands }: BoxedPath, paint: FillPaint) =>
        shapeXml(
            name,
            box,
            customXml(box, pathXml(commands, slide.deck), true, slide.deck),
            { fill: fillXml(paint, opacity, box), line: NO_LINE },
            slide,
        );
    const fill = paths.fill ? filledXml('Fill', paths.fill, parseFill(el.fill)) : '';
    return fill + filledXml('Ink', paths.ink, { type: 'solid', color: el.strokeColor });
}

export function arrowXml(el: VectorArrowElement, opacity: number, slide: Slide): string {
    const { deck, ground } = slide;
    const points = arrowRoute(el, deck.byId) ?? parsePoints(el.points);
    // DrawingML has no rounded elbow, so the bends are square.
    if (el.elbow && el.roundness === 'round' && points.length > 2) deck.lost('shapes-simplified', el);
    let xml = linearXml(el, points, opacity, slide, [el.startArrowhead, el.endArrowhead]);
    for (const [from, to] of barHeads(el, points))
        xml += segmentXml(from, to, 0, { fill: NO_FILL, line: lineXml(el, opacity, deck) }, slide);
    const label = arrowLabel(el, points, opacity);
    if (!label) return xml;
    const text = textBodyXml(label.paragraphs, label.text, slide);
    // The mask paints the slide's solid color under the label.
    const mask =
        ground === undefined
            ? ''
            : shapeXml(
                  'Mask',
                  label.mask,
                  presetXml('rect'),
                  { fill: fillXml({ type: 'solid', color: ground }, opacity), line: NO_LINE },
                  slide,
              );
    const look: Look = { fill: NO_FILL, line: NO_LINE, text, txBox: true };
    return xml + mask + shapeXml('Label', label.box, presetXml('rect'), look, slide);
}
