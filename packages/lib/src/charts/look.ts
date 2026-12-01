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
    return {
        fill: fillField(field('fill')),
        strokeColor: color(field('strokeColor'), FLAT_CHART_LOOK.strokeColor),
        strokeWidth: strokeWidth(field('strokeWidth'), FLAT_CHART_LOOK.strokeWidth),
        strokeStyle: oneOf(field('strokeStyle'), STROKE_STYLES, FLAT_CHART_LOOK.strokeStyle),
        corners: oneOf(field('corners'), CORNERS, FLAT_CHART_LOOK.corners),
        roughness: roughness(field('roughness'), FLAT_CHART_LOOK.roughness),
        seed: seed(field('seed'), FLAT_CHART_LOOK.seed),
        color: color(field('color'), FLAT_CHART_LOOK.color),
        axisColor: color(field('axisColor'), FLAT_CHART_LOOK.axisColor),
        axisWidth: strokeWidth(field('axisWidth'), FLAT_CHART_LOOK.axisWidth),
        axisStyle: oneOf(field('axisStyle'), STROKE_STYLES, FLAT_CHART_LOOK.axisStyle),
        seriesFillStyle: oneOf(field('seriesFillStyle'), SERIES_FILL_STYLES, FLAT_CHART_LOOK.seriesFillStyle),
        seriesStrokeWidth: strokeWidth(field('seriesStrokeWidth'), FLAT_CHART_LOOK.seriesStrokeWidth),
    };
}
