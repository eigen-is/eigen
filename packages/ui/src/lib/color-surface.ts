// A block in a color a person picked, such as a card or a calendar event, drawn one way everywhere: the color's pale
// tone lightened toward white, with a 2px stripe at its left edge halfway between that fill and the indicator tone. In
// dark mode the stripe is the indicator itself, over a faint wash of it. The colors and the classes come from lib, as
// the API's board preview draws its cards with them too. A caller merges its own classes, such as an event state, after
// these with cn.

import type { ColorSurfaceTone } from '@workspace/lib/constants/colors';
import { COLOR_SURFACE_CLASS, surfaceColors } from '@workspace/lib/constants/colors';
import type { CSSProperties } from 'react';

type ColorSurfaceStyle = CSSProperties & Record<'--surface-bg' | '--surface-fg' | '--surface-indicator', string>;

export function colorSurface(color: string, tone: ColorSurfaceTone): { className: string; style: ColorSurfaceStyle } {
    const { fill, text, indicator } = surfaceColors(color, tone);
    return {
        className: COLOR_SURFACE_CLASS,
        style: {
            '--surface-bg': fill,
            '--surface-fg': text,
            '--surface-indicator': indicator,
        },
    };
}
