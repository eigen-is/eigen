// A chart's look: the flat look a chart that stores none draws in, and the one reader of a host's stored look, such as
// a canvas element's, a doc node's or a sheet's chart record, so a chart paints the same wherever it lives.

import type { ChartLook } from '../types/chart';
import { serializeFill, TRANSPARENT_COLOR, TRANSPARENT_FILL } from '../vector/fill';
import type { YMapLike } from '../vector/kinds/read-fields';
import { color, fillField, isYMapLike, oneOf, roughness, seed, strokeWidth } from '../vector/kinds/read-fields';
import { CORNERS, DEFAULT_ELEMENT_PROPS, SERIES_FILL_STYLES, STROKE_STYLES } from '../vector/types';

// Google's flat look on the page's own background: no background or border, near-black labels, and a mid gray axis
// that draws the baseline at full strength and the gridlines faint. 2 is Google's series line width.
export const FLAT_CHART_LOOK: ChartLook = {
    fill: serializeFill(TRANSPARENT_FILL),
    strokeColor: TRANSPARENT_COLOR,
    strokeWidth: DEFAULT_ELEMENT_PROPS.strokeWidth,
    strokeStyle: 'solid',
    corners: 'straight',
    roughness: 0,
    seed: 1,
    color: '#202124',
    axisColor: '#757575',
    axisWidth: 2,
    axisStyle: 'solid',
    seriesFillStyle: 'solid',
    seriesStrokeWidth: 2,
};

// Any peer or paste may have written these fields, so each goes through the canvas reader's validators, and a missing
// or broken one reads flat.
export function readChartLook(src: Readonly<Record<string, unknown>> | YMapLike): ChartLook {
    const field = (key: keyof ChartLook) => (isYMapLike(src) ? src.get(key) : src[key]);
    const flat = FLAT_CHART_LOOK;
    return {
        fill: fillField(field('fill')),
        strokeColor: color(field('strokeColor'), flat.strokeColor),
        strokeWidth: strokeWidth(field('strokeWidth'), flat.strokeWidth),
        strokeStyle: oneOf(field('strokeStyle'), STROKE_STYLES, flat.strokeStyle),
        corners: oneOf(field('corners'), CORNERS, flat.corners),
        roughness: roughness(field('roughness'), flat.roughness),
        seed: seed(field('seed'), flat.seed),
        color: color(field('color'), flat.color),
        axisColor: color(field('axisColor'), flat.axisColor),
        axisWidth: strokeWidth(field('axisWidth'), flat.axisWidth),
        axisStyle: oneOf(field('axisStyle'), STROKE_STYLES, flat.axisStyle),
        seriesFillStyle: oneOf(field('seriesFillStyle'), SERIES_FILL_STYLES, flat.seriesFillStyle),
        seriesStrokeWidth: strokeWidth(field('seriesStrokeWidth'), flat.seriesStrokeWidth),
    };
}
