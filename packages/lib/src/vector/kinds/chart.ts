// The chart kind: one chart's spec stored on the element as a JSON string per part, drawn as the canvas's own shapes
// plus SVG text. Its fill, stroke and corners paint its chart area as they paint a rectangle, and its look fields of
// its own paint the axes, the series and the labels. The panel section and Edit data are the ui kind's.

import {
    chartSearchText,
    chartSpecTexts,
    newChartSpecParts,
    readChartLook,
    readChartSpec,
    sampleChartSpec,
} from '../../charts';
import { parseFill, serializeFill, TRANSPARENT_COLOR, TRANSPARENT_FILL } from '../fill';
import { hitTestBox } from '../geometry';
import { cornerRadius, rectOutline } from '../outline';
import type { VectorChartElement } from '../types';
import { chartToElements } from './chart-convert';
import { chartElementLayout, renderChartSvg } from './chart-render';
import { defineKind } from './kind';

export const chartKind = defineKind<VectorChartElement>({
    type: 'chart',
    is: (el): el is VectorChartElement => el.type === 'chart',
    capabilities: {
        fill: true,
        fillStyle: true,
        strokeStyle: true,
        corners: true,
        edges: false,
        strokeOptional: true,
        bindable: true,
        text: false,
        silhouette: 'box',
        creation: 'none',
    },
    // The host's font goes into the spec, which every label reads it from. The axes take the host's stroke and the bars
    // its hatch, but the chart area starts solid, so the first background color a user picks draws solid.
    defaults: (style) => ({
        ...newChartSpecParts(sampleChartSpec({ type: 'column', orientation: 'vertical' }, style.fontFamily)),
        fill: serializeFill(TRANSPARENT_FILL),
        corners: style.corners,
        color: style.color,
        axisColor: style.strokeColor,
        axisWidth: style.strokeWidth,
        axisStyle: 'solid',
        seriesFillStyle: parseFill(style.fill).style,
        seriesStrokeWidth: style.strokeWidth,
    }),
    // The stroke is the chart area's border, so a new chart has none until the user picks a color.
    baseDefaults: { strokeColor: TRANSPARENT_COLOR },
    // Each part is kept as stored, never re-serialized: one that doesn't parse draws a placeholder and stays in the
    // doc for recovery. Past the byte limit, summed over the parts, each reads as ''.
    read: (src, base) => ({
        ...base,
        type: 'chart',
        ...newChartSpecParts(chartSpecTexts(src) ?? {}),
        ...readChartLook(src),
    }),
    hitTest: (el, point) => hitTestBox(el, point),
    outline: (el, inflate) =>
        rectOutline({ x: el.x, y: el.y, width: el.width, height: el.height }, cornerRadius(el, 'rectangle'), inflate),
    render: (el) => ({ svg: renderChartSvg(el) }),
    searchText: (el) => chartSearchText(readChartSpec(el).spec),
    // Its labels, in the font they draw in; the placeholder adds none.
    fontRuns: (el) =>
        chartElementLayout(el)?.labels.map(({ fontFamily, text }) => ({ family: fontFamily, text })) ?? [],
    toShapes: chartToElements,
});
