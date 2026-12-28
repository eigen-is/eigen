// What a stored font or highlight mark says, in values a document file can spell. Any peer writes a mark's attributes,
// so a color, a font or a size that is none reads as unset. The document writers call these for each run.

import { EIGEN_FONT_NAMES, getFontName, readFontSize } from '@workspace/lib/constants/fonts';
import type { Caps } from '@workspace/lib/docs/eigendoc';
import { cssColorToHex, isTransparentCssColor } from '../../document/colors';
import { DEFAULT_HIGHLIGHT } from '../../document/looks';

type Attrs = Record<string, unknown>;

// The color is RRGGBB and the size in points.
export function storedTextStyle({ color, fontFamily, fontSize, caps }: Attrs): {
    color: string | undefined;
    font: string | undefined;
    sizePt: number | undefined;
    caps: Caps | undefined;
} {
    const name = typeof fontFamily === 'string' ? getFontName(fontFamily) : undefined;
    return {
        color: colorOf(color),
        font: name && EIGEN_FONT_NAMES.includes(name) ? name : undefined,
        sizePt: readFontSize(fontSize),
        caps: caps === 'all' || caps === 'small' ? caps : undefined,
    };
}

// The fill of a highlight as RRGGBB. A transparent one fills nothing; no color, or one a file can't spell (a named one),
// is the browser's yellow <mark>.
export function highlightFill({ color }: Attrs): string | undefined {
    if (typeof color === 'string' && isTransparentCssColor(color)) return undefined;
    return colorOf(color) ?? DEFAULT_HIGHLIGHT;
}

function colorOf(value: unknown): string | undefined {
    return typeof value === 'string' ? cssColorToHex(value) : undefined;
}
