// The pptx writer's lines, such as a line, an arrow, a freehand stroke or a path, and the a:ln every stroke is
// written as. A two-point line is a connector, as PowerPoint draws one, and more points are a custom path. A freehand
// stroke is the outline of its ink, filled. The slide writer calls these per element, and every border goes through
// lineXml.

import type { FillPaint } from '@workspace/lib/types/background';
import type {
    Arrowhead,
    PathCommand,
    Point,
    StrokeStyle,
    VectorArrowElement,
    VectorLinearElement,
} from '@workspace/lib/vector';
import { arrowRoute, parseFill, parsePoints, pointsBounds } from '@workspace/lib/vector';
import { colorXml, LINE_END_BY_ARROWHEAD, PRESET_DASH_BY_STYLE } from '../../../ooxml/drawingml';
import type { BoxedPath } from '../lines';
import { arrowLabel, barHeads, freedrawPaths, linearPath } from '../lines';
import type { Slide } from './package';
import { customXml, fillXml, presetXml, shapeXml, toEmu, xfrmXml } from './shapes';
import { textBodyXml } from './text';

type Stroke = { strokeColor: string; strokeWidth: number; strokeStyle: StrokeStyle };

export const NO_LINE = '<a:ln><a:noFill/></a:ln>';

// Eigen draws every stroke with round caps.
export function lineXml(
    slide: Slide,
    stroke: Stroke,
    opacity: number,
    ends: [Arrowhead, Arrowhead] = ['none', 'none'],
): string {
    const color = stroke.strokeWidth > 0 ? colorXml(stroke.strokeColor, opacity) : null;
    if (!color) return NO_LINE;
    const dash = PRESET_DASH_BY_STYLE[stroke.strokeStyle];
    const end = (tag: string, head: Arrowhead) =>
        LINE_END_BY_ARROWHEAD[head] ? `<a:${tag} type="${LINE_END_BY_ARROWHEAD[head]}" w="lg" len="lg"/>` : '';
    return [
        `<a:ln w="${toEmu(slide, stroke.strokeWidth)}" cap="rnd"><a:solidFill>${color}</a:solidFill>`,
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
export function pathXml(slide: Slide, commands: PathCommand[]): string {
    return commands
        .map(({ op, points }) => {
            const tag = PATH_COMMANDS[op];
            if (points.length === 0) return `<a:${tag}/>`;
            const pts = points.map((p) => `<a:pt x="${toEmu(slide, p.x)}" y="${toEmu(slide, p.y)}"/>`);
            return `<a:${tag}>${pts.join('')}</a:${tag}>`;
        })
        .join('');
}

// A two-point line is a connector the way PowerPoint draws one, from corner to corner of the box it spans and flipped
// toward its end; more points are a path.
export function linearXml(
    el: VectorLinearElement | VectorArrowElement,
    points: Point[],
    slide: Slide,
    opacity: number,
    ends: [Arrowhead, Arrowhead] = ['none', 'none'],
): string {
    if (points.length === 0) return '';
    const line = lineXml(slide, el, opacity, ends);
    // A two-point line keeps the fill it holds, which the line preset's area of nothing never paints.
    if (points.length === 2) {
        const [from, to] = points.map((p) => ({ x: el.x + p.x, y: el.y + p.y }));
        const fill = el.type === 'line' ? fillXml(parseFill(el.fill), opacity, el) : '<a:noFill/>';
        return segmentXml(slide, from, to, el.angle, fill, line);
    }
    const { box, commands, fill } = linearPath(el, points);
    const geometry = customXml(slide, box, pathXml(slide, commands), fill !== undefined);
    return shapeXml(slide, 'Freeform', box, geometry, fill ? fillXml(fill, opacity, box) : '<a:noFill/>', line);
}

// A segment of the slide, turned by angle about its middle.
function segmentXml(slide: Slide, from: Point, to: Point, angle: number, fill: string, line: string): string {
    const bounds = pointsBounds([from, to]);
    const box = {
        x: bounds.minX,
        y: bounds.minY,
        width: bounds.maxX - bounds.minX,
        height: bounds.maxY - bounds.minY,
        angle,
    };
    const id = ++slide.shapes;
    return `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="${id}" name="Line ${id}"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr>${xfrmXml(slide, box, to.x < from.x, to.y < from.y)}${presetXml('line')}${fill}${line}</p:spPr></p:cxnSp>`;
}

export function freedrawXml(el: VectorLinearElement, slide: Slide, opacity: number): string {
    const paths = freedrawPaths(el);
    if (!paths) return '';
    const filledXml = (name: string, { box, commands }: BoxedPath, paint: FillPaint) =>
        shapeXml(
            slide,
            name,
            box,
            customXml(slide, box, pathXml(slide, commands), true),
            fillXml(paint, opacity, box),
            NO_LINE,
        );
    const fill = paths.fill ? filledXml('Fill', paths.fill, parseFill(el.fill)) : '';
    return fill + filledXml('Ink', paths.ink, { type: 'solid', color: el.strokeColor });
}

export function arrowXml(el: VectorArrowElement, slide: Slide, opacity: number): string {
    const points = arrowRoute(el, slide.deck.byId) ?? parsePoints(el.points);
    // DrawingML has no rounded elbow, so the bends are square.
    if (el.elbow && el.roundness === 'round' && points.length > 2) slide.deck.lost('shapes-simplified', el);
    let xml = linearXml(el, points, slide, opacity, [el.startArrowhead, el.endArrowhead]);
    for (const [from, to] of barHeads(el, points))
        xml += segmentXml(slide, from, to, 0, '<a:noFill/>', lineXml(slide, el, opacity));
    const label = arrowLabel(el, points, opacity);
    if (!label) return xml;
    const text = textBodyXml(slide, label.paragraphs, label.text);
    // The mask paints the slide's solid color under the label.
    const mask =
        slide.ground === undefined
            ? ''
            : shapeXml(
                  slide,
                  'Mask',
                  label.mask,
                  presetXml('rect'),
                  fillXml({ type: 'solid', color: slide.ground }, opacity),
                  NO_LINE,
              );
    return xml + mask + shapeXml(slide, 'Label', label.box, presetXml('rect'), '<a:noFill/>', NO_LINE, text, true);
}
