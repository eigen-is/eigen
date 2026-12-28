// Each element as the drawing that shows it: its place, its geometry, its fill and its text, in points. A shape a
// program knows by name is spelled exactly as LibreOffice spells it, because LibreOffice draws one spelled otherwise
// wrong, and every other outline is a path of its own.

import { readChartLook, readChartSpec } from '@workspace/lib/charts';
import type { FillPaint } from '@workspace/lib/types/background';
import type {
    Box,
    PathCommand,
    Point,
    VectorChartElement,
    VectorElement,
    VectorTextualElement,
} from '@workspace/lib/vector';
import {
    cornerRadius,
    diamondOutline,
    drawsTextBody,
    isBordered,
    isTransparentFill,
    parseFill,
    parsePoints,
    rectOutline,
    scaledPathCommands,
} from '@workspace/lib/vector';
import type { OdfStroke } from '../../../odf/drawing';
import { boxAttributes, fillAttributes, plainFrameStyle, strokeAttributes } from '../../../odf/drawing';
import { addChartObject } from '../../chart-object';
import { plainLookLosses } from '../elements';
import { paragraphsOf, textBoxOf } from '../text';
import { arrowXml, freedrawXml, linearXml } from './lines';
import type { Deck, Slide } from './package';
import { pictureXml } from './pictures';
import type { TextBody } from './text';
import { textBody } from './text';

// How a drawing is painted, and the text it holds.
export type Look = { fill: string; stroke: string; text?: TextBody };

export const NO_FILL = ' draw:fill="none"';
export const NO_STROKE = ' draw:stroke="none"';

export function elementXml(el: VectorElement, slide: Slide): string {
    const { deck } = slide;
    const opacity = el.opacity / 100;
    for (const code of plainLookLosses(el)) deck.lost(code, el);
    switch (el.type) {
        case 'image':
            return pictureXml(el, deck, opacity);
        case 'line':
            return linearXml(el, parsePoints(el.points), deck, opacity);
        case 'freedraw':
            return freedrawXml(el, deck, opacity);
        case 'arrow':
            return arrowXml(el, slide, opacity);
        case 'chart':
            return chartXml(el, deck);
    }
    const look: Look = {
        fill: fillOf(parseFill(el.fill), opacity, () => deck.lost('fills-simplified', el)),
        stroke: isBordered(el) ? strokeAttributes(strokeOf(el, deck), opacity) : NO_STROKE,
        text: drawsTextBody(el) ? textOf(el, deck, opacity) : undefined,
    };
    switch (el.type) {
        case 'rectangle': {
            const radius = cornerRadius(el);
            if (!el.autoFit) return shapeXml(el, radius > 0 ? roundRectangle(el, radius) : RECTANGLE, look, deck);
            // A rounded preset insets its text by its corners, where Eigen's keeps the box, so a painted rounded text
            // box is its outline, and an unpainted one shows no corners.
            const outline = rectOutline({ x: 0, y: 0, width: el.width, height: el.height }, radius, 0);
            const painted = isBordered(el) || !isTransparentFill(parseFill(el.fill));
            return painted && outline.kind === 'rounded'
                ? shapeXml(el, roundedOutline(outline.core, outline.radius, el), look, deck)
                : textBoxXml(el, look, deck);
        }
        case 'ellipse':
            return shapeXml(el, ELLIPSE, look, deck);
        case 'diamond': {
            const box = { x: 0, y: 0, width: el.width, height: el.height };
            const outline = diamondOutline(box, cornerRadius(el, 'diamond'), 0);
            const geometry = outline.kind === 'rounded' ? roundedOutline(outline.core, outline.radius, el) : DIAMOND;
            return shapeXml(el, geometry, look, deck);
        }
        case 'pie': {
            // Eigen's angles are the box-normalized circle's, and PowerPoint's are drawn on the ellipse.
            const visual = (stored: number) => {
                const theta = (stored * Math.PI) / 180;
                const angle = Math.atan2(el.height * Math.sin(theta), el.width * Math.cos(theta));
                return Math.round((((angle * 180) / Math.PI + 360) % 360) * PIE_DEGREE);
            };
            const [start, end] = [visual(el.startAngle), visual(el.startAngle + el.sweepAngle)];
            // A slice too thin to tell draws nothing but its text, and one that full draws the disc.
            const meets = start === end;
            if (meets && el.sweepAngle < 180)
                return look.text ? shapeXml(el, ELLIPSE, { ...look, fill: NO_FILL, stroke: NO_STROKE }, deck) : '';
            return shapeXml(el, meets || el.sweepAngle >= 360 ? ELLIPSE : pie(el, start, end), look, deck);
        }
        case 'path': {
            // An open path only strokes, as on the canvas.
            const commands = scaledPathCommands(el.path, SPAN, SPAN);
            return shapeXml(el, freeform(commands, el.closed), el.closed ? look : { ...look, fill: NO_FILL }, deck);
        }
    }
}

// A frame can't turn or fade a chart, so the chart is drawn upright and opaque. A chart addChartObject leaves out draws
// nothing, as the canvas draws only its placeholder.
function chartXml(el: VectorChartElement, deck: Deck): string {
    const frame = { width: el.width, height: el.height, ptPerPx: deck.scale };
    const object = addChartObject(
        deck.charts,
        readChartSpec(el).spec,
        { look: readChartLook(el), frame },
        (code) => deck.lost(code, el),
        el,
    );
    if (!object) return '';
    const box = boxAttributes(inPoints({ ...el, angle: 0 }, deck));
    return `<draw:frame draw:style-name="${plainFrameStyle(deck.automatic)}"${box}>${object}</draw:frame>`;
}

function textOf(el: VectorTextualElement, deck: Deck, opacity: number): TextBody {
    const paragraphs = paragraphsOf(el.html);
    // A paragraph has no border here, so a quote keeps its indent and fade but loses its bar.
    if (paragraphs.some((paragraph) => paragraph.quotes > 0)) deck.lost('text-simplified', el);
    return textBody(paragraphs, textBoxOf(el, opacity), deck);
}

// ── Drawings ────────────────────────────────────────────────────────────────────────────────────────────────────

export function inPoints({ x, y, width, height, angle }: Box, { scale }: Deck): Box {
    return { x: x * scale, y: y * scale, width: width * scale, height: height * scale, angle };
}

export function graphicStyle({ fill, stroke, text }: Look, deck: Deck, extra = ''): string {
    return deck.automatic.use(
        'gr',
        (name) =>
            `<style:style style:name="${name}" style:family="graphic"><style:graphic-properties${stroke}${fill}${text?.box ?? ''}${extra}/></style:style>`,
    );
}

export function shapeXml(box: Box, geometry: string, look: Look, deck: Deck): string {
    const style = graphicStyle(look, deck, ' draw:auto-grow-height="false"');
    return `<draw:custom-shape draw:style-name="${style}"${boxAttributes(inPoints(box, deck))}>${look.text?.xml ?? ''}${geometry}</draw:custom-shape>`;
}

// LibreOffice grows a box to its text as it opens the file, and to a line where it has none. A painted one, such as a
// thin bar, keeps its height.
export function textBoxXml(box: Box, look: Look, deck: Deck): string {
    const at = inPoints(box, deck);
    const grows = look.text?.grows === true && look.fill === NO_FILL && look.stroke === NO_STROKE;
    const style = graphicStyle(look, deck, ` draw:auto-grow-height="${grows}"`);
    return `<draw:frame draw:style-name="${style}"${boxAttributes(at)}><draw:text-box>${look.text?.xml ?? ''}</draw:text-box></draw:frame>`;
}

// A gradient is drawn in the color it starts in.
export function fillOf(paint: FillPaint, opacity: number, simplified: () => void): string {
    if (paint.type === 'gradient') simplified();
    return fillAttributes(paint.type === 'gradient' ? paint.from : paint.color, opacity);
}

export function strokeOf(
    { strokeColor, strokeWidth, strokeStyle }: Pick<VectorElement, 'strokeColor' | 'strokeWidth' | 'strokeStyle'>,
    { scale }: Deck,
): OdfStroke {
    return { color: strokeColor, widthPt: strokeWidth * scale, style: strokeStyle };
}

// ── Geometries ──────────────────────────────────────────────────────────────────────────────────────────────────

export const RECTANGLE =
    '<draw:enhanced-geometry svg:viewBox="0 0 21600 21600" draw:type="rectangle" draw:enhanced-path="M 0 0 L 21600 0 21600 21600 0 21600 0 0 Z N"/>';
const ELLIPSE =
    '<draw:enhanced-geometry svg:viewBox="0 0 21600 21600" draw:glue-points="10800 0 3163 3163 0 10800 3163 18437 10800 21600 18437 18437 21600 10800 18437 3163" draw:text-areas="3163 3163 18437 18437" draw:type="ellipse" draw:enhanced-path="U 10800 10800 10800 10800 0 360 Z N"/>';
const DIAMOND =
    '<draw:enhanced-geometry svg:viewBox="0 0 21600 21600" draw:glue-points="10800 0 0 10800 10800 21600 21600 10800" draw:text-areas="5400 5400 16200 16200" draw:type="diamond" draw:enhanced-path="M 10800 0 L 21600 10800 10800 21600 0 10800 10800 0 Z N"/>';

const ROUND_RECTANGLE_FORMULAS = [
    '45',
    '$0 *sin(?f0 *(pi/180))',
    '?f1 *3163/7636',
    'left+?f2 ',
    'top+?f2 ',
    'right-?f2 ',
    'bottom-?f2 ',
    'left+$0 ',
    'top+$0 ',
    'bottom-$0 ',
    'right-$0 ',
]
    .map((formula, i) => `<draw:equation draw:name="f${i}" draw:formula="${formula}"/>`)
    .join('');

// The radius counts in 21600ths of the shorter side.
function roundRectangle({ width, height }: Box, radius: number): string {
    const modifier = Math.min(10_800, Math.round((radius / Math.min(width, height)) * 21_600));
    return `<draw:enhanced-geometry svg:viewBox="0 0 21600 21600" draw:path-stretchpoint-x="10800" draw:path-stretchpoint-y="10800" draw:text-areas="?f3 ?f4 ?f5 ?f6" draw:type="round-rectangle" draw:modifiers="${modifier}" draw:enhanced-path="M ?f7 0 X 0 ?f8 L 0 ?f9 Y ?f7 21600 L ?f10 21600 X 21600 ?f9 L 21600 ?f8 Y ?f10 0 Z N">${ROUND_RECTANGLE_FORMULAS}<draw:handle draw:handle-position="$0 top" draw:handle-switched="true" draw:handle-range-x-minimum="0" draw:handle-range-x-maximum="10800"/></draw:enhanced-geometry>`;
}

const PIE_DEGREE = 60_000;

// The name LibreOffice gives PowerPoint's own pie, whose two angles are its modifiers. A program that knows no such
// name draws the path.
function pie({ width, height }: Box, start: number, end: number): string {
    const on = (angle: number) => {
        const visual = ((angle / PIE_DEGREE) * Math.PI) / 180;
        const t = Math.atan2(width * Math.sin(visual), height * Math.cos(visual));
        return `${unit((1 + Math.cos(t)) / 2)} ${unit((1 + Math.sin(t)) / 2)}`;
    };
    const path = `V 0 0 ${SPAN} ${SPAN} ${on(start)} ${on(end)} L ${SPAN / 2} ${SPAN / 2} Z N`;
    return `<draw:enhanced-geometry svg:viewBox="${VIEW_BOX}" draw:type="ooxml-pie" draw:modifiers="${start} ${end}" draw:enhanced-path="${path}"/>`;
}

// A path counts in units of its box, fine enough for every decimal a stored path has.
const SPAN = 100_000;
export const VIEW_BOX = `0 0 ${SPAN} ${SPAN}`;

function unit(share: number): number {
    return Math.round(share * SPAN);
}

// Commands in px from the corner of their box, in the box's units.
export function inUnits(commands: PathCommand[], { width, height }: Box): PathCommand[] {
    return commands.map(({ op, points }) => ({
        op,
        points: points.map(({ x, y }) => ({ x: unit(x / (width || 1)), y: unit(y / (height || 1)) })),
    }));
}

export function freeform(commands: PathCommand[], filled: boolean): string {
    return `<draw:enhanced-geometry svg:viewBox="${VIEW_BOX}" draw:type="non-primitive" draw:enhanced-path="${filled ? '' : 'F '}${pathData(commands)} N"/>`;
}

export function pathData(commands: PathCommand[]): string {
    return commands.map(({ op, points }) => [op, ...points.flatMap(({ x, y }) => [x, y])].join(' ')).join(' ');
}

const FULL_TURN = 2 * Math.PI;

// A rounded outline is its core's edges pushed out by the radius, joined by arcs about the core's corners. The arcs are
// curves, since Google Slides draws nothing of a path with arc commands in it.
function roundedOutline(core: Point[], radius: number, box: Box): string {
    const next = (i: number) => (i + 1) % core.length;
    // The core winds clockwise with y pointing down, so an edge's outward normal is a quarter turn back from it.
    const normals = core.map(({ x, y }, i) => Math.atan2(x - core[next(i)].x, core[next(i)].y - y));
    const sides = core.flatMap((_, i): PathCommand[] => {
        const corner = core[next(i)];
        // A core of one point has no edges, and its corner is the whole circle.
        const sweep = (normals[next(i)] - normals[i] + FULL_TURN) % FULL_TURN || FULL_TURN;
        const edge: PathCommand = { op: 'L', points: [onCircle(corner, radius, normals[i])] };
        return [...(core.length > 1 ? [edge] : []), ...cornerCurves(corner, radius, normals[i], sweep)];
    });
    const start: PathCommand = { op: 'M', points: [onCircle(core[0], radius, normals[0])] };
    return freeform(inUnits([start, ...sides, { op: 'Z', points: [] }], box), true);
}

// The point at an angle, or `along` radii from it on the tangent there.
function onCircle(center: Point, radius: number, angle: number, along = 0): Point {
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    return { x: center.x + radius * (cos - along * sin), y: center.y + radius * (sin + along * cos) };
}

// An arc with the clock, a quarter turn to a curve at most.
function cornerCurves(center: Point, radius: number, from: number, sweep: number): PathCommand[] {
    const count = Math.ceil(sweep / (Math.PI / 2));
    const step = sweep / count;
    const reach = (4 / 3) * Math.tan(step / 4);
    return Array.from({ length: count }, (_, i) => {
        const [start, end] = [from + i * step, from + (i + 1) * step];
        const points = [
            onCircle(center, radius, start, reach),
            onCircle(center, radius, end, -reach),
            onCircle(center, radius, end),
        ];
        return { op: 'C', points };
    });
}
