// A text's width without a DOM, for reserving room only: a chart's axes, legends and ellipsized labels, and the lines a
// wrapped cell takes when an imported row fits its text. Advances summed, no kerning or shaping, so it runs a little
// off the browser's and placement still goes through text-anchor.

import { TEXT_WIDTHS } from './text-width-data';
import { DEFAULT_FONT_FAMILY } from './types';

// One face's advances in 1/1000 em, one per TEXT_WIDTH_RANGES code point in order, and the advance of every
// other code point.
export type FaceWidths = { advances: readonly number[]; fallback: number };

// The code points the width table holds: Basic Latin's printable run, then Latin-1's.
export const TEXT_WIDTH_RANGES = [
    [0x20, 0x7e],
    [0xa0, 0xff],
] as const;

export function measureLabel(text: string, fontFamily: string, fontSize: number, bold: boolean): number {
    const face = textFace(fontFamily, bold);
    let units = 0;
    // An astral character's high surrogate lies past the table, as its code point does.
    for (const char of text) units += advanceOf(face, char.charCodeAt(0));
    return (units / 1000) * fontSize;
}

// Excalifont ships no bold face; the browser fakes one at the regular advances.
export function textFace(fontFamily: string, bold: boolean): FaceWidths {
    const font = TEXT_WIDTHS[fontFamily] ?? TEXT_WIDTHS[DEFAULT_FONT_FAMILY];
    return (bold && font.bold) || font.regular;
}

export function advanceOf(face: FaceWidths, code: number): number {
    let index = 0;
    for (const [first, last] of TEXT_WIDTH_RANGES) {
        if (code >= first && code <= last) return face.advances[index + code - first];
        index += last - first + 1;
    }
    return face.fallback;
}
