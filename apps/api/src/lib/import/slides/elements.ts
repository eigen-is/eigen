// The canvas elements a deck's reader makes, whatever the file's format. A reader works out what a shape is, such as an
// ellipse or the paths it draws, where it lands, how it paints and what it says, and shapeElements makes the elements of
// that. What the canvas has no element for leaves a box that says so. The reader adds each through addElement, which
// holds the deck to its caps.

import { escapeHtml } from '@workspace/lib/html';
import type {
    Arrowhead,
    Box,
    NewVectorElement,
    Point,
    StrokeStyle,
    StyleDefaults,
    Textual,
} from '@workspace/lib/vector';
import {
    isBordered,
    isTransparentColor,
    normalizeAngle,
    parseFill,
    SLIDES_STYLE_DEFAULTS,
    serializeFill,
    snapSlideFontSize,
    TRANSPARENT_COLOR,
} from '@workspace/lib/vector';
import { CHART_NOT_IMPORTED } from '../../charts/file-chart';
import type { Budget } from '../../core/budget';
import { budget, CHARS_PER_UNIT } from '../../core/budget';
import type { CountedWarningCode } from '../../document/transform/protocol';
import { PICTURE_NOT_IMPORTED } from '../media';
import { connectorArrow, freeformArrow } from './connector';
import type { GeometryPath } from './geometry';
import { closedPath } from './geometry';

export const MAX_ELEMENTS = 20_000;

// An element is a Y.Map of about thirty fields, and a string costs per character besides: the weight caps both before
// the update is built, and so the update the main thread reads back.
export const MAX_DECK_WEIGHT = 50_000;

// How an imported element looks where the file says nothing: crisp, unframed, unfilled, never the editor's rounding.
export const IMPORTED_STYLE: StyleDefaults = {
    ...SLIDES_STYLE_DEFAULTS,
    strokeColor: TRANSPARENT_COLOR,
    corners: 'straight',
    roughness: 0,
};

export const NO_FILL = IMPORTED_STYLE.fill;

export type Stroke = { strokeColor: string; strokeWidth: number; strokeStyle: StrokeStyle };

export const NO_STROKE: Stroke = {
    strokeColor: TRANSPARENT_COLOR,
    strokeWidth: IMPORTED_STYLE.strokeWidth,
    strokeStyle: 'solid',
};

// PowerPoint and LibreOffice draw a line 0 wide as the thinnest they can, one device pixel; the canvas's thinnest is the
// width field's first step.
export const HAIRLINE_PX = 1;

// The elements written and the update's weight, charged as each frame and element is written.
export type DeckSize = { elements: Budget; weight: Budget };

export function deckSize(tooLarge: string): DeckSize {
    return { elements: budget(MAX_ELEMENTS, tooLarge), weight: budget(MAX_DECK_WEIGHT, tooLarge) };
}

export function addElement(elements: NewVectorElement[], element: NewVectorElement, size: DeckSize): void {
    size.elements.charge(1);
    let weight = 1;
    for (const value of Object.values(element))
        if (typeof value === 'string') weight += Math.floor(value.length / CHARS_PER_UNIT);
    size.weight.charge(weight);
    elements.push(element);
}

// What a shape draws.
export type Figure =
    // One of the canvas's kinds, a text box being a rectangle with autoFit.
    | { kind: NewVectorElement }
    | { line: [start: Point, end: Point] }
    // Undefined past the path caps or the read's budget. An open path with a route may be an arrow.
    | { outline: GeometryPath[] | undefined; route?: 'bent' | 'curved' | 'freeform' };

export type DrawnShape = {
    figure: Figure;
    box: Box;
    paint: { fill: string } & Stroke;
    // The heads at the start and the end of its line.
    ends: Arrowhead[];
    text?: Textual;
    // Where the text stands, when not in the shape's own box.
    textBox?: Box;
};

// `simplified` when the canvas can't draw all of it: an outline past the caps, or the heads of a path.
export function shapeElements(shape: DrawnShape): { elements: NewVectorElement[]; simplified: boolean } {
    const { box, text, textBox } = shape;
    const { elements, holder, simplified = false } = withoutText(shape);
    if (!text) return { elements, simplified };
    // A shape holding its text is drawn even unpainted. The canvas insets the text past the border too, where a file's
    // inset runs from the edge.
    if (holder && (holder.autoFit || !textBox)) {
        const border = isBordered(holder) ? holder.strokeWidth : 0;
        const held = { ...holder, ...text, padding: Math.max(0, text.padding - border) };
        return { elements: [held], simplified };
    }
    const onTop: NewVectorElement = {
        type: 'rectangle',
        autoFit: true,
        ...(textBox ?? box),
        ...text,
        ...NO_STROKE,
        fill: NO_FILL,
        corners: 'straight',
    };
    return { elements: [...elements, onTop], simplified };
}

// The elements of a shape that says nothing, and the one its text would go in.
function withoutText({ figure, box, paint, ends, textBox = box }: DrawnShape): {
    elements: NewVectorElement[];
    holder?: NewVectorElement & Stroke;
    simplified?: boolean;
} {
    const stroked = paint.strokeColor !== TRANSPARENT_COLOR;
    const painted = stroked || paint.fill !== NO_FILL;
    if ('kind' in figure) {
        const { kind } = figure;
        const holder = { ...kind, ...(kind.autoFit ? textBox : box), ...paint };
        return { elements: painted ? [holder] : [], holder };
    }
    if ('line' in figure) {
        const line = { ...lineBetween(...figure.line, paint, ends), fill: paint.fill };
        return { elements: stroked ? [line] : [] };
    }
    const { outline, route } = figure;
    if (!outline) return { elements: [], simplified: painted };
    const [first, ...more] = outline;
    // Office and LibreOffice draw heads only on an open line, such as an arc, and a path has none.
    const headed = stroked && ends.some((end) => end !== 'none') && outline.some((g) => g.stroked && !g.closed);
    if (headed && route) {
        const alone = more.length === 0 && (!first.filled || paint.fill === NO_FILL);
        const arrow =
            route !== 'freeform'
                ? connectorArrow(route, first.path, box, paint, ends)
                : alone && freeformArrow(first.path, box, paint, ends);
        if (arrow) return { elements: [arrow] };
    }
    const elements = pathsOf(outline, box, paint);
    // One closed path holds its text, as a kind does, and so does an outline of one that paints nothing.
    const { path, closed } = first;
    const unpainted = { type: 'path', ...box, path, closed, fill: NO_FILL, ...NO_STROKE } as const;
    const holder = elements.length === 1 ? elements[0] : more.length === 0 ? unpainted : undefined;
    return { elements, holder: holder?.closed ? holder : undefined, simplified: headed };
}

// What an object the canvas has no element for says in its place, and the warning that counts it.
export const DROPPED = {
    table: { label: 'Table not imported', code: 'tables-dropped' },
    chart: { label: CHART_NOT_IMPORTED, code: 'charts-dropped' },
    diagram: { label: 'SmartArt not imported', code: 'diagrams-dropped' },
    embedded: { label: 'Embedded object not imported', code: 'objects-dropped' },
    object: { label: 'Object not imported', code: 'objects-dropped' },
    picture: { label: PICTURE_NOT_IMPORTED, code: 'images-dropped' },
} satisfies Record<string, { label: string; code: CountedWarningCode }>;
export type Dropped = keyof typeof DROPPED;

// A dashed box in an object's place with a line for each thing to say about it. `color` is the slide's text color.
export function droppedBox(lines: string[], box: Box, color: string, slideWidth: number): NewVectorElement {
    return {
        type: 'rectangle',
        autoFit: true,
        ...box,
        html: lines.map((line) => `<p>${escapeHtml(line)}</p>`).join(''),
        // Unfilled, so a title or text it overlaps stays readable, as PowerPoint's chart plot area is see-through.
        fill: NO_FILL,
        // The text color at 60% opacity.
        strokeColor: `${color.slice(0, 7)}99`,
        strokeWidth: 2,
        strokeStyle: 'dashed',
        corners: 'straight',
        color,
        fontSize: snapSlideFontSize(Math.min(32, Math.max(12, box.height / 4)), slideWidth),
        textAlign: 'center',
        verticalAlign: 'center',
    };
}

export function lineBetween(start: Point, end: Point, stroke: Stroke, ends: Arrowhead[]): NewVectorElement {
    const x = Math.min(start.x, end.x);
    const y = Math.min(start.y, end.y);
    const line = {
        x,
        y,
        width: Math.abs(end.x - start.x),
        height: Math.abs(end.y - start.y),
        angle: 0,
        points: JSON.stringify([
            [start.x - x, start.y - y],
            [end.x - x, end.y - y],
        ]),
        roundness: 'sharp',
        ...stroke,
    } as const;
    const [startArrowhead, endArrowhead] = ends;
    return startArrowhead === 'none' && endArrowhead === 'none'
        ? { type: 'line', ...line }
        : { type: 'arrow', ...line, startArrowhead, endArrowhead, elbow: false };
}

// A slice between two angles as they are drawn on the ellipse, clockwise in degrees, as the pie kind stores it: on the
// circle that fills the unit box. A mirrored slice runs the other way round its box.
export function pieBetween(
    start: number,
    end: number,
    { width, height }: { width: number; height: number },
    mirrored: boolean,
): NewVectorElement {
    const parametric = (visual: number) => {
        const r = (visual * Math.PI) / 180;
        return normalizeAngle((Math.atan2(width * Math.sin(r), height * Math.cos(r)) * 180) / Math.PI);
    };
    const from = parametric(start);
    const sweep = normalizeAngle(parametric(end) - from) || 360;
    return { type: 'pie', startAngle: mirrored ? normalizeAngle(180 - from - sweep) : from, sweepAngle: sweep };
}

// Each geometry a path at the shape's box: a filled one in the shape's fill, shaded where it says, a stroked one in its
// line. A filled path with an open subpath fills it closed, as PowerPoint does, and strokes it open beside.
export function pathsOf(
    outline: GeometryPath[],
    box: Box,
    paint: { fill: string } & Stroke,
): (NewVectorElement & Stroke)[] {
    const paths: (NewVectorElement & Stroke)[] = [];
    const { fill: shapeFill, ...stroke } = paint;
    for (const { path, closed, filled, stroked, shade } of outline) {
        const fill = filled ? shadedFill(shapeFill, shade) : NO_FILL;
        const line = stroked ? stroke : NO_STROKE;
        const fills = fill !== NO_FILL;
        if (!fills && line.strokeColor === TRANSPARENT_COLOR) continue;
        if (closed || !fills) paths.push({ type: 'path', ...box, path, closed, fill, ...line });
        else {
            paths.push({ type: 'path', ...box, path: closedPath(path), closed: true, fill, ...NO_STROKE });
            if (line.strokeColor !== TRANSPARENT_COLOR)
                paths.push({ type: 'path', ...box, path, closed: false, fill: NO_FILL, ...line });
        }
    }
    return paths;
}

// A shading path's fill, the shape's blended toward white or black, a gradient's at both ends.
function shadedFill(fill: string, shade: number | undefined): string {
    if (shade === undefined) return fill;
    const paint = parseFill(fill);
    if (paint.type === 'solid') return serializeFill({ ...paint, color: shadedAsLibreOffice(paint.color, shade) });
    return serializeFill({
        ...paint,
        from: shadedAsLibreOffice(paint.from, shade),
        to: shadedAsLibreOffice(paint.to, shade),
    });
}

// Each sRGB channel of a #rrggbb or #rrggbbaa, its alpha kept, as LibreOffice shades.
function shadedAsLibreOffice(color: string, shade: number): string {
    if (isTransparentColor(color)) return color;
    const channels = [1, 3, 5].map((at) => {
        const channel = Number.parseInt(color.slice(at, at + 2), 16);
        const blended = shade > 0 ? channel + (255 - channel) * shade : channel * (1 + shade);
        return Math.round(blended).toString(16).padStart(2, '0');
    });
    return `#${channels.join('')}${color.slice(7)}`;
}
