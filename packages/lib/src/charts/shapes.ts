// The canvas elements a chart is drawn as: rectangles, ellipses, pie slices and lines, made in the chart's look.
// They are the canvas's own element types, so a bar paints exactly as a rectangle with the same fields, and Convert
// to shapes can unpack them. Each id is the chart's id and the shape's key, and each seed comes from both. A shape
// holds no text, and starts any text it is given after Convert to shapes in the chart's own font.

import { serializeFill, solidFill, TRANSPARENT_COLOR, TRANSPARENT_FILL } from '../vector/fill';
import type { Box, Point } from '../vector/geometry';
import { textualDefaults } from '../vector/kinds/textual';
import { pointsBounds, serializePoints } from '../vector/points';
import type {
    Corners,
    Textual,
    VectorElementBase,
    VectorEllipseElement,
    VectorLinearElement,
    VectorPieElement,
    VectorRectangleElement,
} from '../vector/types';
import { DEFAULT_SHAPE_TEXT_PROPS } from '../vector/types';
import type { Context } from './context';

// A filled shape's fill and outline.
export type ShapePaint = Pick<VectorRectangleElement, 'fill' | 'strokeColor' | 'strokeWidth' | 'strokeStyle'>;

// A bar's, a slice's or a legend swatch's paint in its series or slice color. A solid mark draws no outline, as
// Google's. A hatch is strokes inside an outline and reads as unfinished without one, and an unfilled mark is only its
// outline. An outline straddles the mark's edge, so it is held to half the mark's short side.
export function markPaint(ctx: Context, color: string, side: number): ShapePaint {
    const style = ctx.look.seriesFillStyle;
    if (style === 'solid') {
        return { fill: solidFill(color), strokeColor: TRANSPARENT_COLOR, strokeWidth: 0, strokeStyle: 'solid' };
    }
    return {
        fill: style === 'none' ? serializeFill(TRANSPARENT_FILL) : solidFill(color, style),
        strokeColor: color,
        strokeWidth: Math.min(ctx.look.seriesStrokeWidth, side / 2),
        strokeStyle: 'solid',
    };
}

export function rectangle(
    ctx: Context,
    key: string,
    box: Omit<Box, 'angle'>,
    paint: ShapePaint,
    corners: Corners,
): VectorRectangleElement {
    return { ...elementBase(ctx, key, box), ...shapeText(ctx), ...paint, type: 'rectangle', corners, autoFit: false };
}

export function ellipse(ctx: Context, key: string, box: Omit<Box, 'angle'>, paint: ShapePaint): VectorEllipseElement {
    return { ...elementBase(ctx, key, box), ...shapeText(ctx), ...paint, type: 'ellipse' };
}

export function pieSlice(
    ctx: Context,
    key: string,
    box: Omit<Box, 'angle'>,
    paint: ShapePaint,
    startAngle: number,
    sweepAngle: number,
): VectorPieElement {
    return { ...elementBase(ctx, key, box), ...shapeText(ctx), ...paint, type: 'pie', startAngle, sweepAngle };
}

// Points relative to the element's min corner.
export function line(
    ctx: Context,
    key: string,
    points: Point[],
    strokeColor: string,
    strokeWidth: number,
    strokeStyle: VectorLinearElement['strokeStyle'],
    roundness: VectorLinearElement['roundness'],
    opacity = 100,
): VectorLinearElement & { type: 'line' } {
    const { minX, minY, maxX, maxY } = pointsBounds(points);
    return {
        ...elementBase(ctx, key, { x: minX, y: minY, width: maxX - minX, height: maxY - minY }),
        strokeColor,
        strokeWidth,
        strokeStyle,
        opacity,
        type: 'line',
        fill: serializeFill(TRANSPARENT_FILL),
        points: serializePoints(points.map((p) => ({ x: p.x - minX, y: p.y - minY }))),
        roundness,
        pressures: '',
        simulatePressure: true,
    };
}

function elementBase(
    ctx: Context,
    key: string,
    box: Omit<Box, 'angle'>,
): Omit<VectorElementBase, 'type' | 'strokeColor' | 'strokeWidth' | 'strokeStyle'> {
    return {
        id: `${ctx.id}:${key}`,
        ...box,
        angle: 0,
        index: '',
        frameId: '',
        commentCardIds: '',
        opacity: 100,
        roughness: ctx.look.roughness,
        seed: seedOf(ctx.look.seed, key),
    };
}

// No text yet, in the font and size of the chart's labels and in their color.
function shapeText(ctx: Context): Textual {
    return textualDefaults(
        { fontFamily: ctx.fontFamily, fontSize: ctx.fontSize, color: ctx.look.color },
        DEFAULT_SHAPE_TEXT_PROPS,
    );
}

// Seeds from the look's seed and the shape's key, so a chart redraws the same jitter and no two of its
// shapes share one; never 0, which roughjs reads as "pick a random one".
function seedOf(seed: number, key: string): number {
    let hash = (seed >>> 0) ^ 0x811c9dc5;
    for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 0x01000193);
    return ((hash >>> 0) % (2 ** 31 - 1)) + 1;
}
