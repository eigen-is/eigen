// The cross-app clipboard payload: what one Eigen app writes on copy and every other app reads on paste, such as a
// text, an image, a chart or a canvas selection. It rides as JSON under its own MIME type, with an HTML marker as a
// fallback, and is never stored, so its shape can change freely. Every field has a producer and a consumer, and the
// paste side drops a forged item before any consumer sees it (parseEigenJson).

import type { ChartLook, ChartSpecTexts } from './chart';

// `fontFamily` is an EIGEN_FONTS name, not a CSS stack, and `fontSize` is in pt, which each app converts with its own
// scale. A consumer applies the fields it understands.
export type EigenClipboardTypography = {
    fontFamily?: string;
    fontSize?: number;
    textAlign?: string;
    fontWeight?: string;
    fontStyle?: string;
    textDecoration?: string;
    verticalAlign?: string;
    color?: string;
    letterSpacing?: number;
    lineHeight?: number;
};

export type EigenClipboardTextItem = {
    type: 'text';
    // Plain text, never HTML, so a consumer escapes it before it puts it into markup.
    text: string;
    // The box as drawn at copy time, in the source app's units. Every consumer measures the height again in its own font.
    width: number;
    height: number;
    angle?: number; // degrees, clockwise
    typography?: EigenClipboardTypography;
};

export type EigenClipboardImageItem = {
    type: 'image';
    mediaName: string;
    sourcePathId: string;
    sourceParentId: string | null;
    sourceOwnerId: string;
    sourceMountId: string;
    caption?: string;
    // The box as drawn at copy time, in the source app's units, so a consumer never probes the image for its ratio.
    width: number;
    height: number;
    angle?: number; // degrees, clockwise
    // The part of the picture that fills the box, as the text parseCrop reads, then mirrored and turned.
    crop?: string;
    flipH?: boolean;
    flipV?: boolean;
};

// A canvas selection as whole stored records, a future kind's fields among them. It is the one item with a position,
// since a canvas paste lands relative to where the set was copied from.
export type EigenClipboardElementsItem = {
    type: 'elements';
    elements: Record<string, string | number | boolean>[];
    // '' when the source was an infinite canvas.
    sourceFrameId: string;
    // The selection's bounding box.
    width: number;
    height: number;
};

// A live chart: its parts as the text its host stores, a newer build's among them, always with its numbers inline,
// since no host but the sheet it came from can read a range.
export type EigenClipboardChartItem = {
    type: 'chart';
    parts: ChartSpecTexts;
    width: number;
    height: number;
    look: ChartLook;
};

export type EigenClipboardItem =
    | EigenClipboardTextItem
    | EigenClipboardImageItem
    | EigenClipboardElementsItem
    | EigenClipboardChartItem;

export type EigenClipboardData = {
    version: 1;
    items: EigenClipboardItem[];
    // The canvas selection as one picture, for a host that can't place its elements. It holds the items in its metadata,
    // and a selection of only text or charts, or a large one, has none.
    svg?: string;
};
