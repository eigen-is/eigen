// The canvas elements a deck's reader makes, whatever the file's format: the look an imported element starts from, a
// geometry's paths in a shape's fill and line, a line between two points and the box that says what was left out. A
// reader works out where a shape lands and how it paints, and adds what comes back through addElement, which holds the
// deck to its caps.

import { escapeHtml } from '@workspace/lib/html';
import type { Arrowhead, Box, NewVectorElement, Point, StrokeStyle, StyleDefaults } from '@workspace/lib/vector';
import {
    isTransparentColor,
    normalizeAngle,
    parseFill,
    SLIDES_STYLE_DEFAULTS,
    serializeFill,
    snapSlideFontSize,
    TRANSPARENT_COLOR,
} from '@workspace/lib/vector';
import type { Budget } from '../../core/budget';
import { budget, CHARS_PER_UNIT } from '../../core/budget';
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
