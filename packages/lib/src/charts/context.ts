// The state one chart layout carries from step to step: the box, the look, the text size scaled to the box, and the
// labels each step adds. layoutChart makes one per chart, and each part of the layout, such as the legend or the plot,
// reads its sizes from it and pushes its labels onto it.

import type { ChartBox, ChartLabel, ChartLook } from '../types/chart';
import { isBordered } from '../vector/fill';
import { getLineHeightPx } from '../vector/font-metrics';

// Base text size as a share of the box's shorter side, as Google's charts scale theirs.
const TEXT_SCALE = 0.035;
const MIN_FONT_SIZE = 9;
const MAX_FONT_SIZE = 64;
// The title's size as a multiple of the labels' size.
export const CHART_TITLE_SCALE = 1.3;

// Share of the room a label column, a legend or turned category labels may take before they ellipsize or drop.
export const LABEL_SHARE = 0.3;

export type Frame = { left: number; top: number; right: number; bottom: number };

export type Context = {
    id: string;
    look: ChartLook;
    fontFamily: string;
    width: number;
    height: number;
    fontSize: number;
    lineHeight: number;
    pad: number;
    gap: number;
    labels: ChartLabel[];
};

// The labels' text size in a box of these sides. An Office chart part writes this size too, so Office draws the
// labels at the size Eigen does.
export function chartFontSize(width: number, height: number): number {
    return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, TEXT_SCALE * Math.min(width, height)));
}

// Text keeps a font size in from the box's edge, and a border's width more, so no label runs over the border. A border
// wider than half the box's short side would fold its rectangle over, so the look holds it to that.
export function chartContext({ id, width: w, height: h, look: stored }: ChartBox, fontFamily: string): Context {
    const width = Math.max(0, w);
    const height = Math.max(0, h);
    const fontSize = chartFontSize(width, height);
    const look = { ...stored, strokeWidth: Math.min(stored.strokeWidth, Math.min(width, height) / 2) };
    return {
        id,
        look,
        fontFamily,
        width,
        height,
        fontSize,
        lineHeight: getLineHeightPx(fontFamily, fontSize),
        pad: fontSize + (isBordered(look) ? look.strokeWidth : 0),
        gap: fontSize / 2,
        labels: [],
    };
}
