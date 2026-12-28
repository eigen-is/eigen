// Each element as the DrawingML shape that draws it: its box, geometry, fill and text, each length in the deck's EMU. A
// chart is a graphic frame showing its own chart part.

import { gradientStops } from '@workspace/lib/background';
import { readChartLook, readChartSpec } from '@workspace/lib/charts';
import type { FillPaint } from '@workspace/lib/types/background';
import type {
    Box,
    Corners,
    Point,
    VectorChartElement,
    VectorElement,
    VectorTextualElement,
} from '@workspace/lib/vector';
import { cornerRadius, drawsTextBody, parseFill, parsePoints, scaledPathCommands } from '@workspace/lib/vector';
import { colorXml, DEGREE, drawingAngle, drawingShare, solidFillXml, xfrmAttributes } from '../../../ooxml/drawingml';
import { pxToEmu } from '../../../ooxml/ooxml';
import { chartGraphicXml } from '../../../ooxml/ooxml-chart-writer';
import { addOfficeChart } from '../../office-chart';
import { drawnAngle, plainLookLosses, roundedOutline } from '../elements';
import { paragraphsOf, textBoxOf } from '../text';
import { arrowXml, freedrawXml, linearXml, lineXml, NO_LINE, pathXml } from './lines';
import type { Deck, Slide } from './package';
import { pictureXml } from './pictures';
import { textBodyXml } from './text';

// How a shape is painted, and its text body. A text box is marked txBox.
export type Look = { fill: string; line: string; text?: string; txBox?: boolean };

export const NO_FILL = '<a:noFill/>';

// ST_Coordinate's bound, which every offset, extent and path point stays within.
const MAX_COORDINATE = 27_273_042_316_900;

export function toEmu(px: number, { scale }: Deck): number {
    return Math.min(MAX_COORDINATE, Math.max(-MAX_COORDINATE, pxToEmu(px, scale)));
}

function degrees(radians: number): number {
    return (radians * 180) / Math.PI;
}

export function elementXml(el: VectorElement, slide: Slide): string {
    const { deck } = slide;
    const opacity = el.opacity / 100;
    for (const code of plainLookLosses(el)) deck.lost(code, el);
    switch (el.type) {
        case 'image':
            return pictureXml(el, opacity, slide);
        case 'line':
            return linearXml(el, parsePoints(el.points), opacity, slide);
        case 'freedraw':
            return freedrawXml(el, opacity, slide);
        case 'arrow':
            return arrowXml(el, opacity, slide);
        case 'chart':
            return chartXml(el, slide);
    }
    const look: Look = {
        fill: fillXml(parseFill(el.fill), opacity, el),
        line: lineXml(el, opacity, deck),
        // A shape writes a text body only once it holds text. A text box writes one even empty, as PowerPoint does.
        text: drawsTextBody(el) ? textXml(el, opacity, slide) : undefined,
    };
    switch (el.type) {
        case 'rectangle': {
            if (!el.autoFit) return shapeXml('Rectangle', el, boxGeometryXml(el), look, slide);
            const outline = roundedOutline(el);
            const geometry = outline ? outlineGeometryXml(outline, el, deck) : presetXml('rect');
            return shapeXml('Text', el, geometry, { ...look, txBox: true }, slide);
        }
        case 'ellipse':
            return shapeXml('Ellipse', el, presetXml('ellipse'), look, slide);
        case 'diamond': {
            const outline = roundedOutline(el);
            const geometry = outline ? outlineGeometryXml(outline, el, deck) : presetXml('diamond');
            return shapeXml('Diamond', el, geometry, look, slide);
        }
        case 'pie': {
            const adj1 = drawingAngle(drawnAngle(el, el.startAngle));
            const adj2 = drawingAngle(drawnAngle(el, el.startAngle + el.sweepAngle));
            const slice = presetXml('pie', { adj1, adj2 });
            // A pie whose angles meet draws the whole disc. So a slice that thin draws nothing, and one that full
            // draws the disc. The thin one keeps its text, in its geometry unpainted.
            const meets = adj1 === adj2;
            if (meets && el.sweepAngle < 180)
                return look.text ? shapeXml('Pie', el, slice, { ...look, fill: NO_FILL, line: NO_LINE }, slide) : '';
            // A gradient spans the whole ellipse's box here, at its angle; the canvas paints it across the slice's own.
            return shapeXml('Pie', el, meets || el.sweepAngle >= 360 ? presetXml('ellipse') : slice, look, slide);
        }
        case 'path': {
            const commands = scaledPathCommands(el.path, el.width, el.height);
            const geometry = customXml(el, pathXml(commands, deck), el.closed, deck);
            // An open path only strokes, as on the canvas.
            return shapeXml('Freeform', el, geometry, el.closed ? look : { ...look, fill: NO_FILL }, slide);
        }
    }
}

function textXml(el: VectorTextualElement, opacity: number, slide: Slide): string {
    const paragraphs = paragraphsOf(el.html);
    // A text body has no paragraph border, so a quote keeps its indent and fade but loses its bar.
    if (paragraphs.some((paragraph) => paragraph.quotes > 0)) slide.deck.lost('text-simplified', el);
    return textBodyXml(paragraphs, textBoxOf(el, opacity), slide);
}

// A graphic frame showing the chart's own part. The frame can't turn or fade a chart, so the chart is drawn upright and
// opaque. A chart addOfficeChart leaves out draws nothing, as the canvas draws only its placeholder.
function chartXml(el: VectorChartElement, slide: Slide): string {
    const { deck, part } = slide;
    const rId = addOfficeChart(
        deck.charts,
        readChartSpec(el).spec,
        { look: readChartLook(el), frame: { width: el.width, height: el.height, emuPerPx: deck.scale } },
        { target: '../charts/', relate: part.relate, lost: (code) => deck.lost(code, el), layer: el },
    );
    if (!rId) return '';
    const id = ++slide.shapes;
    const offset = `<a:off x="${toEmu(el.x, deck)}" y="${toEmu(el.y, deck)}"/>`;
    const extent = `<a:ext cx="${toEmu(el.width, deck)}" cy="${toEmu(el.height, deck)}"/>`;
    return [
        `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Chart ${id}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>`,
        `<p:xfrm>${offset}${extent}</p:xfrm>${chartGraphicXml(rId)}</p:graphicFrame>`,
    ].join('');
}

export function shapeXml(name: string, box: Box, geometry: string, look: Look, slide: Slide): string {
    const id = ++slide.shapes;
    const { fill, line, text = '', txBox } = look;
    return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name} ${id}"/><p:cNvSpPr${txBox ? ' txBox="1"' : ''}/><p:nvPr/></p:nvSpPr><p:spPr>${xfrmXml(box, slide.deck)}${geometry}${fill}${line}</p:spPr>${text}</p:sp>`;
}

export function xfrmXml(box: Box, deck: Deck, flipH = false, flipV = false): string {
    const attrs = xfrmAttributes({ angle: box.angle, flipH, flipV });
    return `<a:xfrm${attrs}><a:off x="${toEmu(box.x, deck)}" y="${toEmu(box.y, deck)}"/><a:ext cx="${toEmu(box.width, deck)}" cy="${toEmu(box.height, deck)}"/></a:xfrm>`;
}

export function presetXml(preset: string, guides: Record<string, number> = {}): string {
    const avs = Object.entries(guides).map(([name, value]) => `<a:gd name="${name}" fmla="val ${value}"/>`);
    return `<a:prstGeom prst="${preset}"><a:avLst>${avs.join('')}</a:avLst></a:prstGeom>`;
}

// roundRect's adj is the radius over the short side, so it draws the radius Eigen's corners give.
export function boxGeometryXml(el: Box & { corners: Corners }): string {
    const radius = cornerRadius(el);
    const side = Math.min(el.width, el.height);
    if (radius <= 0) return presetXml('rect');
    return presetXml('roundRect', { adj: Math.min(50_000, drawingShare(radius / side)) });
}

// A rounded outline is its core's edges pushed out by the radius, joined by arcs about the core's corners.
function outlineGeometryXml({ core, radius }: { core: Point[]; radius: number }, box: Box, deck: Deck): string {
    const pt = (p: Point) => `<a:pt x="${toEmu(p.x, deck)}" y="${toEmu(p.y, deck)}"/>`;
    const r = toEmu(radius, deck);
    if (core.length === 1) {
        const circle = `<a:moveTo>${pt({ x: core[0].x + radius, y: core[0].y })}</a:moveTo><a:arcTo wR="${r}" hR="${r}" stAng="0" swAng="${360 * DEGREE}"/>`;
        return customXml(box, `${circle}<a:close/>`, true, deck);
    }
    // The core winds clockwise with y pointing down, so the outward normal of the edge from v to w is (dy, -dx). Its
    // angle is where the arc at w starts.
    const normal = (i: number) => {
        const v = core[i % core.length];
        const w = core[(i + 1) % core.length];
        return Math.atan2(-(w.x - v.x), w.y - v.y);
    };
    let path = '';
    for (let i = 0; i < core.length; i++) {
        const w = core[(i + 1) % core.length];
        const [n, next] = [normal(i), normal(i + 1)];
        if (i === 0)
            path += `<a:moveTo>${pt({ x: core[0].x + radius * Math.cos(n), y: core[0].y + radius * Math.sin(n) })}</a:moveTo>`;
        path += `<a:lnTo>${pt({ x: w.x + radius * Math.cos(n), y: w.y + radius * Math.sin(n) })}</a:lnTo>`;
        path += `<a:arcTo wR="${r}" hR="${r}" stAng="${drawingAngle(degrees(n))}" swAng="${drawingAngle(degrees(next - n))}"/>`;
    }
    return customXml(box, `${path}<a:close/>`, true, deck);
}

export function customXml(box: { width: number; height: number }, path: string, filled: boolean, deck: Deck): string {
    const w = Math.max(1, toEmu(box.width, deck));
    const h = Math.max(1, toEmu(box.height, deck));
    return `<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst><a:path w="${w}" h="${h}"${filled ? '' : ' fill="none"'}>${path}</a:path></a:pathLst></a:custGeom>`;
}

// The paint alone, where a hatched or rough fill exports solid. A gradient takes the stops the canvas samples. Its
// CSS angle, where 0 paints upward, becomes DrawingML's, where 0 paints rightward. The canvas paints an element's
// gradient in the box's own units, so it turns as the box stretches, and the angle written is the stretched one,
// because LibreOffice ignores a:lin's scaled. A background's gradient is CSS's, at its own angle.
export function fillXml(
    paint: FillPaint,
    opacity: number,
    box: { width: number; height: number } = { width: 1, height: 1 },
): string {
    if (paint.type === 'solid') return solidFillXml(paint.color, opacity);
    const stops = gradientStops(paint.from, paint.to).map(
        (stop) => `<a:gs pos="${drawingShare(stop.offset)}">${colorXml(stop.color, stop.opacity * opacity)}</a:gs>`,
    );
    const css = (paint.angle * Math.PI) / 180;
    const along = degrees(Math.atan2(-Math.cos(css) * box.width, Math.sin(css) * box.height));
    return `<a:gradFill rotWithShape="1"><a:gsLst>${stops.join('')}</a:gsLst><a:lin ang="${drawingAngle(along)}" scaled="0"/></a:gradFill>`;
}
